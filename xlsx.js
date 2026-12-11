// كاتب XLSX بدون أي مكتبات خارجية — يُنتج ملف Excel حقيقي (A4، من اليمين لليسار، أرقام حقيقية)
const zlib = require('zlib');

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

function zipFiles(files) {
  const parts = [], cen = []; let off = 0;
  for (const [name, content] of files) {
    const nb = Buffer.from(name, 'utf8'), raw = Buffer.from(content, 'utf8'), def = zlib.deflateRawSync(raw), crc = crc32(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(def.length, 18); h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, nb, def);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(def.length, 20); c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    cen.push(c, nb);
    off += 30 + nb.length + def.length;
  }
  const cd = Buffer.concat(cen), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

const xe = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colL = n => { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

const TONE = { in: '15803D', out: 'B91C1C' };

function buildXlsx(m) {
  // ── سجل الأنماط (يُبنى ديناميكياً) ──
  const fonts = ['<font><sz val="11"/><name val="Tahoma"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>'];
  const sym = m.cm === 'sar' ? ' "ر.س"' : (m.cm === 'txt' && m.cur ? ' "' + String(m.cur).replace(/"/g, '') + '"' : '');
  const numFmts = [[164, '#,##0.00' + sym + ';[Red]\\-#,##0.00' + sym], [165, '#,##0;[Red]\\-#,##0']];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const reg = (arr, x) => { let i = arr.indexOf(x); if (i < 0) { arr.push(x); i = arr.length - 1; } return i; };
  const cache = {};
  // d: {b:bold, sz, color, fill, h:'center'|'right'|'left', num:0|1|2, border, wrap}
  const style = d => {
    const k = JSON.stringify(d); if (cache[k] != null) return cache[k];
    const f = reg(fonts, `<font>${d.b ? '<b/>' : ''}<sz val="${d.sz || 11}"/>${d.color ? `<color rgb="FF${d.color}"/>` : ''}<name val="Tahoma"/></font>`);
    const fl = d.fill ? reg(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${d.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const bd = d.border ? 1 : 0, nf = d.num === 1 ? 164 : d.num === 2 ? 165 : 0;
    xfs.push(`<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${bd}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="${d.h || 'right'}" vertical="center"${d.wrap ? ' wrapText="1"' : ''}/></xf>`);
    return (cache[k] = xfs.length - 1);
  };

  const rows = []; const merges = []; const widths = [];
  let r = 0;
  const addRow = (cells, ht) => { rows.push({ r: ++r, cells, ht }); return r; };
  const bump = (c, len) => { widths[c] = Math.max(widths[c] || 8, Math.min(60, len)); };

  const ncol = Math.max(4, ...(m.sections || []).filter(s => s.head).map(s => s.head.length));
  const full = (text, d, ht) => { const cells = []; for (let c = 0; c < ncol; c++) cells.push({ c, v: c === 0 ? text : '', s: style(d) }); const n = addRow(cells, ht); if (ncol > 1) merges.push(`A${n}:${colL(ncol - 1)}${n}`); return n; };

  full(m.biz || 'اسم الشركة', { b: 1, sz: 16, color: 'FFFFFF', fill: '0F172A', h: 'center' }, 30);
  full(m.title + (m.rno ? '   |   رقم التقرير: ' + m.rno : ''), { b: 1, sz: 13, color: '0F172A', fill: 'E2E8F0', h: 'center' }, 24);
  if (m.sub) full(m.sub, { sz: 10, color: '64748B', h: 'center' });
  addRow([]);
  if (m.kpi && m.kpi.length) {
    const lab = [], val = [];
    m.kpi.forEach((k, i) => {
      lab.push({ c: i, v: k[0], s: style({ b: 1, sz: 10, color: '64748B', fill: 'F1F5F9', h: 'center', border: 1 }) });
      const col = k[2] === 'in' ? TONE.in : k[2] === 'out' ? TONE.out : (typeof k[1] === 'number' && k[1] < 0 ? TONE.out : '0F172A');
      val.push({ c: i, v: k[1], s: style({ b: 1, sz: 13, color: col, fill: 'F1F5F9', h: 'center', border: 1, num: k[2] === 'n' ? 2 : 1 }) });
      bump(i, String(k[0]).length * 1.4 + 4);
    });
    addRow(lab); addRow(val, 22); addRow([]);
  }
  for (const s of m.sections || []) {
    if (!s.rows || s.svg) continue;
    const tc = TONE[s.tone] || null;
    full(s.h, { b: 1, sz: 12, color: tc || '0F172A', h: 'right' }, 22);
    if (!s.rows.length) { addRow([{ c: 0, v: 'لا بيانات', s: style({ sz: 10, color: '94A3B8' }) }]); addRow([]); continue; }
    addRow(s.head.map((h, c) => { bump(c, String(h).length * 1.3 + 4); return { c, v: h, s: style({ b: 1, color: 'FFFFFF', fill: tc || '334155', h: 'center', border: 1, wrap: 1 }) }; }), 22);
    s.rows.forEach((row, ri) => {
      const zebra = ri % 2 ? 'F8FAFC' : null;
      addRow(row.map((v, c) => {
        const cc = s.cc && s.cc[c]; const col = cc === 'ti' ? TONE.in : cc === 'to' ? TONE.out : null;
        if (typeof v === 'number') {
          const cnt = /عدد|الأيام|^#$/.test(s.head[c] || '');
          bump(c, 16);
          return { c, v, s: style({ border: 1, h: 'center', num: cnt ? 2 : 1, color: col, fill: zebra }) };
        }
        const t = v == null ? '' : String(v); bump(c, t.length * 1.15 + 3);
        return { c, v: t, s: style({ border: 1, h: 'right', color: col, fill: zebra, wrap: 1 }) };
      }));
    });
    addRow([]);
  }
  addRow([{ c: 0, v: m.foot || ((m.biz || '') + ' — صدر من نظام حسابات الفروع'), s: style({ sz: 9, color: '94A3B8' }) }]);

  // ── XML ──
  const land = m.orient !== 'portrait';
  const sheetRows = rows.map(R => `<row r="${R.r}"${R.ht ? ` ht="${R.ht}" customHeight="1"` : ''}>${R.cells.map(c => {
    const ref = colL(c.c) + R.r;
    return typeof c.v === 'number' && isFinite(c.v) ? `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>` : `<c r="${ref}" s="${c.s}" t="inlineStr"><is><t xml:space="preserve">${xe(c.v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const cols = Array.from({ length: ncol }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(10, widths[i] || 12)}" customWidth="1"/>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView rightToLeft="1" workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${cols}</cols><sheetData>${sheetRows}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map(x => `<mergeCell ref="${x}"/>`).join('')}</mergeCells>` : ''}<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${land ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${numFmts.length}">${numFmts.map(n => `<numFmt numFmtId="${n[0]}" formatCode="${xe(n[1])}"/>`).join('')}</numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const sn = xe(String(m.sheet || 'تقرير').replace(/[\\\/\?\*\[\]:]/g, ' ').slice(0, 31) || 'تقرير');
  return zipFiles([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sn}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', styles],
    ['xl/worksheets/sheet1.xml', sheet]
  ]);
}

module.exports = { buildXlsx };
