// قابلیت‌های هوشمند جستجوی بخشنامه‌ها: گراف ارجاع، ناسخ/منسوخ، تزریق تعریف، Doc2Query، کشف تعارض، کارت حکم،
// برش هوشمند جمله‌های استثنا، فهرست درختی (PageIndex-style)، کوانتیزه‌سازی باینری و بازرتبه‌بندی محلی.
import { tokens, clean, toLatinDigits } from './text.js';
import { findRefs, similar, parentOf } from './search.js';

export const DEFAULT_FEATURES = {
  refGraph: true,      // گراف ارجاع‌ها (GraphRAG سبک)
  amendments: true,    // نقشهٔ ناسخ و منسوخ (با تأیید کاربر)
  definitions: true,   // تزریق تعریف اصطلاحات
  doc2query: true,     // سؤال‌سازی معکوس (Doc2Query)
  conflicts: true,     // کشف تعارض عددی بین بندها
  ruleCards: true,     // کارت حکم (موضوع/شرط/سقف/استثنا/مرجع)
  smartExcerpt: true,  // حفظ جمله‌های استثنا («مگر…») هنگام ارسال به مدل
  treeIndex: true,     // فهرست درختی سند (سبک PageIndex)
  contextChunk: true,  // غنی‌سازی زمینهٔ بند (Contextual / Late-style)
  binaryQuant: true,   // کوتاه‌سازی Matryoshka + کوانتیزه‌سازی باینری
  reranker: true,      // بازرتبه‌بندی محلی کاندیداها
};

export const EXCEPTION_RE = /(?:مگر(?:\s+اینکه|\s+آنکه|\s+در|\s+با)?|به‌?جز|به\s+استثنای|استثنا|جز\s+در\s+موارد|در\s+غیر\s+این\s+صورت|صرفاً|فقط\s+در\s+صورت|مشروط\s+بر|مجاز\s+نمی‌?باشد|مجاز\s+نیست|غیر\s*مجاز|ممنوع|امکان‌?پذیر\s+نمی‌?باشد|امکان‌?پذیر\s+نیست|مقدور\s+نمی‌?باشد|مقدور\s+نیست|پرداخت\s+نمی‌?شود|قابل\s+(?:قبول|پذیرش|پرداخت)\s+(?:نمی‌?باشد|نیست)|لازم\s+به\s+ذکر\s+است|ت[أا]کید\s+می‌?شود|نباید|منع\s+(?:شده|گردیده))/;
const CONDITION_RE = /(?:در\s+صورت(?:ی\s+که)?|مشروط\s+بر|اگر|چنانچه|به\s+شرط|مادامی\s+که|در\s+مواردی\s+که|منوط\s+به)/;
const CAP_NUM_RE = /\d+(?:[.٫٬,،/\-]\d+)*(?:\s*(?:درصد|در\s+صد|[%٪]|ریال|تومان|روز|ماه|سال|ساعت|هفته|میلیارد|میلیون|هزار))?/;
const AUTHORITY_RE = /(?:مصوب|هی[ئا]ت\s+مدیره|هی[ئا]ت\s+عامل|بانک\s+مرکزی|شورای\s+پول\s+و\s+اعتبار|کمیته(?:\s+[\u0600-\u06FF]+){1,3}|مدیریت\s+کل(?:\s+[\u0600-\u06FF]+){1,2}|کمیسیون\s+[\u0600-\u06FF]+|بخشنامه\s+شماره\s*[\d٠-٩۰-۹/\-]+)/;
const AMEND_RE = /(جایگزین\s+می‌?شود|جایگزین\s+می‌?گردد|اصلاح\s+شد|اصلاح\s+می‌?شود|اصلاح\s+می‌?گردد|ملغی\s+است|ملغی\s+می‌?شود|ملغی\s+می‌?گردد|لغو\s+می‌?شود|لغو\s+می‌?گردد|منسوخ\s+است|حذف\s+می‌?شود|حذف\s+می‌?گردد|به\s+شرح\s+زیر\s+تغییر\s+می‌?یابد|تغییر\s+یافت|مکان‌?جایگزین)/;
const REF_MENTION_RE = /(?:(?:موضوع|مفاد|مقررات|حکم|مندرج\s+در|مذکور\s+در|مطابق|طبق|برابر|ذیل|بندهای|در)\s+)?((?:تبصره\s*[\d٠-٩۰-۹]+\s+)?(?:بند\s*[\d٠-٩۰-۹]+\s+)?ماده\s*[\d٠-٩۰-۹]+|(?:تبصره|بند)\s*[\d٠-٩۰-۹]+)/g;

