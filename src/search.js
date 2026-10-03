// جستجوی BM25 روی بندها + گسترش با مترادف‌ها + بیرون کشیدن کوتاه‌ترین جمله‌های جواب (بدون هیچ مدل زبانی)
import { tokens, clean, toLatinDigits } from './text.js';

const K1 = 1.2, B = 0.75, PATH_W = 0.5;

/** chunks: [{file, path, text, kind, ref}] → ایندکس آماده‌ی جستجو */
export function buildIndex(chunks) {
  const uni = new Set();
  const docs = chunks.map((c, id) => {
    const tf = new Map();
    for (const t of tokens(c.text)) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tokens(c.text, { pairs: false })) uni.add(t);
    for (const t of tokens(c.path + ' ' + c.file, { pairs: false })) tf.set(t, (tf.get(t) || 0) + PATH_W);
    let len = 0; for (const v of tf.values()) len += v;
    return { id, tf, len };
  });
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avg = docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length);
  return { chunks, docs, df, avg, N: docs.length, uni };
}

/** مترادف‌ها: هر خط یک گروه («ضمانت‌نامه، ضمانت نامه، ضمانتنامه»). هر عبارت به شکل چسبیده‌اش تبدیل می‌شود
    (ایندکس جفت‌کلمه‌ها را هم چسبیده دارد، پس «ضمانت نامه» و «ضمانتنامه» هر دو پیدا می‌شوند). خروجی: توکن ← [توکن‌های هم‌گروه] */
export function parseSynonyms(text) {
  const map = new Map(), labels = new Map();
  map.labels = labels;
  // عبارت یک‌کلمه‌ای: خودش؛ چندکلمه‌ای: اولین جفت‌کلمه‌اش (همان شکلی که ایندکس از دو کلمه‌ی پشت سر هم می‌سازد)
  const rep = g => { const single = tokens(g, { pairs: false }), all = tokens(g); return single.length <= 1 ? single[0] : all.find(t => !single.includes(t)) || tokens(g.replace(/\s+/g, ''), { pairs: false })[0]; };
  for (const line of String(text || '').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const members = line.split(/[،,=|]/).map(x => x.trim()).filter(Boolean);
    members.forEach(m => { const r = rep(m); if (r && !labels.has(r)) labels.set(r, m); });   // شکل نوشتاری برای نمایش
    const reps = [...new Set(members.map(rep).filter(Boolean))];
    for (const r of reps) map.set(r, [...new Set([...(map.get(r) || []), ...reps.filter(x => x !== r)])]);
  }
  return map;
}

const idf = (ix, t) => { const n = ix.df.get(t) || 0; return n ? Math.log(1 + (ix.N - n + 0.5) / (n + 0.5)) : 0; };

// ---------------------------------------------------------------- آماده‌سازی سؤال (مخصوص سؤال‌های بلند و محاوره‌ای)
const COLLOQ = { 'داره': 'دارد', 'میشه': 'می شود', 'نمیشه': 'نمی شود', 'چقدره': 'چقدر', 'اگه': 'اگر', 'یه': 'یک', 'رو': 'را', 'چیه': 'چیست', 'کجاست': 'کجا',
  'بدونم': 'بدانم', 'میخوام': 'می خواهم', 'میخواد': 'می خواهد', 'بگیره': 'بگیرد', 'بده': 'بدهد', 'بکنه': 'بکند', 'هستش': 'است', 'نداره': 'ندارد', 'باشه': 'باشد' };
// کلمه‌های گفت‌وگویی که در سؤال‌های بلند زیادند و به جستجو کمکی نمی‌کنند
const CHAT = new Set(('داریم دارم دارد ندارد داشته داشتیم گرفته گرفت گرفتیم بگیریم بگیرد خواهد خواهم خواستم میخواهد میخواستم بدانم بپرسم بکنیم بکند کنیم کرده کردیم کرد ' +
  'دادیم داد بدهیم بدهد بفرستیم بفرستم فرستاد فرستادیم برگرداند برگردوند الان حالا دیگر حالت یعنی واقعا خیلی همین اینکه آنکه چیزی کسی کار کارهایی موقع وقتی ' +
  'بعضی بعدش سپس آخر اول مثلا مثلاً شما ما ایشان اونها آنها اون این‌ها اینها ازش بهش براش کدوم کدام بشه بشود میتوانیم میتونیم بتوانیم بتونیم امکانش امکان‌پذیر لطف ممنون سلام ' +
  'میشود نمیشود میشه شود هایی های ها هم وقت دادن بیشتر کمتر بود باشد نبود میکنیم میکند نمیکند میدهیم میدهد چیکار چکار').split(' '));
