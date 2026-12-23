// Hybrid retrieval and verification of evidence returned by the local model.
import { parentOf } from './search.js';
import { toLatinDigits, tokens } from './text.js';
import { selectSmartExcerpt, findDefinitionsFor, binaryShortlist, quantizeBinary } from './enhancements.js';

export function vectorOf(values) {
  if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) throw new Error('بردار مدل معتبر نیست.');
  const vector = Float32Array.from(values.slice(0, 256));
  const length = Math.hypot(...vector);
  if (!length || !Number.isFinite(length)) throw new Error('بردار مدل معتبر نیست.');
  return vector.map(value => value / length);
}

export function semanticIds(vector, vectors, { useBinary = false } = {}) {
  if (useBinary && vectors.length >= 24) {
    const binVectors = vectors.map(([id, v]) => [id, quantizeBinary(v, vector.length)]);
    return binaryShortlist(vector, binVectors, vectors, Math.min(64, vectors.length), 16);
  }
  const ranked = [];
  for (const [id, other] of vectors) {
    if (other?.length !== vector.length) continue;
    let score = 0;
    for (let i = 0; i < vector.length; i++) score += vector[i] * other[i];
    if (score > 0) ranked.push({ id, score });
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, 16).map(r => r.id);
}

export function rankSources(direct, keyword, semantic) {
  const scores = new Map();
  for (const list of [keyword, semantic]) {
    list.slice(0, 20).forEach((id, rank) => scores.set(id, (scores.get(id) || 0) + 1 / (15 + rank)));
  }
  const fused = [...scores].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return [...new Set([...direct, ...fused])];
}

export function sourceLabel(chunk) {
  return [chunk.file, chunk.path, chunk.ref || (chunk.kind === 'table' ? 'ردیف جدول' : '')].filter(Boolean).join(' › ');
}

export function collectSources(index, ranked, includeSiblings = true, opts = {}) {
  const {
    query = '',
    smartExcerpt = true,
    refGraph = null,
    definitions = null,
    amendmentNotes = null, // Map<targetId, string> فقط موارد تأییدشدهٔ کاربر
  } = opts || {};
  const qTerms = query ? tokens(query, { pairs: false }) : [];
  const sources = [], neighbors = [], refLinked = [], defLinked = [], top = ranked.slice(0, 2);
  const seen = new Set();

  for (const id of top) {
    const chunk = index.chunks[id];
    if (!chunk) continue;
    const parent = parentOf(index, id);
    const sameSection = parent !== null && index.chunks[parent].path === chunk.path;
    if (sameSection) neighbors.push(parent);
    // ۱) تزریق بندهای ارجاع‌شده از گراف ارجاع‌ها (GraphRAG سبک)
    if (refGraph?.outgoing?.has(id)) {
      for (const edge of refGraph.outgoing.get(id)) {
        for (const tId of edge.targets) if (tId !== id) refLinked.push(tId);
      }
    }
    // ۳) تزریق تعریف اصطلاحات استفاده‌شده در بند
    if (definitions?.length) {
      for (const d of findDefinitionsFor(chunk.text, definitions, id, 2)) defLinked.push(d.id);
    }
    if (!includeSiblings) continue;
    const start = sameSection ? parent : id;
    for (let next = start + 1; next < Math.min(start + 7, index.chunks.length); next++) {
      const candidate = index.chunks[next];
      if (candidate.file !== chunk.file || candidate.path !== chunk.path || /^ماده\s/.test(candidate.ref || '')) break;
      if (/^تبصره/.test(candidate.ref || '') || candidate.kind === 'table') neighbors.push(next);
    }
  }

  let budget = 2500;
  const order = [...top, ...new Set(refLinked), ...new Set(defLinked), ...new Set(neighbors), ...ranked];
  for (const id of order) {
    const chunk = index.chunks[id];
    if (!chunk || chunk.form || seen.has(id) || sources.length >= 8 || budget < 130) continue;
    seen.add(id);
    const amendTag = amendmentNotes?.get(id);
    const rawLabel = sourceLabel(chunk) + (amendTag ? ` [⚠ ${amendTag}]` : '');
    const label = rawLabel.slice(0, 170);
    const maxText = Math.min(560, budget - label.length);
    if (maxText < 70) continue;
    const text = chunk.text.length > maxText
      ? (smartExcerpt
        ? selectSmartExcerpt(chunk.text, qTerms, maxText)
        : chunk.text.slice(0, maxText).replace(/\s+\S*$/, '').trim())
      : chunk.text;
    if (!text) continue;
    sources.push({ key: sources.length + 1, id, label, text });
    budget -= text.length + label.length;
  }
  return sources;
}

