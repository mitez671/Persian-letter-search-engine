// تست قابلیت‌ها روی فایل‌های واقعی: عبارت دقیق، ارجاع مستقیم، غلط تایپی، نزدیکی، ماده‌ی مادر، پیشنهاد هم‌معنی
import fs from 'node:fs';
import { docxBlocks } from '../src/docx.js';
import { chunkDoc } from '../src/chunk.js';
import { buildIndex, search, parseQuery, findRefs, parentOf, fuzzyWords, suggestSynonyms, parseSynonyms, squash } from '../src/search.js';
const dir = process.argv[2] || '/sdcard/Download/programming/Dastoorolamal/', chunks = [];
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.docx'))) { const b = fs.readFileSync(dir + f); chunks.push(...chunkDoc(f.replace('.docx', ''), await docxBlocks(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))); }
const ix = buildIndex(chunks), syn = parseSynonyms(fs.readFileSync(new URL('../src/synonyms.txt', import.meta.url), 'utf8'));
let fails = 0; const ok = (c, m) => { console.log(`${c ? '✅' : '❌'} ${m}`); if (!c) fails++; };
const head = r => r ? `${r.chunk.file} | ${r.chunk.ref || ''} | ${r.chunk.text.slice(0, 70).replace(/\n/g, ' ')}` : '-';

// ۱) عبارت دقیق
const none = search(ix, '«ضمانت‌نامه حسن انجام کار»', { synonyms: syn, top: 300 });
ok(none.length === 0, 'عبارتی که پشت‌سرهم در متن نیست («ضمانت‌نامه حسن انجام کار»): ۰ نتیجه');
const p = search(ix, '«استرداد کسور حسن انجام کار»', { synonyms: syn, top: 300 });
ok(p.length > 0 && p.every(r => squash(r.chunk.text).includes(squash('استرداد کسور حسن انجام کار'))), `عبارت دقیق: ${p.length} بند، همه عبارت را پشت‌سرهم دارند`);
const loose = search(ix, 'استرداد کسور حسن انجام کار', { synonyms: syn, top: 300 });
ok(loose.length > p.length, `بدون گیومه بیشتر است (${loose.length} > ${p.length})`);

// ۲) ارجاع مستقیم
const q1 = parseQuery('تبصره ۲ ماده ۳۶ ضمانت نامه'); ok(q1.refs[0] && q1.refs[0].kind === 'تبصره' && q1.refs[0].parent === 36, `خواندن ارجاع: ${JSON.stringify(q1.refs)}`);
const m76 = findRefs(ix, { kind: 'ماده', n: 76 });
console.log('   ماده ۷۶ →', m76.map(x => head({ chunk: ix.chunks[x.id] })).join('\n              '));
ok(m76.length >= 1 && m76.every(x => /^ماده ٧٦/.test(ix.chunks[x.id].text)), `«ماده ۷۶»: ${m76.length} بند، در فایل‌های مختلف`);
const m76g = findRefs(ix, { kind: 'ماده', n: 76 }, ['ضمانت']);
ok(m76g.length === 1 && ix.chunks[m76g[0].id].file === 'ضمانت نامه', '«ماده ۷۶ ضمانت نامه» فقط همان فایل');
const t2 = findRefs(ix, { kind: 'تبصره', n: 2, parent: 36 }, ['ضمانت']);
console.log('   تبصره ۲ ماده ۳۶ →', t2.map(x => `${x.how} | ${head({ chunk: ix.chunks[x.id] })}`).join(' ; '));
ok(t2.length >= 1, 'تبصره‌ی یک ماده پیدا شد');

// ۳) غلط تایپی و صرف
for (const [typo, want] of [['ضمانتنمه', 'ضمانتنامه'], ['مرابهه', 'مرابحه'], ['اعتبارت', 'اعتبار'], ['تمدیدی', 'تمدید']]) {
  const f = fuzzyWords(ix, typo, { min: 0.42, top: 3 }); ok(f.some(([w]) => w.startsWith(want.slice(0, 4))), `غلط تایپی «${typo}» ← ${f.map(([w, s]) => `${w} (${s.toFixed(2)})`).join('، ')}`);
}
const ty = search(ix, 'حداکثر مدت تمدد ضمانتنمه', { synonyms: syn, top: 5 });
ok(/تمدید ضمانتنامه صرفا/.test(ty[0] && ty[0].chunk.text.replace(/‌/g, '')), `جستجو با دو غلط تایپی: ${head(ty[0])}`);

// ۴) ماده‌ی مادر
const tb = ix.chunks.findIndex((c, i) => /^تبصره/.test(c.ref || '') && c.file === 'ضمانت نامه' && parentOf(ix, i) != null);
const par = parentOf(ix, tb);
ok(parentOf(ix, ix.chunks.findIndex(c => /^ماده/.test(c.ref || ''))) === null, 'ماده خودش مادر ندارد');
ok(par != null && /^ماده/.test(ix.chunks[par].ref), `ماده‌ی مادرِ «${ix.chunks[tb].ref}» ← «${par != null ? ix.chunks[par].ref : '-'}»`);

// ۵) نزدیکی: «مهلت بررسی اسناد» — بندی که این سه کلمه را کنار هم دارد بالاتر
const pr = search(ix, 'مهلت بررسی اسناد', { synonyms: syn, top: 3 });
ok(/مهلت مقرر، نسبت به بررسی اسناد|مهلت.{0,20}بررسی.{0,20}اسناد/.test(pr[0].chunk.text), `نزدیکی: ${head(pr[0])}`);

// ۶) پیشنهاد هم‌معنی
const t0 = Date.now(), sg = await suggestSynonyms(ix, syn);
console.log(`   ${sg.length} پیشنهاد در ${Date.now() - t0} ms؛ ۱۲ تای اول:`);
sg.slice(0, 12).forEach(x => console.log(`     ${x.a} ↔ ${x.b}  (${x.n} جفت بند)`));
ok(sg.length > 0, 'پیشنهاد هم‌معنی تولید شد');
console.log(fails ? `\n${fails} مورد ناموفق` : '\nهمه درست بود');