const SUFFIX = ['هایش', 'هاش', 'هایی', 'های', 'ها', 'اش', 'ش', 'رو', 'و', 'ه', 'م', 'ت', 'ی', 'ای'], PREFIX = ['نمی', 'می', 'ب', 'ن'];

/** کلمه‌ای که در متن دستورالعمل‌ها نیست را به نزدیک‌ترین شکل موجود می‌برد (مدتش←مدت، پولو←پول، قبوله←قبول) */
function inVocab(ix, t) {
  if (ix.df.has(t)) return t;
  for (const p of ['', ...PREFIX]) for (const sfx of ['', ...SUFFIX]) {
    if (!p && !sfx) continue;
    if ((p && !t.startsWith(p)) || (sfx && !t.endsWith(sfx))) continue;
    const r = t.slice(p.length, sfx ? -sfx.length : undefined);
    if (r.length >= 2 && ix.df.has(r)) return r;
  }
  return null;
}

// ---------------------------------------------------------------- غلط املایی هم‌آوا: حروفی که یک صدا دارند یکی می‌شوند (محلت ~ مهلت، صمانت ~ ضمانت)
const PH = { 'ص': 'س', 'ث': 'س', 'ذ': 'ز', 'ض': 'ز', 'ظ': 'ز', 'ط': 'ت', 'ح': 'ه', 'غ': 'ق', 'ع': 'ا', 'آ': 'ا', 'أ': 'ا' };
export const phon = w => [...w].map(c => PH[c] || c).join('');
function phonIndex(ix) {
  if (ix.phon) return ix.phon;
  ix.phon = new Map();
  for (const w of ix.uni) { const k = phon(w); if (k !== w || true) { let a = ix.phon.get(k); if (!a) ix.phon.set(k, a = []); a.push(w); } }
  return ix.phon;
}
/** کلمه‌ی متن که فقط در حروف هم‌آوا با w فرق دارد (پرتکرارترین) */
function soundAlike(ix, w) {
  const c = (phonIndex(ix).get(phon(w)) || []).filter(v => v !== w);
  return c.sort((a, b) => (ix.df.get(b) || 0) - (ix.df.get(a) || 0))[0] || null;
}

// ---------------------------------------------------------------- n-gram حروف: غلط تایپی و صرف‌های مختلف بدون فهرست دستی
const grams = w => { const x = `^${w}$`, g = new Set(); for (let i = 0; i + 3 <= x.length; i++) g.add(x.slice(i, i + 3)); return g; };
function triIndex(ix) {
  if (ix.tri) return ix.tri;
  ix.tri = new Map();
  for (const w of ix.uni) if (w.length >= 3 && !/\d/.test(w)) for (const g of grams(phon(w))) { let a = ix.tri.get(g); if (!a) ix.tri.set(g, a = []); a.push(w); }   // روی کلید صوتی
  return ix.tri;
}
/** کلمه‌های متن که از نظر حروف شبیه w اند: [[کلمه، شباهت ۰ تا ۱]] (ضریب جاکارد سه‌حرفی‌ها) */
export function fuzzyWords(ix, w, { min = 0.45, top = 3 } = {}) {
  if (w.length < 3 || /\d/.test(w)) return [];
  const pw = phon(w), g = grams(pw), cnt = new Map(), tri = triIndex(ix);
  for (const x of g) for (const v of tri.get(x) || []) cnt.set(v, (cnt.get(v) || 0) + 1);
  const out = [], maxEd = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0;
  for (const [v, n] of cnt) {
    if (v === w) continue;
    const pv = phon(v); let sim = n / (g.size + grams(pv).size - n);
    // کلمه‌ی کوتاه با یک حرف غلط نصف سه‌حرفی‌هایش را از دست می‌دهد؛ فاصله‌ی ویرایشی جبرانش می‌کند (مرابهه ← مرابحه، تمدد ← تمدید)
    if (sim >= 0.15 && Math.abs(v.length - w.length) <= maxEd) { const ed = editDistance(w, v, maxEd); if (ed <= maxEd) sim = Math.max(sim, 1 - ed / Math.max(w.length, v.length)); }
    if (sim >= min) out.push([v, sim]);
  }
  return out.sort((a, b) => b[1] - a[1] || (ix.df.get(b[0]) || 0) - (ix.df.get(a[0]) || 0)).slice(0, top);
}
// حروف هم‌شکل (فقط نقطه‌شان فرق دارد) — غلط تایپی رایج روی صفحه‌کلید گوشی
const LOOK = ['صض', 'سش', 'طظ', 'عغ', 'رزژ', 'دذ', 'جچحخ', 'بپتث', 'فق', 'کگ', 'یئ', 'وؤ'];
const similarLetters = (x, y) => (PH[x] || x) === (PH[y] || y) || LOOK.some(g => g.includes(x) && g.includes(y));
/** فاصله‌ی ویرایشی وزن‌دار: جانشینی حرف هم‌آوا یا هم‌شکل ۰٫۴، بقیه ۱؛ جابه‌جایی دو حرف کنار هم ۱؛ اگر از max بیشتر شد زود برمی‌گردد */
function editDistance(a, b, max) {
  const m = a.length, n = b.length; let prev2 = null, prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const x = a[i - 1], y = b[j - 1];
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x === y ? 0 : similarLetters(x, y) ? 0.4 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v); rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[n];
}

