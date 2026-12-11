const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, clipboard, Menu } = require('electron');
const { pathToFileURL } = require('url');
const { execFile } = require('child_process');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
if (!app.requestSingleInstanceLock()) app.quit();

let win, lastHash = '';
const S = { extraDir: '', last: 0 };                       // الإعدادات
const P = n => path.join(app.getPath('userData'), n);
const DATA = () => P('data.json'), BK = () => P('backups');
const dlg = async (fn, o) => { const r = await dialog[fn](win, o); try { win.focus(); win.webContents.focus(); } catch (e) {} return r; };
const rd = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return d; } };
// كتابة آمنة: ملف مؤقت ثم استبدال، مع الاحتفاظ بنسخة .bak من الإصدار السابق
const put = (p, t) => {   // كتابة آمنة: ملف مؤقت + fsync ثم استبدال، مع نسخة .bak من الإصدار السابق
  const x = p + '.tmp', fd = fs.openSync(x, 'w');
  try { fs.writeSync(fd, t); try { fs.fsyncSync(fd); } catch (e) {} } finally { fs.closeSync(fd); }
  try { if (fs.existsSync(p)) fs.copyFileSync(p, p + '.bak'); } catch (e) {}
  fs.renameSync(x, p);
};
const saveSet = () => { try { put(P('settings.json'), JSON.stringify(S)); } catch (e) {} };
const two = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const stamp = () => { const d = new Date(); return `${ymd(d)}_${two(d.getHours())}-${two(d.getMinutes())}`; };

// يحتفظ بكل نسخ آخر يومين، ثم بأحدث نسخة لكل يوم حتى 60 يومًا
function prune(dir) {
  let f; try { f = fs.readdirSync(dir).filter(n => /^backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.json$/.test(n)).sort().reverse(); } catch (e) { return; }
  const cut = ymd(new Date(Date.now() - 2 * 864e5)), days = new Set();
  f.forEach(n => {
    const d = n.slice(7, 17);
    if (d >= cut) return;
    if (days.has(d) || days.size >= 60) { try { fs.unlinkSync(path.join(dir, n)); } catch (e) {} } else days.add(d);
  });
}
function backupTo(dir, txt) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `backup-${stamp()}.json`);
  fs.writeFileSync(f, txt); prune(dir); return f;
}
function doBackup(force) {
  let txt; try { txt = fs.readFileSync(DATA(), 'utf8'); } catch (e) { return null; }
  try { if (!isData(JSON.parse(txt))) return null; } catch (e) { return null; }   // لا تنسخ ملفًا تالفًا
  const h = crypto.createHash('md5').update(txt).digest('hex');
  if (!force && h === lastHash) return null;
  let f = null;
  try { f = backupTo(BK(), txt); } catch (e) {}
  if (S.extraDir) try { backupTo(S.extraDir, txt); S.ext = Date.now(); } catch (e) {}
  if (S.gd && S.gd.refresh) {   // رفع تلقائي إلى Google Drive (في الخلفية)
    const p = gdUpload(txt).then(() => { S.ext = Date.now(); saveSet(); }).catch(e => { S.gd.err = e.message; saveSet(); });
    GDP = p; p.finally(() => { if (GDP === p) GDP = null; });
  }
  lastHash = h; S.last = Date.now(); saveSet(); return f;
}

