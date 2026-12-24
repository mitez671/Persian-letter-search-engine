// تبدیل بلوک‌های docx به «بند»های قابل جستجو با مسیر عنوان (فصل ← بخش ← ...)
import { clean, fixRtl } from './text.js';

const NUM = '[\\d٠-٩۰-۹]';
// شروع یک بند: «ماده ۵»، «تبصره ۲»، «۱-۴-»، «۱۲-»، «۳)»، «الف-»، «ب)»، تعریف «واژه: ...»
const CLAUSE = new RegExp(`^(ماده|تبصره|بند)\\s*${NUM}*|^${NUM}+(\\s*-\\s*${NUM}+)*\\s*[-–.)]|^(الف|ب|پ|ت|ث|ج|چ|ح|خ|د|ذ|ر|ز|ه|هـ|و|ی)\\s*[-–)]\\s`);
const DEF = /^[^:؛.،]{2,35}:\s+\S/;
const HEAD_WORD = /^(فصل|بخش|گام|مقدمه|پیوست|کلیات|تعاریف|ضمیمه)\b/;
const END = /[.:؛!?؟»)]\s*$/;

/** خط‌های بی‌ارزش: تکه‌های فهرست مطالب به شکل JSON، فقط عدد/علامت، تکرار سربرگ/پاورقی */
const junk = t => /^[\s{}\[\],"]+$|^"[^"]*"\s*:\s*/.test(t) || /^[\d٠-٩۰-۹\s.\-–/|()]+$/.test(t)
  || (t.match(/[.…]/g) || []).length > Math.max(12, t.length * 0.35);          // سطر فهرست مطالب با نقطه‌چین

/** عنوان واقعی؟ سبک Heading/Title یا خط کوتاه با کلمه‌ی عنوانی */
function headingLevel(style, t) {
  const m = /^Heading(\d)/i.exec(style || '');
  if (m) return +m[1];
  if (/^Title$/i.test(style || '')) return 1;
  if (t.length <= 90 && HEAD_WORD.test(t) && !END.test(t.replace(/:$/, ''))) return /^فصل/.test(t) ? 1 : 2;
  return 0;
}

/** سربرگ خراب PDF: همان کلمه‌ها یک بار هم وارونه در خط آمده‌اند (مثل «اعتبارات ... تارابتعا») */
const garbled = t => {
  if (/^(ماده|تبصره|بند|فصل|بخش)\b/.test(t)) return false;
  const flat = t.replace(/\s+/g, '');
  if (flat.length < 24 || flat.length > 140) return false;
  // فقط سربرگ‌های تکراری/وارونهٔ واقعی PDF (مثل «سیاستهاوضوابط...طباوضویاهتسیاس»)، نه متن عادی بخشنامه
  const rev = [...flat].reverse().join('');
  let hits = 0;
  for (let i = 0; i + 8 <= flat.length; i += 4) {
    const w = flat.slice(i, i + 8);
    if (w !== [...w].reverse().join('') && rev.includes(w)) {
      if (++hits >= 2) return true;
    }
  }
  return false;
};

export function chunkDoc(file, blocks) {
  // ۱) پاکسازی و حذف سربرگ/پاورقی‌های تکراری
  const items = [];
  const freq = new Map();
  for (const b of blocks) if (b.type === 'p') { const t = clean(b.text); if (t.length < 60) freq.set(t, (freq.get(t) || 0) + 1); }
  for (const b of blocks) {
    if (b.type === 'table') { items.push(b); continue; }
    for (const line of b.text.split('\n')) {
      let t = clean(line).replace(/\bJSON\s*جدول\s*شماره\s*[\d٠-٩۰-۹]+/gi, '').trim();   // باقی‌مانده‌ی تبدیل PDF
      if (!t || junk(t) || garbled(t) || (t.length < 60 && freq.get(t) > 4)) continue;
      t = fixRtl(t);
      items.push({ type: 'p', style: b.style, text: t });
    }
  }
  // ۲) چسباندن خط‌های شکسته (هر خط PDF یک پاراگراف شده) و ساختن بندها
  const chunks = [], path = [];
  let cur = null;
  const flush = () => { if (cur && cur.text.trim().length > 15) chunks.push(cur); cur = null; };
  const start = (text, kind = 'text') => { flush(); cur = { file, path: path.filter(Boolean).join(' ← '), text, kind }; };
  for (const it of items) {
    if (it.type === 'table') {
      flush();
      const rawRows = it.rows.map(r => r.map(c => fixRtl(clean(c))));
      const h0 = rawRows[0] || [];
      const looksReversed = h0.length >= 2 && (/^صفحه$/.test(h0[0]) || /^ردیف$/.test(h0[h0.length - 1]));
      const rows = looksReversed ? rawRows.map(r => [...r].reverse()) : rawRows;   // فقط اگر جدول وارونه بود برعکس می‌شود
      const head = rows[0];
      const isHead = head.every(c => c && c.length < 40 && !/^[\d٠-٩۰-۹]+$/.test(c));
      if (isHead && head.some(c => /^صفحه$/.test(c))) continue;                  // جدول فهرست مطالب
      const body = isHead ? rows.slice(1) : rows;
      body.forEach(r => {
        const text = r.map((c, i) => (isHead && head[i] ? `${head[i]}: ${c || '-'}` : c)).filter(Boolean).join(' | ');
        if (text.length > 10) chunks.push({ file, path: path.filter(Boolean).join(' ← '), text, kind: 'table' });
      });
      continue;
    }
    const t = it.text, lvl = headingLevel(it.style, t);
    if (lvl) {
      flush();
      path.length = Math.min(path.length, lvl - 1);
      while (path.length < lvl - 1) path.push('');
      path[lvl - 1] = t.replace(/:$/, '');
      continue;
    }
    if (CLAUSE.test(t) || (DEF.test(t) && (!cur || END.test(cur.text)))) { start(t, CLAUSE.test(t) ? 'clause' : 'def'); continue; }
    if (!cur) { start(t); continue; }
    if (cur.text.length > 1400 && END.test(cur.text)) { start(t); continue; }
    cur.text += (END.test(cur.text) ? '\n' : ' ') + t;
  }
  flush();
  // ۳) بندهای خیلی کوتاه به بند قبلی همان بخش می‌چسبند
  const out = [];
  for (const c of chunks) {
    const prev = out[out.length - 1];
    if (prev && c.kind === 'text' && prev.kind !== 'table' && c.text.length < 70 && prev.path === c.path && prev.text.length < 1200) prev.text += '\n' + c.text;
    else out.push(c);
  }
  // فرم‌ها و نمونه‌متن‌ها (جای خالی، «اینجانب»، امضا) در جستجو وزن کمتری می‌گیرند؛ تکه‌های فهرست مطالب حذف می‌شوند
  for (let i = out.length - 1; i >= 0; i--) {
    const t = out[i].text;
    if ((t.match(/صفحه/g) || []).length >= 5 && /فهرست/.test(t)) { out.splice(i, 1); continue; }
    if (out[i].kind === 'table' && /^[^|]{3,80}\|\s*[\d٠-٩۰-۹]{1,3}\s*$/.test(t)) { out.splice(i, 1); continue; }
    if ((t.match(/…/g) || []).length >= 2 || /اینجانب|این شرکت|مهر و امضا|امضاء? (و|ی) مهر|باسمه ?تعالی|عنوان نمونه|شماره صفحه|کاربرگ/.test(t)) out[i].form = true;
  }
  // شماره‌ی بند (برای ارجاع): اول متن
  out.forEach(c => { const m = c.text.match(/^((ماده|تبصره|بند)\s*[\d٠-٩۰-۹]+|[\d٠-٩۰-۹]+(-[\d٠-٩۰-۹]+)*-?|(الف|ب|پ|ج|د|ه|هـ|و)\s*[-)])/); if (m) c.ref = m[1].trim(); });
  return out;
}