/** سؤال → وزن هر کلمه + گروه‌های تک‌کلمه‌ای (برای سنجش پوشش) */
export function prepQuery(ix, query, synonyms = new Map()) {
  const text = clean(query).split(/\s+/).map(w => COLLOQ[w.replace(/[؟?،,.!]/g, '')] || w).join(' ');
  const uni = [], weights = new Map(), extra = new Map(), fixes = [];   // extra: کلمه‌ی اصلی ← شکل‌های نزدیک؛ fixes: اصلاح‌های غلط املایی برای نمایش
  const viaSyn = [];                                                 // کلمه‌ی کاربر که در متن نیست ولی هم‌معنی‌اش هست («لیزینگ» ← «شرط تملیک»)
  for (const raw of new Set(tokens(text))) {
    if (ix.df.has(raw) || CHAT.has(raw)) continue;
    const sy = (synonyms.get(raw) || []).filter(x => ix.df.has(x));
    if (sy.length) { sy.forEach(x => weights.set(x, Math.max(weights.get(x) || 0, 0.9))); viaSyn.push({ raw, alt: sy }); }
  }
  for (const raw of new Set(tokens(text, { pairs: false }))) {
    if (CHAT.has(raw) || viaSyn.some(v => v.raw === raw)) continue;
    let t = ix.df.has(raw) ? raw : null;
    const sa = !t ? soundAlike(ix, raw) : null;                      // اول هم‌آوا (محلت ← مهلت) تا «محلت» به «محل» بریده نشود
    if (sa) { uni.push(sa); weights.set(sa, 0.95); fixes.push({ from: raw, to: sa }); continue; }
    t = t || inVocab(ix, raw);
    if (!t) {                                                          // در متن نیست: نزدیک‌ترین کلمه‌ها از نظر حروف (مثلاً «ضمانتنمه» ← «ضمانتنامه»)
      if (/^(ن?می|ب)\S{2,}/.test(raw)) continue;                       // فعل محاوره‌ای
      const fz = fuzzyWords(ix, raw, { min: 0.42, top: 2 });
      if (!fz.length) continue;
      t = fz[0][0]; uni.push(t); weights.set(t, 0.8 * fz[0][1] + 0.2); fixes.push({ from: raw, to: t });
      extra.set(t, fz.slice(1).map(([v, sm]) => [v, 0.7 * sm])); continue;
    }
    if (CHAT.has(t)) continue;
    if (/^(ن?می|ب)\S{2,}/.test(raw) && (ix.df.get(t) || 0) <= 2 && t === raw) continue;   // فعل محاوره‌ای که در متن نیست
    uni.push(t); weights.set(t, t === raw ? 1 : 0.85);
    if (t.length >= 4) extra.set(t, fuzzyWords(ix, t, { min: 0.62, top: 2 }).filter(([v]) => v.slice(0, 2) === t.slice(0, 2)).map(([v, sm]) => [v, 0.45 * sm]));   // صرف‌های دیگر همان کلمه
  }
  for (const [t, list] of extra) for (const [v, w] of list) if (!weights.has(v)) weights.set(v, w);
  const single = new Set(tokens(text, { pairs: false }));
  for (const pt of tokens(text)) if (!single.has(pt) && !weights.has(pt) && ix.df.has(pt)) weights.set(pt, 0.6);   // جفت‌کلمه‌ی موجود در متن
  for (const t of [...weights.keys()]) for (const sy of synonyms.get(t) || []) if (!weights.has(sy) && ix.df.has(sy)) weights.set(sy, 0.7 * weights.get(t));
  const groups = [...new Set(uni)].map(t => ({ w: idf(ix, t), alt: [t, ...(synonyms.get(t) || []), ...(extra.get(t) || []).map(x => x[0])] }))
    .concat(viaSyn.map(v => ({ w: Math.max(...v.alt.map(x => idf(ix, x))), alt: v.alt }))).filter(g => g.w > 0);
  return { weights, groups, fixes, via: viaSyn };
}

