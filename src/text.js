// یکدست‌سازی متن فارسی و توکن‌سازی برای جستجو

const FA = '۰۱۲۳۴۵۶۷۸۹', AR = '٠١٢٣٤٥٦٧٨٩';

/** متن نمایشی: حروف «شکل نمایشی» (حاصل تبدیل PDF) به حروف عادی، ی/ک فارسی، بدون کشیده، فاصله‌های اضافه */
export function clean(s) {
  return String(s || '').normalize('NFKC')
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/ة/g, 'ه').replace(/ـ/g, '')
    .replace(/[ً-ٰٟ]/g, '')                       // اعراب
    .replace(/[‎‏‪-‮⁦-⁩]/g, '')    // نشانه‌های جهت
    .replace(/[ \t ]+/g, ' ').trim();
}

/** خطاهای رایج متن تبدیل‌شده از PDF راست‌به‌چپ: پرانتزهای وارونه و شماره‌گذاری معکوس (-٤-١ ← ١-٤-) */
export function fixRtl(s) {
  // اگر اولین پرانتز «)» است و بعدش «(» آمده، پرانتزهای این خط وارونه‌اند
  const a = s.indexOf(')'), b = s.indexOf('(');
  if (a >= 0 && (b < 0 || a < b) && /\)[^()]*\(/.test(s)) s = s.replace(/[()]/g, c => (c === '(' ? ')' : '('));
  s = s.replace(/^\s*-\s*((?:[\d٠-٩۰-۹]+\s*-\s*)+[\d٠-٩۰-۹]+)\s*/, (_, seq) => seq.split(/\s*-\s*/).reverse().join('-') + '- ');
  s = s.replace(/^(ماده|تبصره|بند)\s*[:\-–]\s*([\d٠-٩۰-۹]+)\s*[:\-–]?/, '$1 $2 -');           // «ماده :٧٦» ← «ماده ٧٦ -»
  s = s.replace(/([A-Za-z*_])\1{4,}/g, '…').replace(/[.…]{4,}/g, '…');                         // جای خالی فرم‌ها
  return s;
}

export const toLatinDigits = s => String(s).replace(/[۰-۹]/g, d => FA.indexOf(d)).replace(/[٠-٩]/g, d => AR.indexOf(d));

const STOP = new Set(('و در به از که این را با است برای آن یا تا بر هم نیز می شود شده باشد شد بود های ها ای یک هر کند کنند گردد گردیده ' +
  'نماید نمایند داده دارد دارند خواهد باید بین پس اگر چه چه‌ قبل بعد طبق مورد موارد ذیل فوق شرح جهت توسط همچنین لذا ولی اما نیست ' +
  'چی چیه چیست چگونه چطور چقدر کدام آیا کجا چرا کی وقتی میشه می‌شه هست هستند بفرمایید لطفا لطفاً من ما شما').split(' '));

/** ریشه‌یابی سبک: پسوندهای جمع و نسبت رایج */
export function stem(w) {
  if (w.length > 5) for (const suf of ['هایی', 'های', 'ها', 'ات', 'ترین', 'تر']) if (w.endsWith(suf) && w.length - suf.length >= 3) return w.slice(0, -suf.length);
  return w;
}

/** کلمه‌های قابل جستجو. نیم‌فاصله حذف می‌شود (ضمانت‌نامه = ضمانتنامه) و هر دو کلمه‌ی پشت سر هم یک‌بار به هم چسبیده هم ثبت می‌شوند (ضمانت نامه = ضمانتنامه) */
export function tokens(s, { pairs = true } = {}) {
  const words = toLatinDigits(clean(s)).toLowerCase().replace(/\u200c/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ی').replace(/ء/g, '')       // «تأخیر تأدیه» = «تاخیر تادیه»، «ازاء» = «ازا»
    .replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!STOP.has(w) && (w.length > 1 || /\d/.test(w))) out.push(stem(w));
    if (pairs && i + 1 < words.length && !STOP.has(w) && !STOP.has(words[i + 1]) && w.length > 1 && words[i + 1].length > 1 && !/\d/.test(w + words[i + 1]))
      out.push(stem(w + words[i + 1]));
    // «سرمایه در گردش» = «سرمایه درگردش»: کلمه‌ی «در» وسط دو کلمه، یک شکل چسبیده‌ی سه‌تایی هم می‌سازد
    if (pairs && words[i + 1] === 'در' && i + 2 < words.length && !STOP.has(w) && !STOP.has(words[i + 2]) && !/\d/.test(w + words[i + 2]))
      out.push(stem(w + 'در' + words[i + 2]));
  }
  return out;
}
