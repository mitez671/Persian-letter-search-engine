// تست هسته (همان کد مرورگر) روی فایل‌های واقعی: node test/core.mjs [پوشه]
import fs from 'node:fs';
import { docxBlocks } from '../src/docx.js';
import { chunkDoc } from '../src/chunk.js';
import { buildIndex, search, similar, snippet, parseSynonyms } from '../src/search.js';
const dir = process.argv[2] || '/sdcard/Download/programming/Dastoorolamal/';
const t0 = Date.now(), chunks = [];
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.docx'))) { const b = fs.readFileSync(dir + f); chunks.push(...chunkDoc(f.replace('.docx', ''), await docxBlocks(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))); }
const t1 = Date.now(), ix = buildIndex(chunks), syn = parseSynonyms(fs.readFileSync(new URL('../src/synonyms.txt', import.meta.url), 'utf8'));
console.log(`read+chunk ${chunks.length} in ${t1 - t0}ms, index ${Date.now() - t1}ms`);
const r = search(ix, 'حداکثر مدت تمدید ضمانت نامه', { synonyms: syn, top: 30 });
console.log('\nsearch top3:'); r.slice(0, 3).forEach(x => { const sn = snippet(x.chunk.text, x.matched); console.log(' -', x.chunk.file, x.chunk.ref || '', '|', (sn.head ? '… ' : '') + sn.segs.map(s => s.hit ? `[${s.w}]` : s.w).join('') + (sn.tail ? ' …' : '')); });
const t2 = Date.now(), sim = similar(ix, r[0].id, { top: 6 });
console.log(`\nsimilar to «${r[0].chunk.ref}» (${Date.now() - t2}ms, first call builds vectors):`);
sim.forEach(x => console.log(`  ${(x.sim * 100).toFixed(0)}%  ${x.chunk.file} | ${x.chunk.ref || ''} | ${x.chunk.text.slice(0, 80).replace(/\n/g, ' ')}`));
const t3 = Date.now(); similar(ix, r[1].id); console.log(`second similar call ${Date.now() - t3}ms`);