const WANT_DEF = /کیست|چیست|تعریف|منظور از|یعنی چه|یعنی چی|معنی|به چه کسی|به چه چیزی/;

/** جستجوی یک سؤال (یا یک بخش از سؤال) → [{chunk, score, matched, coverage}] */
function searchOne(ix, query, synonyms, top, context = null) {
  const { weights, groups } = prepQuery(ix, query, synonyms);
  if (context) for (const [t, w] of context) if (!weights.has(t)) weights.set(t, w * 0.35);   // موضوع کل سؤال برای هر بخش
  if (!weights.size) return [];
  const totalW = groups.reduce((s, g) => s + g.w, 0) || 1, wantDef = WANT_DEF.test(clean(query));
  const res = [];
  for (const d of ix.docs) {
    let score = 0;
    for (const [t, w] of weights) {
      const f = d.tf.get(t); if (!f) continue;
      score += w * idf(ix, t) * (f * (K1 + 1)) / (f + K1 * (1 - B + B * d.len / ix.avg));
    }
    if (!score) continue;
    const cov = groups.reduce((s, g) => s + (g.alt.some(t => d.tf.has(t)) ? g.w : 0), 0) / totalW;   // پوشش وزن‌دار: کلمه‌های کمیاب مهم‌ترند
    score *= 0.4 + cov * cov;
    const c = ix.chunks[d.id];
    if (c.form) score *= 0.45;
    if (wantDef && c.kind === 'def') { const term = tokens(c.text.split(':')[0]); if (term.length && term.every(t => weights.has(t))) score *= 2.5; }
    res.push({ chunk: c, id: d.id, score, matched: [...weights.keys()].filter(t => d.tf.has(t)), coverage: cov });
  }
  res.sort((a, b) => b.score - a.score);
  // نزدیکی کلمه‌ها: در ۱۲۰ نتیجه‌ی اول، بندی که کلمه‌های جستجو در آن کنار هم آمده‌اند امتیاز بیشتری می‌گیرد
  if (groups.length >= 2) {
    for (const r of res.slice(0, 120)) {
      const w = proximityWindow(ix, r.id, groups);
      if (w) r.score *= 1 + 0.35 * (w.k / groups.length) * Math.min(1, (w.k + 2) / w.len);
    }
    res.sort((a, b) => b.score - a.score);
  }
  return res.slice(0, top);
}

/** کوتاه‌ترین پنجره‌ی کلمه‌ها که همه‌ی گروه‌های موجود در بند را بپوشاند: {k: تعداد گروه، len: طول پنجره} */
function proximityWindow(ix, id, groups) {
  const seq = (ix.seq || (ix.seq = new Map())).get(id) || (ix.seq.set(id, tokens(ix.chunks[id].text, { pairs: false })), ix.seq.get(id));
  const pos = [];
  seq.forEach((t, i) => { const g = groups.findIndex(gr => gr.alt.includes(t)); if (g >= 0) pos.push([i, g]); });
  const k = new Set(pos.map(p => p[1])).size;
  if (k < 2) return null;
  let best = Infinity; const cnt = new Map(); let have = 0, lo = 0;
  for (let hi = 0; hi < pos.length; hi++) {
    const g = pos[hi][1]; cnt.set(g, (cnt.get(g) || 0) + 1); if (cnt.get(g) === 1) have++;
    while (have === k) { best = Math.min(best, pos[hi][0] - pos[lo][0] + 1); const gl = pos[lo][1]; cnt.set(gl, cnt.get(gl) - 1); if (!cnt.get(gl)) have--; lo++; }
  }
  return { k, len: best };
}

