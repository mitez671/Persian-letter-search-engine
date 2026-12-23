// رابط کاربری موتور جستجو: بارگذاری فایل‌ها در همین صفحه، نگه‌داری در حافظه‌ی مرورگر (IndexedDB)، جستجو، بندهای مشابه و ابزارهای هوشمند
import { docxBlocks } from './docx.js';
import { chunkDoc } from './chunk.js';
import { buildIndex, search, similar, snippet, parseSynonyms, highlightTerms, parseQuery, findRefs, parentOf, suggestSynonyms, prepQuery } from './search.js';
import { tokens } from './text.js';
import { semanticIds, rankSources, collectSources, diagnoseAnswer, findMissedExceptions, ragStatus, ragControl, ragAnswer, ragQuery, ragFileKey, ragFileVectors } from './rag.js';
import {
  DEFAULT_FEATURES, buildRefGraph, detectAmendments, buildDefinitions, findDefinitionsFor,
  buildDocTree, detectConflicts, buildRuleCards, buildDoc2Query, rerankIds, normFaText,
} from './enhancements.js';

const CODE_VER = 3;                                  // با تغییر منطق تقسیم‌بندی/جدول بالا برود؛ فایل‌های ذخیره‌شده دوباره پردازش می‌شوند
const PAGE = 15, PER_FILE = 3;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const segHtml = segs => segs.map(s => (s.hit ? `<mark>${esc(s.w)}</mark>` : esc(s.w))).join('');
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* حالت خصوصی */ } } };

const FEATURE_META = [
  ['refGraph', 'گراف ارجاع‌ها (GraphRAG سبک)', 'استخراج عباراتی مثل «موضوع ماده ۱۲» و ارسال بند ارجاع‌شده همراه نتیجه.'],
  ['amendments', 'نقشهٔ ناسخ و منسوخ', 'شناسایی جمله‌های «جایگزین می‌شود/اصلاح شد/ملغی است» و برچسب‌گذاری بعد از تأیید تو.'],
  ['definitions', 'تزریق تعریف اصطلاحات', 'پیوست خودکار تعریف واژه‌های تخصصی که جای دیگری تعریف شده‌اند.'],
  ['doc2query', 'سؤال‌سازی معکوس (Doc2Query)', 'ساخت سؤال محاوره‌ای برای هر بند و نگه‌داری فقط سؤال‌هایی که به همان بند برمی‌گردند.'],
  ['conflicts', 'کشف تعارض عددی', 'فهرست کردن بندهای خیلی مشابه که عدد یا مهلت متفاوت دارند.'],
  ['ruleCards', 'کارت حکم (جدول موضوع/شرط/سقف)', 'استخراج ساختاریافتهٔ موضوع، شرط، سقف، استثنا و مرجع تصویب برای پاسخ سریع.'],
  ['smartExcerpt', 'حفظ جمله‌های استثنا در RAG', 'جلوگیری از حذف «مگر…» و استثناهای آخر بندهای بلند هنگام ارسال به مدل.'],
  ['treeIndex', 'فهرست درختی سند (PageIndex-style)', 'ساخت درخت فصل ← بخش ← ماده برای مرور و پرش مستقیم به بند.'],
  ['contextChunk', 'غنی‌سازی زمینهٔ بند (Contextual)', 'افزودن زمینهٔ بند قبلی هنگام ساخت بردار معنایی برای حفظ ارتباط تبصره‌ها.'],
  ['binaryQuant', 'کوانتیزه‌سازی باینری بردارها', 'کوتاه‌سازی ۱بیتی Matryoshka برای جستجوی اولیه سریع و امتیازدهی دقیق نهایی.'],
  ['reranker', 'بازرتبه‌بندی محلی (Reranker)', 'مرتب‌سازی نهایی نتایج بر اساس تطابق دقیق، نزدیکی، مسیر عنوان و استثناها.'],
];

// ---------------------------------------------------------------- ذخیره‌ی فایل‌ها در مرورگر
const db = {
  h: null, ok: true,
  open() { return this.h || (this.h = new Promise((res, rej) => { const r = indexedDB.open('bakhshnameh-search', 2);
    r.onupgradeneeded = e => {
      if ((e?.oldVersion ?? 0) < 1) r.result.createObjectStore('files', { keyPath: 'name' });
      if (!r.result.objectStoreNames.contains('vectors')) r.result.createObjectStore('vectors', { keyPath: 'name' });
    }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); },
  async tx(mode, fn, store = 'files') { const d = await this.open(); return new Promise((res, rej) => {
    const t = d.transaction(store, mode), out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && out.result); t.onabort = () => rej(t.error);
  }); },
  async all() { try { return await this.tx('readonly', s => s.getAll()) || []; } catch (e) { this.ok = false; return []; } },
  async put(v) { try { await this.tx('readwrite', s => s.put(v)); } catch (e) { this.ok = false; } },
  async del(name) { try {
    const d = await this.open();
    await new Promise((res, rej) => {
      const t = d.transaction(['files', 'vectors'], 'readwrite');
      t.objectStore('files').delete(name); t.objectStore('vectors').delete(name);
      t.oncomplete = res; t.onabort = () => rej(t.error);
    });
  } catch (e) { this.ok = false; } },
};

// ---------------------------------------------------------------- وضعیت
let files = [], ix = null, syn = new Map();
let feats = { ...DEFAULT_FEATURES, ...ls.get('features', {}) };
let amendApprovals = ls.get('amendApprovals', {}); // { key: 'approved' | 'rejected' }
let customD2Q = ls.get('customDoc2Query', null);
let smart = { ready: false, refGraph: null, amendments: [], definitions: [], tree: [], conflicts: [], ruleCards: [], doc2query: [] };
let toolTab = 'tree', autoStatus = '';

const st = { q: '', off: new Set(ls.get('off', [])), perFile: ls.get('perFile', false), shown: PAGE, last: null };
const phoneMode = ['127.0.0.1', 'localhost'].includes(window.location.hostname) && window.location.protocol === 'http:';
let answering, indexing, autoQuestion;
let aiStatus = null, aiTimer = null, aiMsg = '';
const stopAiPoll = () => { if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; } };
const aiLabelState = s => ({ off: 'خاموش', starting: 'در حال بارگذاری…', ready: 'آماده', error: 'خطا' }[s] || 'نامشخص');
const shortModel = name => String(name || '').replace(/\.gguf$/i, '').replace(/-Q\d.*$/i, '');
function aiSummary() {
  if (!aiStatus?.managed) return { cls: '', text: 'مدل آفلاین روی همین دستگاه' };
  const stChat = aiStatus.runtime?.chatState || 'off';
  if (stChat === 'ready') return { cls: 'ready', text: `آماده: ${shortModel(aiStatus.config?.chatModel)}` + (aiStatus.runtime?.embeddingState === 'ready' ? ' + معنایی' : '') };
  if (stChat === 'starting') return { cls: 'starting', text: `در حال بارگذاری ${shortModel(aiStatus.config?.chatModel)}…` };
  if (stChat === 'error') return { cls: 'error', text: 'خطا در مدل — تنظیم را ببین' };
  return { cls: '', text: 'هوش مصنوعی خاموش است' };
}
function aiPillHtml(id = 'aiPill') {
  if (!phoneMode || !aiStatus?.managed) return '';
  const { cls, text } = aiSummary();
  return `<div><button class="ai-pill" id="${id}" type="button"><span class="ai-dot ${cls}"></span><span>${esc(text)}</span><span class="mut small">· تنظیم مدل</span></button></div>`;
}
async function fetchAiStatus(onUpdate) {
  if (!phoneMode) return null;
  try {
    aiStatus = await ragStatus();
    if (onUpdate) onUpdate();
    return aiStatus;
  } catch { return null; }
}
function scheduleAiPoll(onTick) {
  stopAiPoll();
  if (!phoneMode || !aiStatus?.managed) return;
  const rt = aiStatus.runtime || {};
  const busy = rt.chatState === 'starting' || rt.embeddingState === 'starting' || rt.download?.active;
  if (!busy) return;
  aiTimer = setTimeout(async () => {
    if (route().k !== 'set') return stopAiPoll();
    await fetchAiStatus();
    onTick();
  }, 2000);
}
const synText = () => ls.get('synonyms', DEFAULT_SYNONYMS);

function saveFeats() { ls.set('features', feats); }

function getApprovedAmendmentNotes() {
  const map = new Map();
  if (!feats.amendments || !ix) return map;
  for (const a of smart.amendments) {
    if (a.targetId != null && amendApprovals[a.key] === 'approved') {
      const src = ix.chunks[a.fromId];
      map.set(a.targetId, `${a.kind} توسط ${src?.file || ''}${src?.ref ? ' ' + src.ref : ''}`);
    }
  }
  return map;
}

function mergeDefaultSynonyms() {
  const user = ls.get('synonyms', null); if (user == null) return;
  const lines = t => t.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const defs = lines(DEFAULT_SYNONYMS), retired = new Set(lines(OLD_SYNONYMS).filter(l => !defs.includes(l)));
  const seen = new Set(ls.get('synSeen', lines(user)));
  let out = user.split('\n').filter(l => !retired.has(l.trim()));
  const have = new Set(lines(out.join('\n')));
  const add = defs.filter(l => !have.has(l) && !seen.has(l));
  if (add.length) out = out.concat(['', '# — اضافه‌شده از پایگاه هم‌معنی‌های بانکی —', ...add]);
  if (add.length || out.length !== user.split('\n').length) ls.set('synonyms', out.join('\n'));
  ls.set('synSeen', [...new Set([...seen, ...defs])]);
}

