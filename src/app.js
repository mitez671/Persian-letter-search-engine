// رابط کاربری موتور جستجو: بارگذاری فایل‌ها در همین صفحه، نگه‌داری در حافظه‌ی مرورگر (IndexedDB)، جستجو، بندهای مشابه
import { docxBlocks } from './docx.js';
import { chunkDoc } from './chunk.js';
import { buildIndex, search, similar, snippet, parseSynonyms, highlightTerms, parseQuery, findRefs, parentOf, suggestSynonyms, prepQuery } from './search.js';
import { tokens } from './text.js';

const CODE_VER = 2;                                  // با تغییر منطق تقسیم‌بندی بالا برود؛ فایل‌های ذخیره‌شده دوباره پردازش می‌شوند
const PAGE = 15, PER_FILE = 3;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const segHtml = segs => segs.map(s => (s.hit ? `<mark>${esc(s.w)}</mark>` : esc(s.w))).join('');
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* حالت خصوصی */ } } };

// ---------------------------------------------------------------- ذخیره‌ی فایل‌ها در مرورگر
const db = {
  h: null, ok: true,
  open() { return this.h || (this.h = new Promise((res, rej) => { const r = indexedDB.open('bakhshnameh-search', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'name' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); },
  async tx(mode, fn) { const d = await this.open(); return new Promise((res, rej) => { const t = d.transaction('files', mode); const out = fn(t.objectStore('files')); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); },
  async all() { try { return await this.tx('readonly', s => s.getAll()) || []; } catch (e) { this.ok = false; return []; } },
  async put(v) { try { await this.tx('readwrite', s => s.put(v)); } catch (e) { this.ok = false; } },
  async del(name) { try { await this.tx('readwrite', s => s.delete(name)); } catch (e) { this.ok = false; } },
};

// ---------------------------------------------------------------- وضعیت
let files = [], ix = null, syn = new Map();
const st = { q: '', off: new Set(ls.get('off', [])), perFile: ls.get('perFile', false), shown: PAGE, last: null };
const synText = () => ls.get('synonyms', DEFAULT_SYNONYMS);
/** فهرست ذخیره‌شده‌ی کاربر با پایگاه پیش‌فرض جدید هماهنگ می‌شود: گروه‌های تازه اضافه، گروه‌های کنارگذاشته‌ی قدیمی (اگر کاربر تغییرشان نداده) حذف؛ خط‌های خود کاربر می‌ماند */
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
  st.last = null;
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
  const isDoc = f => /\.docx$/i.test(f.name) && !f.name.startsWith('~$');      // ~$… فایل موقت باز بودن Word است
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

// ---------------------------------------------------------------- مسیریابی با # (دکمه‌ی برگشت مرورگر کار می‌کند)
const go = h => { if (location.hash === h) render(); else location.hash = h; };
const route = () => { const h = decodeURIComponent(location.hash.slice(1)); const [k, ...v] = h.split('='); return { k, v: v.join('=') }; };
window.addEventListener('hashchange', () => { st.shown = PAGE; render(); window.scrollTo(0, 0); });

function render() {
  const { k, v } = route();
  document.body.classList.toggle('home', !k || (!ix && k === 'q'));
  if (!ix && k !== 'files' && k !== 'set') return renderHome();
  if (k === 'q' && v.trim()) return renderResults(v);
  if (k === 'sim') return renderSimilar(+v);
  if (k === 'files') return renderFiles();
  if (k === 'set') return renderSettings();
  renderHome();
}

// ---------------------------------------------------------------- صفحه‌ی اول
function renderHome() {
  document.body.classList.add('home');
  const recent = ls.get('recent', []);
  const n = ix ? ix.N : 0;
  $('main').innerHTML = `<div class="hero"><h1>🔎 جستجو در بخشنامه‌ها</h1>
    <div class="mut small">${files.length ? `${files.length.toLocaleString('fa')} فایل، ${n.toLocaleString('fa')} بند — همه‌چیز فقط داخل همین مرورگر` : 'هیچ فایلی اضافه نشده'}</div>
    ${ix ? `<form class="sbox" id="f1"><input id="q1" placeholder="مثلاً: حداکثر مدت تمدید ضمانت‌نامه" autocomplete="off" autofocus><button aria-label="جستجو">🔎</button></form>
      <div class="mut small">نکته: <b>«عبارت دقیق»</b> داخل گیومه · <b>ماده ۷۶</b> یا <b>تبصره ۲ ماده ۳۶</b> (با نام فایل، مثلاً «ماده ۷۶ ضمانت نامه») · غلط تایپی هم پیدا می‌شود</div>
      ${recent.length ? `<div class="chips" style="justify-content:center">${recent.slice(0, 8).map(r => `<span class="chip" data-r="${esc(r)}">${esc(r)}</span>`).join('')}</div>` : ''}` : ''}
    <p>${files.length ? '' : '<b>برای شروع فایل‌های Word بخشنامه‌ها را اضافه کن:</b><br>'}
      <button class="${files.length ? '' : 'pri'}" id="homeAdd">📁 ${files.length ? 'مدیریت فایل‌ها' : 'افزودن فایل‌های docx'}</button>${files.length ? '' : ' <button id="homeDir">📂 افزودن یک پوشه</button>'} <button id="homeSet">⚙ تنظیمات</button></p>
    <div id="prog"></div>
    ${files.length ? '' : `<div class="drop" id="drop">فایل‌ها را اینجا رها کن</div><p class="mut small">فایل‌ها از روی دستگاه خوانده می‌شوند و جایی فرستاده نمی‌شوند.
      بعد از اولین بار در حافظه‌ی همین مرورگر می‌مانند و لازم نیست دوباره اضافه کنی.</p>`}</div>`;
  const f1 = $('f1'); if (f1) f1.onsubmit = e => { e.preventDefault(); doSearch($('q1').value); };
  document.querySelectorAll('[data-r]').forEach(c => { c.onclick = () => doSearch(c.dataset.r); });
  $('homeAdd').onclick = () => (files.length ? go('#files') : $('pick').click());
  $('homeSet').onclick = () => go('#set');
  const hd = $('homeDir'); if (hd) hd.onclick = () => $('pickDir').click();
  bindDrop($('drop'));
}

function doSearch(q) {
  q = q.trim(); if (!q) return;
  const recent = [q, ...ls.get('recent', []).filter(x => x !== q)].slice(0, 12); ls.set('recent', recent);
  go('#q=' + encodeURIComponent(q));
}

// ---------------------------------------------------------------- نتیجه‌ها
function runSearch(q) {
  if (st.last && st.last.q === q && st.last.ix === ix) return st.last;
  const t0 = performance.now();
  const all = search(ix, q, { synonyms: syn, top: 300 });
  const res = all.filter(r => r.score >= (all[0] ? all[0].score : 0) * 0.12);     // نتیجه‌های خیلی ضعیف (فقط یک کلمه‌ی عام مشترک) نمی‌آیند
  st.last = { q, ix, res, ms: performance.now() - t0 };
  return st.last;
}

function resultHtml(r, extra = '') {
  const c = r.chunk, sn = snippet(c.text, r.matched);
  const title = c.ref ? `${c.ref}${c.kind === 'table' ? ' (جدول)' : ''}` : (c.kind === 'table' ? 'ردیف جدول' : c.kind === 'def' ? 'تعریف' : c.text.split(/[.:؛\n]/)[0].slice(0, 70));
  const par = parentOf(ix, r.id), pc = par != null ? ix.chunks[par] : null;
  return `<div class="res" data-id="${r.id}">
    <div class="path">${esc(c.file)}${c.path ? ' › ' + esc(c.path) : ''}${pc ? ' › ' + esc(pc.ref) : ''}${c.ref ? ' › ' + esc(c.ref) : ''}</div>
    ${r.how ? `<div class="small" style="color:var(--ok)">↪ ارجاع مستقیم${r.how ? ' — ' + esc(r.how) : ''}</div>` : ''}
    <div class="ttl" data-act="full">${esc(title)}${c.form ? '<span class="tag f">نمونه‌فرم</span>' : ''}${extra}</div>
    <div class="snip">${sn.head ? '… ' : ''}${segHtml(sn.segs)}${sn.tail ? ' …' : ''}</div>
    ${pc ? `<div class="ctx" data-ctx="parent" hidden></div>` : ''}<div class="ctx" data-ctx="prev" hidden></div><div class="full" hidden></div><div class="ctx" data-ctx="next" hidden></div>
    <div class="acts">${pc ? `<button data-act="parent" title="تبصره/بند بدون ماده‌اش گمراه‌کننده است">${esc(pc.ref)} (ماده‌ی مادر)</button>` : ''}<button data-act="full">متن کامل</button><button data-act="prev">بند قبلی</button><button data-act="next">بند بعدی</button>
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

function directRefs(q) {
  const pq = parseQuery(q); if (!pq.refs.length) return { list: [], onlyRef: false };
  let rest = tokens(q, { pairs: false });
  for (const r of pq.refs) for (const t of tokens(r.text, { pairs: false })) rest = rest.filter(x => x !== t);
  const files = new Set(ix.chunks.map(c => c.file)), fileWords = rest.filter(t => [...files].some(f => tokens(f, { pairs: false }).includes(t)));
  const list = [], seen = new Set();
  for (const r of pq.refs) for (const x of findRefs(ix, r, fileWords)) if (!seen.has(x.id)) { seen.add(x.id); list.push({ chunk: ix.chunks[x.id], id: x.id, matched: tokens(r.text, { pairs: false }), how: x.how || r.text }); }
  return { list, onlyRef: rest.filter(t => !fileWords.includes(t)).length === 0 };
}

function renderResults(q) {
  $('q2').value = q;
  const { res, ms } = runSearch(q), pq = parseQuery(q), dr = directRefs(q);
  const counts = {}; res.forEach(r => { counts[r.chunk.file] = (counts[r.chunk.file] || 0) + 1; });
  let list = res.filter(r => !st.off.has(r.chunk.file) && !dr.list.some(d => d.id === r.id));
  if (st.perFile) { const seen = {}; list = list.filter(r => (seen[r.chunk.file] = (seen[r.chunk.file] || 0) + 1) <= PER_FILE); }
  const direct = dr.list.filter(r => !st.off.has(r.chunk.file));
  if (dr.onlyRef && direct.length) list = [];                            // فقط «ماده ۷۶» جستجو شده: همان ارجاع کافی است
  const shown = list.slice(0, st.shown), fileN = Object.keys(counts).length;
  const matched = new Map(res.map(r => [r.id, r.matched]));
  const directHtml = direct.length ? `<div class="panel"><h3>↪ ارجاع مستقیم (${direct.length.toLocaleString('fa')})</h3>${direct.map(r => resultHtml(r)).join('')}</div>`
    : pq.refs.length ? `<p class="mut small">«${esc(pq.refs.map(r => r.text).join('، '))}» در فایل‌ها پیدا نشد؛ نتیجه‌های جستجوی معمولی:</p>` : '';
  const phraseNote = pq.phrases.length ? `<p class="small">🔒 فقط بندهایی که ${pq.phrases.map(p => `«${esc(p)}»`).join(' و ')} را <b>پشت‌سرهم</b> دارند.
    ${res.length ? '' : `<br>این عبارت پشت‌سرهم پیدا نشد. <a href="#q=${encodeURIComponent(pq.text)}">بدون گیومه جستجو کن</a> (همه‌ی کلمه‌ها، نه لزوماً کنار هم).`}</p>` : '';
  const pqq = prepQuery(ix, pq.text, syn);
  const fixNote = pqq.fixes.length || pqq.via.length ? `<div class="fix">${pqq.fixes.length ? `🔤 نتیجه برای ${pqq.fixes.map(f => `<b>${esc(f.to)}</b> (به‌جای «${esc(f.from)}»)`).join('، ')}` : ''}
    ${pqq.via.length ? `<span class="mut small">${pqq.fixes.length ? ' · ' : ''}هم‌معنی: ${pqq.via.map(v => `«${esc((syn.labels && syn.labels.get(v.raw)) || v.raw)}» ← ${v.alt.map(a => esc((syn.labels && syn.labels.get(a)) || a)).join(' / ')}`).join('، ')}</span>` : ''}</div>` : '';
  $('main').innerHTML = fixNote + directHtml + phraseNote + `
    <div class="stats">${res.length && !(dr.onlyRef && direct.length) ? `${list.length.toLocaleString('fa')} نتیجه${st.off.size ? ` (از ${res.length.toLocaleString('fa')})` : ''} در ${fileN.toLocaleString('fa')} فایل — ${Math.max(1, Math.round(ms)).toLocaleString('fa')} میلی‌ثانیه` : ''}</div>
    ${res.length && !(dr.onlyRef && direct.length) ? `<div class="chips">${files.map(f => f.title).filter(t => counts[t]).map(t => `<span class="chip ${st.off.has(t) ? 'off' : 'on'}" data-file="${esc(t)}">${esc(t)} (${counts[t].toLocaleString('fa')})</span>`).join('')}
      <span class="chip ${st.perFile ? 'on' : ''}" id="perFile" title="برای دیدن شبیه‌ترین بندها از بخشنامه‌های مختلف">از هر فایل ${PER_FILE.toLocaleString('fa')} نتیجه</span></div>` : ''}
    ${shown.length ? shown.map(r => resultHtml(r)).join('') : dr.onlyRef && direct.length ? '' : pq.phrases.length ? '' : `<p>نتیجه‌ای پیدا نشد${st.off.size ? ' (بعضی فایل‌ها خاموش‌اند)' : ''}. کلمه‌ی دیگری امتحان کن یا آن کلمه را در ⚙ به کلمه‌های هم‌معنی اضافه کن.</p>`}
    ${list.length > st.shown ? `<button class="more" id="more">نتیجه‌های بیشتر (${(list.length - st.shown).toLocaleString('fa')})</button>` : ''}`;
  document.querySelectorAll('[data-file]').forEach(ch => { ch.onclick = () => { const t = ch.dataset.file; st.off.has(t) ? st.off.delete(t) : st.off.add(t); ls.set('off', [...st.off]); render(); }; });
  const pf = $('perFile'); if (pf) pf.onclick = () => { st.perFile = !st.perFile; ls.set('perFile', st.perFile); render(); };
  const more = $('more'); if (more) more.onclick = () => { st.shown += PAGE; renderResults(q); };
  direct.forEach(r => matched.set(r.id, r.matched));
  bindResults($('main'), id => matched.get(id) || []);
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

// ---------------------------------------------------------------- فایل‌ها
/** فایل‌های رهاشده؛ اگر پوشه رها شده باشد، همه‌ی فایل‌های داخلش (با زیرپوشه‌ها) */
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
    <p class="mut small">فایل‌های Word (docx) را اضافه کن. فقط داخل همین مرورگر خوانده و نگه‌داری می‌شوند و به هیچ جا فرستاده نمی‌شوند.
      فایلی با همان نام دوباره اضافه شود، نسخه‌ی قبلی جایگزین می‌شود.</p>
    <div class="drop" id="drop">➕ برای انتخاب فایل بزن، یا فایل‌ها (یا یک پوشه) را اینجا رها کن</div>
    <p><button id="addDir">📂 افزودن یک پوشه</button> <span class="mut small">همه‌ی فایل‌های docx داخل پوشه و زیرپوشه‌هایش اضافه می‌شوند</span></p><div id="prog"></div>
    ${!db.ok ? '<p class="err">این مرورگر اجازه‌ی ذخیره نمی‌دهد (مثلاً حالت خصوصی)؛ فایل‌ها با بستن صفحه پاک می‌شوند.</p>' : ''}
    <div class="files">${files.map(f => `<div class="f"><span>${esc(f.title)}</span><span class="mut small">${f.chunks.length.toLocaleString('fa')} بند · ${(f.size / 1048576).toFixed(1)} مگابایت</span>
      <button data-del="${esc(f.name)}">حذف</button></div>`).join('') || '<p class="mut">هنوز فایلی نیست.</p>'}</div>
    ${files.length ? `<p class="mut small">جمع: ${files.length.toLocaleString('fa')} فایل، ${total.toLocaleString('fa')} بند</p><p><button id="search">🔎 برو به جستجو</button> <button id="delAll">حذف همه</button></p>` : ''}</div>`;
  bindDrop($('drop'));
  $('addDir').onclick = () => $('pickDir').click();
  document.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => { if (!confirm(`«${b.dataset.del}» حذف شود؟`)) return;
    await db.del(b.dataset.del); files = files.filter(f => f.name !== b.dataset.del); rebuild(); render(); }; });
  const s = $('search'); if (s) s.onclick = () => go('');
  const d = $('delAll'); if (d) d.onclick = async () => { if (!confirm('همه‌ی فایل‌ها حذف شوند؟')) return; for (const f of files) await db.del(f.name); files = []; rebuild(); render(); };
}

// ---------------------------------------------------------------- تنظیمات
function renderSettings() {
  document.body.classList.remove('home');
  $('main').innerHTML = `<div class="panel"><h3>⚙ کلمه‌های هم‌معنی</h3>
    <p class="mut small">هر خط یک گروه، با «،» جدا شده. هر کلمه‌ی گروه جستجو شود، بقیه هم پیدا می‌شوند. اگر جستجویی نتیجه نداد چون بخشنامه کلمه‌ی دیگری به کار برده، آن را اینجا اضافه کن.</p>
    <textarea id="syn" rows="14">${esc(synText())}</textarea>
    <p><button class="pri" id="synSave">ذخیره</button> <button id="synReset">برگرداندن به پیش‌فرض</button> <span id="synMsg" class="mut small"></span></p></div>
    <div class="panel"><h3>💡 پیشنهاد هم‌معنی از خود متن</h3>
    <p class="mut small">در بندهای تقریباً یکسان (مثلاً یک حکم در دو بخشنامه) کلمه‌هایی که <b>جای هم</b> آمده‌اند پیدا می‌شوند؛ مثلاً «شعبه» در یکی و «مؤسسه اعتباری» در دیگری.
      همه‌شان هم‌معنی نیستند (مثل «جعاله/سلف» یا «بدهکار/بستانکار»)؛ نمونه را ببین و فقط درست‌ها را اضافه کن.</p>
    <p><button id="sugGo" ${ix ? '' : 'disabled'}>پیدا کردن پیشنهادها</button></p><div id="sugBox"></div></div>
    <div class="panel"><h3>درباره</h3><p class="mut small">همه‌ی کار داخل همین صفحه انجام می‌شود: خواندن فایل‌ها، پاکسازی متن (حروف و شماره‌های به‌هم‌ریخته‌ی فایل‌های تبدیل‌شده از PDF)،
      تقسیم به ماده و بند و تبصره، و جستجو. بدون اینترنت کار می‌کند. ذخیره‌سازی: ${db.ok ? 'حافظه‌ی همین مرورگر' : '<span class="err">در دسترس نیست</span>'}.</p></div>`;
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
      const i = lines.findIndex(l => !l.trim().startsWith('#') && (has(x.a)(l) || has(x.b)(l)));   // اگر یکی از دو کلمه در گروهی هست، دیگری به همان گروه
      if (i >= 0) { const add = [x.a, x.b].filter(w => !has(w)(lines[i])); lines[i] = lines[i].replace(/\s*$/, '') + (add.length ? '، ' + add.join('، ') : ''); } else lines.push(`${x.a}، ${x.b}`);
      $('syn').value = lines.join('\n'); $('synSave').click(); b.textContent = 'اضافه شد ✓'; b.disabled = true;
    }; });
  };
  $('synSave').onclick = () => { ls.set('synonyms', $('syn').value); syn = parseSynonyms($('syn').value); st.last = null; $('synMsg').textContent = `ذخیره شد (${syn.size.toLocaleString('fa')} کلمه)`; };
  $('synReset').onclick = () => { if (!confirm('هم‌معنی‌ها به حالت پیش‌فرض برگردد؟')) return; try { localStorage.removeItem('synonyms'); } catch (e) {} renderSettings(); syn = parseSynonyms(synText()); st.last = null; };
}

