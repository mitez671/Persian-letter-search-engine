// ارزیابی جستجو: سؤال‌ها و بندهایی که باید در ۸ نتیجه‌ی اول باشند. node test/eval.mjs [فایل هم‌معنی]
import fs from 'node:fs';
import { join } from 'node:path';
import { docxBlocks } from '../src/docx.js';
import { chunkDoc } from '../src/chunk.js';
import { buildIndex, search, parseSynonyms } from '../src/search.js';
const dir = process.env.BAKHSH_TEST_DOCS || '/sdcard/Download/programming/Dastoorolamal/', chunks = [];
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.docx'))) { const b = fs.readFileSync(join(dir, f)); chunks.push(...chunkDoc(f.replace('.docx', ''), await docxBlocks(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))); }
const ix = buildIndex(chunks), syn = parseSynonyms(fs.readFileSync(process.argv.slice(2).find(a => !a.startsWith('-')) || new URL('../src/synonyms.txt', import.meta.url), 'utf8'));
const Q = JSON.parse(fs.readFileSync(new URL(process.env.EVAL || './eval.json', import.meta.url), 'utf8')); let hit = 0, tot = 0, rr = 0;
for (const { q, want } of Q) {
  const r = search(ix, q, { synonyms: syn, top: 8 }); const ranks = want.map(w => { const i = r.findIndex(x => new RegExp(w).test(x.chunk.text.replace(/‌/g, ''))); return i < 0 ? null : i + 1; });
  ranks.forEach(k => { tot++; if (k) { hit++; rr += 1 / k; } });
  if (process.argv.includes('-v')) console.log(`${ranks.map(k => k ? '#' + k : '❌').join(' ')}  ${q.slice(0, 60)}`);
}
console.log(`recall@8: ${hit}/${tot}   MRR: ${(rr / tot).toFixed(2)}`);