/** بخش‌های یک سؤال چندقسمتی («… حداکثر چقدر است و آیا …؟ و اگر … کجا …؟») */
export function splitQuestion(q) {
  const parts = clean(q).split(/[؟?!.؛;\n]+|،\s*|\s+(?:و|یا)\s+(?=(?:آیا|اگر|اگه|چه|چند|چقدر|چطور|چگونه|کجا|کی|بعد|همچنین|در صورت|برای)(?:\s|$))|\s+همچنین\s+/)
    .map(s => s && s.trim()).filter(s => s && tokens(s, { pairs: false }).filter(t => !CHAT.has(t)).length >= 2);
  return parts.length > 1 ? parts : [];
}

// ---------------------------------------------------------------- عبارت داخل گیومه و ارجاع مستقیم
/** متن فشرده برای مقایسه‌ی عبارت: بدون فاصله، نیم‌فاصله و علامت (پس «ضمانت‌نامه حسن انجام کار» = «ضمانتنامه حسن انجام کار») */
export const squash = s => toLatinDigits(clean(s)).replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
const flat = (ix, id) => (ix.flat || (ix.flat = new Map())).get(id) ?? (ix.flat.set(id, squash(ix.chunks[id].text)), ix.flat.get(id));

/** «عبارت»، "عبارت" یا “عبارت” → عبارت‌های دقیق؛ «ماده ۷۶»، «تبصره ۲ ماده ۵»، «بند ۳ از ماده ۱۰» → ارجاع‌ها؛ rest = بقیه‌ی متن */
export function parseQuery(q) {
  const phrases = [];
  let rest = String(q || '').replace(/[«"“”]([^«»"“”]{2,})[»"“”]/g, (_, p) => { phrases.push(p.trim()); return ' ' + p + ' '; });
  const refs = [], t = toLatinDigits(clean(rest));
  for (const m of t.matchAll(/(ماده|تبصره|بند)\s*(\d+)(?:\s*(?:از|در|ذیل)?\s*(ماده)\s*(\d+))?/g)) refs.push({ kind: m[1], n: +m[2], parent: m[4] ? +m[4] : null, text: m[0] });
  return { text: rest.trim(), phrases, refs };
}

const refOf = c => { const m = toLatinDigits(c.ref || '').match(/^(ماده|تبصره|بند)\s*(\d+)/); return m ? { kind: m[1], n: +m[2] } : null; };

/** بندهای «ماده N»، «تبصره k ماده N»، «بند k ماده N»؛ fileWords: کلمه‌های بقیه‌ی جستجو برای محدود کردن به فایل */
export function findRefs(ix, ref, fileWords = []) {
  const files = [...new Set(ix.chunks.map(c => c.file))];
  const fw = new Set(fileWords);
  const wantFiles = fw.size ? files.filter(f => tokens(f, { pairs: false }).some(t => fw.has(t))) : [];
  const inFile = c => !wantFiles.length || wantFiles.includes(c.file);
  const out = [];
  const maddeh = n => ix.chunks.map((c, id) => [c, id]).filter(([c]) => inFile(c) && (r => r && r.kind === 'ماده' && r.n === n)(refOf(c))).map(([, id]) => id);
  if (ref.kind === 'ماده' && !ref.parent) return maddeh(ref.n).map(id => ({ id, how: '' }));
  if (ref.parent) {
    for (const mid of maddeh(ref.parent)) {
      const file = ix.chunks[mid].file; let found = null;
      for (let j = mid + 1; j < ix.chunks.length && j < mid + 40; j++) {         // بندهای بعد از ماده تا ماده‌ی بعدی
        const c = ix.chunks[j]; if (c.file !== file) break;
        const r = refOf(c); if (r && r.kind === 'ماده') break;
        if ((r && r.kind === ref.kind && r.n === ref.n) || (ref.kind === 'بند' && new RegExp(`^-?\\s*${ref.n}\\s*[-–)]`).test(toLatinDigits(c.text)))) { found = j; break; }
      }
      out.push(found != null ? { id: found, how: `زیرِ ماده ${ref.parent}` } : { id: mid, how: `${ref.kind} ${ref.n} داخل متن همین ماده` });
    }
    return out;
  }
  return ix.chunks.map((c, id) => [c, id]).filter(([c]) => inFile(c) && (r => r && r.kind === ref.kind && r.n === ref.n)(refOf(c))).slice(0, 30).map(([, id]) => ({ id, how: '' }));
}

/** ماده‌ی مادرِ یک تبصره یا بند (نزدیک‌ترین «ماده …» قبل از آن در همان فایل) */
export function parentOf(ix, id) {
  const c = ix.chunks[id], r = refOf(c);
  if (r && r.kind === 'ماده') return null;
  for (let j = id - 1; j >= 0 && j >= id - 60; j--) {
    const p = ix.chunks[j]; if (p.file !== c.file) return null;
    const pr = refOf(p); if (pr && pr.kind === 'ماده') return j;
  }
  return null;
}

/** query → [{chunk, score, matched, coverage}]. سؤال بلند به بخش‌ها شکسته و نتیجه‌ها با RRF ادغام می‌شوند؛ از هر بخش دو نتیجه‌ی اول حتماً می‌ماند */
export function search(ix, query, { synonyms = new Map(), top = 6 } = {}) {
  const pq = parseQuery(query);
  if (pq.phrases.length) {                                             // عبارت دقیق: فقط بندهایی که همه‌ی عبارت‌ها را پشت‌سرهم دارند
    const ph = pq.phrases.map(squash).filter(Boolean);
    const scored = new Map(searchOne(ix, pq.text, synonyms, ix.N).map(r => [r.id, r]));
    const res = [];
    for (let id = 0; id < ix.N; id++) if (ph.every(p => flat(ix, id).includes(p)))
      res.push(scored.get(id) || { chunk: ix.chunks[id], id, score: 0.01, matched: [...new Set(pq.phrases.flatMap(p => tokens(p, { pairs: false })))], coverage: 1 });
    return res.sort((a, b) => b.score - a.score).slice(0, top);
  }
  query = pq.text;
  const full = searchOne(ix, query, synonyms, Math.max(40, top));
  const parts = splitQuestion(query);
  if (!parts.length) return full.slice(0, top);
  const ctx = prepQuery(ix, query, synonyms).weights;
  const lists = [full, ...parts.map(p => searchOne(ix, p, synonyms, 20, ctx))];
  const fused = new Map();
  lists.forEach((l, li) => l.forEach((r, rank) => {
    const e = fused.get(r.id) || { ...r, rrf: 0, coverage: 0, matched: new Set() };
    e.rrf += (li === 0 ? 1.3 : 1) / (8 + rank);
    if (li === 0) { e.score = r.score; e.coverage = r.coverage; }
    r.matched.forEach(t => e.matched.add(t));
    fused.set(r.id, e);
  }));
  const ranked = [...fused.values()].sort((a, b) => b.rrf - a.rrf);
  const must = new Set(lists.slice(1).flatMap(l => l.slice(0, 2).map(r => r.id)));
  const out = ranked.slice(0, top);
  for (const id of must) if (!out.some(r => r.id === id)) out.push(fused.get(id));
  return out.sort((a, b) => b.rrf - a.rrf).map(r => ({ ...r, score: r.rrf * 100, matched: [...r.matched] }));
}

const QUANT = /چقدر|چه\s*قدر|چند|میزان|مبلغ|نرخ|درصد|حداقل|حداکثر|سقف|کف|مدت|مهلت|چه\s*مدت|کارمزد|تعرفه/;

/** جمله‌های کوتاهی از بهترین بندها که بیشترین کلمه‌های سؤال را دارند (برای سؤال «چقدر/چند» جمله‌ی عددی جلوتر) */
export function shortAnswer(ix, query, results, synonyms = new Map(), max = 2) {
  const { weights } = prepQuery(ix, query, synonyms), wantNum = QUANT.test(clean(query));
  const cands = [];
  results.slice(0, 5).forEach((r, rank) => {
    const parts = r.chunk.kind === 'table' ? [r.chunk.text] : r.chunk.text.split(/(?<=[.؛!?؟])\s+|\n/).map(s => s.trim()).filter(s => s.length > 20);
    for (const s of parts) {
      const st = new Set(tokens(s));
      let sc = 0; for (const [t, w] of weights) if (st.has(t)) sc += idf(ix, t) * w;
      if (!sc) continue;
      if (wantNum && /[\d٠-٩۰-۹]|درصد|هزار|میلیون|روز|ماه|سال/.test(s)) sc *= 1.4;
      sc *= 1 - rank * 0.1;
      sc /= 1 + Math.max(0, s.length - 350) / 400;                                     // جمله‌ی خیلی بلند جواب کوتاه نیست
      cands.push({ text: s, score: sc, chunk: r.chunk });
    }
  });
  cands.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cands) { if (out.length >= max) break; if (!out.some(o => o.text === c.text)) out.push(c); }
  return out;
}

