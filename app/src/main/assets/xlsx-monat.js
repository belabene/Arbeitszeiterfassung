/* xlsx-monat.js – trägt einen Monat aus der Arbeitszeit-App in die Jahres-Excel-Datei ein.
 * Arbeitet direkt auf dem XML der .xlsx, damit Formeln, Formate, Diagramm und Zusammenführungen erhalten bleiben.
 * Benötigt fflate (window.fflate bzw. require('fflate')).
 *
 * XlsxMonat.fill(xlsxBytes: Uint8Array, days: {[YYYY-MM-DD]: Day}, opts) -> { bytes, written, skipped, missing }
 *   Day = { start: ms, end: ms, pauseMin: number, pauseStart?: ms, soll?: number, note?: string }   // Arbeitstag
 *       | { absence: 'Urlaub'|'Krank'|…, note?: string }                           // Abwesenheit
 * Spalten der Zieldatei: B Datum, C Beginn, D Pausenbeginn, E Pausenende, F Ende, G Formel, H Soll, K Bemerkung.
 */
(function (root) {
  'use strict';
  const ff = root.fflate || (typeof require === 'function' ? require('fflate') : null);
  const COLS = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
  const colNum = c => c.split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const xmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = n => String(n).padStart(2, '0');

  // Excel-Datumszahl (Tage seit 30.12.1899) für ein lokales Datum
  function serial(y, m, d) { return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); }
  function keyFromSerial(n) { const d = new Date(Date.UTC(1899, 11, 30) + n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  // Uhrzeit (ms, lokal) -> Tagesbruchteil
  function frac(ms) { const d = new Date(ms); return (d.getHours() * 60 + d.getMinutes()) / 1440; }

  function findSheetPath(files) {
    const dec = p => ff.strFromU8(files[p]);
    const wb = dec('xl/workbook.xml');
    const rels = dec('xl/_rels/workbook.xml.rels');
    const sheets = [...wb.matchAll(/<sheet\b[^>]*?r:id="([^"]+)"[^>]*>/g)].map(m => m[1]);
    for (const rid of sheets) {
      const m = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`));
      if (m && /\/worksheet"/.test(m[0])) {
        const t = m[0].match(/Target="([^"]+)"/)[1].replace(/^\/?xl\//, '').replace(/^\//, '');
        return 'xl/' + t;
      }
    }
    throw new Error('Kein Tabellenblatt gefunden');
  }

  function sharedStrings(files) {
    const p = 'xl/sharedStrings.xml';
    if (!files[p]) return [];
    const x = ff.strFromU8(files[p]);
    return [...x.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join(''));
  }

  // Zelle in einer Zeile setzen (Stil s bleibt erhalten). value: null = leeren, number, {str}
  function setCell(rowXml, ref, value, style) {
    const re = new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</c>)`);
    const m = rowXml.match(re);
    let s = '';
    if (m) { const sm = m[0].match(/\ss="(\d+)"/); if (sm) s = ` s="${sm[1]}"`; }
    if (style != null) s = ` s="${style}"`;
    let cell;
    if (value === null || value === undefined || value === '') cell = `<c r="${ref}"${s}/>`;
    else if (typeof value === 'number') cell = `<c r="${ref}"${s}><v>${value}</v></c>`;
    else cell = `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(value.str)}</t></is></c>`;
    if (m) return rowXml.replace(m[0], cell);
    // Zelle fehlt: an der richtigen Spaltenposition einfügen
    const col = colNum(ref.replace(/\d+/g, ''));
    const cells = [...rowXml.matchAll(/<c r="([A-Z]+)\d+"(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/c>)/g)];
    const after = cells.find(c => colNum(c[1]) > col);
    if (after) return rowXml.replace(after[0], cell + after[0]);
    return rowXml.replace(/<\/row>$/, cell + '</row>').replace(/<row([^>]*)\/>$/, `<row$1>${cell}</row>`);
  }

  function setFormula(rowXml, ref, f, style) {
    const tmp = setCell(rowXml, ref, 0, style);
    return tmp.replace(new RegExp(`(<c r="${ref}"[^>]*>)<v>0</v></c>`), `$1<f>${f}</f></c>`);
  }

  function fill(bytes, days, opts = {}) {
    if (!ff) throw new Error('fflate fehlt');
    const files = ff.unzipSync(bytes);
    const sheetPath = findSheetPath(files);
    let xml = ff.strFromU8(files[sheetPath]);
    const ss = sharedStrings(files);
    const defaultPause = opts.pauseStart != null ? opts.pauseStart : 13 / 24; // 13:00
    const written = [], skipped = [];
    const wanted = new Set(Object.keys(days));
    const styleOf = (rowXml, ref) => { const m = rowXml.match(new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?\\ss="(\\d+)"`)); return m ? m[1] : null; };
    const work = {}, abs = {};
    for (const m of xml.matchAll(/<row r="(\d+)"[^>]*?>[\s\S]*?<\/row>/g)) {
      const r = m[1], rx = m[0];
      if (!work.C && new RegExp(`<c r="G${r}"[^>]*><f>\\(F${r}-C${r}`).test(rx)) for (const c of 'CDEFGHIJ') work[c] = styleOf(rx, c + r);
      if (!abs.C && new RegExp(`<mergeCell ref="C${r}:J${r}"/>`).test(xml)) for (const c of 'CDEFGHIJ') abs[c] = styleOf(rx, c + r);
    }
    let merges = (xml.match(/<mergeCells[^>]*>[\s\S]*?<\/mergeCells>/) || [''])[0];

    xml = xml.replace(/<row r="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (rowXml, r) => {
      const b = rowXml.match(new RegExp(`<c r="B${r}"[^>]*?(?:/>|>([\\s\\S]*?)</c>)`));
      if (!b || !b[1]) return rowXml;
      const v = b[1].match(/<v>([^<]+)<\/v>/);
      if (!v || /t="s"/.test(b[0])) return rowXml;
      const n = Number(v[1]);
      if (!(n > 40000 && n < 80000) || Math.floor(n) !== n) return rowXml;
      const key = keyFromSerial(n);
      if (!wanted.has(key)) return rowXml;
      wanted.delete(key);
      const day = days[key];
      let out = rowXml;
      // eine vorhandene Zusammenführung C:J dieser Zeile auflösen, wenn Zeiten eingetragen werden
      const mergeRe = new RegExp(`<mergeCell ref="C${r}:J${r}"/>`);
      if (day.absence) {
        out = setCell(out, `C${r}`, { str: day.absence }, abs.C);
        // wie in der Vorlage: Abwesenheit steht als Text über C:J, ohne Formel und ohne Soll
        for (const c of ['D', 'E', 'F', 'G', 'H', 'I', 'J']) out = setCell(out, `${c}${r}`, null, abs[c]);
        if (!mergeRe.test(merges)) {
          if (!merges) merges = '<mergeCells count="0"></mergeCells>';
          merges = merges.replace('</mergeCells>', `<mergeCell ref="C${r}:J${r}"/></mergeCells>`);
        }
      } else {
        const wasAbs = mergeRe.test(merges) || !new RegExp(`<c r="G${r}"[^>]*>\\s*<f>`).test(out);
        if (mergeRe.test(merges)) merges = merges.replace(mergeRe, '');
        if (wasAbs) for (const c of 'CDEFHIJ') out = setCell(out, `${c}${r}`, null, work[c]);
        const st = frac(day.start), en = frac(day.end);
        if (!new RegExp(`<c r="G${r}"[^>]*>\\s*<f>`).test(out)) out = setFormula(out, `G${r}`, `(F${r}-C${r}-(E${r}-D${r}))*24`, work.G);
        const p = (day.pauseMin || 0) / 1440;
        out = setCell(out, `C${r}`, st);
        out = setCell(out, `F${r}`, en);
        if (p > 0) {
          const want = day.pauseStart != null ? frac(day.pauseStart) : defaultPause;
          const ps = Math.min(Math.max(want, st), en - p);
          out = setCell(out, `D${r}`, Math.round(ps * 1440) / 1440);
          out = setCell(out, `E${r}`, Math.round((ps + p) * 1440) / 1440);
        } else {
          out = setCell(out, `D${r}`, null);
          out = setCell(out, `E${r}`, null);
        }
        // Soll: vorhandenen Wert der Datei behalten, sonst den aus der App eintragen
        const h = out.match(new RegExp(`<c r="H${r}"[^>]*>[\\s\\S]*?<v>([^<]*)</v>`));
        if (!h && day.soll != null) out = setCell(out, `H${r}`, day.soll);
      }
      if (day.note) out = setCell(out, `K${r}`, { str: day.note });
      written.push(key);
      return out;
    });

    // Zusammenführungen aktualisieren
    if (merges && !/<mergeCells/.test(xml)) xml = xml.replace('</sheetData>', '</sheetData>' + merges);
    else if (merges) {
      const cnt = (merges.match(/<mergeCell /g) || []).length;
      const newMerges = cnt ? merges.replace(/count="\d+"/, `count="${cnt}"`) : '';
      xml = xml.replace(/<mergeCells[^>]*>[\s\S]*?<\/mergeCells>/, newMerges);
    }
    // zwischengespeicherte Formelergebnisse entfernen, damit sie beim Öffnen neu berechnet werden
    xml = xml.replace(/(<f>[^<]*<\/f>|<f\b[^>]*\/>|<f\b[^>]*>[^<]*<\/f>)<v>[^<]*<\/v>/g, '$1');
    files[sheetPath] = ff.strToU8(xml);

    // Excel/LibreOffice beim Öffnen alles neu berechnen lassen
    let wb = ff.strFromU8(files['xl/workbook.xml']);
    if (/<calcPr\b/.test(wb)) wb = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, sl) => `<calcPr${a.replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${sl}>`);
    else wb = wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
    files['xl/workbook.xml'] = ff.strToU8(wb);

    for (const k of wanted) skipped.push(k);
    return { bytes: ff.zipSync(files, { level: 6 }), written, skipped, sheet: sheetPath, strings: ss.length };
  }

  root.XlsxMonat = { fill, serial, keyFromSerial };
  if (typeof module === 'object') module.exports = root.XlsxMonat;
})(typeof window !== 'undefined' ? window : globalThis);