function rebuild() {
  const chunks = [];
  files.forEach(f => f.chunks.forEach(c => chunks.push({ ...c, file: f.title })));
  ix = chunks.length ? buildIndex(chunks) : null;
  syn = parseSynonyms(synText());
  smart = { ready: false, refGraph: null, amendments: [], definitions: [], tree: [], conflicts: [], ruleCards: [], doc2query: [] };
  st.last = null;
}

/** اجرای خودکار همهٔ تحلیل‌های فعال‌شده روی فایل‌های موجود */
async function runAllSmartPipelines(statusEl = null) {
  if (!ix) { autoStatus = 'ابتدا حداقل یک فایل docx اضافه کن.'; if (statusEl) statusEl.textContent = autoStatus; return; }
  const setMsg = m => { autoStatus = m; if (statusEl) statusEl.textContent = m; };
  const steps = [];
  if (feats.refGraph) steps.push(['گراف ارجاع‌ها', () => { smart.refGraph = buildRefGraph(ix); }]);
  if (feats.amendments) steps.push(['نقشهٔ ناسخ و منسوخ', () => { smart.amendments = detectAmendments(ix); }]);
  if (feats.definitions) steps.push(['تعریف اصطلاحات', () => { smart.definitions = buildDefinitions(ix); }]);
  if (feats.treeIndex) steps.push(['فهرست درختی سند', () => { smart.tree = buildDocTree(ix); }]);
  if (feats.conflicts) steps.push(['کشف تعارض عددی', () => { smart.conflicts = detectConflicts(ix); }]);
  if (feats.ruleCards) steps.push(['کارت‌های حکم', () => { smart.ruleCards = buildRuleCards(ix); }]);
  if (feats.doc2query) steps.push(['سؤال‌سازی معکوس (Doc2Query)', () => {
    smart.doc2query = buildDoc2Query(ix, q => search(ix, q, { synonyms: syn, top: 8 }), { customMap: customD2Q });
  }]);

  for (let i = 0; i < steps.length; i++) {
    setMsg(`در حال اجرای ${steps[i][0]} (${(i + 1).toLocaleString('fa')} از ${steps.length.toLocaleString('fa')})…`);
    await new Promise(r => setTimeout(r, 15));
    try { steps[i][1](); } catch (e) { console.warn(steps[i][0], e); }
  }
  smart.ready = true;

  const summary = [
    feats.refGraph ? `${smart.refGraph?.outgoing?.size || 0} بند دارای ارجاع` : '',
    feats.amendments ? `${smart.amendments.length} کاندیدای اصلاح/لغو` : '',
    feats.definitions ? `${smart.definitions.length} تعریف` : '',
    feats.conflicts ? `${smart.conflicts.length} تعارض احتمالی` : '',
    feats.ruleCards ? `${smart.ruleCards.length} کارت حکم` : '',
    feats.doc2query ? `${smart.doc2query.length} سؤال تأییدشده` : '',
  ].filter(Boolean).join(' · ');

  if (phoneMode && files.length) {
    setMsg(`آماده: ${summary} — بررسی ایندکس معنایی محلی…`);
    try {
      const s = await ragStatus();
      if (s.embedding && !indexing) await buildSemanticIndex(true);
    } catch { /* حالت جستجوی واژه‌ای بدون مدل */ }
  }
  setMsg(`✅ پردازش خودکار کامل شد: ${summary}`);
  if (statusEl) statusEl.textContent = autoStatus;
  if (route().k === 'tools') renderTools();
}

async function process(file, onStep) {
  const data = await file.arrayBuffer();
  const title = file.name.replace(/\.docx$/i, '');
  const chunks = chunkDoc(title, await docxBlocks(data.slice(0)));
  if (!chunks.length) throw new Error('متنی در فایل پیدا نشد (شاید همه‌اش عکس است)');
  const rec = { name: file.name, title, size: file.size, lastModified: file.lastModified, ver: CODE_VER, chunks, data, added: Date.now() };
  await db.put(rec); onStep && onStep();
  return rec;
}

async function addFiles(list) {
  indexing?.abort();
  const isDoc = f => /\.docx$/i.test(f.name) && !f.name.startsWith('~$');
  const arr = [...list].filter(isDoc);
  const bad = [...list].filter(f => !isDoc(f) && !f.name.startsWith('.')).map(f => f.webkitRelativePath || f.name);
  const old = [...list].filter(f => /\.doc$/i.test(f.name)).length;
  if (!arr.length) { alert('فایل .docx پیدا نشد' + (old ? ` (${old} فایل .doc قدیمی هست؛ در Word به‌صورت docx ذخیره‌شان کن)` : '')); return; }
  const box = $('prog'), errs = [];
  for (let i = 0; i < arr.length; i++) {
    if (box) box.innerHTML = `<div class="small">در حال خواندن «${esc(arr[i].name)}» (${i + 1} از ${arr.length})…</div><div class="bar"><i style="width:${Math.round(i / arr.length * 100)}%"></i></div>`;
    await new Promise(r => setTimeout(r, 30));
    try { const rec = await process(arr[i]); files = files.filter(f => f.name !== rec.name && f.title !== rec.title).concat(rec); }
    catch (e) { errs.push(`${arr[i].name}: ${e.message}`); }
  }
  files.sort((a, b) => a.title.localeCompare(b.title, 'fa'));
  rebuild();
  if (box) box.innerHTML = errs.length ? `<p class="err">${esc(errs.join(' | '))}</p>` : '';
  if (bad.length) alert(`${bad.length} فایل docx نبودند و کنار گذاشته شدند` + (old ? ` (از جمله ${old} فایل .doc قدیمی؛ در Word به docx ذخیره‌شان کن)` : '') + (bad.length <= 6 ? ': ' + bad.join('، ') : ''));
  render();
}

// ---------------------------------------------------------------- مسیریابی با #
const go = h => { if (location.hash === h) render(); else location.hash = h; };
const route = () => { const h = decodeURIComponent(location.hash.slice(1)); const [k, ...v] = h.split('='); return { k, v: v.join('=') }; };
window.addEventListener('hashchange', () => { st.shown = PAGE; render(); window.scrollTo(0, 0); });

function render() {
  answering?.abort();
  const { k, v } = route();
  if (k !== 'set') stopAiPoll();
  document.body.classList.toggle('home', !k || (!ix && k === 'q'));
  if (!ix && k !== 'files' && k !== 'set' && k !== 'tools') return renderHome();
  if (k === 'q' && v.trim()) return renderResults(v);
  if (k === 'sim') return renderSimilar(+v);
  if (k === 'chunk') return renderSingleChunk(+v);
  if (k === 'files') return renderFiles();
  if (k === 'tools') return renderTools();
  if (k === 'set') return renderSettings();
  renderHome();
}

// ---------------------------------------------------------------- صفحه‌ی اول
function renderHome() {
  document.body.classList.add('home');
  const recent = ls.get('recent', []);
  const n = ix ? ix.N : 0;
  $('main').innerHTML = `<div class="hero"><h1>🔎 جستجو در بخشنامه‌ها</h1>
    <div class="mut small">${files.length ? `${files.length.toLocaleString('fa')} فایل، ${n.toLocaleString('fa')} بند — همه‌چیز ${phoneMode ? 'روی همین دستگاه' : 'فقط داخل همین مرورگر'}` : 'هیچ فایلی اضافه نشده'}</div>
    ${aiPillHtml('homeAiPill')}
    ${ix ? `<form class="sbox" id="f1"><input id="q1" placeholder="مثلاً: حداکثر مدت تمدید ضمانت‌نامه" autocomplete="off" autofocus><button aria-label="جستجو">🔎</button></form>
      <div class="mut small">نکته: <b>«عبارت دقیق»</b> داخل گیومه · <b>ماده ۷۶</b> یا <b>تبصره ۲ ماده ۳۶</b> · غلط تایپی هم پیدا می‌شود</div>
      ${recent.length ? `<div class="chips" style="justify-content:center">${recent.slice(0, 8).map(r => `<span class="chip" data-r="${esc(r)}">${esc(r)}</span>`).join('')}</div>` : ''}
      <p style="margin-top:16px"><button class="auto-btn" id="homeAuto">⚡ پردازش و راه‌اندازی خودکار</button> <button id="homeTools">⚡ ابزارهای هوشمند</button></p>
      <div id="autoHomeMsg" class="mut small">${esc(autoStatus)}</div>` : ''}
    <p>${files.length ? '' : '<b>برای شروع فایل‌های Word بخشنامه‌ها را اضافه کن:</b><br>'}
      <button class="${files.length ? '' : 'pri'}" id="homeAdd">📁 ${files.length ? 'مدیریت فایل‌ها' : 'افزودن فایل‌های docx'}</button>${files.length ? '' : ' <button id="homeDir">📂 افزودن یک پوشه</button>'} <button id="homeSet">⚙ تنظیمات</button></p>
    <div id="prog"></div>
    ${files.length ? '' : `<div class="drop" id="drop">فایل‌ها را اینجا رها کن</div><p class="mut small">فایل‌ها از روی دستگاه خوانده می‌شوند و جایی فرستاده نمی‌شوند.
      بعد از اولین بار در حافظه‌ی همین مرورگر می‌مانند و لازم نیست دوباره اضافه کنی.</p>`}</div>`;
  const f1 = $('f1'); if (f1) f1.onsubmit = e => { e.preventDefault(); doSearch($('q1').value); };
  if ($('homeAiPill')) $('homeAiPill').onclick = () => go('#set');
  document.querySelectorAll('[data-r]').forEach(c => { c.onclick = () => doSearch(c.dataset.r); });
  if ($('homeAuto')) $('homeAuto').onclick = () => runAllSmartPipelines($('autoHomeMsg'));
  if ($('homeTools')) $('homeTools').onclick = () => go('#tools');
  $('homeAdd').onclick = () => (files.length ? go('#files') : $('pick').click());
  $('homeSet').onclick = () => go('#set');
  const hd = $('homeDir'); if (hd) hd.onclick = () => $('pickDir').click();
  bindDrop($('drop'));
}