/** کلمه‌های سؤال در متن، برای برجسته کردن در صفحه (به شکل رشته‌های اصلی متن) */
export function highlightTerms(text, matched) {
  const set = new Set(matched);
  const words = clean(text).split(/(\s+)/);
  return words.map(w => (w.trim() && tokens(w, { pairs: false }).some(t => set.has(t)) ? { w, hit: true } : { w })).filter(x => x.w !== '');
}

/** تکه‌ی نمایشی نتیجه: پنجره‌ای حدود n کلمه با بیشترین کلمه‌های پیداشده → {segs:[{w,hit}], head, tail} */
export function snippet(text, matched, n = 42) {
  const all = highlightTerms(text, matched), words = all.filter(x => x.w.trim());
  if (words.length <= n + 8) return { segs: all, head: false, tail: false };
  let best = 0, bestAt = 0, cur = 0;
  const hit = words.map(x => (x.hit ? 1 : 0));
  for (let i = 0; i < words.length; i++) { cur += hit[i]; if (i >= n) cur -= hit[i - n]; if (cur > best) { best = cur; bestAt = Math.max(0, i - n + 1); } }
  const from = Math.max(0, bestAt - 4), to = Math.min(words.length, from + n);
  const segs = [];
  words.slice(from, to).forEach((x, i) => { if (i) segs.push({ w: ' ' }); segs.push(x); });
  return { segs, head: from > 0, tail: to < words.length };
}