const quoteText = value => toLatinDigits(value).replace(/\u200c/g, ' ').replace(/[،,؛:«»"']/g, ' ').replace(/\s+/g, ' ').trim();
const quantities = text => [...quoteText(text).matchAll(/\d+(?:[.٫٬,،/\-]\d+)*(?:\s*(?:درصد|در\s+صد|[%٪]|ریال|تومان|روز|ماه|سال|ساعت|هفته|میلیارد|میلیون|هزار))?/g)].map(m =>
  m[0].replace(/[٬,،\s]/g, '').replace('٫', '.').replace(/[٪%]/g, 'درصد'));

export function validatedAnswer(data, sources) {
  if (!Array.isArray(data?.claims)) return [];
  const byKey = new Map(sources.map(source => [source.key, source]));
  const claims = [];
  for (const claim of data.claims.slice(0, 4)) {
    const source = byKey.get(claim?.source);
    if (!source || typeof claim.text !== 'string' || typeof claim.quote !== 'string') continue;
    const text = claim.text.trim(), quote = claim.quote.trim();
    if (!text || text.length > 650 || quote.length > 560 || quoteText(quote).length < 12) continue;
    if (!quoteText(source.text).includes(quoteText(quote))) continue;
    const supported = new Set(quantities(quote));
    if (quantities(text).some(value => !supported.has(value))) continue;
    claims.push({ text, quote, source });
  }
  return claims;
}

async function ragRequest(path, body, signal) {
  const reply = await fetch(path, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await reply.json();
  if (!reply.ok) throw new Error(data.error || 'ارتباط با مدل محلی برقرار نشد.');
  return data;
}

export const ragStatus = signal => ragRequest('/api/status', undefined, signal);
export const ragAnswer = (question, sources, signal) => ragRequest('/api/answer', {
  question, sources: sources.map(({ key, label, text }) => ({ key, label, text })),
}, signal);
export const ragQuery = async (question, signal) =>
  vectorOf((await ragRequest('/api/embeddings', { inputs: [question], query: true }, signal)).vectors[0]);

const fingerprints = new WeakMap();

export async function ragFileKey(file, model) {
  let digest = fingerprints.get(file);
  if (!digest) {
    digest = crypto.subtle.digest('SHA-256', file.data).then(buffer =>
      Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join(''));
    fingerprints.set(file, digest);
  }
  return ['v2', model, file.title, file.ver, file.chunks.length, await digest].join('|');
}

export async function ragFileVectors(file, vectors, signal, progress, { contextChunk = true } = {}) {
  for (let start = vectors.length; start < file.chunks.length; start += 6) {
    const batch = file.chunks.slice(start, start + 6);
    const inputs = batch.map((chunk, i) => {
      const idx = start + i;
      const prev = contextChunk && idx > 0 ? file.chunks[idx - 1] : null;
      const ctxHint = prev && prev.path === chunk.path ? `زمینه قبلی: ${prev.text.slice(0, 120)}\n` : '';
      const body = chunk.text.length > 720 ? selectSmartExcerpt(chunk.text, [], 720) : chunk.text;
      return [sourceLabel(chunk).slice(0, 160), ctxHint + body].join('\n');
    });
    const data = await ragRequest('/api/embeddings', { inputs, query: false }, signal);
    if (data.vectors?.length !== batch.length) throw new Error('مدل برای همهٔ بندها بردار برنگرداند.');
    vectors.push(...data.vectors.map(vectorOf));
    await progress(batch.length);
  }
  return vectors;
}