// ---- Google Drive: ربط مباشر بحساب Google (OAuth) أو مجلد Google Drive على الجهاز ----
let GDP = null, quitting = false;
const GD = { token: null, exp: 0 };
const gdc = () => (S.gd = S.gd || {});
const enc = t => { try { if (safeStorage.isEncryptionAvailable()) return 'e:' + safeStorage.encryptString(t).toString('base64'); } catch (e) {} return 'p:' + Buffer.from(t).toString('base64'); };
const dec = s => { if (!s) return ''; try { return s.startsWith('e:') ? safeStorage.decryptString(Buffer.from(s.slice(2), 'base64')) : Buffer.from(s.slice(2), 'base64').toString(); } catch (e) { return ''; } };
async function gdToken() {
  const c = gdc(); if (!c.refresh) throw new Error('الحساب غير مربوط');
  if (GD.token && Date.now() < GD.exp - 60000) return GD.token;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.id, client_secret: dec(c.secret), refresh_token: dec(c.refresh), grant_type: 'refresh_token' }).toString() });
  const j = await r.json(); if (!r.ok) throw new Error(j.error_description || j.error || ('HTTP ' + r.status));
  GD.token = j.access_token; GD.exp = Date.now() + (j.expires_in || 3600) * 1000; return GD.token;
}
async function gdApi(url, opt = {}) {
  const t = await gdToken(), r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } });
  if (!r.ok) { let msg = ''; try { msg = (await r.json()).error.message; } catch (e) {} const er = new Error(msg || ('HTTP ' + r.status)); er.status = r.status; throw er; }
  return r;
}
const GDQ = 'https://www.googleapis.com/drive/v3/files';
async function gdFolder() {
  const c = gdc(); if (c.folder) return c.folder;
  const q = new URLSearchParams({ fields: 'files(id)', q: "name='ShopAccountsBackups' and mimeType='application/vnd.google-apps.folder' and trashed=false" });
  const j = await (await gdApi(GDQ + '?' + q)).json();
  if (j.files && j.files[0]) c.folder = j.files[0].id;
  else c.folder = (await (await gdApi(GDQ + '?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ShopAccountsBackups', mimeType: 'application/vnd.google-apps.folder' }) })).json()).id;
  saveSet(); return c.folder;
}
async function gdUpload(txt) {
  const up = async () => {
    const folder = await gdFolder(), b = 'bnd' + Date.now();
    const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: 'backup-' + stamp() + '.json', parents: [folder] })}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${txt}\r\n--${b}--`;
    await gdApi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: Buffer.from(body, 'utf8') });
  };
  try { await up(); } catch (e) { if (e.status === 404) { gdc().folder = ''; await up(); } else throw e; }
  try {   // الاحتفاظ بآخر 30 نسخة
    const folder = await gdFolder();
    const q = new URLSearchParams({ fields: 'files(id)', orderBy: 'createdTime desc', pageSize: '100', q: `'${folder}' in parents and trashed=false` });
    const j = await (await gdApi(GDQ + '?' + q)).json();
    for (const f of (j.files || []).slice(30)) await gdApi(GDQ + '/' + f.id, { method: 'DELETE' });
  } catch (e) {}
  const c = gdc(); c.last = Date.now(); c.err = ''; saveSet();
}
function findDriveFolder() {
  const out = [], tryP = p => { try { if (fs.existsSync(p) && fs.statSync(p).isDirectory()) out.push(p); } catch (e) {} };
  const home = require('os').homedir();
  ['Google Drive', 'My Drive'].forEach(n => tryP(path.join(home, n)));
  if (process.platform === 'win32') for (let c = 68; c <= 90; c++) { const L = String.fromCharCode(c) + ':\\'; ['My Drive', 'Google Drive'].forEach(n => tryP(L + n)); }
  return out;
}
ipcMain.handle('gd-folder', async () => {     // الطريقة الأسهل: مجلد Google Drive على الجهاز
  let base = findDriveFolder()[0];
  if (!base) {
    const r = await dlg('showOpenDialog', { title: 'اختر مجلد Google Drive على جهازك (مثل G:\\My Drive)', properties: ['openDirectory'] });
    if (r.canceled) return {}; base = r.filePaths[0];
  }
  S.extraDir = path.join(base, 'ShopAccountsBackups'); saveSet(); doBackup(true);
  return { dir: S.extraDir };
});
ipcMain.handle('gd-status', () => { const c = gdc(); return { connected: !!c.refresh, hasId: !!c.id, last: c.last || 0, err: c.err || '' }; });
ipcMain.handle('gd-connect', async (e, creds) => {
  const c = gdc();
  if (creds && creds.id) { c.id = String(creds.id).trim(); if (creds.secret) c.secret = enc(String(creds.secret).trim()); saveSet(); }
  if (!c.id || !c.secret) return { error: 'أدخل Client ID و Client Secret أولًا' };
  const http = require('http'), verifier = crypto.randomBytes(32).toString('base64url'),
    challenge = crypto.createHash('sha256').update(verifier).digest('base64url'), state = crypto.randomBytes(16).toString('hex');
  let redirect = '';
  return new Promise(resolve => {
    let timer;
    const srv = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/') { res.writeHead(404); return res.end(); }
      const done = (msg, out) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html dir="rtl"><body style="font-family:Tahoma,Arial;text-align:center;padding:60px"><h2>' + msg + '</h2><p>يمكنك إغلاق هذه الصفحة والعودة إلى البرنامج.</p></body></html>');
        srv.close(); clearTimeout(timer); resolve(out);
      };
      const code = u.searchParams.get('code');
      if (u.searchParams.get('error') || !code || u.searchParams.get('state') !== state) return done('تعذر الربط', { error: u.searchParams.get('error') || 'استجابة غير صالحة' });
      try {
        const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: c.id, client_secret: dec(c.secret), redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }).toString() });
        const j = await r.json(); if (!r.ok || !j.refresh_token) throw new Error(j.error_description || j.error || 'لم يُمنح تفويض دائم');
        c.refresh = enc(j.refresh_token); c.folder = ''; c.err = ''; GD.token = j.access_token; GD.exp = Date.now() + (j.expires_in || 3600) * 1000; saveSet();
        done('✅ تم ربط Google Drive بنجاح', { ok: true });
      } catch (ex) { done('تعذر الربط: ' + ex.message, { error: ex.message }); }
    });
    timer = setTimeout(() => { srv.close(); resolve({ error: 'انتهت مهلة تسجيل الدخول' }); }, 180000);
    srv.listen(0, '127.0.0.1', () => {
      redirect = 'http://127.0.0.1:' + srv.address().port;
      shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: c.id, redirect_uri: redirect, response_type: 'code',
        scope: 'https://www.googleapis.com/auth/drive.file', code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state }).toString());
    });
  });
});
ipcMain.handle('gd-disconnect', async () => {
  const c = gdc();
  try { const t = dec(c.refresh); if (t) await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), { method: 'POST' }); } catch (e) {}
  c.refresh = ''; c.folder = ''; c.err = ''; GD.token = null; saveSet(); return { ok: true };
});
ipcMain.handle('gd-upload-now', async () => {
  try { await gdUpload(fs.readFileSync(DATA(), 'utf8')); S.ext = Date.now(); saveSet(); return { ok: true }; } catch (e) { gdc().err = e.message; saveSet(); return { error: e.message }; }
});
ipcMain.handle('gd-list', async () => {
  try {
    const folder = await gdFolder();
    const q = new URLSearchParams({ fields: 'files(id,name,createdTime)', orderBy: 'createdTime desc', pageSize: '20', q: `'${folder}' in parents and trashed=false` });
    return { ok: true, files: (await (await gdApi(GDQ + '?' + q)).json()).files || [] };
  } catch (e) { return { error: e.message }; }
});
ipcMain.handle('gd-restore', async (e, id) => {
  if (locked()) return { error: 'البرنامج مقفل' };
  try {
    const d = JSON.parse(await (await gdApi(GDQ + '/' + encodeURIComponent(id) + '?alt=media')).text());
    if (!d || !Array.isArray(d.branches) || !Array.isArray(d.tx) || !Array.isArray(d.inv)) return { error: 'هذه النسخة غير صالحة' };
    doBackup(true); put(DATA(), JSON.stringify(d)); lastHash = ''; return { ok: true };
  } catch (e) { return { error: e.message }; }
});

// ---- قفل البرنامج برقم سري + استرداد ----
let UNLOCKED = false, fails = 0, nextTry = 0;
const hasPin = () => !!(S.pin && S.pin.hash);
const locked = () => hasPin() && !UNLOCKED;
const kdf = (pin, salt) => crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32).toString('hex');
const mkPin = pin => { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: kdf(pin, salt) }; };
const chk = (pin, o) => { if (!o) return false; try { return crypto.timingSafeEqual(Buffer.from(kdf(pin, o.salt), 'hex'), Buffer.from(o.hash, 'hex')); } catch (e) { return false; } };
const newCode = () => crypto.randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g).join('-');
const throttle = () => Date.now() < nextTry ? { wait: Math.ceil((nextTry - Date.now()) / 1000) } : null;
const fail = () => { fails++; if (fails >= 5) nextTry = Date.now() + Math.min(60, 2 ** (fails - 4)) * 1000; return { ok: false, left: Math.max(0, 5 - fails) }; };
ipcMain.handle('lock-status', () => ({ has: hasPin(), locked: locked(), auto: S.lockAuto || 0 }));
ipcMain.handle('lock-unlock', (e, pin) => {
  const t = throttle(); if (t) return t;
  if (chk(pin, S.pin)) { UNLOCKED = true; fails = 0; return { ok: true }; }
  return fail();
});
ipcMain.handle('lock-now', () => { if (hasPin()) UNLOCKED = false; return { ok: hasPin() }; });
ipcMain.handle('lock-set', (e, o) => {      // { old, pin, auto }
  o = o || {};
  if (locked()) return { error: 'البرنامج مقفل' };
  if (hasPin() && !chk(o.old, S.pin)) return { error: 'الرقم الحالي غير صحيح' };
  const pin = String(o.pin || '');
  if (pin === '') { delete S.pin; delete S.rec; S.lockAuto = 0; saveSet(); UNLOCKED = true; return { ok: true, removed: true }; }
  if (!/^\d{4,12}$/.test(pin)) return { error: 'الرقم السري من 4 إلى 12 خانة، أرقام فقط' };
  const code = newCode();
  S.pin = mkPin(pin); S.rec = mkPin(code.replace(/-/g, '')); S.lockAuto = Math.max(0, +o.auto || 0); saveSet(); UNLOCKED = true;
  return { ok: true, code };
});
ipcMain.handle('lock-auto', (e, m) => { if (!locked()) { S.lockAuto = Math.max(0, +m || 0); saveSet(); } return { ok: true }; });
// ---- استرداد عبر الدعم (رمز موقّع من المزوّد، لطلب واحد على هذا الجهاز) ----
let SUPN = null, SUPF = 0, SUPOK = 0;
ipcMain.handle('sup-req', () => { const L = require('./license'); SUPN = crypto.randomBytes(4).toString('hex').toUpperCase(); SUPF = 0; return L.machineCode() + '-' + SUPN.slice(0, 4) + '-' + SUPN.slice(4); });
ipcMain.handle('sup-verify', (e, code) => {
  const L = require('./license');
  if (!SUPN) return { ok: false, error: 'اطلب رمز طلب جديدًا' };
  if (SUPF >= 5) { SUPN = null; return { ok: false, error: 'محاولات كثيرة. اطلب رمز طلب جديدًا' }; }
  const v = L.verifyReset(code, L.machineCode(), SUPN);
  if (!v.ok) { SUPF++; return v; }
  SUPN = null; SUPOK = Date.now() + 10 * 60000; return { ok: true };
});
ipcMain.handle('sup-use', () => { const ok = Date.now() < SUPOK; SUPOK = 0; return ok; });
ipcMain.handle('sup-lock-reset', (e, pin) => {
  if (Date.now() >= SUPOK) return { error: 'انتهت صلاحية رمز الدعم. ابدأ من جديد' };
  if (!/^\d{4,12}$/.test(String(pin || ''))) return { error: 'الرقم السري من 4 إلى 12 خانة، أرقام فقط' };
  const code = newCode(); S.pin = mkPin(pin); S.rec = mkPin(code.replace(/-/g, '')); saveSet(); UNLOCKED = true; fails = 0; SUPOK = 0;
  return { ok: true, code };
});
ipcMain.handle('lock-recover', (e, o) => {   // { code, pin }
  o = o || {};
  const t = throttle(); if (t) return t;
  if (!hasPin()) return { error: 'لا يوجد قفل' };
  if (!chk(String(o.code || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase(), S.rec)) return fail();
  if (!/^\d{4,12}$/.test(String(o.pin || ''))) return { error: 'الرقم السري من 4 إلى 12 خانة، أرقام فقط' };
  const code = newCode();
  S.pin = mkPin(o.pin); S.rec = mkPin(code.replace(/-/g, '')); saveSet(); UNLOCKED = true; fails = 0;
  return { ok: true, code };
});

// ---- سلامة البيانات: استرجاع تلقائي إذا تلف الملف ----
const isData = d => !!d && typeof d === 'object' && Array.isArray(d.branches) && Array.isArray(d.tx) && Array.isArray(d.inv);
let NOTICE = '';
function loadData() {
  const p = DATA();
  if (!fs.existsSync(p)) return null;
  const d = rd(p, null);
  if (isData(d)) return d;
  const cands = [p + '.bak'];
  const files = [];
  for (const dir of [BK(), S.extraDir].filter(Boolean)) { try { fs.readdirSync(dir).filter(n => /^backup-.*\.json$/.test(n)).forEach(n => files.push(path.join(dir, n))); } catch (e) {} }
  files.sort((a, b) => path.basename(b).localeCompare(path.basename(a))).forEach(f => cands.push(f));
  const corrupt = path.join(path.dirname(p), 'data.corrupt-' + stamp() + '.json');
  try { fs.renameSync(p, corrupt); } catch (e) {}
  for (const c of cands) {
    const r = rd(c, null);
    if (isData(r)) {
      put(p, JSON.stringify(r)); lastHash = '';
      NOTICE = 'تم اكتشاف تلف في ملف البيانات، واستُعيدت آخر نسخة سليمة (' + path.basename(c) + '). حُفظ الملف التالف باسم ' + path.basename(corrupt) + '. راجع آخر عملياتك لأن العمليات بعد تلك النسخة قد تكون ناقصة.';
      return r;
    }
  }
  NOTICE = 'تعذر قراءة ملف البيانات ولا توجد نسخة سليمة. حُفظ الملف التالف باسم ' + path.basename(corrupt) + ' ويبدأ البرنامج فارغًا. يمكنك الاسترجاع من نسخة احتياطية في الإعدادات.';
  return null;
}
ipcMain.handle('data-notice', () => { if (locked()) return ''; const n = NOTICE; NOTICE = ''; return n; });

ipcMain.on('load-sync', e => { e.returnValue = locked() ? { __locked: true } : loadData(); });
ipcMain.handle('clip-read', () => String(clipboard.readText() || '').slice(0, 4000));
ipcMain.handle('clip-write', (e, t) => { clipboard.writeText(String(t || '').slice(0, 1000)); return true; });
let LIC = null;
const licState = () => (LIC || (LIC = require('./license').create(app.getPath('userData'), { dev: !app.isPackaged }))).status();
ipcMain.handle('lic-status', () => licState());
ipcMain.handle('lic-activate', (e, k) => { licState(); return LIC.activate(k); });
ipcMain.handle('lic-buy', () => { const u = licState().buy; if (/^https:\/\//.test(u || '')) { shell.openExternal(u); return true; } return false; });
ipcMain.handle('save', (e, d) => { if (locked() || licState().state === 'expired') return false; const t = typeof d === 'string' ? d : JSON.stringify(d); if (!t || t[0] !== '{') return false; put(DATA(), t); return true; });
ipcMain.handle('save-file', async (e, name, data) => {
  const r = await dlg('showSaveDialog', { defaultPath: name });
  if (r.canceled) return { ok: false };
  fs.writeFileSync(r.filePath, data, 'utf8'); return { ok: true, path: r.filePath };
});
ipcMain.handle('save-xlsx', async (e, name, model) => {
  try {
    const buf = require('./xlsx').buildXlsx(model || {});
    const r = await dlg('showSaveDialog', { defaultPath: name, filters: [{ name: 'Excel', extensions: ['xlsx'] }] });
    if (r.canceled) return { ok: false };
    fs.writeFileSync(r.filePath, buf); return { ok: true, path: r.filePath };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
ipcMain.handle('save-pdf', async (e, name, html) => {
  const r = await dlg('showSaveDialog', { defaultPath: name, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled) return { ok: false };
  const tmp = path.join(app.getPath('temp'), 'rep-' + Date.now() + '.html');
  let ff = '';
  [['ExtraLight', 200], ['Light', 300], ['Regular', 400], ['Medium', 500], ['Bold', 700], ['ExtraBold', 800], ['Black', 900]].map(([n, w]) => ['Tajawal-' + n + '.ttf', w]).forEach(([n, w]) => {
    const p = path.join(__dirname, 'fonts', n);
    if (fs.existsSync(p)) ff += `@font-face{font-family:AppFont;src:url("${pathToFileURL(p).href}");font-weight:${w}}`;
  });
  fs.writeFileSync(tmp, html.replace('/*FONTS*/', ff).replace(/<script[\s\S]*?<\/script>/gi, ''), 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await w.loadFile(tmp);
    const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize: 'A4' });
    fs.writeFileSync(r.filePath, pdf); shell.openPath(r.filePath);
    return { ok: true, path: r.filePath };
  } finally { w.destroy(); try { fs.unlinkSync(tmp); } catch (e) {} }
});
// ---- المشاركة: واتساب / تيليجرام / بريد / نسخ الملف ----
const copyFileToClipboard = p => new Promise(res => {
  if (process.platform !== 'win32') return res(false);
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:SHARE_FILE'],
    { env: { ...process.env, SHARE_FILE: p }, windowsHide: true }, err => res(!err));
});
ipcMain.handle('mail-code', async (e, to, code) => {
  to = String(to || '').trim(); code = String(code || '');
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to) || !/^[A-Za-z0-9-]{8,40}$/.test(code)) return { ok: false };
  const body = 'رمز استرداد الدخول إلى برنامج حسابات الفروع:\n\n' + code + '\n\nاحتفظ بهذه الرسالة في مكان آمن، ومن يملك الرمز يستطيع فتح البرنامج. احذفها بعد حفظ الرمز في مكان آخر إن أمكن.';
  try { await shell.openExternal('mailto:' + encodeURIComponent(to).replace('%40', '@') + '?subject=' + encodeURIComponent('رمز استرداد برنامج الحسابات') + '&body=' + encodeURIComponent(body)); return { ok: true }; } catch (err) { return { ok: false }; }
});
ipcMain.handle('share', async (e, kind, o) => {
  o = o || {};
  const p = String(o.path || '');
  if (!path.isAbsolute(p) || !fs.existsSync(p) || !/\.(pdf|csv|json|html|xlsx)$/i.test(p)) return { ok: false };
  if (kind === 'folder') { shell.showItemInFolder(p); return { ok: true }; }
  const copied = await copyFileToClipboard(p);          // يُنسخ الملف ليُلصق في المحادثة بـ Ctrl+V
  if (kind === 'copy') return { ok: copied, copied };
  const text = String(o.text || '').slice(0, 1500), phone = String(o.phone || '').replace(/\D/g, ''), q = encodeURIComponent(text);
  let url, web = null;
  if (kind === 'whatsapp') { url = `whatsapp://send?${phone ? 'phone=' + phone + '&' : ''}text=${q}`; web = `https://wa.me/${phone}?text=${q}`; }
  else if (kind === 'telegram') { url = `tg://msg?text=${q}`; web = `https://t.me/share/url?url=%20&text=${q}`; }
  else if (kind === 'mail') url = `mailto:?subject=${encodeURIComponent(String(o.subject || ''))}&body=${q}`;
  else return { ok: false };
  let fallback = false;
  if (kind !== 'mail' && !app.getApplicationNameForProtocol(url.slice(0, url.indexOf('//') + 2))) { url = web; fallback = true; }
  try { await shell.openExternal(url); } catch (err) { return { ok: false, copied }; }
  return { ok: true, copied, fallback };
});
// ---- تصدير عدة ملفات PDF دفعة واحدة (ملف لكل حساب) ----
async function htmlToPdf(html) {
  let ff = '';
  [['ExtraLight', 200], ['Light', 300], ['Regular', 400], ['Medium', 500], ['Bold', 700], ['ExtraBold', 800], ['Black', 900]].forEach(([n, w]) => {
    const p = path.join(__dirname, 'fonts', 'Tajawal-' + n + '.ttf');
    if (fs.existsSync(p)) ff += `@font-face{font-family:AppFont;src:url("${pathToFileURL(p).href}");font-weight:${w}}`;
  });
  const tmp = path.join(app.getPath('temp'), 'rep-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.html');
  fs.writeFileSync(tmp, html.replace('/*FONTS*/', ff).replace(/<script[\s\S]*?<\/script>/gi, ''), 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try { await w.loadFile(tmp); return await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageSize: 'A4' }); }
  finally { w.destroy(); try { fs.unlinkSync(tmp); } catch (e) {} }
}
ipcMain.handle('print-html', async (e, html, land) => {
  if (locked()) return { ok: false };
  let ff = '';
  [['ExtraLight', 200], ['Light', 300], ['Regular', 400], ['Medium', 500], ['Bold', 700], ['ExtraBold', 800], ['Black', 900]].forEach(([n, w]) => {
    const p = path.join(__dirname, 'fonts', 'Tajawal-' + n + '.ttf');
    if (fs.existsSync(p)) ff += `@font-face{font-family:AppFont;src:url("${pathToFileURL(p).href}");font-weight:${w}}`;
  });
  const tmp = path.join(app.getPath('temp'), 'prn-' + Date.now() + '.html');
  fs.writeFileSync(tmp, String(html || '').replace('/*FONTS*/', ff).replace(/<script[\s\S]*?<\/script>/gi, ''), 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await w.loadFile(tmp);
    return await new Promise(res => w.webContents.print({ silent: false, printBackground: true, landscape: !!land, pageSize: 'A4' }, (ok, why) => res({ ok, why })));
  } catch (err) { return { ok: false, why: String(err && err.message || err) }; }
  finally { try { w.destroy(); } catch (e2) {} try { fs.unlinkSync(tmp); } catch (e2) {} }
});
ipcMain.handle('save-pdfs', async (e, files) => {
  if (locked() || !Array.isArray(files) || !files.length) return { ok: false };
  const r = await dlg('showOpenDialog', { title: 'اختر المجلد لحفظ الملفات', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return { ok: false };
  const dir = r.filePaths[0]; let n = 0;
  for (const f of files) {
    const name = String((f && f.name) || 'report').replace(/[\\/:*?"<>|]/g, '_').replace(/\.html$/i, '') + '.pdf';
    fs.writeFileSync(path.join(dir, name), await htmlToPdf(String((f && f.html) || ''))); n++;
  }
  shell.openPath(dir);
  return { ok: true, dir, count: n };
});
ipcMain.handle('backup-now', async () => {
  doBackup(true);
  const r = await dlg('showOpenDialog', { title: 'اختر مجلد النسخة', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return { ok: true };
  try { const pth = backupTo(r.filePaths[0], fs.readFileSync(DATA(), 'utf8')); S.ext = Date.now(); S.snooze = 0; saveSet(); return { ok: true, path: pth }; } catch (e) { return { ok: false }; }
});
ipcMain.handle('bk-status', () => ({ ext: S.ext || 0, snooze: S.snooze || 0, extra: !!S.extraDir, gd: !!(S.gd && S.gd.refresh) }));
ipcMain.handle('bk-snooze', (e, days) => { S.snooze = Date.now() + Math.max(1, Math.min(30, +days || 3)) * 864e5; saveSet(); return true; });
ipcMain.handle('list-backups', () => {
  let files = [];
  try { files = fs.readdirSync(BK()).filter(n => /^backup-.*\.json$/.test(n)).sort().reverse().slice(0, 8).map(n => ({ name: n, size: fs.statSync(path.join(BK(), n)).size })); } catch (e) {}
  return { files, last: S.last, extra: S.extraDir };
});
ipcMain.handle('choose-extra-dir', async () => {
  const r = await dlg('showOpenDialog', { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return {};
  S.extraDir = r.filePaths[0]; saveSet(); doBackup(true); return { dir: S.extraDir };
});
ipcMain.handle('open-backup-dir', () => { fs.mkdirSync(BK(), { recursive: true }); return shell.openPath(BK()); });
ipcMain.handle('restore', async () => {
  if (locked()) return { error: 'البرنامج مقفل' };
  const r = await dlg('showOpenDialog', { properties: ['openFile'], defaultPath: BK(), filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled) return {};
  let d; try { d = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')); } catch (e) { return { error: 'الملف غير صالح' }; }
  if (!d || !Array.isArray(d.branches) || !Array.isArray(d.tx) || !Array.isArray(d.inv)) return { error: 'هذا الملف ليس نسخة صالحة' };
  doBackup(true);                       // نسخة أمان من البيانات الحالية قبل الاستبدال
  put(DATA(), JSON.stringify(d)); lastHash = ''; return { ok: true };
});

// ---- التحديث من GitHub Releases ----
let autoUpdater = null, UPD = { s: 'idle' };
try { autoUpdater = require('electron-updater').autoUpdater; } catch (e) {}
const send = s => { UPD = s; try { win && win.webContents.send('upd', s); } catch (e) {} };
const prefs = () => { try { return Object.assign({ autoUpd: true }, JSON.parse(fs.readFileSync(P('prefs.json'), 'utf8'))); } catch (e) { return { autoUpd: true }; } };
const setPrefs = o => { try { fs.writeFileSync(P('prefs.json'), JSON.stringify(Object.assign(prefs(), o))); } catch (e) {} };
ipcMain.handle('upd-pref-get', () => prefs().autoUpd !== false);
ipcMain.handle('upd-pref-set', (e, on) => { setPrefs({ autoUpd: !!on }); try { if (autoUpdater) autoUpdater.autoDownload = !!on; } catch (e2) {} return !!on; });
function initUpdater() {
  if (!autoUpdater || !app.isPackaged) return;
  autoUpdater.autoDownload = prefs().autoUpd !== false; autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => send({ s: 'checking' }));
  autoUpdater.on('update-available', i => send({ s: 'available', v: i.version }));
  autoUpdater.on('update-not-available', () => send({ s: 'none' }));
  autoUpdater.on('download-progress', p => send({ s: 'progress', p: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', i => send({ s: 'ready', v: i.version }));
  autoUpdater.on('error', e => send({ s: 'error', m: String((e && e.message) || e).slice(0, 200) }));
  const chk = () => { if (prefs().autoUpd !== false) autoUpdater.checkForUpdates().catch(() => {}); };
  setTimeout(chk, 8000); setInterval(chk, 4 * 3600e3);   // فحص عند التشغيل ثم كل 4 ساعات، ويُنزَّل التحديث تلقائيًا
}
ipcMain.handle('app-version', () => ({ v: app.getVersion(), packaged: app.isPackaged }));
ipcMain.handle('upd-state', () => UPD);
ipcMain.handle('upd-check', () => {
  if (prefs().autoUpd === false) return { ok: false, locked: true };
  if (!autoUpdater || !app.isPackaged) return { ok: false };
  return autoUpdater.checkForUpdates().then(() => ({ ok: true })).catch(e => ({ ok: false, m: e.message }));
});
ipcMain.handle('upd-download', () => autoUpdater.downloadUpdate().then(() => ({ ok: true })).catch(() => ({ ok: false })));
ipcMain.handle('upd-install', () => { doBackup(true); setImmediate(() => autoUpdater.quitAndInstall(true, true)); });

function createWindow() {
  win = new BrowserWindow({ width: 1280, height: 860, minWidth: 900, minHeight: 600, autoHideMenuBar: true, icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, devTools: !app.isPackaged } });
  win.webContents.on('context-menu', (e, p) => {   // قائمة نسخ/لصق بالزر الأيمن
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate([
      { label: 'قص', role: 'cut', enabled: p.isEditable && !!p.selectionText },
      { label: 'نسخ', role: 'copy', enabled: !!p.selectionText },
      { label: 'لصق', role: 'paste', enabled: p.isEditable },
      { type: 'separator' }, { label: 'تحديد الكل', role: 'selectAll' }
    ]).popup();
  });
  win.maximize();   // يملأ مساحة الشاشة ويبقى شريط المهام ظاهرًا
  win.on('focus', () => win.webContents.focus());
  win.loadFile('index.html');
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('file:')) e.preventDefault(); });
}
app.whenReady().then(() => {
  app.setAppUserModelId('com.shop.accounts');
  Object.assign(S, rd(P('settings.json'), {}));
  UNLOCKED = !hasPin();
  loadData();            // يستعيد تلقائيًا من آخر نسخة سليمة إن كان الملف تالفًا
  doBackup(false);
  setInterval(() => doBackup(false), 3600e3);
  createWindow();
  initUpdater();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', e => {
  doBackup(false);
  if (GDP && !quitting) {   // انتظر اكتمال رفع Google Drive (حتى 8 ثوانٍ) قبل الإغلاق
    quitting = true; e.preventDefault();
    Promise.race([GDP, new Promise(r => setTimeout(r, 8000))]).finally(() => app.quit());
  }
});
app.on('window-all-closed', () => app.quit());