function doSearch(q) {
  q = q.trim(); if (!q) return;
  const recent = [q, ...ls.get('recent', []).filter(x => x !== q)].slice(0, 12); ls.set('recent', recent);
  if (phoneMode && /[؟?]|چطور|چگونه|چقدر|چند|آیا|کدام|چیست|چه\s|می‌شود|میشه|می‌توان|میتوان/.test(q)) autoQuestion = q;
  go('#q=' + encodeURIComponent(q));
}

// ---------------------------------------------------------------- نتیجه‌ها
function runSearch(q) {
  if (st.last && st.last.q === q && st.last.ix === ix) return st.last;
  const t0 = performance.now();
  const all = search(ix, q, { synonyms: syn, top: 300 });
  let res = all.filter(r => r.score >= (all[0] ? all[0].score : 0) * 0.12);
  if (feats.reranker && res.length > 1) {
    const order = rerankIds(ix, q, res.map(r => r.id), { doc2queryList: feats.doc2query ? smart.doc2query : null });
    const byId = new Map(res.map(r => [r.id, r]));
    res = order.map(id => byId.get(id)).filter(Boolean);
  }
  st.last = { q, ix, res, ms: performance.now() - t0 };
  return st.last;
}

function resultHtml(r, extra = '') {
  const c = r.chunk, sn = snippet(c.text, r.matched || []);
  const title = c.ref ? `${c.ref}${c.kind === 'table' ? ' (جدول)' : ''}` : (c.kind === 'table' ? 'ردیف جدول' : c.kind === 'def' ? 'تعریف' : c.text.split(/[.:؛\n]/)[0].slice(0, 70));
  const par = parentOf(ix, r.id), pc = par != null ? ix.chunks[par] : null;
  const amendNote = getApprovedAmendmentNotes().get(r.id);
  const refsOut = feats.refGraph && smart.refGraph?.outgoing?.get(r.id) || [];
  const defs = feats.definitions && smart.definitions.length ? findDefinitionsFor(c.text, smart.definitions, r.id, 2) : [];
  return `<div class="res" data-id="${r.id}">
    <div class="path">${esc(c.file)}${c.path ? ' › ' + esc(c.path) : ''}${pc ? ' › ' + esc(pc.ref) : ''}${c.ref ? ' › ' + esc(c.ref) : ''}</div>
    ${amendNote ? `<div class="amend-banner">⚠ ${esc(amendNote)} (تأییدشده)</div>` : ''}
    ${r.how ? `<div class="small" style="color:var(--ok)">↪ ارجاع مستقیم${r.how ? ' — ' + esc(r.how) : ''}</div>` : ''}
    <div class="ttl" data-act="full">${esc(title)}${c.form ? '<span class="tag f">نمونه‌فرم</span>' : ''}${refsOut.length ? `<span class="tag ok">${refsOut.length.toLocaleString('fa')} ارجاع</span>` : ''}${defs.length ? `<span class="tag">${defs.length.toLocaleString('fa')} تعریف</span>` : ''}${extra}</div>
    <div class="snip">${sn.head ? '… ' : ''}${segHtml(sn.segs)}${sn.tail ? ' …' : ''}</div>
    ${pc ? `<div class="ctx" data-ctx="parent" hidden></div>` : ''}<div class="ctx" data-ctx="prev" hidden></div><div class="full" hidden></div><div class="ctx" data-ctx="next" hidden></div>
    ${refsOut.length ? `<div class="ref-box" data-ctx="refs" hidden><b>↩ ارجاع‌های این بند:</b><br>${refsOut.map(e => e.targets.map(t => `<a href="#chunk=${t}">${esc(e.label)} ← ${esc(ix.chunks[t]?.file || '')} ${esc(ix.chunks[t]?.ref || '')}</a>`).join(' · ')).join('<br>')}</div>` : ''}
    ${defs.length ? `<div class="def-box" data-ctx="defs" hidden><b>📖 تعریف‌های مرتبط:</b><br>${defs.map(d => `<b>${esc(d.term)}:</b> ${esc(d.text)}`).join('<br>')}</div>` : ''}
    <div class="acts">${pc ? `<button data-act="parent">${esc(pc.ref)} (ماده‌ی مادر)</button>` : ''}<button data-act="full">متن کامل</button><button data-act="prev">بند قبلی</button><button data-act="next">بند بعدی</button>
      ${refsOut.length ? `<button data-act="refs">↩ ارجاعات</button>` : ''}${defs.length ? `<button data-act="defs">📖 تعریف</button>` : ''}
      <button data-act="sim">≈ بندهای مشابه</button><button data-act="copy">کپی</button></div></div>`;
}

function bindResults(root, matchedOf) {
  root.querySelectorAll('.res').forEach(el => {
    const id = +el.dataset.id, c = ix.chunks[id];
    el.querySelectorAll('[data-act]').forEach(b => { b.onclick = async () => {
      const act = b.dataset.act;
      if (act === 'full') { const f = el.querySelector('.full'); if (f.hidden) f.innerHTML = segHtml(highlightTerms(c.text, matchedOf(id))); f.hidden = !f.hidden; el.querySelector('.snip').hidden = !f.hidden; }
      if (act === 'parent') { const box = el.querySelector('[data-ctx="parent"]'); if (!box.hidden) { box.hidden = true; return; }
        const pc = ix.chunks[parentOf(ix, id)]; box.textContent = pc.text; box.hidden = false; }
      if (act === 'refs' || act === 'defs') { const box = el.querySelector(`[data-ctx="${act}"]`); if (box) box.hidden = !box.hidden; }
      if (act === 'prev' || act === 'next') {
        const box = el.querySelector(`[data-ctx="${act}"]`); if (!box.hidden) { box.hidden = true; return; }
        const n = ix.chunks[id + (act === 'prev' ? -1 : 1)];
        box.textContent = n && n.file === c.file ? `${n.ref ? n.ref + ' — ' : ''}${n.text}` : '(بندی در این جهت نیست)'; box.hidden = false;
      }
      if (act === 'sim') go('#sim=' + id);
      if (act === 'copy') {
        const txt = `${c.text}\n— ${c.file}${c.path ? ' › ' + c.path : ''}${c.ref ? ' — ' + c.ref : ''}`;
        try { await navigator.clipboard.writeText(txt); b.textContent = 'کپی شد ✓'; } catch (e) { prompt('متن را کپی کن:', txt); }
      }
    }; });
  });
}

function renderSingleChunk(id) {
  const c = ix?.chunks[id]; if (!c) return renderHome();
  $('q2').value = '';
  $('main').innerHTML = `<p><button id="back">→ برگشت</button> <button id="goSim">≈ بندهای مشابه</button></p>
    <div class="panel">${resultHtml({ id, chunk: c, matched: [] })}</div>`;
  $('back').onclick = () => history.back();
  $('goSim').onclick = () => go('#sim=' + id);
  bindResults($('main'), () => []);
}

function directRefs(q) {
  const pq = parseQuery(q); if (!pq.refs.length) return { list: [], onlyRef: false };
  let rest = tokens(q, { pairs: false });
  for (const r of pq.refs) for (const t of tokens(r.text, { pairs: false })) rest = rest.filter(x => x !== t);
  const fSet = new Set(ix.chunks.map(c => c.file)), fileWords = rest.filter(t => [...fSet].some(f => tokens(f, { pairs: false }).includes(t)));
  const list = [], seen = new Set();
  for (const r of pq.refs) for (const x of findRefs(ix, r, fileWords)) if (!seen.has(x.id)) { seen.add(x.id); list.push({ chunk: ix.chunks[x.id], id: x.id, matched: tokens(r.text, { pairs: false }), how: x.how || r.text }); }
  return { list, onlyRef: rest.filter(t => !fileWords.includes(t)).length === 0 };
}