/** بردار tf-idf هر بند (برای «بندهای مشابه»)؛ یک بار ساخته و نگه داشته می‌شود */
function vectors(ix) {
  if (ix.vec) return ix.vec;
  ix.vec = ix.docs.map(d => { const v = new Map(); let nn = 0;
    for (const [t, f] of d.tf) { const w = (1 + Math.log(f)) * idf(ix, t); if (w > 0) { v.set(t, w); nn += w * w; } }
    return { v, norm: Math.sqrt(nn) || 1 }; });
  return ix.vec;
}
/** بندهای شبیه به بند id با شباهت کسینوسی (۰ تا ۱)؛ بندهای تکراری (تقریباً همان متن در همان فایل) کنار گذاشته می‌شوند */
export function similar(ix, id, { top = 20, min = 0.2 } = {}) {
  const V = vectors(ix), a = V[id]; if (!a) return [];
  const terms = [...a.v].sort((x, y) => y[1] - x[1]).slice(0, 60);                // مهم‌ترین کلمه‌های همین بند
  const src = ix.chunks[id], out = [], totalW = terms.reduce((x, [, w]) => x + w, 0) || 1;
  V.forEach((b, j) => {
    if (j === id) return;
    let dot = 0, cover = 0; for (const [t, w] of terms) { const u = b.v.get(t); if (u) { dot += w * u; cover += w; } }
    if (!dot) return;
    // شباهت = ترکیب «چه مقدار از کلمه‌های مهم این بند در آن بند هست» و شباهت کسینوسی (که بند بلندتر را بی‌دلیل جریمه می‌کند)
    const sim = 0.6 * (cover / totalW) + 0.4 * (dot / (a.norm * b.norm));
    if (sim < min) return;
    const c = ix.chunks[j];
    if (c.file === src.file && sim > 0.97) return;                                  // تکرار همان متن
    out.push({ chunk: c, id: j, sim, matched: terms.filter(([t]) => b.v.has(t)).map(([t]) => t) });
  });
  return out.sort((x, y) => y.sim - x.sim).slice(0, top);
}

// ---------------------------------------------------------------- پیشنهاد هم‌معنی از خود متن
/** در بندهای شبیه به هم (مثلاً یک حکم در دستورالعمل بانک و در بخشنامه‌ی بانک مرکزی) جاهایی را پیدا می‌کند که کلمه‌ی قبل و بعد یکی است
    ولی کلمه‌ی وسط (یا دو کلمه‌ی وسط) فرق دارد: «… موظف است ⟨شعبه/مؤسسه اعتباری⟩ مراتب …». هر جابه‌جایی که در چند جفت بند تکرار شود
    پیشنهاد هم‌معنی است. خروجی: [{a, b, n, ex:[id1,id2]}] (n = تعداد جفت‌بندها) */
