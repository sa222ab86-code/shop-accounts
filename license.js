// ترخيص دفعة واحدة (مدى الحياة) + تجربة مجانية. التحقق دون إنترنت بتوقيع Ed25519.
// المفتاح العام فقط داخل البرنامج؛ المفتاح الخاص عندك أنت في مجلد seller-tools (لا يُرفع ولا يُشارَك).
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { execFileSync } = require('child_process');

// ===== إعداداتك =====
const TRIAL_DAYS = 14;                 // مدة التجربة المجانية بالأيام
const BUY_URL = '';                    // رابط الشراء (https://...) — اتركه فارغًا لإخفاء زر الشراء
const CONTACT = '';                    // نص التواصل يظهر للعميل، مثال: واتساب 9665XXXXXXXX
// ====================
const PUB = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA6dt8aQRADfXF2TH/Unm3VAnFYN/SfNwNqYBnwc1qPtA=
-----END PUBLIC KEY-----`;
const SEC = 'shop-accounts-trial-v1-8f3c1d';
const DAY = 86400000;

let MC = null;
function machineCode() {
  if (MC) return MC;
  let id = '';
  try {
    if (process.platform === 'win32') {
      const o = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { windowsHide: true, timeout: 4000 }).toString();
      const m = o.match(/MachineGuid\s+REG_SZ\s+(\S+)/); if (m) id = m[1];
    } else if (fs.existsSync('/etc/machine-id')) id = fs.readFileSync('/etc/machine-id', 'utf8').trim();
  } catch (e) {}
  if (!id) { try { id = os.hostname() + '|' + os.userInfo().username; } catch (e) { id = 'unknown'; } }
  const h = crypto.createHash('sha256').update('shop-accounts|' + id).digest('hex').slice(0, 16).toUpperCase();
  return (MC = h.match(/.{4}/g).join('-'));
}

const b64u = b => Buffer.from(b).toString('base64url');
function verifyKey(key, mc) {
  try {
    const [p, s] = String(key || '').trim().replace(/\s+/g, '').split('.');
    if (!p || !s) return { ok: false, error: 'صيغة المفتاح غير صحيحة' };
    const data = Buffer.from(p, 'base64url');
    if (!crypto.verify(null, data, PUB, Buffer.from(s, 'base64url'))) return { ok: false, error: 'مفتاح غير صالح' };
    const [v, name, m, issued] = data.toString('utf8').split('|');
    if (v !== 'v1') return { ok: false, error: 'إصدار مفتاح غير مدعوم' };
    if (m !== '*' && m !== (mc || machineCode())) return { ok: false, error: 'هذا المفتاح مخصص لجهاز آخر' };
    return { ok: true, name, machine: m, issued };
  } catch (e) { return { ok: false, error: 'مفتاح غير صالح' }; }
}

const mac = (s, l) => crypto.createHmac('sha256', SEC).update(s + '|' + l).digest('hex').slice(0, 32);
function rdTrial(f) { try { const o = JSON.parse(fs.readFileSync(f, 'utf8')); return o.h === mac(o.s, o.l) ? { s: +o.s, l: +o.l } : { bad: true }; } catch (e) { return fs.existsSync(f) ? { bad: true } : null; } }
function wrTrial(f, s, l) { try { fs.writeFileSync(f, JSON.stringify({ s, l, h: mac(s, l) })); } catch (e) {} }

// dir: مجلد بيانات التطبيق، home: مجلد ثانٍ لنسخة العلامة، now/dev للاختبار
function create(dir, opt = {}) {
  const files = [path.join(dir, 'trial.dat'), path.join(opt.home || os.homedir(), '.shopacc-t')];
  const licf = path.join(dir, 'lic.json');
  const status = () => {
    const now = opt.now ? opt.now() : Date.now(), mc = machineCode();
    const base = { machine: mc, buy: BUY_URL, contact: CONTACT, trialDays: TRIAL_DAYS };
    if (opt.dev) return { ...base, state: 'dev' };
    try { const k = JSON.parse(fs.readFileSync(licf, 'utf8')).k, v = verifyKey(k, mc); if (v.ok) return { ...base, state: 'licensed', name: v.name }; } catch (e) {}
    const r = files.map(rdTrial), ok = r.filter(x => x && !x.bad);
    let start, last;
    if (r.some(x => x && x.bad)) { start = 0; last = now; }
    else if (!ok.length) { start = now; last = now; }
    else { start = Math.min(...ok.map(x => x.s)); last = Math.max(...ok.map(x => x.l)); }
    const rolled = now < last - DAY;                       // رجوع بالتاريخ للخلف
    if (start) files.forEach(f => wrTrial(f, start, Math.max(now, last)));
    const used = start ? Math.floor((now - start) / DAY) : 9999, days = TRIAL_DAYS - used;
    if (!start || rolled || days <= 0) return { ...base, state: 'expired', days: 0 };
    return { ...base, state: 'trial', days };
  };
  const activate = key => {
    const v = verifyKey(key, machineCode());
    if (!v.ok) return v;
    try { fs.writeFileSync(licf, JSON.stringify({ k: String(key).trim().replace(/\s+/g, '') })); } catch (e) { return { ok: false, error: 'تعذر حفظ الترخيص' }; }
    return { ok: true, name: v.name };
  };
  return { status, activate };
}
// رمز استرداد الدعم: r1|جهاز|nonce|تاريخ — يصدره المزوّد بالمفتاح الخاص، ويصلح لطلب واحد على جهاز واحد
function verifyReset(code, mc, nonce) {
  try {
    const [p, s] = String(code || '').trim().replace(/\s+/g, '').split('.');
    if (!p || !s) return { ok: false, error: 'صيغة الرمز غير صحيحة' };
    const data = Buffer.from(p, 'base64url');
    if (!crypto.verify(null, data, PUB, Buffer.from(s, 'base64url'))) return { ok: false, error: 'رمز الاسترداد غير صحيح' };
    const [v, m, n, d] = data.toString('utf8').split('|');
    if (v !== 'r1' || m !== mc) return { ok: false, error: 'هذا الرمز لجهاز آخر' };
    if (n !== nonce) return { ok: false, error: 'الرمز لا يطابق هذا الطلب. اطلب رمزًا جديدًا' };
    if (Math.abs(Date.now() - Date.parse(d)) > 3 * DAY) return { ok: false, error: 'انتهت صلاحية الرمز' };
    return { ok: true };
  } catch (e) { return { ok: false, error: 'رمز الاسترداد غير صحيح' }; }
}
module.exports = { create, verifyKey, verifyReset, machineCode, TRIAL_DAYS };