function renderResults(q) {
  answering?.abort();
  $('q2').value = q;
  const { res, ms } = runSearch(q), pq = parseQuery(q), dr = directRefs(q);
  const counts = {}; res.forEach(r => { counts[r.chunk.file] = (counts[r.chunk.file] || 0) + 1; });
  let list = res.filter(r => !st.off.has(r.chunk.file) && !dr.list.some(d => d.id === r.id));
  if (st.perFile) { const seen = {}; list = list.filter(r => (seen[r.chunk.file] = (seen[r.chunk.file] || 0) + 1) <= PER_FILE); }
  const direct = dr.list.filter(r => !st.off.has(r.chunk.file));
  if (dr.onlyRef && direct.length) list = [];
  const shown = list.slice(0, st.shown), fileN = Object.keys(counts).length;
  const matched = new Map(res.map(r => [r.id, r.matched]));

  // پاسخ مستقیم از جدول کارت حکم برای سؤال‌های کوتاه سقف/مهلت
  let ruleHitHtml = '';
  if (feats.ruleCards && smart.ruleCards.length && /سقف|حداکثر|مهلت|مدت|استثنا|مرجع/.test(normFaText(q))) {
    const qTerms = tokens(q, { pairs: false });
    const hits = smart.ruleCards.filter(rc => !st.off.has(rc.file) && qTerms.some(t => tokens(rc.topic + ' ' + rc.cap + ' ' + rc.condition, { pairs: false }).includes(t))).slice(0, 4);
    if (hits.length) {
      ruleHitHtml = `<div class="panel"><h3>🪪 پاسخ سریع از کارت‌های حکم</h3><div class="table-wrap"><table class="cards"><thead><tr><th>موضوع</th><th>سقف / عدد</th><th>شرط</th><th>استثنا</th></tr></thead><tbody>${hits.map(h => `<tr><td><a href="#chunk=${h.id}">${esc(h.topic)}</a></td><td>${esc(h.cap)}</td><td>${esc(h.condition || '—')}</td><td>${esc(h.exception)}</td></tr>`).join('')}</tbody></table></div></div>`;
    }
  }

  const directHtml = direct.length ? `<div class="panel"><h3>↪ ارجاع مستقیم (${direct.length.toLocaleString('fa')})</h3>${direct.map(r => resultHtml(r)).join('')}</div>`
    : pq.refs.length ? `<p class="mut small">«${esc(pq.refs.map(r => r.text).join('، '))}» در فایل‌ها پیدا نشد؛ نتیجه‌های جستجوی معمولی:</p>` : '';
  const phraseNote = pq.phrases.length ? `<p class="small">🔒 فقط بندهایی که ${pq.phrases.map(p => `«${esc(p)}»`).join(' و ')} را <b>پشت‌سرهم</b> دارند.
    ${res.length ? '' : `<br>این عبارت پشت‌سرهم پیدا نشد. <a href="#q=${encodeURIComponent(pq.text)}">بدون گیومه جستجو کن</a>.`}</p>` : '';
  const pqq = prepQuery(ix, pq.text, syn);
  const fixNote = pqq.fixes.length || pqq.via.length ? `<div class="fix">${pqq.fixes.length ? `🔤 نتیجه برای ${pqq.fixes.map(f => `<b>${esc(f.to)}</b> (به‌جای «${esc(f.from)}»)`).join('، ')}` : ''}
    ${pqq.via.length ? `<span class="mut small">${pqq.fixes.length ? ' · ' : ''}هم‌معنی: ${pqq.via.map(v => `«${esc((syn.labels && syn.labels.get(v.raw)) || v.raw)}» ← ${v.alt.map(a => esc((syn.labels && syn.labels.get(a)) || a)).join(' / ')}`).join('، ')}</span>` : ''}</div>` : '';
  const aiOff = phoneMode && aiStatus?.managed && !aiStatus.config?.chatEnabled;
  const aiMeta = aiSummary();
  $('main').innerHTML = (phoneMode ? `<section class="panel answer-panel"><h3>پاسخ مستند</h3>
    <div class="ai-row"><button class="${aiOff ? '' : 'pri'}" id="askLocal">${aiOff ? 'پاسخ از بخشنامه‌ها (خاموش)' : 'پاسخ از بخشنامه‌ها'}</button>
    <button type="button" id="openAiSet">🤖 ${esc(aiMeta.text)} · تنظیم</button></div>
    <div id="answerLocal" aria-live="polite"></div></section>` : '') + fixNote + ruleHitHtml + directHtml + phraseNote + `
    <div class="stats">${res.length && !(dr.onlyRef && direct.length) ? `${list.length.toLocaleString('fa')} نتیجه${st.off.size ? ` (از ${res.length.toLocaleString('fa')})` : ''} در ${fileN.toLocaleString('fa')} فایل — ${Math.max(1, Math.round(ms)).toLocaleString('fa')} میلی‌ثانیه` : ''}</div>
    ${res.length && !(dr.onlyRef && direct.length) ? `<div class="chips">${files.map(f => f.title).filter(t => counts[t]).map(t => `<span class="chip ${st.off.has(t) ? 'off' : 'on'}" data-file="${esc(t)}">${esc(t)} (${counts[t].toLocaleString('fa')})</span>`).join('')}
      <span class="chip ${st.perFile ? 'on' : ''}" id="perFile">از هر فایل ${PER_FILE.toLocaleString('fa')} نتیجه</span></div>` : ''}
    ${shown.length ? shown.map(r => resultHtml(r)).join('') : dr.onlyRef && direct.length ? '' : pq.phrases.length ? '' : `<p>نتیجه‌ای پیدا نشد${st.off.size ? ' (بعضی فایل‌ها خاموش‌اند)' : ''}. کلمه‌ی دیگری امتحان کن یا آن کلمه را در ⚙ به کلمه‌های هم‌معنی اضافه کن.</p>`}
    ${list.length > st.shown ? `<button class="more" id="more">نتیجه‌های بیشتر (${(list.length - st.shown).toLocaleString('fa')})</button>` : ''}`;
  document.querySelectorAll('[data-file]').forEach(ch => { ch.onclick = () => { const t = ch.dataset.file; st.off.has(t) ? st.off.delete(t) : st.off.add(t); ls.set('off', [...st.off]); render(); }; });
  const pf = $('perFile'); if (pf) pf.onclick = () => { st.perFile = !st.perFile; ls.set('perFile', st.perFile); render(); };
  const more = $('more'); if (more) more.onclick = () => { st.shown += PAGE; renderResults(q); };
  if (phoneMode) {
    if ($('openAiSet')) $('openAiSet').onclick = () => go('#set');
    const ask = $('askLocal');
    ask.onclick = () => (aiOff ? go('#set') : askLocal(q, direct, res, dr.onlyRef, pq.phrases.length > 0));
    const shouldAsk = !aiOff && autoQuestion === q && !dr.onlyRef && !pq.phrases.length;
    autoQuestion = undefined;
    if (shouldAsk) ask.onclick();
  }
  direct.forEach(r => matched.set(r.id, r.matched));
  bindResults($('main'), id => matched.get(id) || []);
}