// ---------------------------------------------------------------- شروع
async function init() {
  $('f2').onsubmit = e => { e.preventDefault(); doSearch($('q2').value); };
  $('goHome').onclick = () => go('');
  $('filesBtn2').onclick = () => go('#files'); $('setBtn2').onclick = () => go('#set');
  $('pick').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('pickDir').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  mergeDefaultSynonyms();
  $('main').innerHTML = '<p class="mut" style="text-align:center;margin-top:20vh">در حال بارگذاری فایل‌های ذخیره‌شده…</p>';
  if (!('DecompressionStream' in window)) { $('main').innerHTML = '<p class="err" style="margin-top:20vh">این مرورگر قدیمی است و نمی‌تواند فایل docx بخواند. Chrome یا Firefox جدید را امتحان کن.</p>'; return; }
  const saved = await db.all();
  for (const rec of saved) {
    if (rec.ver !== CODE_VER && rec.data) {                              // نسخه‌ی جدید برنامه: دوباره پردازش از روی همان فایل ذخیره‌شده
      try { rec.chunks = chunkDoc(rec.title, await docxBlocks(rec.data.slice(0))); rec.ver = CODE_VER; await db.put(rec); } catch (e) { continue; }
    }
    files.push(rec);
  }
  files.sort((a, b) => a.title.localeCompare(b.title, 'fa'));
  rebuild(); render();
}
init();