export function normFaText(s) {
  return toLatinDigits(clean(s)).replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractQuantitiesNorm(text) {
  const t = normFaText(text);
  const re = /\d+(?:[.٫٬,،/\-]\d+)*(?:\s*(?:درصد|در\s+صد|[%٪]|ریال|تومان|روز|ماه|سال|ساعت|هفته|میلیارد|میلیون|هزار))?/g;
  return [...t.matchAll(re)].map(m => m[0].replace(/[٬,،\s]/g, '').replace('٫', '.').replace(/[٪%]/g, 'درصد'));
}

export function splitSentencesFa(text) {
  return String(text || '').split(/(?<=[.!?؟؛\n])\s+/).map(s => s.trim()).filter(Boolean);
}

/** برش هوشمند بند: جمله‌های مرتبط با سؤال + جمله‌های استثنا («مگر…»، «به‌جز…») را حفظ می‌کند */
export function selectSmartExcerpt(text, queryTerms = [], maxLen = 560) {
  const raw = String(text || '').trim();
  if (raw.length <= maxLen) return raw;
  const sents = splitSentencesFa(raw);
  if (sents.length <= 1) return raw.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
  const qSet = new Set(queryTerms);
  const scored = sents.map((s, idx) => {
    const tks = tokens(s, { pairs: false });
    let score = 0;
    if (idx === 0) score += 2.2;
    for (const tk of tks) if (qSet.has(tk)) score += 3;
    if (EXCEPTION_RE.test(s)) score += 5.5;
    if (CONDITION_RE.test(s)) score += 1.8;
    if (CAP_NUM_RE.test(normFaText(s))) score += 1.4;
    if (/^تبصره\s/.test(normFaText(s))) score += 2.5;
    return { idx, s, score, isExc: EXCEPTION_RE.test(s) };
  });

  const picked = new Set();
  let used = 0;
  const tryAdd = item => {
    if (picked.has(item.idx)) return false;
    const cost = item.s.length + (picked.size ? 1 : 0);
    if (used + cost > maxLen) return false;
    picked.add(item.idx);
    used += cost;
    return true;
  };

  // اول جملهٔ ابتدایی، بعد استثناها، سپس مرتبط‌ترین جمله‌ها
  tryAdd(scored[0]);
  scored.filter(x => x.isExc).sort((a, b) => b.score - a.score).forEach(tryAdd);
  scored.slice().sort((a, b) => b.score - a.score).forEach(tryAdd);

  if (!picked.size) return raw.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
  const ordered = [...picked].sort((a, b) => a - b);
  let out = '';
  for (let i = 0; i < ordered.length; i++) {
    if (i > 0 && ordered[i] > ordered[i - 1] + 1) out += ' … ';
    else if (i > 0) out += ' ';
    out += sents[ordered[i]];
  }
  return out.length > maxLen ? out.slice(0, maxLen).replace(/\s+\S*$/, '').trim() : out;
}

function parseRefSpec(raw) {
  const t = normFaText(raw);
  const madeh = t.match(/ماده\s*(\d+)/);
  const tab = t.match(/تبصره\s*(\d+)/);
  const band = t.match(/بند\s*(\d+)/);
  if (tab && madeh) return { kind: 'تبصره', n: +tab[1], parent: +madeh[1], text: t };
  if (band && madeh) return { kind: 'بند', n: +band[1], parent: +madeh[1], text: t };
  if (madeh) return { kind: 'ماده', n: +madeh[1], parent: null, text: t };
  if (tab) return { kind: 'تبصره', n: +tab[1], parent: null, text: t };
  if (band) return { kind: 'بند', n: +band[1], parent: null, text: t };
  return null;
}

/** ۱) گراف ارجاع‌ها: GraphRAG سبک و بدون مدل */
export function buildRefGraph(index) {
  const outgoing = new Map();
  const incoming = new Map();
  if (!index) return { outgoing, incoming };

  for (let id = 0; id < index.chunks.length; id++) {
    const c = index.chunks[id];
    const norm = normFaText(c.text);
    const seenTargets = new Set();
    const edges = [];
    for (const m of norm.matchAll(REF_MENTION_RE)) {
      const label = m[1].trim();
      const spec = parseRefSpec(label);
      if (!spec) continue;
      // ارجاع‌های درون‌سندی را در اولویت قرار می‌دهیم
      const hits = findRefs(index, spec, []).filter(h => h.id !== id);
      const sameFile = hits.filter(h => index.chunks[h.id].file === c.file);
      const chosen = (sameFile.length ? sameFile : hits).slice(0, 2);
      if (!chosen.length) continue;
      const targets = [];
      for (const h of chosen) {
        if (seenTargets.has(h.id)) continue;
        seenTargets.add(h.id);
        targets.push(h.id);
        if (!incoming.has(h.id)) incoming.set(h.id, []);
        if (!incoming.get(h.id).includes(id)) incoming.get(h.id).push(id);
      }
      if (targets.length) edges.push({ label, targets });
    }
    if (edges.length) outgoing.set(id, edges);
  }
  return { outgoing, incoming };
}

/** ۲) نقشهٔ ناسخ و منسوخ: پیدا کردن کاندیداهای اصلاح/جایگزینی/لغو برای تأیید کاربر */
export function detectAmendments(index) {
  if (!index) return [];
  const items = [];
  const seen = new Set();
  for (let id = 0; id < index.chunks.length; id++) {
    const c = index.chunks[id];
    const sents = splitSentencesFa(c.text);
    for (const s of sents) {
      const m = s.match(AMEND_RE);
      if (!m) continue;
      const norm = normFaText(s);
      const kind = /ملغی|لغو|منسوخ/.test(m[1]) ? 'لغو / منسوخ'
        : /جایگزین/.test(m[1]) ? 'جایگزینی'
        : /حذف/.test(m[1]) ? 'حذف'
        : 'اصلاح';
      const refs = [...norm.matchAll(REF_MENTION_RE)].map(x => parseRefSpec(x[1])).filter(Boolean);
      const targets = [];
      for (const spec of refs) {
        for (const h of findRefs(index, spec, []).slice(0, 3)) {
          if (h.id !== id && !targets.includes(h.id)) targets.push(h.id);
        }
      }
      if (!targets.length) {
        // اگر ارجاع مستقیم عددی نداشت، یک کاندیدای عمومی ثبت می‌شود
        const key = `${id}:general:${kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ key, fromId: id, targetId: null, kind, excerpt: s.slice(0, 220), label: m[1] });
      } else {
        for (const targetId of targets) {
          const key = `${id}->${targetId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({ key, fromId: id, targetId, kind, excerpt: s.slice(0, 220), label: m[1] });
        }
      }
    }
  }
  return items;
}

/** ۳) استخراج و تزریق تعریف اصطلاحات */
export function buildDefinitions(index) {
  if (!index) return [];
  const defs = [];
  const seen = new Set();
  for (let id = 0; id < index.chunks.length; id++) {
    const c = index.chunks[id];
    const t = clean(c.text);
    let term = '', body = '';
    const m1 = t.match(/^([^:؛.،\n]{2,35}):\s+(.{8,})$/s);
    const m2 = t.match(/منظور\s+از\s+([^:؛.،\n]{2,40})\s+(?:عبارت\s+است\s+از|یعنی)\s+(.{8,})/s);
    if (c.kind === 'def' && m1) { term = m1[1].trim(); body = m1[2].trim(); }
    else if (m2) { term = m2[1].trim(); body = m2[2].trim(); }
    else if (m1 && /تعریف|تعاریف|مفاهیم/.test(c.path || '')) { term = m1[1].trim(); body = m1[2].trim(); }
    if (!term || term.length < 2 || /^(ماده|تبصره|بند|توجه|تذکر|نکته|مثال)/.test(term)) continue;
    const key = normFaText(term);
    if (seen.has(key)) continue;
    seen.add(key);
    defs.push({ id, term, key, text: body.slice(0, 260), file: c.file });
  }
  return defs.sort((a, b) => b.key.length - a.key.length);
}

export function findDefinitionsFor(text, defs, selfId = -1, max = 3) {
  if (!defs?.length || !text) return [];
  const norm = ' ' + normFaText(text) + ' ';
  const out = [];
  for (const d of defs) {
    if (d.id === selfId || d.key.length < 3) continue;
    if (norm.includes(' ' + d.key + ' ') || norm.includes(d.key)) {
      out.push(d);
      if (out.length >= max) break;
    }
  }
  return out;
}

/** ۴) فهرست درختی سند (سبک PageIndex) */
export function buildDocTree(index) {
  if (!index) return [];
  const byFile = new Map();
  for (let id = 0; id < index.chunks.length; id++) {
    const c = index.chunks[id];
    if (!byFile.has(c.file)) byFile.set(c.file, { file: c.file, count: 0, sections: new Map() });
    const fNode = byFile.get(c.file);
    fNode.count++;
    const secKey = c.path || 'متن اصلی';
    if (!fNode.sections.has(secKey)) fNode.sections.set(secKey, { path: secKey, firstId: id, items: [] });
    fNode.sections.get(secKey).items.push({ id, ref: c.ref || (c.kind === 'table' ? 'ردیف جدول' : c.kind === 'def' ? 'تعریف' : 'بند'), kind: c.kind });
  }
  return [...byFile.values()].map(f => ({
    file: f.file,
    count: f.count,
    sections: [...f.sections.values()],
  }));
}

/** ۵) کشف تعارض عددی بین بندهای خیلی مشابه */
export function detectConflicts(index, { minSim = 0.34, maxPairs = 40 } = {}) {
  if (!index) return [];
  const out = [];
  const seen = new Set();
  const limit = Math.min(index.chunks.length, 320);
  for (let id = 0; id < limit; id++) {
    const c = index.chunks[id];
    if (c.form) continue;
    const numsA = extractQuantitiesNorm(c.text);
    if (!numsA.length) continue;
    const sims = similar(index, id, { top: 6 });
    for (const r of sims) {
      if (r.sim < minSim || r.id === id) continue;
      const b = index.chunks[r.id];
      if (b.form) continue;
      const pairKey = id < r.id ? `${id}|${r.id}` : `${r.id}|${id}`;
      if (seen.has(pairKey)) continue;
      const numsB = extractQuantitiesNorm(b.text);
      if (!numsB.length) continue;
      const setA = new Set(numsA), setB = new Set(numsB);
      const onlyA = [...setA].filter(x => !setB.has(x));
      const onlyB = [...setB].filter(x => !setA.has(x));
      if (!onlyA.length && !onlyB.length) continue;
      // هر دو عدد فقط اگر حداقل یک واحد/عدد غیربدیهی فرق داشت
      seen.add(pairKey);
      out.push({
        a: id,
        b: r.id,
        sim: r.sim,
        crossFile: c.file !== b.file,
        onlyA: onlyA.slice(0, 5),
        onlyB: onlyB.slice(0, 5),
      });
    }
  }
  return out.sort((x, y) => (y.crossFile - x.crossFile) || (y.sim - x.sim)).slice(0, maxPairs);
}

/** ۶) کارت حکم: استخراج موضوع، شرط، سقف، استثنا، مرجع تصویب */
export function buildRuleCards(index) {
  if (!index) return [];
  const cards = [];
  for (let id = 0; id < index.chunks.length; id++) {
    const c = index.chunks[id];
    if (c.form) continue;
    const t = normFaText(c.text);
    const hasCap = /(?:حداکثر|حداقل|سقف|مهلت|تا\s+\d|نباید\s+بیش|کمتر\s+از|درصد|روز|ماه|سال|ریال|تومان|میلیارد|میلیون)/.test(t);
    const hasCond = CONDITION_RE.test(c.text);
    const hasExc = EXCEPTION_RE.test(c.text);
    if (!hasCap && !hasExc && c.kind !== 'clause' && c.kind !== 'table') continue;
    const sents = splitSentencesFa(c.text);
    const topic = [c.ref, c.path ? c.path.split(' ← ').pop() : '', sents[0]?.slice(0, 55)].filter(Boolean).join(' — ');
    const condition = sents.find(s => CONDITION_RE.test(s)) || '';
    const capMatches = extractQuantitiesNorm(c.text).filter(q => /[0-9]/.test(q)).slice(0, 4);
    const exception = sents.filter(s => EXCEPTION_RE.test(s)).join(' ').slice(0, 180);
    const authMatch = c.text.match(AUTHORITY_RE);
    cards.push({
      id,
      file: c.file,
      ref: c.ref || (c.kind === 'table' ? 'جدول' : 'بند'),
      topic: topic.slice(0, 90),
      condition: condition.slice(0, 160),
      cap: capMatches.join('، ') || '—',
      exception: exception || '—',
      authority: authMatch ? authMatch[0] : '—',
    });
  }
  return cards;
}

/** ۷) سؤال‌سازی معکوس (Doc2Query) با فیلتر رفت‌وبرگشتی روی جستجو */
export function buildDoc2Query(index, searchFn, { maxChunks = 150, perChunk = 3, customMap = null } = {}) {
  if (!index || typeof searchFn !== 'function') return [];
  const entries = [];
  const limit = Math.min(index.chunks.length, maxChunks);

  for (let id = 0; id < limit; id++) {
    const c = index.chunks[id];
    if (c.form || c.text.length < 30) continue;
    const candidates = [];
    if (customMap && customMap[id]) candidates.push(...customMap[id]);
    const topic = (c.ref || c.path || c.text.split(/[.:؛\n]/)[0]).slice(0, 45).trim();
    const nums = extractQuantitiesNorm(c.text);
    if (/مهلت|مدت/.test(c.text)) candidates.push(`مهلت ${topic} چند روز است؟`);
    if (/سقف|حداکثر|مبلغ|ریال|تومان|میلیارد|میلیون/.test(c.text) || nums.some(n => /درصد|ریال|تومان/.test(n))) candidates.push(`سقف ${topic} چقدر است؟`);
    if (CONDITION_RE.test(c.text)) candidates.push(`شرط ${topic} چیست؟`);
    if (EXCEPTION_RE.test(c.text)) candidates.push(`استثنای ${topic} چیست؟`);
    if (!candidates.length) candidates.push(`حکم ${topic} چیست؟`);

    const unique = [...new Set(candidates)].slice(0, perChunk + 1);
    let kept = 0;
    for (const q of unique) {
      if (kept >= perChunk) break;
      const top = searchFn(q).slice(0, 5);
      if (top.some(r => r.id === id)) {
        entries.push({ id, question: q, verified: true, file: c.file, ref: c.ref || '' });
        kept++;
      }
    }
  }
  return entries;
}

/** ۸) کوتاه‌سازی Matryoshka + کوانتیزه‌سازی باینری (۱ بیت به ازای هر بعد) */
export function quantizeBinary(vec, dims = 256) {
  const n = Math.min(vec.length, dims);
  const words = new Uint32Array(Math.ceil(n / 32));
  for (let i = 0; i < n; i++) {
    if (vec[i] > 0) words[i >>> 5] |= (1 << (i & 31));
  }
  return words;
}

function popcount32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingDistance(a, b) {
  const len = Math.min(a.length, b.length);
  let dist = 0;
  for (let i = 0; i < len; i++) dist += popcount32(a[i] ^ b[i]);
  return dist;
}

export function binaryShortlist(queryVec, binVectors, fullVectors, shortlistSize = 48, topK = 16) {
  const qBin = quantizeBinary(queryVec, queryVec.length);
  const approx = [];
  for (let i = 0; i < binVectors.length; i++) {
    const [id, bVec] = binVectors[i];
    approx.push({ id, idx: i, dist: hammingDistance(qBin, bVec) });
  }
  approx.sort((a, b) => a.dist - b.dist);
  const candidates = approx.slice(0, shortlistSize);
  const rescored = [];
  for (const c of candidates) {
    const [, fVec] = fullVectors[c.idx];
    if (!fVec || fVec.length !== queryVec.length) continue;
    let score = 0;
    for (let j = 0; j < queryVec.length; j++) score += queryVec[j] * fVec[j];
    if (score > 0) rescored.push({ id: c.id, score });
  }
  return rescored.sort((a, b) => b.score - a.score).slice(0, topK).map(r => r.id);
}

/** ۹) بازرتبه‌بندی محلی سبک (ترکیب تطابق دقیق، نزدیکی کلمات، مسیر عنوان و استثنا) */
export function rerankIds(index, query, ids, { doc2queryList = null } = {}) {
  if (!index || !ids?.length) return ids || [];
  const qNorm = normFaText(query);
  const qTerms = tokens(query, { pairs: false });
  const qSet = new Set(qTerms);
  const asksException = /مگر|استثنا|به\s*جز|جز/.test(qNorm);
  const asksCap = /سقف|حداکثر|حداقل|چقدر|چند|مهلت|مدت|نرخ|درصد/.test(qNorm);

  const d2qBonus = new Set();
  if (doc2queryList?.length) {
    for (const item of doc2queryList) {
      const simTerms = tokens(item.question, { pairs: false }).filter(t => qSet.has(t)).length;
      if (simTerms >= Math.max(2, Math.floor(qTerms.length * 0.6))) d2qBonus.add(item.id);
    }
  }

  return [...ids].map((id, rank) => {
    const c = index.chunks[id];
    if (!c) return { id, score: -1 };
    let score = 1 / (1 + rank * 0.18);
    const tks = new Set(tokens(c.text, { pairs: false }));
    let hit = 0;
    for (const t of qTerms) if (tks.has(t)) hit++;
    if (qTerms.length) score += (hit / qTerms.length) * 0.9;
    const pTks = new Set(tokens(c.path || '', { pairs: false }));
    for (const t of qTerms) if (pTks.has(t)) score += 0.18;
    if (asksException && EXCEPTION_RE.test(c.text)) score += 0.35;
    if (asksCap && CAP_NUM_RE.test(normFaText(c.text))) score += 0.25;
    if (d2qBonus.has(id)) score += 0.4;
    if (c.form) score *= 0.65;
    return { id, score };
  }).sort((a, b) => b.score - a.score).map(x => x.id);
}