// ---------------------------------------------------------------- پاسخ مستند و ایندکس معنایی
async function askLocal(q, direct, keyword, onlyRef, exactPhrase) {
  const box = $('answerLocal'), button = $('askLocal');
  const run = new AbortController();
  answering = run;
  const index = ix;
  const enabled = c => !st.off.has(c.file) && !c.form;
  const isCurrent = () => $('answerLocal') === box && !run.signal.aborted;
  button.disabled = true;
  box.innerHTML = '<p class="mut">در حال بررسی مستندات…</p>';
  try {
    if (q.length > 650) throw new Error('سؤال برای پاسخ‌گویی بیش از حد طولانی است. آن را به چند سؤال کوتاه تقسیم کن.');
    const question = q;
    const status = await ragStatus(run.signal);
    if (!status.chat) throw new Error('مدل پاسخ‌گو هنوز آماده نیست. وضعیت Termux را بررسی کن و دوباره بزن.');
    let semantic = [], note = '';
    if (!onlyRef && !exactPhrase && status.embedding && !indexing) {
      const vectors = [];
      let offset = 0;
      try {
        for (const file of files) {
          if (!st.off.has(file.title)) {
            const cache = await db.tx('readonly', store => store.get(file.name), 'vectors');
            if (cache?.key === await ragFileKey(file, status.embeddingKey)) {
              cache.vectors.forEach((v, i) => { if (!file.chunks[i].form) vectors.push([offset + i, v]); });
            }
          }
          offset += file.chunks.length;
        }
        if (vectors.length) semantic = semanticIds(await ragQuery(question, run.signal), vectors, { useBinary: feats.binaryQuant });
        else note = 'برای فعال‌شدن جستجوی معنایی، از صفحهٔ فایل‌ها ایندکس بساز.';
      } catch (error) {
        if (run.signal.aborted) return;
        note = 'این پاسخ با جستجوی واژه‌ها آماده شد. ایندکس معنایی در دسترس نبود.';
      }
    }
    if (!isCurrent()) return;
    const exact = direct.filter(r => enabled(r.chunk)).map(r => r.id);
    const lexical = onlyRef ? [] : keyword.filter(r => enabled(r.chunk)).map(r => r.id);
    const ranked = rankSources(exact, lexical, semantic);
    const sources = collectSources(index, ranked, !exactPhrase, {
      query: question,
      smartExcerpt: feats.smartExcerpt,
      refGraph: feats.refGraph ? smart.refGraph : null,
      definitions: feats.definitions ? smart.definitions : null,
      amendmentNotes: feats.amendments ? getApprovedAmendmentNotes() : null,
    });
    if (!sources.length) {
      box.textContent = 'در فایل‌های فعال مستند کافی برای این سؤال پیدا نشد.';
      return;
    }
    box.innerHTML = '<p class="mut">در حال نوشتن پاسخ مستند…</p>';
    const t0 = performance.now();
    const data = await ragAnswer(question, sources, run.signal);
    if (!isCurrent()) return;
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const { valid: claims, rejected, exceptions, modelInsufficient } = diagnoseAnswer(data, sources, question);
    const amendNotes = feats.amendments ? getApprovedAmendmentNotes() : null;
    const citedAmendments = [];
    const seenAmendId = new Set();
    if (amendNotes) {
      for (const c of claims) {
        if (amendNotes.has(c.source.id) && !seenAmendId.has(c.source.id)) {
          seenAmendId.add(c.source.id);
          citedAmendments.push({ label: c.source.label, note: amendNotes.get(c.source.id) });
        }
      }
    }
    const amendWarnHtml = citedAmendments.length
      ? `<div class="amend-banner"><b>⚠ هشدار: این پاسخ به بند اصلاح‌شده / منسوخ استناد دارد:</b><ul style="margin:4px 0;padding-inline-start:18px">${citedAmendments.map(a =>
          `<li><b>${esc(a.label)}</b> — ${esc(a.note)} (تأییدشده)</li>`).join('')}</ul></div>`
      : '';
    const missedAll = findMissedExceptions(claims, exceptions, index, 6, sources);
    const missedExc = missedAll.filter(m => !m.sibling);
    const siblingExc = missedAll.filter(m => m.sibling);
    const excHtml = exceptions.length
      ? `<div class="exc-box"><b>⚠ استثنا / ممنوعیت ذکرشده توسط مدل:</b><ul>${exceptions.map(e =>
          `<li>«${esc(e.quote)}» <span class="mut small">(${esc(e.source.label)})</span></li>`).join('')}</ul></div>`
      : '';
    const missedHtml = missedExc.length
      ? `<div class="amend-banner"><b>⚠ قید / ممنوعیتِ جامانده در همین بند (تشخیص خودکار):</b><ul style="margin:4px 0;padding-inline-start:18px">${missedExc.map(m =>
          `<li>«${esc(m.sentence)}» <span class="small">(${esc(m.source.label)})</span></li>`).join('')}</ul></div>`
      : '';
    const siblingHtml = siblingExc.length
      ? `<div class="exc-box"><b>⚠ تبصرهٔ مرتبط دارای قید / ممنوعیت (تشخیص خودکار):</b><ul>${siblingExc.map(m =>
          `<li>«${esc(m.sentence)}» <span class="mut small">(${esc(m.source.label)})</span></li>`).join('')}</ul></div>`
      : '';
    const markAnswerText = (fullText, quote, excList) => {
      const safeSpan = (text, target, cls) => {
        if (!target || target.length < 6) return null;
        const pos = text.indexOf(target);
        if (pos >= 0) return [pos, pos + target.length, cls];
        return null;
      };
      const spans = [];
      const qSpan = safeSpan(fullText, quote, '');
      if (qSpan) spans.push(qSpan);
      for (const ex of excList) {
        const es = safeSpan(fullText, ex, 'exc-mark');
        if (es) spans.push(es);
      }
      if (!spans.length) return esc(fullText);
      spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      let out = '', cur = 0;
      for (const [s, e, cls] of spans) {
        if (s < cur) continue;
        out += esc(fullText.slice(cur, s));
        out += cls ? `<mark class="${cls}">${esc(fullText.slice(s, e))}</mark>` : `<mark>${esc(fullText.slice(s, e))}</mark>`;
        cur = e;
      }
      return out + esc(fullText.slice(cur));
    };
    const reasonText = r => ({
      invalid_source: 'شمارهٔ منبع معتبر نبود',
      short_quote: 'نقل‌قول بیش از حد کوتاه بود',
      quote_mismatch: 'نقل‌قول با متن منبع نخواند',
      number_mismatch: 'عدد یا واحد پاسخ با نقل‌قول مطابقت نداشت',
      topic_mismatch: 'موضوع سؤال با متن منبع تطابق نداشت',
    }[r] || 'قابل تأیید نبود');
    let statusMsg = '';
    if (!claims.length && rejected.length) statusMsg = 'مدل پاسخ تولید کرد، اما در بررسی خودکار با متن منبع تأیید نشد.';
    else if (!claims.length && modelInsufficient) statusMsg = 'مدل با توجه به بندهای ارسال‌شده نتوانست حکم قطعی پیدا کند.';
    else if (claims.length && (modelInsufficient || rejected.length)) {
      statusMsg = rejected.length
        ? `${rejected.length.toLocaleString('fa')} گزارهٔ دیگر در بررسی خودکار تأیید نشد.`
        : 'مستندات برای پاسخ کاملاً قطعی کافی نبود؛ موارد تأییدشده در زیر آمده است.';
    }
    const rejectedHtml = rejected.length
      ? '<details class="mut small"><summary>مشاهدهٔ پاسخ تأییدنشدهٔ مدل (' + rejected.length.toLocaleString('fa') + ' مورد)</summary><ul>' +
        rejected.map(({ claim, reason, source }) =>
          `<li><b>${esc(reasonText(reason))}</b>${source ? ` (${esc(source.label)})` : ''}: ${esc(claim?.text || '')}` +
          (claim?.quote ? `<br><span class="mut">نقل‌قول مدل: «${esc(claim.quote)}»</span>` : '') + '</li>').join('') + '</ul></details>'
      : '';
    box.innerHTML = amendWarnHtml + (statusMsg ? `<p class="mut">${esc(statusMsg)}</p>` : '') +
      (claims.length ? '<ul class="answer-claims">' + claims.map(({ text, quote, source }) => {
        const excForSrc = [
          ...exceptions.filter(e => e.source.key === source.key).map(e => e.quote),
          ...missedExc.filter(m => m.source.key === source.key).map(m => m.sentence),
        ];
        return `<li>${esc(text)}<details class="answer-source"><summary>${esc(source.label)}</summary><blockquote>${esc(quote)}</blockquote><p class="answer-full">${markAnswerText(index.chunks[source.id].text, quote, excForSrc)}</p></details></li>`;
      }).join('') + '</ul>'
        : '<details><summary>بندهای بازیابی‌شده</summary>' +
          sources.slice(0, 4).map(source => `<p><b>${esc(source.label)}</b><br>${esc(index.chunks[source.id].text)}</p>`).join('') + '</details>') +
      excHtml + missedHtml + siblingHtml + rejectedHtml +
      `<div class="answer-foot"><span class="mut small">زمان پاسخ مدل: ${secs} ثانیه (${sources.length.toLocaleString('fa')} بند بررسی شد)${note ? ' · ' + esc(note) : ''}</span>` +
      (claims.length ? '<button type="button" class="copy-ans-btn">کپی پاسخ مستند</button>' : '') + '</div>';
    const copyBtn = box.querySelector('.copy-ans-btn');
    if (copyBtn) {
      const lines = [`سؤال: ${question}`];
      if (citedAmendments.length) {
        lines.push('⚠ هشدار بند اصلاح‌شده / منسوخ:');
        for (const a of citedAmendments) lines.push(`- ${a.label}: ${a.note}`);
      }
      lines.push('پاسخ مستند:');
      for (const c of claims) lines.push(`- ${c.text} (${c.source.label})`);
      if (exceptions.length) {
        lines.push('⚠ استثنا / ممنوعیت ذکرشده توسط مدل:');
        for (const e of exceptions) lines.push(`- «${e.quote}» (${e.source.label})`);
      }
      if (missedExc.length) {
        lines.push('⚠ قید / ممنوعیت جامانده در همین بند:');
        for (const m of missedExc) lines.push(`- «${m.sentence}» (${m.source.label})`);
      }
      if (siblingExc.length) {
        lines.push('⚠ تبصرهٔ مرتبط دارای قید / ممنوعیت:');
        for (const m of siblingExc) lines.push(`- «${m.sentence}» (${m.source.label})`);
      }
      const copyText = lines.join('\n');
      copyBtn.onclick = async () => {
        try {
          if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(copyText);
          else {
            const ta = document.createElement('textarea');
            ta.value = copyText;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
          }
          copyBtn.textContent = 'کپی شد ✓';
          setTimeout(() => { copyBtn.textContent = 'کپی پاسخ مستند'; }, 1800);
        } catch {
          copyBtn.textContent = 'خطا در کپی';
          setTimeout(() => { copyBtn.textContent = 'کپی پاسخ مستند'; }, 1800);
        }
      };
    }
  } catch (error) {
    if (isCurrent()) box.innerHTML = `<p class="err">${esc(error.message)}</p>`;
  } finally {
    if (answering === run) answering = undefined;
    if (isCurrent()) button.disabled = false;
  }
}

async function buildSemanticIndex(silent = false) {
  const box = $('indexStatus'), button = $('indexLocal'), stop = $('indexStop');
  const run = new AbortController();
  indexing = run;
  if (button) button.disabled = true;
  if (stop) { stop.hidden = false; stop.onclick = () => run.abort(); }
  if (box) box.textContent = 'در حال بررسی مدل جستجو…';
  try {
    const status = await ragStatus(run.signal);
    if (!status.embedding) throw new Error('مدل جستجوی معنایی آماده نیست. وضعیت Termux را بررسی کن.');
    const total = files.reduce((sum, file) => sum + file.chunks.length, 0);
    let count = 0;
    const show = () => { if (box) box.textContent = `بندهای ایندکس‌شده ${count.toLocaleString('fa')} از ${total.toLocaleString('fa')}`; };
    for (const file of files) {
      run.signal.throwIfAborted();
      const key = await ragFileKey(file, status.embeddingKey);
      const cached = await db.tx('readonly', store => store.get(file.name), 'vectors');
      const vectors = cached?.key === key ? cached.vectors : [];
      count += vectors.length;
      show();
      if (vectors.length === file.chunks.length) continue;
      await ragFileVectors(file, vectors, run.signal, async batchSize => {
        run.signal.throwIfAborted();
        count += batchSize;
        show();
        if (vectors.length % 24 === 0 || vectors.length === file.chunks.length) {
          try { await db.tx('readwrite', store => store.put({ name: file.name, key, vectors }), 'vectors'); }
          catch { throw new Error('فضای ذخیرهٔ ایندکس در مرورگر در دسترس نیست.'); }
        }
      }, { contextChunk: feats.contextChunk });
    }
    if (box) box.textContent += ' · آماده';
  } catch (error) {
    if (!silent && box) box.textContent = run.signal.aborted ? 'ایندکس متوقف شد. ادامه از آخرین مرحلهٔ ذخیره‌شده انجام می‌شود.' : error.message;
  } finally {
    if (indexing === run) indexing = undefined;
    if ($('indexLocal')) $('indexLocal').disabled = false;
    if ($('indexStop')) $('indexStop').hidden = true;
  }
}

