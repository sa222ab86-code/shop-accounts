// تنزيل خط Tajawal (ترخيص OFL) إلى مجلد fonts ليُضمَّن في البرنامج ويعمل بدون إنترنت.
// آمن: لا يوقف البناء أبدًا؛ إذا فشل التنزيل يستخدم البرنامج خط Dubai / Segoe UI.
const https = require('https'), fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '..', 'fonts');
const W = { 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
const UA = 'Mozilla/5.0 (Macintosh; U; Intel Mac OS X 10_6_8; en-us) AppleWebKit/533.21.1 (KHTML, like Gecko) Version/5.0.5 Safari/533.21.1'; // متصفح قديم => يعيد TTF

const get = (url, headers = {}, redir = 5) => new Promise((res, rej) => {
  const rq = https.get(url, { headers }, r => {
    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && redir > 0) { r.resume(); return res(get(new URL(r.headers.location, url).href, headers, redir - 1)); }
    if (r.statusCode !== 200) { r.resume(); return rej(new Error('HTTP ' + r.statusCode)); }
    const c = []; r.on('data', d => c.push(d)); r.on('end', () => res(Buffer.concat(c)));
  });
  rq.on('error', rej);
  rq.setTimeout(20000, () => rq.destroy(new Error('timeout')));
});
const isTtf = b => b && b.length > 1000 && (b.readUInt32BE(0) === 0x00010000 || b.toString('latin1', 0, 4) === 'true' || b.toString('latin1', 0, 4) === 'OTTO');
function parseCss(css) {
  const o = {}, re = /@font-face\s*\{([^}]*)\}/g; let m;
  while ((m = re.exec(css))) { const w = (m[1].match(/font-weight:\s*(\d+)/) || [])[1], u = (m[1].match(/url\(([^)]+)\)/) || [])[1]; if (w && u) o[w] = u.replace(/['"]/g, ''); }
  return o;
}
const fileOf = w => path.join(DIR, 'Tajawal-' + W[w] + '.ttf');
const missing = () => Object.keys(W).filter(w => !fs.existsSync(fileOf(w)));
async function save(w, buf) { if (isTtf(buf)) { fs.writeFileSync(fileOf(w), buf); return true; } return false; }

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  if (!missing().length) { console.log('[fonts] خط Tajawal موجود.'); return; }
  console.log('[fonts] تنزيل خط Tajawal...');
  try {   // 1) Google Fonts
    const css = (await get('https://fonts.googleapis.com/css2?family=Tajawal:wght@' + Object.keys(W).join(';') + '&display=swap', { 'User-Agent': UA })).toString('utf8');
    const urls = parseCss(css);
    for (const w of missing()) if (urls[w]) { try { await save(w, await get(urls[w], { 'User-Agent': UA })); } catch (e) {} }
  } catch (e) { console.log('[fonts] تعذر Google Fonts: ' + e.message); }
  for (const w of missing()) {   // 2) GitHub (مستودع google/fonts)
    for (const base of ['https://raw.githubusercontent.com/google/fonts/main/ofl/tajawal/', 'https://github.com/google/fonts/raw/main/ofl/tajawal/']) {
      try { if (await save(w, await get(base + 'Tajawal-' + W[w] + '.ttf'))) break; } catch (e) {}
    }
  }
  const left = missing();
  console.log(left.length ? '[fonts] تنبيه: لم يُنزَّل ' + left.length + ' وزن؛ سيُستخدم الخط الاحتياطي. ضع الملفات يدويًا في مجلد fonts.' : '[fonts] تم تنزيل كل الأوزان.');
}
if (require.main === module) main().catch(e => console.log('[fonts] ' + e.message)).then(() => process.exit(0));
module.exports = { parseCss, isTtf };
