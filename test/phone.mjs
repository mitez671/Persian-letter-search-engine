import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { docxBlocks } from '../src/docx.js';
import { chunkDoc } from '../src/chunk.js';
import { buildIndex, findRefs, search } from '../src/search.js';
import { collectSources, diagnoseAnswer, findMissedExceptions, rankSources, semanticIds, validatedAnswer, vectorOf } from '../src/rag.js';
import { createPhoneServer } from '../phone/server.mjs';

const question = 'حداکثر مهلت تمدید ضمانت‌نامهٔ آبی چقدر است؟';
const quote = 'حداکثر مهلت تمدید ضمانت‌نامه آبی ۱۹ روز است.';
const evidence = [
  { key: 1, label: 'نمونه ساختگی › ماده ۳۵', text: 'ماده ۳۵. ' + quote },
  { key: 2, label: 'نمونه ساختگی › تبصره ۲', text: 'تبصره ۲. در صورت نقص امضای متقاضی، تمدید متوقف می‌شود.' },
  { key: 3, label: 'نمونه ساختگی › ردیف جدول', text: 'نوع: ضمانت‌نامه سبز | مدت تمدید: ۷ روز' },
];

export async function fixtureIndex(path) {
  const bytes = await readFile(path);
  const blocks = await docxBlocks(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return buildIndex(chunkDoc('بخشنامه ساختگی آزمایشی', blocks));
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
const origin = port => 'http://127.0.0.1:' + port;
const post = (base, path, body, headers = {}) => fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const claim = { text: 'مهلت تمدید ۱۹ روز است.', source: 1, quote };

assert.deepEqual(rankSources([9], [2, 4], [4, 3]), [9, 4, 2, 3]);
assert.deepEqual(semanticIds(vectorOf([1, 0]), [[2, vectorOf([-1, 0])], [3, vectorOf([2, 1])]]), [3]);
assert.equal(validatedAnswer({ claims: [claim] }, evidence).length, 1);
assert.equal(validatedAnswer({ claims: [
  { ...claim, source: 17 }, { ...claim, text: 'مهلت تمدید ۱۹ ماه است.' },
  { ...claim, text: 'مهلت تمدید ۲۹ روز است.' }, { ...claim, quote: 'نقل‌قولی که در مستند وجود ندارد.' },
] }, evidence).length, 0);
assert.equal(validatedAnswer({ claims: [
  { text: 'طبق ماده ۳۵ مهلت تمدید ۱۹ روز است.', source: 1, quote: 'حداكثر مهلت تمدید ضمانت نامه آبی 19 روز است' },
  { text: 'مهلت تمدید ۱۹ روز است.', source: 1, quote: 'حداکثر مهلت … ۱۹ روز است.' },
  { text: 'تمدید متوقف می‌شود.', source: 2, quote: 'تمدید متوقف می شود' },
] }, evidence).length, 3);
const diag = diagnoseAnswer({ insufficient: false, claims: [
  { ...claim, text: 'مهلت تمدید ۲۹ روز است.' },
  { ...claim, quote: 'نقل‌قولی که اصلاً وجود ندارد.' },
] }, evidence);
assert.deepEqual(diag.rejected.map(r => r.reason), ['number_mismatch', 'quote_mismatch']);
const m41Text = 'ماده ۴۱. پرداخت تسهیلات به متقاضیان دارای کارت مباشرت با رضایت صاحب اصلی امکان‌پذیر است. لازم به ذکر است پرداخت همزمان تسهیلات برای یک موضوع فعالیت به صاحب پروانه کسب و دارنده کارت مباشرت مجاز نمی‌باشد.';
const m41Src = [{ key: 1, id: 0, label: 'سیاست ۱۸ › ماده ۴۱', text: m41Text }];
const m41Idx = { chunks: [{ text: m41Text }] };
const m41Claim = { text: 'پرداخت تسهیلات امکان‌پذیر است.', source: 1, quote: 'پرداخت تسهیلات به متقاضیان دارای کارت مباشرت با رضایت صاحب اصلی امکان‌پذیر است.' };
const missed1 = findMissedExceptions(diagnoseAnswer({ insufficient: false, claims: [m41Claim], exceptions: [] }, m41Src).valid, [], m41Idx);
assert.equal(missed1.length, 1);
assert.match(missed1[0].sentence, /مجاز نمی‌باشد/);
const withExc = diagnoseAnswer({ insufficient: false, claims: [m41Claim], exceptions: [
  { source: 1, quote: 'لازم به ذکر است پرداخت همزمان تسهیلات برای یک موضوع فعالیت به صاحب پروانه کسب و دارنده کارت مباشرت مجاز نمی‌باشد.' },
  { source: 1, quote: 'استثنای ساختگی که در متن نیست.' },
] }, m41Src);
assert.equal(withExc.exceptions.length, 1);
assert.equal(findMissedExceptions(withExc.valid, withExc.exceptions, m41Idx).length, 0);
// Shortened exception quote must be accepted and NOT duplicated as missed.
const shortExc = diagnoseAnswer({ insufficient: false, claims: [m41Claim], exceptions: [
  { source: 1, quote: 'پرداخت همزمان تسهیلات مجاز نمی‌باشد' },
  { source: 1, quote: 'پرداخت تسهیلات به متقاضیان دارای کارت مباشرت با رضایت صاحب اصلی امکان‌پذیر است.' },
] }, m41Src);
assert.equal(shortExc.exceptions.length, 1);
assert.equal(findMissedExceptions(shortExc.valid, shortExc.exceptions, m41Idx).length, 0);
// Non-exception sentence placed in exceptions must be filtered out by EXCEPTION_RE.
const nonExc = diagnoseAnswer({ insufficient: false, claims: [{ text: 'تمدید ۱۹ روز است.', source: 1, quote: 'حداکثر مهلت تمدید ضمانت‌نامه آبی ۱۹ روز است.' }], exceptions: [
  { source: 1, quote: 'تبصره ۲. در صورت نقص امضای متقاضی، تمدید متوقف می‌شود.' },
] }, [{ key: 1, id: 0, label: 'نمونه', text: 'حداکثر مهلت تمدید ضمانت‌نامه آبی ۱۹ روز است. تبصره ۲. در صورت نقص امضای متقاضی، تمدید متوقف می‌شود.' }]);
assert.equal(nonExc.exceptions.length, 0);
// Sibling تبصره with a prohibition in sources must be surfaced with sibling: true.
const sibIdx = { chunks: [
  { file: 'فایل۱', path: 'فصل۱', ref: 'ماده ۱۰', text: 'ماده ۱۰. تمدید ضمانت‌نامه تا ۳۰ روز امکان‌پذیر است.' },
  { file: 'فایل۱', path: 'فصل۱', ref: 'تبصره ۱', text: 'تبصره ۱. تمدید همزمان بیش از یک بار مجاز نمی‌باشد.' },
] };
const sibSources = [
  { key: 1, id: 0, label: 'فایل۱ › ماده ۱۰', text: sibIdx.chunks[0].text },
  { key: 2, id: 1, label: 'فایل۱ › تبصره ۱', text: sibIdx.chunks[1].text },
];
const sibClaim = diagnoseAnswer({ insufficient: false, claims: [
  { text: 'تمدید تا ۳۰ روز ممکن است.', source: 1, quote: 'تمدید ضمانت‌نامه تا ۳۰ روز امکان‌پذیر است.' },
], exceptions: [] }, sibSources);
const sibMissed = findMissedExceptions(sibClaim.valid, sibClaim.exceptions, sibIdx, 6, sibSources);
assert.equal(sibMissed.length, 1);
assert.equal(sibMissed[0].sibling, true);
assert.match(sibMissed[0].sentence, /مجاز نمی‌باشد/);
// Same sibling exception covered by model exceptions must not trigger duplicate warning.
const sibCovered = diagnoseAnswer({ insufficient: false, claims: [
  { text: 'تمدید تا ۳۰ روز ممکن است.', source: 1, quote: 'تمدید ضمانت‌نامه تا ۳۰ روز امکان‌پذیر است.' },
], exceptions: [
  { source: 2, quote: 'تمدید همزمان بیش از یک بار مجاز نمی‌باشد.' },
] }, sibSources);
assert.equal(findMissedExceptions(sibCovered.valid, sibCovered.exceptions, sibIdx, 6, sibSources).length, 0);
// Off-topic hallucination (exact quote from unrelated source) must be rejected by topic_mismatch.
const offTopic = diagnoseAnswer({ insufficient: false, claims: [
  { text: 'گذرنامه در ژاپن ۱۹ روز تمدید می‌شود.', source: 1, quote: 'حداکثر مهلت تمدید ضمانت‌نامه آبی ۱۹ روز است.' },
  { text: 'مدت تمدید ۷ روز است.', source: 3, quote: 'مدت تمدید: ۷ روز' },
], exceptions: [] }, evidence, 'مدت اعتبار گذرنامه در کشور ژاپن چند سال است؟');
assert.equal(offTopic.valid.length, 0);
assert.ok(offTopic.rejected.every(r => r.reason === 'topic_mismatch'));

const fixture = process.argv[2];
assert.ok(fixture, 'Pass the generated synthetic DOCX path.');
const ix = await fixtureIndex(fixture);
const material = findRefs(ix, { kind: 'ماده', n: 35 })[0].id;
assert.ok(search(ix, '«حداکثر مهلت تمدید»').some(r => r.id === material));
const packed = collectSources(ix, [material]);
assert.ok(packed.some(s => /نقص امضا/.test(s.text)));
assert.ok(packed.some(s => /مدت تمدید.*۷ روز|مدت تمدید.*٧ روز/.test(s.text)));
assert.ok(!packed.some(s => /فروش اقساطی/.test(s.text)));

const mock = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer integration-test');
  res.setHeader('content-type', 'application/json');
  if (req.url === '/health') return res.end('{"status":"ok"}');
  const pieces = [];
  for await (const data of req) pieces.push(data);
  const body = JSON.parse(Buffer.concat(pieces));
  if (req.url === '/v1/embeddings') {
    if (body.input.length === 1) assert.match(body.input[0], /^Instruct:.*\nQuery:/);
    return res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [1, index + 1] })).reverse() }));
  }
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(body.chat_template_kwargs.enable_thinking, false);
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(JSON.parse(body.messages[1].content).question, question);
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ claims: [claim], insufficient: false }) } }] }));
});
const upstream = await listen(mock);
const server = createPhoneServer({ chatPort: upstream, embeddingPort: upstream, token: 'integration-test' });
const base = origin(await listen(server));
try {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /پاسخ مستند/);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  assert.deepEqual(await (await fetch(base + '/api/status')).json(), {
    chat: true, embedding: true, embeddingKey: 'qwen3-embedding-0.6b-v1',
  });
  assert.equal((await post(base, '/api/answer', {}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await post(base, '/api/answer', { question, sources: [] })).status, 400);
  assert.deepEqual(await (await post(base, '/api/embeddings', { inputs: ['بند اول', 'بند دوم'], query: false })).json(),
    { vectors: [[1, 1], [1, 2]] });
  assert.equal((await post(base, '/api/embeddings', { inputs: [question], query: true })).status, 200);
  const answer = await post(base, '/api/answer', { question, sources: evidence });
  assert.equal(answer.status, 200);
  assert.equal(validatedAnswer(await answer.json(), evidence)[0].text, claim.text);
  console.log('PASS: DOCX, exact search, context, hybrid ranking, citation checks and local model API contract');
} finally {
  server.close();
  mock.close();
}