// ---------------------------------------------------------------- بندهای مشابه
function renderSimilar(id) {
  const c = ix.chunks[id]; if (!c) return renderHome();
  $('q2').value = '';
  const sims = similar(ix, id, { top: 40 }).filter(r => !st.off.has(r.chunk.file));
  const other = sims.filter(r => r.chunk.file !== c.file), same = sims.filter(r => r.chunk.file === c.file);
  const matched = new Map(sims.map(r => [r.id, r.matched]));
  const pct = r => `<span class="sim">${Math.round(r.sim * 100).toLocaleString('fa')}٪ شباهت</span>`;
  $('main').innerHTML = `<p><button id="back">→ برگشت</button></p>
    <div class="panel"><h3>بند مبنا</h3><div class="path">${esc(c.file)}${c.path ? ' › ' + esc(c.path) : ''}${c.ref ? ' — ' + esc(c.ref) : ''}</div>
      <div style="white-space:pre-wrap">${esc(c.text)}</div></div>
    <h3>در بخشنامه‌های دیگر (${other.length.toLocaleString('fa')})</h3>
    ${other.length ? other.slice(0, 15).map(r => resultHtml(r, pct(r))).join('') : '<p class="mut">بند مشابهی در فایل‌های دیگر پیدا نشد.</p>'}
    <h3 style="margin-top:22px">در همین فایل (${same.length.toLocaleString('fa')})</h3>
    ${same.length ? same.slice(0, 10).map(r => resultHtml(r, pct(r))).join('') : '<p class="mut">—</p>'}`;
  $('back').onclick = () => history.back();
  bindResults($('main'), j => matched.get(j) || []);
}

// ---------------------------------------------------------------- ابزارهای هوشمند (#tools)
function renderTools() {
  document.body.classList.remove('home');
  if (!ix) {
    $('main').innerHTML = `<div class="panel"><h3>⚡ ابزارهای هوشمند</h3><p class="mut">برای استفاده از این ابزارها ابتدا فایل‌های docx را در بخش فایل‌ها اضافه کن.</p><button class="pri" id="goFiles">📁 رفتن به فایل‌ها</button></div>`;
    $('goFiles').onclick = () => go('#files');
    return;
  }
  const tabs = [
    ['tree', '🌳 درخت سند', feats.treeIndex, smart.tree.length],
    ['cards', '🪪 کارت حکم', feats.ruleCards, smart.ruleCards.length],
    ['conflicts', '⧗ تعارض‌ها', feats.conflicts, smart.conflicts.length],
    ['amend', '⚠ ناسخ و منسوخ', feats.amendments, smart.amendments.length],
    ['defs', '📖 تعریف‌ها', feats.definitions, smart.definitions.length],
    ['d2q', '❓ Doc2Query', feats.doc2query, smart.doc2query.length],
  ];
  let body = '';
  if (!smart.ready) {
    body = `<p class="mut">هنوز پردازش خودکار اجرا نشده. روی دکمهٔ بالا بزن تا همه‌چیز یک‌جا آماده شود.</p>`;
  } else if (toolTab === 'tree') {
    body = smart.tree.map(f => `<details class="tree" open><summary>${esc(f.file)} (${f.count.toLocaleString('fa')} بند)</summary>${f.sections.map(s => `<div style="margin:6px 8px"><b>${esc(s.path)}</b><div class="tree-items">${s.items.slice(0, 40).map(it => `<a class="chip" href="#chunk=${it.id}">${esc(it.ref)}</a>`).join('')}</div></div>`).join('')}</details>`).join('') || '<p class="mut">موردی نیست یا قابلیت غیرفعال است.</p>';
  } else if (toolTab === 'cards') {
    body = smart.ruleCards.length
      ? `<div class="table-wrap"><table class="cards"><thead><tr><th>فایل / بند</th><th>موضوع</th><th>سقف / عدد</th><th>شرط</th><th>استثنا</th><th>مرجع</th></tr></thead><tbody>${smart.ruleCards.slice(0, 80).map(rc => `<tr><td><a href="#chunk=${rc.id}">${esc(rc.file)}<br>${esc(rc.ref)}</a></td><td>${esc(rc.topic)}</td><td>${esc(rc.cap)}</td><td>${esc(rc.condition || '—')}</td><td>${esc(rc.exception)}</td><td>${esc(rc.authority)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="mut">کارت حکمی استخراج نشد.</p>';
  } else if (toolTab === 'conflicts') {
    body = smart.conflicts.length ? smart.conflicts.map(cf => {
      const a = ix.chunks[cf.a], b = ix.chunks[cf.b];
      return `<div class="panel"><b>شباهت ${Math.round(cf.sim * 100).toLocaleString('fa')}٪${cf.crossFile ? ' (بین دو بخشنامه)' : ' (در یک فایل)'}</b>
        <div class="diff-pair">
          <div class="diff-box"><a href="#chunk=${cf.a}"><b>${esc(a.file)} ${esc(a.ref || '')}</b></a><div class="small" style="color:var(--warn)">فقط اینجا: ${esc(cf.onlyA.join('، ') || '—')}</div><div>${esc(a.text.slice(0, 220))}</div></div>
          <div class="diff-box"><a href="#chunk=${cf.b}"><b>${esc(b.file)} ${esc(b.ref || '')}</b></a><div class="small" style="color:var(--warn)">فقط اینجا: ${esc(cf.onlyB.join('، ') || '—')}</div><div>${esc(b.text.slice(0, 220))}</div></div>
        </div></div>`;
    }).join('') : '<p class="mut">تعارض عددی معناداری پیدا نشد.</p>';
  } else if (toolTab === 'amend') {
    body = smart.amendments.length ? smart.amendments.map(a => {
      const src = ix.chunks[a.fromId], tgt = a.targetId != null ? ix.chunks[a.targetId] : null;
      const status = amendApprovals[a.key] || '';
      return `<div class="panel"><div><span class="tag bad">${esc(a.kind)}</span> <a href="#chunk=${a.fromId}"><b>${esc(src.file)} ${esc(src.ref || '')}</b></a>${tgt ? ` ← <a href="#chunk=${a.targetId}">${esc(tgt.file)} ${esc(tgt.ref || '')}</a>` : ' (بدون ارجاع عددی مستقیم)'}</div>
        <div class="small" style="margin:4px 0">${esc(a.excerpt)}</div>
        ${tgt ? `<div class="acts"><button data-amend="${esc(a.key)}" data-val="approved" ${status === 'approved' ? 'class="pri"' : ''}>✓ تأیید برچسب روی بند قدیمی</button><button data-amend="${esc(a.key)}" data-val="rejected" ${status === 'rejected' ? 'class="pri"' : ''}>رد</button><span class="mut small">${status === 'approved' ? 'تأیید شده' : status === 'rejected' ? 'رد شده' : 'در انتظار تأیید'}</span></div>` : ''}</div>`;
    }).join('') : '<p class="mut">کاندیدای اصلاح یا لغوی پیدا نشد.</p>';
  } else if (toolTab === 'defs') {
    body = smart.definitions.length ? smart.definitions.map(d => `<div class="def-box"><a href="#chunk=${d.id}"><b>${esc(d.term)}</b></a> <span class="mut small">(${esc(d.file)})</span><br>${esc(d.text)}</div>`).join('') : '<p class="mut">تعریفی پیدا نشد.</p>';
  } else if (toolTab === 'd2q') {
    body = `<p><button id="impD2Q">📥 وارد کردن فایل JSON سؤال‌های کامپیوتر</button> <span class="mut small">سؤال‌ها قبل از ذخیره با جستجو راستی‌آزمایی می‌شوند.</span></p>` +
      (smart.doc2query.length ? smart.doc2query.slice(0, 100).map(item => `<div class="files"><div class="f"><span><b>${esc(item.question)}</b> <span class="mut small">→ <a href="#chunk=${item.id}">${esc(item.file)} ${esc(item.ref)}</a></span></span><button data-askq="${esc(item.question)}">جستجو</button></div></div>`).join('') : '<p class="mut">سؤال تأییدشده‌ای نیست.</p>');
  }

  $('main').innerHTML = `<div class="panel"><h3>⚡ ابزارهای هوشمند</h3>
    <p><button class="auto-btn" id="toolsAuto">⚡ پردازش و راه‌اندازی خودکار</button> <button id="toolsSet">⚙ فعال/غیرفعال کردن ویژگی‌ها</button></p>
    <div id="autoToolsMsg" class="mut small">${esc(autoStatus)}</div>
    <div class="tabs">${tabs.map(([id, label, on, n]) => `<button class="${toolTab === id ? 'pri' : ''}" data-tab="${id}">${label}${on && smart.ready ? ` (${n.toLocaleString('fa')})` : on ? '' : ' (خاموش)'}</button>`).join('')}</div>
    ${body}</div>`;

  $('toolsAuto').onclick = () => runAllSmartPipelines($('autoToolsMsg'));
  $('toolsSet').onclick = () => go('#set');
  $('main').querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { toolTab = b.dataset.tab; renderTools(); }; });
  $('main').querySelectorAll('[data-amend]').forEach(b => {
    b.onclick = () => { amendApprovals[b.dataset.amend] = b.dataset.val; ls.set('amendApprovals', amendApprovals); renderTools(); };
  });
  $('main').querySelectorAll('[data-askq]').forEach(b => { b.onclick = () => doSearch(b.dataset.askq); });
  if ($('impD2Q')) $('impD2Q').onclick = () => $('pickDoc2Query').click();
}

