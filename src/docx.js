// خواندن docx داخل مرورگر بدون هیچ کتابخانه: ZIP خوان کوچک + DecompressionStream خود مرورگر

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** فایل‌های داخل ZIP که filter قبول کند: {نام: Uint8Array} */
export async function readZip(buffer, filter = () => true) {
  const u8 = new Uint8Array(buffer), dv = new DataView(buffer);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('فایل docx معتبر نیست (اگر .doc قدیمی است، در Word به‌صورت docx ذخیره‌اش کن)');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = {}, dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!filter(name)) continue;
    const data = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(data, data + csize);
    out[name] = method === 8 ? await inflateRaw(raw) : method === 0 ? raw.slice() : null;
  }
  return out;
}

const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');

function runText(xml) {
  let s = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g)) s += m[1] != null ? decode(m[1]) : m[2] === 'tab' ? ' ' : '\n';
  return s;
}

/** بلوک‌های بدنه به ترتیب: {type:'p', style, text} یا {type:'table', rows} */
export async function docxBlocks(buffer) {
  const z = await readZip(buffer, n => n === 'word/document.xml');
  if (!z['word/document.xml']) throw new Error('word/document.xml در فایل نبود');
  const xml = new TextDecoder().decode(z['word/document.xml']);
  const body = xml.slice(xml.indexOf('<w:body'), xml.lastIndexOf('</w:body>'));
  const blocks = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g)) {
    const x = m[0];
    if (x.startsWith('<w:tbl>')) {
      const rows = [];
      for (const tr of x.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)) {
        const cells = [...tr[0].matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)].map(tc => [...tc[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map(p => runText(p[0])).join(' ').trim());
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length) blocks.push({ type: 'table', rows });
      continue;
    }
    const st = (x.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || '';
    const text = runText(x);
    if (text.trim()) blocks.push({ type: 'p', style: st, text });
  }
  return blocks;
}
