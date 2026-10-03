// بررسی پایگاه هم‌معنی‌ها روی فایل‌های واقعی: کدام عضوهای هر گروه در متن هست (و چند بند)
import fs from 'node:fs';
import { docxBlocks } from '../src/docx.js';
import { chunkDoc } from '../src/chunk.js';
import { buildIndex } from '../src/search.js';
import { tokens } from '../src/text.js';
const dir = process.argv.slice(2).find(a => !a.startsWith('-')) || '/sdcard/Download/programming/Dastoorolamal/', chunks = [];
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.docx'))) { const b = fs.readFileSync(dir + f); chunks.push(...chunkDoc(f.replace('.docx', ''), await docxBlocks(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))); }
const ix = buildIndex(chunks);
const rep = g => { const single = tokens(g, { pairs: false }), all = tokens(g); return single.length <= 1 ? single[0] : all.find(t => !single.includes(t)); };
let groups = 0, dead = [];
for (const line of fs.readFileSync(new URL('../src/synonyms.txt', import.meta.url), 'utf8').split('\n')) {
  if (!line.trim() || line.startsWith('#')) continue; groups++;
  const mem = line.split(/[،,]/).map(x => x.trim()).filter(Boolean).map(m => [m, ix.df.get(rep(m)) || 0]);
  const inDocs = mem.filter(([, n]) => n);
  if (!inDocs.length) dead.push(line);
  if (process.argv.includes('-v') || !inDocs.length) console.log(`${inDocs.length ? '  ' : '❌'} ${mem.map(([m, n]) => n ? `${m}(${n})` : `·${m}`).join('، ')}`);
}
console.log(`\n${groups} گروه؛ ${groups - dead.length} گروه حداقل یک عضوش در متن هست`);