// ---------------------------------------------------------------- فایل‌ها
async function droppedFiles(dt) {
  const items = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!items.length) return [...dt.files];
  const out = [];
  const walk = async entry => {
    if (entry.isFile) { out.push(await new Promise((res, rej) => entry.file(res, rej))); return; }
    const reader = entry.createReader();
    for (;;) { const batch = await new Promise((res, rej) => reader.readEntries(res, rej)); if (!batch.length) break; for (const e of batch) await walk(e); }
  };
  for (const e of items) await walk(e);
  return out;
}
function bindDrop(el) {
  if (!el) return;
  el.ondragover = e => { e.preventDefault(); el.classList.add('over'); };
  el.ondragleave = () => el.classList.remove('over');
  el.ondrop = async e => { e.preventDefault(); el.classList.remove('over'); addFiles(await droppedFiles(e.dataTransfer)); };
  el.onclick = () => $('pick').click();
}
function renderFiles() {
  document.body.classList.remove('home');
  const total = files.reduce((s, f) => s + f.chunks.length, 0);
  $('main').innerHTML = `<div class="panel"><h3>📁 فایل‌ها</h3>
    <p class="mut small">فایل‌های Word (docx) را اضافه کن. فایل‌ها در همین مرورگر نگه‌داری می‌شوند.</p>
    <div class="drop" id="drop">➕ برای انتخاب فایل بزن، یا فایل‌ها (یا یک پوشه) را اینجا رها کن</div>
    <p><button id="addDir">📂 افزودن یک پوشه</button> ${files.length ? `<button class="auto-btn" id="filesAuto">⚡ پردازش خودکار همهٔ ویژگی‌ها</button>` : ''}</p>
    <div id="prog"></div><div id="autoFilesMsg" class="mut small">${esc(autoStatus)}</div>
    ${!db.ok ? '<p class="err">این مرورگر اجازه‌ی ذخیره نمی‌دهد (مثلاً حالت خصوصی).</p>' : ''}
    ${phoneMode && files.length ? `<p><button id="indexLocal" ${indexing ? 'disabled' : ''}>ساخت یا ادامهٔ ایندکس معنایی</button>
      <button id="indexStop" ${indexing ? '' : 'hidden'}>توقف</button> <span id="indexStatus" class="mut small" aria-live="polite"></span></p>` : ''}
    <div class="files">${files.map(f => `<div class="f"><span>${esc(f.title)}</span><span class="mut small">${f.chunks.length.toLocaleString('fa')} بند · ${(f.size / 1048576).toFixed(1)} مگابایت</span>
      <button data-del="${esc(f.name)}">حذف</button></div>`).join('') || '<p class="mut">هنوز فایلی نیست.</p>'}</div>
    ${files.length ? `<p class="mut small">جمع: ${files.length.toLocaleString('fa')} فایل، ${total.toLocaleString('fa')} بند</p><p><button id="search">🔎 برو به جستجو</button> <button id="goTools">⚡ ابزارهای هوشمند</button> <button id="delAll">حذف همه</button></p>` : ''}</div>`;
  bindDrop($('drop'));
  $('addDir').onclick = () => $('pickDir').click();
  if ($('filesAuto')) $('filesAuto').onclick = () => runAllSmartPipelines($('autoFilesMsg'));
  if ($('indexLocal')) $('indexLocal').onclick = () => buildSemanticIndex(false);
  if ($('indexStop')) $('indexStop').onclick = () => indexing?.abort();
  document.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => { if (!confirm(`«${b.dataset.del}» حذف شود؟`)) return;
    indexing?.abort(); await db.del(b.dataset.del); files = files.filter(f => f.name !== b.dataset.del); rebuild(); render(); }; });
  const s = $('search'); if (s) s.onclick = () => go('');
  const gt = $('goTools'); if (gt) gt.onclick = () => go('#tools');
  const d = $('delAll'); if (d) d.onclick = async () => { if (!confirm('همه‌ی فایل‌ها حذف شوند؟')) return; indexing?.abort(); for (const f of files) await db.del(f.name); files = []; rebuild(); render(); };
}

// ---------------------------------------------------------------- تنظیمات
function aiPanelHtml() {
  if (!phoneMode) return '';
  if (!aiStatus) return `<div class="panel"><h3>🤖 هوش مصنوعی و مدل‌ها</h3><p class="mut small">در حال بررسی سرویس محلی Termux…</p></div>`;
  if (!aiStatus.managed) {
    return `<div class="panel"><h3>🤖 هوش مصنوعی و مدل‌ها</h3><p class="mut small">مدل‌های بیرونی فعال هستند: پاسخ‌گو ${aiStatus.chat ? '✅ آماده' : '⛔ خاموش'} · معنایی ${aiStatus.embedding ? '✅ آماده' : '⛔ خاموش'}.</p></div>`;
  }
  const cfg = aiStatus.config || {};
  const rt = aiStatus.runtime || {};
  const dl = rt.download || {};
  const models = aiStatus.models || [];
  const catalog = aiStatus.catalog || [];
  const modelOptions = (kind, selected) => {
    const filtered = models.filter(m => kind === 'embedding' ? /embed/i.test(m.name) : !/embed/i.test(m.name));
    const list = filtered.length ? filtered : models;
    const names = [...new Set([...(selected ? [selected] : []), ...list.map(m => m.name)])];
    if (!names.length) return `<option value="">مدلی دانلود نشده</option>`;
    return names.map(name => {
      const found = models.find(m => m.name === name);
      const sz = found ? ` (${(found.size / 1073741824).toFixed(1)} GB)` : ' (نصب نشده)';
      return `<option value="${esc(name)}" ${name === selected ? 'selected' : ''}>${esc(name)}${sz}</option>`;
    }).join('');
  };
  const optList = (vals, cur, suffix = '') => vals.map(v => `<option value="${v}" ${Number(cur) === v ? 'selected' : ''}>${v.toLocaleString('fa')}${suffix}</option>`).join('');
  return `<div class="panel" id="aiPanel"><h3>🤖 هوش مصنوعی و مدل‌ها</h3>
    <div class="ai-row">
      <span class="ai-badge ${esc(rt.chatState)}">پاسخ‌گو: ${esc(aiLabelState(rt.chatState))}</span>
      <span class="ai-badge ${esc(rt.embeddingState)}">جستجوی معنایی: ${esc(aiLabelState(rt.embeddingState))}</span>
      ${!aiStatus.llamaAvailable ? '<span class="ai-badge error">llama-server نصب نیست</span>' : ''}
    </div>
    ${!aiStatus.llamaAvailable ? '<p class="err small">یک بار در Termux اجرا کن: <code>bash phone/termux.sh setup</code></p>' : ''}
    ${rt.chatError ? `<p class="err small">پاسخ‌گو: ${esc(rt.chatError)}</p>` : ''}
    ${rt.embeddingError ? `<p class="err small">معنایی: ${esc(rt.embeddingError)}</p>` : ''}
    <div class="ai-row">
      <label class="ai-switch"><input type="checkbox" id="aiChatOn" ${cfg.chatEnabled ? 'checked' : ''}> فعال‌بودن هوش مصنوعی (پاسخ مستند)</label>
      <label class="ai-switch"><input type="checkbox" id="aiEmbOn" ${cfg.embeddingEnabled ? 'checked' : ''}> فعال‌بودن جستجوی معنایی (Embedding)</label>
    </div>
    <div class="ai-grid">
      <label class="ai-field">مدل پاسخ‌گو<select id="aiChatModel">${modelOptions('chat', cfg.chatModel)}</select></label>
      <label class="ai-field">مدل معنایی<select id="aiEmbModel">${modelOptions('embedding', cfg.embeddingModel)}</select></label>
      <label class="ai-field">حافظهٔ کانتکست<select id="aiCtx">${optList([1024, 2048, 4096], cfg.ctxSize, ' توکن')}</select></label>
      <label class="ai-field">تعداد ترد CPU<select id="aiThreads">${optList([2, 4, 6, 8], cfg.threads)}</select></label>
      <label class="ai-field">حداکثر طول پاسخ<select id="aiMaxTok">${optList([...new Set([350, 550, 800, Number(cfg.maxTokens) || 550])].sort((a, b) => a - b), cfg.maxTokens, ' توکن')}</select></label>
    </div>
    <div class="ai-row">
      <button class="pri" id="aiSave">اعمال و اجرا</button>
      <button id="aiStop">توقف کامل (آزادکردن رم)</button>
      <button id="aiRefresh">↻ تازه‌سازی</button>
      <span class="mut small" id="aiMsg">${esc(aiMsg)}</span>
    </div>
    <details style="margin-top:8px" ${!models.length || dl.active || dl.error ? 'open' : ''}>
      <summary><b>⬇ دانلود یا مدیریت مدل‌ها (${models.length.toLocaleString('fa')} نصب‌شده)</b></summary>
      ${dl.active ? `<div class="bar"><i style="width:${dl.percent || 0}%"></i></div>
        <div class="ai-row small"><span>${esc(dl.message || 'در حال دانلود…')} ${dl.percent ? `(${dl.percent.toLocaleString('fa')}٪)` : ''}</span>
        <button id="aiDlCancel">لغو دانلود</button></div>`
        : dl.error ? `<p class="err small">${esc(dl.error)}</p>`
        : dl.message ? `<p class="mut small">${esc(dl.message)}</p>` : ''}
      <div>${catalog.map(m => `<div class="model-item">
        <span><b>${esc(m.label)}</b><br><span class="mut small">${esc(m.name)} · ${esc(m.sizeLabel)}</span></span>
        <span>${m.installed ? '<span class="ai-badge ready">نصب‌شده</span>'
          : `<button data-dl="${esc(m.id)}" ${dl.active ? 'disabled' : ''}>⬇ دانلود</button>`}</span>
      </div>`).join('')}</div>
      <p class="mut small">مسیر ذخیره: <code>${esc(aiStatus.modelDir || '')}</code> — هر فایل <code>.gguf</code> دیگری را هم در این پوشه بگذاری در فهرست بالا می‌آید.</p>
    </details>
  </div>`;
}

