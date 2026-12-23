// ساختن یک فایل HTML تکی (بدون سرور؛ ماژول‌ها در file:// بارگذاری نمی‌شوند، پس همه در یک <script> می‌روند)
// اجرا: node build.mjs  →  dist/bakhshnameh-search.html
import fs from 'node:fs';

const dir = new URL('./src/', import.meta.url);
const read = f => fs.readFileSync(new URL(f, dir), 'utf8');
const strip = (src, name) => `// ===== ${name}\n` + src
  .replace(/^import\s[^;]*;\s*$/gm, '')
  .replace(/^export\s+\{[^}]*\};?\s*$/gm, '')
  .replace(/^export\s+(?=(async\s+)?function|const|let|class)/gm, '');

const js = [
  `const DEFAULT_SYNONYMS = ${JSON.stringify(read('synonyms.txt'))};`,
  `const OLD_SYNONYMS = ${JSON.stringify(read('synonyms.v1.txt'))};`,          // نسخه‌ی قبلی پیش‌فرض: خط‌هایی که کنار گذاشته شده‌اند
  ...['text.js', 'docx.js', 'chunk.js', 'search.js', 'enhancements.js', 'rag.js', 'app.js'].map(f => strip(read(f), f)),
].join('\n');
const html = read('template.html').replace('/*APP*/', () => `(() => {\n'use strict';\n${js}\n})();`);
fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
const out = new URL('./dist/bakhshnameh-search.html', import.meta.url);
fs.writeFileSync(out, html);
console.log(`${out.pathname} — ${(html.length / 1024).toFixed(0)} KB`);
