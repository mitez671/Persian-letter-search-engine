// تست رابط کاربری فایل ساخته‌شده (dist) در یک «مرورگر شبیه‌سازی‌شده»: DOM ساده + IndexedDB در حافظه + hash
// اجرا: node test/ui.mjs [پوشه‌ی docx]
import fs from 'node:fs';
import vm from 'node:vm';

const DIR = process.argv[2] || '/sdcard/Download/programming/Dastoorolamal/';
const html = fs.readFileSync(new URL('../dist/bakhshnameh-search.html', import.meta.url), 'utf8');
const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
const bodyHtml = html.slice(html.indexOf('<body'), html.indexOf('<script>')).replace(/^<body[^>]*>/, '');

// ---------- DOM کوچک
const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);
const unent = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
class El {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.parent = null; this._html = ''; this.value = attrs.value != null ? unent(attrs.value) : ''; this.hidden = 'hidden' in attrs; this.disabled = 'disabled' in attrs; this.style = {}; this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = unent(v);
    const self = this; this.classList = { add: c => self._cls().add(c) && self._setCls(), remove: c => { const s = self._cls(); s.delete(c); self._setCls(s); }, toggle: (c, f) => { const s = self._cls(); (f ?? !s.has(c)) ? s.add(c) : s.delete(c); self._setCls(s); }, contains: c => self._cls().has(c) }; }
  _cls() { return new Set((this.attrs.class || '').split(/\s+/).filter(Boolean)); }
  _setCls(s = this._cls()) { this.attrs.class = [...s].join(' '); return true; }
  get id() { return this.attrs.id; }
  set innerHTML(h) { this._html = h; this.children = parse(h, this); }
  get innerHTML() { return this._html; }
  set textContent(t) { this._text = String(t); this.children = []; this._html = String(t); }
  get textContent() { return this._text ?? this.children.map(c => (typeof c === 'string' ? unent(c) : c.textContent)).join(''); }
  all() { const out = []; const walk = n => n.children.forEach(c => { if (typeof c !== 'string') { out.push(c); walk(c); } }); walk(this); return out; }
  matches(sel) {
    return sel.split(',').some(one => one.trim().split(/(?=[.#\[])/).every(p => {
      if (p.startsWith('#')) return this.attrs.id === p.slice(1);
      if (p.startsWith('.')) return this._cls().has(p.slice(1));
      const m = p.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/); if (m) return m[1] in this.attrs && (m[2] == null || unent(this.attrs[m[1]]) === m[2]);
      return this.tag === p;
    }));
  }
  querySelectorAll(sel) { return this.all().filter(e => e.matches(sel)); }
  querySelector(sel) { return this.all().find(e => e.matches(sel)) || null; }
  closest(sel) { let n = this; while (n && !(n.matches && n.matches(sel))) n = n.parent; return n; }
  click() { if (this.onclick) return this.onclick({ preventDefault() {} }); }
  focus() {} scrollIntoView() {} select() {} addEventListener() {}
}
function parse(h, parent) {
  const root = { children: [] }, stack = [root];
  for (const m of h.matchAll(/<!--[\s\S]*?-->|<\/(\w+)>|<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[1]) { for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === m[1]) { stack.length = i; break; } continue; }
    if (m[2]) { const attrs = {}; for (const a of (m[3] || '').matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
      const el = new El(m[2], attrs); el.parent = top.tag ? top : parent; top.children.push(el); if (!VOID.has(m[2])) stack.push(el); continue; }
    if (m[4]) top.children.push(m[4]);
  }
  return root.children;
}
const body = new El('body', { class: 'home' }); body.innerHTML = bodyHtml;
const byId = id => body.querySelector('#' + id);

// ---------- IndexedDB در حافظه (فقط همان چیزی که app لازم دارد)
const store = new Map(), vectorStore = new Map();
const fakeIDB = { open() {
  const request = {};
  setTimeout(() => {
    request.result = { objectStoreNames: { contains: () => false }, createObjectStore() {}, transaction() {
      const t = {};
      const op = result => { setTimeout(() => t.oncomplete?.()); return { result }; };
      t.objectStore = name => {
        const records = name === 'vectors' ? vectorStore : store;
        return {
          get: key => op(structuredClone(records.get(key))),
          getAll: () => op([...records.values()].map(v => structuredClone(v))),
          put: v => { records.set(v.name, structuredClone(v)); return op(); },
          delete: key => { records.delete(key); return op(); },
        };
      };
      return t;
    } };
    if (!fakeIDB.made) { fakeIDB.made = true; request.onupgradeneeded?.({ oldVersion: 0 }); }
    request.onsuccess?.();
  });
  return request;
} };