function refreshAiPanel() {
  const slot = $('aiPanelSlot');
  if (!slot) return;
  slot.innerHTML = aiPanelHtml();
  bindAiPanel();
}

function bindAiPanel() {
  if (!phoneMode || !aiStatus?.managed) return;
  const runControl = async (payload, okText) => {
    aiMsg = 'در حال اعمال…';
    const msgEl = $('aiMsg'); if (msgEl) msgEl.textContent = aiMsg;
    try {
      aiStatus = await ragControl(payload);
      aiMsg = okText;
    } catch (err) {
      aiMsg = err.message || 'خطا در ارتباط با سرویس محلی.';
    }
    if (route().k === 'set') refreshAiPanel();
  };
  const save = $('aiSave');
  if (save) save.onclick = () => runControl({
    action: 'save',
    config: {
      chatEnabled: $('aiChatOn').checked,
      chatModel: $('aiChatModel').value,
      embeddingEnabled: $('aiEmbOn').checked,
      embeddingModel: $('aiEmbModel').value,
      ctxSize: Number($('aiCtx').value),
      threads: Number($('aiThreads').value),
      maxTokens: Number($('aiMaxTok').value),
    },
  }, 'تنظیمات ذخیره شد.');
  const stop = $('aiStop');
  if (stop) stop.onclick = () => runControl({ action: 'stop' }, 'مدل‌ها متوقف شدند و رم آزاد شد.');
  const ref = $('aiRefresh');
  if (ref) ref.onclick = async () => { aiMsg = ''; await fetchAiStatus(); if (route().k === 'set') refreshAiPanel(); };
  const cancel = $('aiDlCancel');
  if (cancel) cancel.onclick = () => runControl({ action: 'cancel_download' }, 'درخواست لغو ارسال شد.');
  $('main').querySelectorAll('[data-dl]').forEach(b => {
    b.onclick = () => runControl({ action: 'download', id: b.dataset.dl }, 'دانلود شروع شد…');
  });
  scheduleAiPoll(() => { if (route().k === 'set') refreshAiPanel(); });
}

function renderSettingsView() {
  $('main').innerHTML = `<div id="aiPanelSlot">${aiPanelHtml()}</div>` +
    `<details class="panel" id="advFeats" ${!phoneMode ? 'open' : ''}><summary>⚡ ابزارهای هوشمند و تنظیمات جستجو (${FEATURE_META.length.toLocaleString('fa')} گزینه)</summary>
    <p class="mut small">هر قابلیتی را که نمی‌خواهی خاموش کن؛ تغییرات بلافاصله ذخیره می‌شوند.</p>
    <div class="feat-grid">${FEATURE_META.map(([k, title, desc]) => `<label class="feat-item"><input type="checkbox" data-feat="${k}" ${feats[k] ? 'checked' : ''}><span><b>${esc(title)}</b><span class="mut small">${esc(desc)}</span></span></label>`).join('')}</div>
    <p><button class="auto-btn" id="setAuto">⚡ ذخیره و پردازش خودکار</button> <span id="autoSetMsg" class="mut small">${esc(autoStatus)}</span></p></details>
    <div class="panel"><h3>⚙ کلمه‌های هم‌معنی</h3>
    <p class="mut small">هر خط یک گروه، با «،» جدا شده. هر کلمه‌ی گروه جستجو شود، بقیه هم پیدا می‌شوند.</p>
    <textarea id="syn" rows="10">${esc(synText())}</textarea>
    <p><button class="pri" id="synSave">ذخیره</button> <button id="synReset">برگرداندن به پیش‌فرض</button> <span id="synMsg" class="mut small"></span></p></div>
    <div class="panel"><h3>💡 پیشنهاد هم‌معنی از خود متن</h3>
    <p><button id="sugGo" ${ix ? '' : 'disabled'}>پیدا کردن پیشنهادها</button></p><div id="sugBox"></div></div>
    <div class="panel"><h3>درباره</h3><p class="mut small">همه‌ی کار داخل همین صفحه انجام می‌شود و بدون اینترنت کار می‌کند. ذخیره‌سازی: ${db.ok ? 'حافظه‌ی همین مرورگر' : '<span class="err">در دسترس نیست</span>'}.</p></div>`;

  bindAiPanel();
  $('main').querySelectorAll('[data-feat]').forEach(chk => {
    chk.onchange = () => { feats[chk.dataset.feat] = chk.checked; saveFeats(); st.last = null; };
  });
  $('setAuto').onclick = () => runAllSmartPipelines($('autoSetMsg'));
  $('sugGo').onclick = async () => {
    const box = $('sugBox'); box.innerHTML = '<div class="bar"><i id="sugBar"></i></div>';
    const ignored = new Set(ls.get('sugIgnore', []));
    const list = (await suggestSynonyms(ix, syn, { onProgress: f => { const b = $('sugBar'); if (b) b.style.width = Math.round(f * 100) + '%'; } }))
      .filter(x => !ignored.has(x.a + '|' + x.b));
    const exHtml = x => x.ex.map(i => { const c = ix.chunks[i];
      return `<div class="ctx">${esc(c.file)}${c.ref ? ' — ' + esc(c.ref) : ''}: ${segHtml(snippet(c.text, tokens(x.a + ' ' + x.b, { pairs: false }), 30).segs)}</div>`; }).join('');
    box.innerHTML = list.length ? list.map((x, k) => `<div class="files"><div class="f"><span><b>${esc(x.a)}</b> ↔ <b>${esc(x.b)}</b> <span class="mut small">(${x.n.toLocaleString('fa')} جفت بند)</span></span>
        <button data-sx="${k}">نمونه</button><button data-sa="${k}">افزودن</button><button data-si="${k}">نه</button></div><div data-sex="${k}" hidden>${exHtml(x)}</div></div>`).join('')
      : '<p class="mut">پیشنهاد تازه‌ای پیدا نشد.</p>';
    box.querySelectorAll('[data-sx]').forEach(b => { b.onclick = () => { const e = box.querySelector(`[data-sex="${b.dataset.sx}"]`); e.hidden = !e.hidden; }; });
    box.querySelectorAll('[data-si]').forEach(b => { b.onclick = () => { const x = list[+b.dataset.si]; ls.set('sugIgnore', [...ignored, x.a + '|' + x.b]); b.closest('.files').hidden = true; }; });
    box.querySelectorAll('[data-sa]').forEach(b => { b.onclick = () => {
      const x = list[+b.dataset.sa], lines = $('syn').value.split('\n');
      const has = w => l => l.split(/[،,]/).map(v => v.trim()).includes(w);
      const i = lines.findIndex(l => !l.trim().startsWith('#') && (has(x.a)(l) || has(x.b)(l)));
      if (i >= 0) { const add = [x.a, x.b].filter(w => !has(w)(lines[i])); lines[i] = lines[i].replace(/\s*$/, '') + (add.length ? '، ' + add.join('، ') : ''); } else lines.push(`${x.a}، ${x.b}`);
      $('syn').value = lines.join('\n'); $('synSave').click(); b.textContent = 'اضافه شد ✓'; b.disabled = true;
    }; });
  };
  $('synSave').onclick = () => { ls.set('synonyms', $('syn').value); syn = parseSynonyms($('syn').value); st.last = null; $('synMsg').textContent = `ذخیره شد (${syn.size.toLocaleString('fa')} کلمه)`; };
  $('synReset').onclick = () => { if (!confirm('هم‌معنی‌ها به حالت پیش‌فرض برگردد؟')) return; try { localStorage.removeItem('synonyms'); } catch (e) {} renderSettings(); syn = parseSynonyms(synText()); st.last = null; };
}

function renderSettings() {
  document.body.classList.remove('home');
  renderSettingsView();
  if (phoneMode) fetchAiStatus(() => { if (route().k === 'set') refreshAiPanel(); });
}

// ---------------------------------------------------------------- شروع
async function init() {
  $('f2').onsubmit = e => { e.preventDefault(); doSearch($('q2').value); };
  $('goHome').onclick = () => go('');
  $('toolsBtn2').onclick = () => go('#tools');
  $('filesBtn2').onclick = () => go('#files'); $('setBtn2').onclick = () => go('#set');
  $('pick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('pickDir').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('pickDoc2Query').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { customD2Q = JSON.parse(await f.text()); ls.set('customDoc2Query', customD2Q); await runAllSmartPipelines($('autoToolsMsg')); }
    catch { alert('فایل JSON معتبر نیست.'); }
  };
  mergeDefaultSynonyms();
  $('main').innerHTML = '<p class="mut" style="text-align:center;margin-top:20vh">در حال بارگذاری فایل‌های ذخیره‌شده…</p>';
  if (!('DecompressionStream' in window)) { $('main').innerHTML = '<p class="err" style="margin-top:20vh">این مرورگر قدیمی است و نمی‌تواند فایل docx بخواند.</p>'; return; }
  const saved = await db.all();
  for (const rec of saved) {
    if (rec.ver !== CODE_VER && rec.data) {
      try { rec.chunks = chunkDoc(rec.title, await docxBlocks(rec.data.slice(0))); rec.ver = CODE_VER; await db.put(rec); } catch (e) { continue; }
    }
    files.push(rec);
  }
  files.sort((a, b) => a.title.localeCompare(b.title, 'fa'));
  rebuild(); render();
  if (phoneMode) fetchAiStatus(() => { if (!route().k) renderHome(); });
}
init();