export async function suggestSynonyms(ix, synonyms = new Map(), { minSim = 0.4, onProgress } = {}) {
  const V = vectors(ix), TOP = 25, post = new Map();
  const tops = V.map(x => [...x.v].sort((p, q) => q[1] - p[1]).slice(0, TOP));
  tops.forEach((ts, i) => ts.forEach(([t]) => { let a = post.get(t); if (!a) post.set(t, a = []); a.push(i); }));
  const seqs = new Map(), pairs = new Map();
  const S = i => seqs.get(i) || (seqs.set(i, tokens(ix.chunks[i].text, { pairs: false })), seqs.get(i));
  const spans = seq => { const m = new Map();                              // «قبلی|بعدی» ← مجموعه‌ی کلمه(های) وسط
    for (let len = 1; len <= 2; len++) for (let k = 1; k + len < seq.length; k++) {
      const mid = seq.slice(k, k + len); if (mid.some(t => /\d/.test(t) || t.length < 3)) continue;
      const key = seq[k - 1] + '|' + seq[k + len]; let set = m.get(key); if (!set) m.set(key, set = new Set()); set.add(mid.join(' '));
    } return m; };
  const known = (a, b) => (synonyms.get(squash(a)) || []).includes(squash(b));
  for (let i = 0; i < ix.N; i++) {
    if (i % 100 === 0) { onProgress && onProgress(i / ix.N); await new Promise(r => setTimeout(r, 0)); }
    const c = ix.chunks[i]; if (c.kind === 'table' || c.form) continue;
    const shared = new Map();
    for (const [t] of tops[i]) for (const j of post.get(t) || []) if (j > i) shared.set(j, (shared.get(j) || 0) + 1);
    let si = null;
    for (const [j, n] of shared) {
      if (n < 5) continue;
      const d = ix.chunks[j]; if (d.kind === 'table' || d.form) continue;
      let dot = 0; for (const [t, w] of V[i].v) { const u = V[j].v.get(t); if (u) dot += w * u; }
      const sim = dot / (V[i].norm * V[j].norm);
      if (sim < minSim || sim > 0.995) continue;
      si = si || spans(S(i)); const sj = spans(S(j)), seen = new Set();
      for (const [key, ma] of si) {
        const mb = sj.get(key); if (!mb) continue;
        for (const x of ma) for (const y of mb) {
          if (x === y || x.includes(y) || y.includes(x) || ma.has(y) || mb.has(x)) continue;   // واقعاً جای هم آمده‌اند، نه کنار هم
          const k = x < y ? x + '|' + y : y + '|' + x; if (seen.has(k) || known(x, y)) continue; seen.add(k);
          const e = pairs.get(k) || { n: 0, ex: [i, j] }; e.n++; pairs.set(k, e);
        }
      }
    }
  }
  onProgress && onProgress(1);
  const FILL = new Set(['زیر', 'میشود', 'نمیشود', 'شود', 'شده', 'نشده', 'گردد', 'نماید', 'باشد', 'صورت', 'صورتی', 'درصورتیکه', 'اینصورت', 'وقت', 'نوع']);
  const norm = w => squash(w).replace(/[أإآ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ی').replace(/ء/g, '').replace(/ی$/, '');
  const same = (a, b) => norm(a) === norm(b);                                                   // فقط فاصله/املا فرق دارد؛ جستجو خودش یکی‌شان می‌کند
  let list = [...pairs].filter(([, e]) => e.n >= 2).map(([k, e]) => { const [a, b] = k.split('|'); return { a, b, n: e.n, ex: e.ex }; })
    .filter(x => !same(x.a, x.b) && ![...x.a.split(' '), ...x.b.split(' ')].some(w => FILL.has(w)));
  // «مفاد بخشنامه ↔ موضوع بخشنامه» تکرار «مفاد ↔ موضوع» است
  const core = x => { const A = x.a.split(' '), B = x.b.split(' '); return [A.filter(w => !B.includes(w)).join(' '), B.filter(w => !A.includes(w)).join(' ')]; };
  const singles = new Set(list.filter(x => !x.a.includes(' ') && !x.b.includes(' ')).map(x => [x.a, x.b].sort().join('|')));
  list = list.filter(x => { if (!x.a.includes(' ') && !x.b.includes(' ')) return true; const [p, q] = core(x); return p && q && !singles.has([p, q].sort().join('|')) && !same(p, q); });
  return list.sort((x, y) => y.n - x.n || x.a.length - y.a.length).slice(0, 40);
}

export { toLatinDigits };