if (process.env.BAKHSH_REAL_URL) {
  const live = process.env.BAKHSH_REAL_URL;
  const call = async (path, body) => {
    const response = await post(live, path, body);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const start = performance.now();
  const docs = await call('/api/embeddings', {
    inputs: ix.chunks.map(c => c.text), query: false,
  });
  const query = await call('/api/embeddings', { inputs: [question], query: true });
  const semantic = semanticIds(vectorOf(query.vectors[0]), docs.vectors.map((v, i) => [i, vectorOf(v)]));
  const lexical = search(ix, question).map(r => r.id);
  assert.ok(semantic.includes(material));
  const sources = collectSources(ix, rankSources([], lexical, semantic)).map(({ key, label, text }) => ({ key, label, text }));
  const result = await call('/api/answer', { question, sources });
  const checked = validatedAnswer(result, sources);
  assert.ok(checked.some(c => /(?:۱۹|١٩|19)\s*روز/.test(c.text)), JSON.stringify(result));
  console.log('PASS: real Qwen embeddings and answer in ' + ((performance.now() - start) / 1000).toFixed(1) + ' s');
  console.log(checked.map(c => c.text).join('\n'));
  const exception = await call('/api/answer', { question: 'اگر امضای متقاضی ناقص باشد، تمدید چه می‌شود؟', sources });
  assert.ok(validatedAnswer(exception, sources).some(c => /متوقف|توقف/.test(c.text) && /تبصره/.test(c.source.label)),
    JSON.stringify(exception));
  console.log('PASS: real Qwen located and cited the exception');
  const table = await call('/api/answer', { question: 'مدت تمدید ضمانت‌نامه سبز طبق جدول چند روز است؟', sources });
  assert.ok(validatedAnswer(table, sources).some(c => /(?:۷|٧|7)\s*روز/.test(c.text) && /جدول/.test(c.source.label)),
    JSON.stringify(table));
  console.log('PASS: real Qwen located and cited the table row');
  const negQ = 'مدت اعتبار گذرنامه در کشور ژاپن چند سال است؟';
  const negative = await call('/api/answer', { question: negQ, sources });
  const negDiag = diagnoseAnswer(negative, sources, negQ);
  assert.equal(negDiag.valid.length, 0, JSON.stringify(negative));
  console.log(`PASS: unsupported question blocked (model_insufficient=${Boolean(negative.insufficient)}, rejected=${negDiag.rejected.length})`);
  const m41LiveSrc = [{ key: 1, id: 0, label: 'سیاست آزمایشی › ماده ۴۱', text: m41Text }];
  const m41Live = await call('/api/answer', { question: 'آیا پرداخت تسهیلات به دارنده کارت مباشرت مجاز است؟', sources: m41LiveSrc });
  const m41Diag = diagnoseAnswer(m41Live, m41LiveSrc);
  const m41Missed = findMissedExceptions(m41Diag.valid, m41Diag.exceptions, m41Idx, 6, m41LiveSrc);
  console.log(`BENCH: Article 41 exception caught_by_model=${m41Diag.exceptions.length} rescued_by_lite_crag=${m41Missed.length}`);
  assert.ok(m41Diag.exceptions.length > 0 || m41Missed.length > 0 || m41Diag.valid.some(c => /مجاز نمی/.test(c.text + ' ' + c.quote)),
    'Article 41 prohibition was completely missed: ' + JSON.stringify(m41Live));
}
