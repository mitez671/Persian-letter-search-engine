// Hybrid retrieval and verification of evidence returned by the local model.
import { parentOf } from './search.js';
import { clean, toLatinDigits, tokens } from './text.js';
import { selectSmartExcerpt, findDefinitionsFor, binaryShortlist, quantizeBinary, EXCEPTION_RE, splitSentencesFa } from './enhancements.js';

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
  keyword.slice(0, 20).forEach((id, rank) => scores.set(id, (scores.get(id) || 0) + 1.5 / (15 + rank)));
  semantic.slice(0, 20).forEach((id, rank) => scores.set(id, (scores.get(id) || 0) + 0.7 / (15 + rank)));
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
  const sources = [], neighbors = [], refLinked = [], defLinked = [], top = ranked.slice(0, 3);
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

  let budget = opts?.budget || 1500;
  const maxSources = opts?.maxSources || 5;
  const order = [...ranked.slice(0, 3), ...neighbors.slice(0, 2), ...new Set(refLinked), ...new Set(defLinked), ...new Set(neighbors), ...ranked];
  for (const id of order) {
    const chunk = index.chunks[id];
    if (!chunk || chunk.form || seen.has(id) || sources.length >= maxSources || budget < 130) continue;
    seen.add(id);
    const amendTag = amendmentNotes?.get(id);
    const rawLabel = sourceLabel(chunk) + (amendTag ? ` [⚠ ${amendTag}]` : '');
    const label = rawLabel.slice(0, 170);
    const maxText = Math.min(480, budget - label.length);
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

const quoteText = value => toLatinDigits(clean(value))
  .replace(/\u200c/g, ' ')
  .replace(/[أإآ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ی').replace(/ء/g, '')
  .replace(/[،,؛:«»"'().…\-–—/|]+/g, ' ')
  .replace(/\s+/g, ' ').trim();
const quantities = text => [...quoteText(text).matchAll(/\d+(?:[.٫٬,،/\-]\d+)*(?:\s*(?:درصد|در\s+صد|[%٪]|ریال|تومان|روز|ماه|سال|ساعت|هفته|میلیارد|میلیون|هزار))?/g)].map(m =>
  m[0].replace(/[٬,،\s]/g, '').replace('٫', '.').replace(/[٪%]/g, 'درصد'));

function quoteMatches(sourceText, quote) {
  const srcNorm = quoteText(sourceText);
  const qNorm = quoteText(quote);
  if (qNorm.length < 8) return false;
  if (srcNorm.includes(qNorm)) return true;

  // Handle ellipsis-separated quotes (e.g. from selectSmartExcerpt or concise model quotes).
  if (quote.includes('...') || quote.includes('…')) {
    const parts = quote.split(/\.{3,}|…+/).map(quoteText).filter(p => p.length >= 6);
    if (parts.length) {
      let pos = 0;
      const allInOrder = parts.every(part => {
        const at = srcNorm.indexOf(part, pos);
        if (at < 0) return false;
        pos = at + part.length;
        return true;
      });
      if (allInOrder) return true;
    }
  }

  // Soft word-overlap fallback for minor wording/punctuation drift while still locking every quantity.
  const srcNums = new Set(quantities(sourceText));
  if (quantities(quote).some(v => !srcNums.has(v))) return false;
  const srcWords = new Set(srcNorm.split(' ').filter(w => w.length >= 2 || /\d/.test(w)));
  const qWords = qNorm.split(' ').filter(w => w.length >= 2 || /\d/.test(w));
  if (qWords.length < 2) return false;
  const hits = qWords.filter(w => srcWords.has(w)).length;
  return hits / qWords.length >= 0.85;
}

const GENERIC_Q_WORDS = new Set([
  'مدت', 'سقف', 'حداکثر', 'حداقل', 'شرط', 'حکم', 'میزان', 'نحوه', 'وضعیت',
  'چقدر', 'چند', 'ایا', 'آیا', 'چیست', 'کدام', 'کشور', 'سال', 'روز', 'ماه',
  'هفته', 'ساعت', 'ریال', 'تومان', 'درصد', 'است', 'نیست', 'شود', 'می', 'باشد',
  'دارد', 'اگر', 'طبق', 'ماده', 'تبصره', 'بند', 'این', 'آن', 'برای', 'که',
]);

export function diagnoseAnswer(data, sources, question = '') {
  const modelInsufficient = Boolean(data?.insufficient);
  if (!Array.isArray(data?.claims)) return { valid: [], rejected: [], exceptions: [], modelInsufficient };
  const byKey = new Map(sources.map(source => [source.key, source]));
  const qCore = question
    ? [...new Set(tokens(question, { pairs: false }).filter(t => t.length >= 2 && !GENERIC_Q_WORDS.has(t)))]
    : [];
  const valid = [], rejected = [], exceptions = [];
  const seenExc = new Set();
  for (const claim of data.claims.slice(0, 4)) {
    const source = byKey.get(claim?.source);
    if (!source || typeof claim.text !== 'string' || typeof claim.quote !== 'string') {
      rejected.push({ claim, reason: 'invalid_source' });
      continue;
    }
    const text = claim.text.trim(), quote = claim.quote.trim();
    if (!text || text.length > 650 || quote.length > 560 || quoteText(quote).length < 8) {
      rejected.push({ claim, reason: 'short_quote', source });
      continue;
    }
    if (!quoteMatches(source.text, quote)) {
      rejected.push({ claim, reason: 'quote_mismatch', source });
      continue;
    }
    const supported = new Set([...quantities(quote), ...quantities(source.label || '')]);
    // Allow bare reference numbers explicitly named as ماده/تبصره/بند in source.text.
    const refNums = [...quoteText(source.text).matchAll(/(?:ماده|تبصره|بند)\s+(\d+)/g)].map(m => m[1]);
    for (const rn of refNums) supported.add(rn);
    if (quantities(text).some(value => !supported.has(value))) {
      rejected.push({ claim, reason: 'number_mismatch', source });
      continue;
    }
    if (qCore.length >= 2) {
      const srcToks = new Set(tokens(`${source.text} ${source.label || ''}`, { pairs: false }));
      const hitCount = qCore.filter(t => srcToks.has(t)).length;
      const minHits = qCore.length >= 4 ? Math.ceil(qCore.length * 0.45) : 1;
      if (hitCount < minHits) {
        rejected.push({ claim, reason: 'topic_mismatch', source });
        continue;
      }
    }
    valid.push({ text, quote, source });
  }
  if (Array.isArray(data?.exceptions)) {
    for (const exc of data.exceptions.slice(0, 4)) {
      const source = byKey.get(exc?.source);
      if (!source || typeof exc?.quote !== 'string') continue;
      const quote = exc.quote.trim();
      const qn = quoteText(quote);
      if (qn.length < 8 || quote.length > 560 || !quoteMatches(source.text, quote) || !EXCEPTION_RE.test(quote)) continue;
      const dedupeKey = `${source.key}|${qn}`;
      if (seenExc.has(dedupeKey)) continue;
      // Skip if already quoted verbatim inside a verified claim for the same source.
      if (valid.some(c => c.source.key === source.key && quoteText(c.quote).includes(qn))) continue;
      seenExc.add(dedupeKey);
      exceptions.push({ quote, source });
    }
  }
  return { valid, rejected, exceptions, modelInsufficient };
}

/** Lite-CRAG deterministic guard: surface skipped exception/prohibition sentences in cited articles and sibling notes (تبصره). */
export function findMissedExceptions(claims, modelExceptions, index, maxItems = 4, sources = []) {
  if (!index || !claims?.length) return [];
  const citedSources = new Map();
  const citedSections = new Set();
  const citedParents = new Set();
  const covered = new Map();
  const addCovered = (key, str, fromException = false) => {
    if (!covered.has(key)) covered.set(key, []);
    const norm = quoteText(str);
    if (norm) covered.get(key).push({ norm, fromException });
  };
  for (const c of claims) {
    citedSources.set(c.source.key, c.source);
    const ch = index.chunks[c.source.id];
    if (ch) {
      citedSections.add(`${ch.file || ''}|${ch.path || ''}`);
      const p = parentOf(index, c.source.id);
      citedParents.add(p !== null ? p : c.source.id);
    }
    addCovered(c.source.key, c.quote, false);
    addCovered(c.source.key, c.text, false);
  }
  for (const e of modelExceptions || []) {
    if (citedSources.has(e.source.key) || (sources || []).some(s => s.key === e.source.key)) {
      addCovered(e.source.key, e.quote, true);
    }
  }

  const scanTargets = [];
  for (const [, source] of citedSources) scanTargets.push({ source, sibling: false });
  if (Array.isArray(sources) && sources.length) {
    for (const s of sources) {
      if (citedSources.has(s.key)) continue;
      const ch = index.chunks[s.id];
      if (!ch || !/^تبصره/.test(ch.ref || '')) continue;
      const sameSection = citedSections.has(`${ch.file || ''}|${ch.path || ''}`);
      const p = parentOf(index, s.id);
      const sameParent = p !== null && citedParents.has(p);
      if (sameSection || sameParent) scanTargets.push({ source: s, sibling: true });
    }
  }

  const missed = [];
  const seen = new Set();
  for (const { source, sibling } of scanTargets) {
    const key = source.key;
    const fullText = index.chunks[source.id]?.text || source.text || '';
    const sents = splitSentencesFa(fullText);
    const covList = covered.get(key) || [];
    for (const sent of sents) {
      if (!EXCEPTION_RE.test(sent)) continue;
      const sNorm = quoteText(sent);
      if (sNorm.length < 12) continue;
      const sWords = sNorm.split(' ').filter(w => w.length >= 2 || /\d/.test(w));
      const sSet = new Set(sWords);
      const alreadyMentioned = covList.some(({ norm: cv, fromException }) => {
        if (cv.includes(sNorm) || sNorm.includes(cv)) return true;
        if (sWords.length < 3) return false;
        const cvWords = cv.split(' ').filter(w => w.length >= 2 || /\d/.test(w));
        const cSet = new Set(cvWords);
        const hit = sWords.filter(w => cSet.has(w)).length;
        if (hit / sWords.length >= 0.7) return true;
        // Also suppress duplicate red alert when the model quoted a shortened version of this same exception sentence.
        if (fromException && cvWords.length >= 3) {
          const revHit = cvWords.filter(w => sSet.has(w)).length;
          if (revHit / cvWords.length >= 0.7) return true;
        }
        return false;
      });
      if (alreadyMentioned) continue;
      const dk = `${key}|${sNorm}`;
      if (seen.has(dk)) continue;
      seen.add(dk);
      missed.push({ source, sentence: sent, sibling });
      if (missed.length >= maxItems) return missed;
    }
  }
  return missed;
}

export function validatedAnswer(data, sources) {
  return diagnoseAnswer(data, sources).valid;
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
export const ragControl = (payload, signal) => ragRequest('/api/control', payload, signal);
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