// ---------- پنجره
let hash = '';
const listeners = {}, lsData = {};
function makeWindow() {
  const w = { console, setTimeout, clearTimeout, Promise, Map, Set, JSON, Math, Date, Intl, URL, Blob, Response, TextDecoder, DecompressionStream, Uint8Array, DataView, ArrayBuffer, structuredClone, encodeURIComponent, decodeURIComponent,
    performance, indexedDB: fakeIDB, alert: m => console.log('  [alert]', m), confirm: () => true, prompt: () => null,
    navigator: { clipboard: { writeText: async t => { w.__clip = t; } } },
    localStorage: { getItem: k => (k in lsData ? lsData[k] : null), setItem: (k, v) => { lsData[k] = String(v); }, removeItem: k => { delete lsData[k]; } },
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); }, scrollTo() {},
    history: { back() { hash = w.__prev || ''; (listeners.hashchange || []).forEach(f => f()); } },
    document: { getElementById: byId, querySelectorAll: s => body.querySelectorAll(s), body } };
  w.location = {
    protocol: process.argv.includes('--phone-smoke') ? 'http:' : 'file:',
    hostname: process.argv.includes('--phone-smoke') ? '127.0.0.1' : '',
    get hash() { return hash ? '#' + hash.replace(/^#/, '') : ''; }, set hash(v) { w.__prev = hash; hash = String(v).replace(/^#/, ''); (listeners.hashchange || []).forEach(f => f()); } };
  w.AbortController = AbortController; w.crypto = crypto;
  w.window = w; return w;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 60000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await sleep(50); } };
const text = () => byId('main').textContent.replace(/\s+/g, ' ');
let fails = 0; const ok = (cond, msg) => { console.log(`${cond ? '✅' : '❌'} ${msg}`); if (!cond) fails++; };

// ---------- سناریو
const OLD = JSON.parse(script.match(/const OLD_SYNONYMS = (".*?");\n/)[1]);
lsData.synonyms = JSON.stringify(OLD + '\nکلمه‌ی خودم، واژه‌ی خودم');           // کاربری که فهرست قدیمی را ذخیره کرده بود + یک خط خودش
let win = makeWindow(); vm.createContext(win); vm.runInContext(script, win);
await until(() => /هیچ فایلی/.test(text()));
ok(body.classList.contains('home'), 'صفحه‌ی اول بدون فایل: پیام «هیچ فایلی» و دکمه‌ی افزودن');
ok(!!byId('homeDir'), 'دکمه‌ی «افزودن یک پوشه» در صفحه‌ی اول');
{ const sv = JSON.parse(lsData.synonyms);
  ok(!/^مرابحه، فروش اقساطی$/m.test(sv) && !/^تسهیلات، وام، اعتبار$/m.test(sv), 'گروه‌های اشتباه قدیمی از فهرست ذخیره‌شده حذف شدند');
  ok(/لیزینگ، شرط تملیک/.test(sv) && /وجه التزام، جریمه تاخیر/.test(sv), 'گروه‌های پایگاه جدید به فهرست ذخیره‌شده اضافه شدند');
  ok(/کلمه‌ی خودم، واژه‌ی خودم/.test(sv), 'خط خود کاربر ماند'); }

if (process.argv.includes('--phone-smoke')) {
  const b = fs.readFileSync(DIR);
  const doc = { name: 'demo-circular.docx', size: b.length, lastModified: 1,
    arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
  let embeddingCalls = 0;
  const connect = window => { window.fetch = async (path, options) => {
    if (process.env.BAKHSH_REAL_URL) return fetch(process.env.BAKHSH_REAL_URL + path, options);
    if (path === '/api/status') return Response.json({ chat: true, embedding: true, embeddingKey: 'smoke' });
    const body = JSON.parse(options.body);
    if (path === '/api/embeddings') {
      embeddingCalls++;
      return Response.json({ vectors: body.inputs.map(() => [1, 0, 1]) });
    }
    const source = body.sources.find(item => /(?:۱۹|١٩) روز/.test(item.text));
    return Response.json({ insufficient: false, claims: [{
      text: 'مهلت تمدید ۱۹ روز است.', source: source.key, quote: source.text.split('\n')[0],
    }] });
  }; };
  connect(win);
  byId('pick').onchange({ target: { files: [doc], value: '' } });
  await until(() => /بند — همه‌چیز/.test(text()));
  ok(store.size === 1, 'فایل ساختگی در مرورگر ذخیره شد');
  win.location.hash = '#files';
  await byId('indexLocal').click();
  ok(vectorStore.get(doc.name)?.vectors.length > 0, 'بردارهای فایل ذخیره شدند');
  // Index again and confirm the existing file vectors are reused.
  const callsBefore = embeddingCalls;
  await byId('indexLocal').click();
  ok(embeddingCalls === callsBefore && /آماده/.test(byId('indexStatus').textContent), 'ایندکس تکراری از ذخیرهٔ قبلی استفاده کرد');

  win.location.hash = '';
  byId('q1').value = 'مهلت تمدید ضمانت نامه آبی چند روز است؟';
  byId('f1').onsubmit({ preventDefault() {} });
  await until(() => byId('askLocal') && !byId('askLocal').disabled, 240000);
  ok(/(?:۱۹|١٩|19) روز/.test(byId('answerLocal').textContent) && !!byId('answerLocal').querySelector('details'),
    'سؤال فارسی خودکار همراه با نقل‌قول و متن کامل جواب داده شد');
  // Simulate closing and reopening the browser tab with the same IndexedDB.
  hash = '';
  for (const key of Object.keys(listeners)) delete listeners[key];
  body.innerHTML = bodyHtml;
  win = makeWindow(); connect(win); vm.createContext(win); vm.runInContext(script, win);
  await until(() => /بند — همه‌چیز/.test(text()));
  win.location.hash = '#files';
  const previous = embeddingCalls;
  await byId('indexLocal').click();
  ok(embeddingCalls === previous && /آماده/.test(byId('indexStatus').textContent), 'ایندکس پس از بازکردن دوبارهٔ صفحه در دسترس بود');
  await body.querySelector('[data-del]').click();
  ok(store.size === 0 && vectorStore.size === 0, 'حذف فایل، ایندکس همان فایل را هم پاک کرد');
  process.exit(fails ? 1 : 0);
}

const fileObjs = fs.readdirSync(DIR).filter(f => f.endsWith('.docx')).map(name => { const b = fs.readFileSync(DIR + name); return { name, size: b.length, lastModified: 1, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; });
fileObjs.forEach((f, i) => { f.webkitRelativePath = `بخشنامه‌ها/${i % 2 ? 'زیرپوشه/' : ''}${f.name}`; });
fileObjs.push({ name: 'notes.txt', webkitRelativePath: 'بخشنامه‌ها/notes.txt', size: 3, lastModified: 1, arrayBuffer: async () => new ArrayBuffer(3) });
fileObjs.push({ name: '~$ضمانت نامه.docx', webkitRelativePath: 'بخشنامه‌ها/~$ضمانت نامه.docx', size: 3, lastModified: 1, arrayBuffer: async () => new ArrayBuffer(3) });
fileObjs.push({ name: 'قدیمی.doc', webkitRelativePath: 'بخشنامه‌ها/قدیمی.doc', size: 3, lastModified: 1, arrayBuffer: async () => new ArrayBuffer(3) });
const t0 = Date.now();
byId('pickDir').onchange({ target: { files: fileObjs, value: '' } });
await until(() => /بند — همه‌چیز/.test(text()), 120000);
ok(/۴ فایل/.test(text()), `پوشه (با زیرپوشه): ۴ فایل اضافه شد؛ txt، فایل موقت ~$ و .doc کنار رفتند (${Date.now() - t0} ms)`);
ok(store.size === 4, 'فایل‌ها در IndexedDB ذخیره شدند');

byId('q1').value = 'حداکثر مدت تمدید ضمانت نامه'; byId('f1').onsubmit({ preventDefault() {} });
await until(() => /نتیجه/.test(text()));
const first = body.querySelector('.res');
ok(!body.classList.contains('home') && hash.startsWith('q='), 'جستجو: آدرس #q= و حالت نتیجه‌ها');
ok(first && /ماده ٣٥|ماده ٢٥/.test(first.textContent), `نتیجه‌ی اول: ${first && first.querySelector('.ttl').textContent.trim()}`);
ok(first.querySelectorAll('mark').length > 0, 'کلمه‌های سؤال برجسته شده‌اند');
ok(body.querySelectorAll('.res').length === 15, 'صفحه‌ی اول ۱۵ نتیجه');
ok(JSON.parse(lsData.recent || '[]')[0] === 'حداکثر مدت تمدید ضمانت نامه', 'جستجوی اخیر ذخیره شد');

first.querySelector('[data-act="full"]').click();
ok(!first.querySelector('.full').hidden && first.querySelector('.full').innerHTML.length > 20, 'متن کامل باز شد');
first.querySelector('[data-act="next"]').click();
ok(!first.querySelector('[data-ctx="next"]').hidden && first.querySelector('[data-ctx="next"]').textContent.length > 10, 'بند بعدی نشان داده شد');
await first.querySelector('[data-act="copy"]').click();
ok(/— ضمانت نامه/.test(win.__clip || ''), 'کپی با ذکر منبع');

const chips = body.querySelectorAll('[data-file]');
ok(chips.length >= 1, `فیلتر فایل‌ها: ${chips.map(c => c.textContent).join(' | ')}`);
const nBefore = (text().match(/([\d۰-۹٬,]+) نتیجه/) || [])[1];
chips[0].click();
const nAfter = (text().match(/([\d۰-۹٬,]+) نتیجه/) || [])[1];
ok(nBefore !== nAfter && body.querySelector('[data-file]').classList.contains('off'), `خاموش کردن یک فایل: ${nBefore} ← ${nAfter}`);
body.querySelector('[data-file]').click();
byId('perFile').click();
const perFileCounts = {}; body.querySelectorAll('.res').map(r => r.querySelector('.path')).forEach(p => { const f = p.textContent.split(' › ')[0]; perFileCounts[f] = (perFileCounts[f] || 0) + 1; });
ok(Object.keys(perFileCounts).length > 1 && Object.values(perFileCounts).every(n => n <= 3), `«از هر فایل ۳ نتیجه»: ${JSON.stringify(perFileCounts)}`);
byId('perFile').click();
const more = byId('more'); if (more) { more.click(); ok(body.querySelectorAll('.res').length === 30, 'نتیجه‌های بیشتر: ۳۰'); }

body.querySelector('.res').querySelector('[data-act="sim"]').click();
await until(() => /بند مبنا/.test(text()));
ok(/در بخشنامه‌های دیگر/.test(text()) && /٪ شباهت/.test(text()), `صفحه‌ی بندهای مشابه (${body.querySelectorAll('.res').length} بند)`);
win.history.back();
await until(() => /نتیجه/.test(text()) && !/بند مبنا/.test(text()));
ok(hash.startsWith('q='), 'برگشت به نتیجه‌ها');

byId('q2').value = 'qqqqzzz'; byId('f2').onsubmit({ preventDefault() {} });
ok(/نتیجه‌ای پیدا نشد/.test(text()), 'جستجوی بی‌نتیجه پیام می‌دهد');

// عبارت دقیق
byId('q2').value = '«استرداد کسور حسن انجام کار»'; byId('f2').onsubmit({ preventDefault() {} });
ok(/پشت‌سرهم/.test(text()) && body.querySelectorAll('.res').length >= 1, `عبارت دقیق: ${body.querySelectorAll('.res').length} نتیجه`);
byId('q2').value = '«ضمانت‌نامه حسن انجام کار»'; byId('f2').onsubmit({ preventDefault() {} });
ok(/این عبارت پشت‌سرهم پیدا نشد/.test(text()) && body.querySelector('a[href]'), 'عبارت ناموجود: پیام + لینک «بدون گیومه»');
// ارجاع مستقیم
byId('q2').value = 'ماده ۷۶ ضمانت نامه'; byId('f2').onsubmit({ preventDefault() {} });
const pnl = body.querySelector('.panel');
ok(pnl && /ارجاع مستقیم/.test(pnl.textContent) && pnl.querySelectorAll('.res').length === 1 && /مفقود/.test(pnl.textContent), 'ارجاع «ماده ۷۶ ضمانت نامه» ← یک بند، مستقیم');
ok(body.querySelectorAll('.res').length === 1, 'فقط ارجاع جستجو شده: نتیجه‌ی اضافه نمی‌آید');
byId('q2').value = 'ماده ۷۶'; byId('f2').onsubmit({ preventDefault() {} });
ok(body.querySelector('.panel').querySelectorAll('.res').length === 2, '«ماده ۷۶» بدون نام فایل ← از هر دو فایل');
// ماده‌ی مادر
byId('q2').value = 'تبصره کارمزد تمدید'; byId('f2').onsubmit({ preventDefault() {} });
const withParent = body.querySelectorAll('.res').find(r => r.querySelector('[data-act="parent"]'));
ok(!!withParent, 'نتیجه‌ی تبصره دکمه‌ی «ماده‌ی مادر» دارد');
if (withParent) { withParent.querySelector('[data-act="parent"]').click(); const pb = withParent.querySelector('[data-ctx="parent"]'); ok(!pb.hidden && /^ماده/.test(pb.textContent), `متن ماده‌ی مادر: ${pb.textContent.slice(0, 40)}`); }
// غلط تایپی
byId('q2').value = 'حداکثر مدت تمدد ضمانتنمه'; byId('f2').onsubmit({ preventDefault() {} });
ok(/ماده ٣٥|ماده ٢٥/.test(body.querySelector('.res').querySelector('.ttl').textContent), 'جستجو با غلط تایپی ← ماده ٣٥/٢٥');
// اصلاح غلط املایی و هم‌معنی
byId('q2').value = 'محلت بررسی اسناد'; byId('f2').onsubmit({ preventDefault() {} });
ok(/نتیجه برای مهلت \(به‌جای «محلت»\)/.test(text()) && /ماده ٣٢/.test(body.querySelector('.res').textContent), `«محلت» ← «مهلت»: ${body.querySelector('.fix') && body.querySelector('.fix').textContent.trim()}`);
byId('q2').value = 'صمانت نامه'; byId('f2').onsubmit({ preventDefault() {} });
ok(/به‌جای «صمانت»/.test(text()), '«صمانت» ← «ضمانت»');
byId('q2').value = 'لیزینگ'; byId('f2').onsubmit({ preventDefault() {} });
ok(/«لیزینگ» ← شرط تملیک/.test(text()) && /تملیک/.test(body.querySelector('.res').textContent), `هم‌معنی نشان داده شد: ${body.querySelector('.fix') && body.querySelector('.fix').textContent.trim()}`);

// پیشنهاد هم‌معنی
win.location.hash = '#set';
await byId('sugGo').click(); await until(() => byId('sugBox').querySelectorAll('[data-sa]').length > 0);
const sug = byId('sugBox').querySelectorAll('.f').map(f => f.textContent.replace(/\s+/g, ' ').trim().split(' (')[0]);
ok(sug.length > 5, `پیشنهادها: ${sug.slice(0, 6).join(' | ')}`);
ok(!sug.some(t => /شعبه/.test(t) && /موسسه|مؤسسه/.test(t)) && !sug.some(t => /اطلاعیه ↔ بخشنامه/.test(t)), 'جفت‌هایی که در پایگاه هست دوباره پیشنهاد نمی‌شوند (شعبه/مؤسسه اعتباری، اطلاعیه/بخشنامه)');
const k = sug.findIndex(t => /داین/.test(t) && /مشتری/.test(t));
ok(k >= 0, 'پیشنهاد «داین ↔ مشتری» هست');
if (k >= 0) { byId('sugBox').querySelector(`[data-sa="${k}"]`).click(); ok(/داین/.test(byId('syn').value) && /ذخیره شد/.test(byId('synMsg').textContent), 'افزودن پیشنهاد و ذخیره'); }

// بارگذاری دوباره‌ی صفحه: فایل‌ها از IndexedDB
hash = ''; for (const k of Object.keys(listeners)) delete listeners[k];
body.innerHTML = bodyHtml; win = makeWindow(); vm.createContext(win); const t1 = Date.now(); vm.runInContext(script, win);
await until(() => /بند — همه‌چیز/.test(text()));
ok(/۴ فایل/.test(text()), `بعد از بستن و باز کردن صفحه فایل‌ها سر جایشان‌اند (${Date.now() - t1} ms)`);

win.location.hash = '#set';
byId('syn').value = 'گم، مفقود'; byId('synSave').click();
ok(/ذخیره شد/.test(byId('synMsg').textContent), 'ذخیره‌ی هم‌معنی‌ها');
win.location.hash = '#files';
ok(!!byId('addDir'), 'دکمه‌ی «افزودن یک پوشه» در صفحه‌ی فایل‌ها');
const one = fileObjs[0];
const fileEntry = f => ({ isFile: true, file: (res) => res(f) });
const dirEntry = (kids) => ({ isFile: false, createReader: () => { let done = false; return { readEntries: res => { res(done ? [] : kids); done = true; } }; } });
const dropped = dirEntry([dirEntry([fileEntry(one)]), fileEntry({ name: 'x.pdf', size: 1, lastModified: 1, arrayBuffer: async () => new ArrayBuffer(1) })]);
await byId('drop').ondrop({ preventDefault() {}, dataTransfer: { items: [{ webkitGetAsEntry: () => dropped }], files: [] } });
await until(() => !/در حال خواندن/.test(text()));
ok(/۴ فایل/.test(text()), 'رها کردن پوشه (تودرتو): فایل تکراری جایگزین شد، تعداد همان ۴');
body.querySelector('[data-del]').click(); await sleep(100);
ok(store.size === 3 && /۳ فایل/.test(text()), 'حذف یک فایل');

console.log(fails ? `\n${fails} مورد ناموفق` : '\nهمه‌ی موارد درست بود');
process.exit(fails ? 1 : 0);
