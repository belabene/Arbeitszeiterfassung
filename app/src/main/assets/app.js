'use strict';
const $ = s => document.querySelector(s);
const KEY = 'arbeitszeit.v1';
const MIN = 60000;
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const ABS_LABEL = { urlaub: 'Urlaub', krank: 'Krank' };

/* Datenmodell: entries, running, absences, settings{workHours[Mo..So], autoPause, urlaubJahr}.
   Ältere Sicherungen (settings.targetDay) werden übernommen: Mo–Fr = targetDay, Sa/So = 0. */
function normalize(d) {
  const src = d && typeof d === 'object' ? d : {};
  const s = { autoPause: 0, urlaubJahr: 30, ...(src.settings || {}) };
  if (!Array.isArray(s.workHours) || s.workHours.length !== 7) {
    const t = src.settings && src.settings.targetDay != null ? Number(src.settings.targetDay) || 0 : 8;
    s.workHours = [t, t, t, t, t, 0, 0];
  }
  return {
    entries: Array.isArray(src.entries) ? src.entries : [],
    running: src.running || null,
    absences: Array.isArray(src.absences) ? src.absences : [],
    settings: s
  };
}
let db = load();
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.entries)) return normalize(d);
  } catch (e) {}
  return normalize({});
}
function save() { localStorage.setItem(KEY, JSON.stringify(db)); }

/* ---------- Hilfsfunktionen ---------- */
const pad = n => String(n).padStart(2, '0');
const fmtHM = ms => { const m = Math.max(0, Math.round(ms / MIN)); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
const fmtHMS = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const fmtTime = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const fmtDE = t => new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const monthKey = t => dayKey(t).slice(0, 7);
const keyToMs = k => new Date(k + 'T12:00').getTime();
const dayStartOf = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const nextDay = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); };
const toLocalInput = t => { const d = new Date(t); return `${dayKey(t)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const netMs = e => e.end - e.start - (e.pauseMin || 0) * MIN;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const signed = ms => (ms >= 0 ? '+' : '−') + fmtHM(Math.abs(ms));
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
function startOfWeek(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); }
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200); }

/* Soll und Abwesenheit je Tag */
const sollOn = t => (Number(db.settings.workHours[(new Date(t).getDay() + 6) % 7]) || 0) * 60 * MIN;
const absenceOn = t => { const k = dayKey(t); return db.absences.find(a => k >= a.from && k <= a.to) || null; };
const monthAbsences = m => db.absences.filter(a => a.from.slice(0, 7) <= m && a.to.slice(0, 7) >= m);
/* Tagesbeginne aller Tage zwischen zwei Datums-Strings (YYYY-MM-DD, inklusive) */
function keyRange(from, to) {
  const out = [];
  if (!from || !to) return out;
  const [y, m, d] = from.split('-').map(Number);
  let cur = new Date(y, m - 1, d);
  for (let i = 0; i < 400 && dayKey(cur.getTime()) <= to; i++) {
    out.push(cur.getTime());
    cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
  }
  return out;
}
const workdaysIn = (from, to) => keyRange(from, to).filter(t => sollOn(t) > 0).length;
/* Tagesbilanz: an Urlaubs-/Kranktagen gilt das Soll als gutgeschrieben (mindestens), echte Arbeit zählt zusätzlich nur, wenn sie größer ist. */
function dayStat(t) {
  const from = dayStartOf(t), to = nextDay(from);
  const ist = sumRange(from, to);
  const soll = sollOn(from);
  const absence = absenceOn(from);
  const credit = absence && soll ? Math.max(ist, soll) : ist;
  return { from, ist, soll, absence, credit, saldo: credit - soll };
}

function runningNet(now = Date.now()) {
  const r = db.running; if (!r) return 0;
  const paused = r.pauseMs + (r.pauseStart ? now - r.pauseStart : 0);
  return now - r.start - paused;
}

/* ---------- Stempeluhr ---------- */
function startWork() {
  db.running = { start: Date.now(), pauseMs: 0, pauseStart: null, project: $('#project').value.trim(), note: $('#note').value.trim() };
  save(); render(); toast('Gestartet');
}
function togglePause() {
  const r = db.running; if (!r) return;
  if (r.pauseStart) { r.pauseMs += Date.now() - r.pauseStart; r.pauseStart = null; }
  else r.pauseStart = Date.now();
  save(); render();
}
function stopWork() {
  const r = db.running; if (!r) return;
  const end = Date.now();
  if (r.pauseStart) { r.pauseMs += end - r.pauseStart; r.pauseStart = null; }
  let pauseMin = Math.round(r.pauseMs / MIN);
  const auto = Number(db.settings.autoPause) || 0;
  if (!pauseMin && auto && end - r.start > 6 * 60 * MIN) pauseMin = auto;
  db.entries.push({
    id: newId(),
    start: r.start, end, pauseMin,
    project: $('#project').value.trim() || r.project, note: $('#note').value.trim() || r.note
  });
  db.running = null; $('#note').value = '';
  save(); render(); toast('Gespeichert: ' + fmtHM(end - r.start - pauseMin * MIN) + ' Std.');
}

/* ---------- Anzeige ---------- */
function sumRange(from, to, includeRunning = true) {
  let s = db.entries.filter(e => e.start >= from && e.start < to).reduce((a, e) => a + netMs(e), 0);
  if (includeRunning && db.running && db.running.start >= from && db.running.start < to) s += runningNet();
  return s;
}
function renderTimer() {
  const r = db.running, now = Date.now();
  const st = $('#status'), b = $('#btnMain'), p = $('#btnPause');
  if (r) {
    const paused = !!r.pauseStart;
    st.textContent = paused ? 'Pause' : 'Arbeitszeit läuft';
    st.className = 'status ' + (paused ? 'pause' : 'run');
    $('#elapsed').textContent = fmtHMS(runningNet(now));
    $('#since').textContent = 'seit ' + fmtTime(r.start) + ' Uhr';
    b.textContent = 'Stopp'; b.classList.add('stop');
    p.hidden = false; p.textContent = paused ? 'Weiter' : 'Pause';
  } else {
    st.textContent = 'Nicht gestartet'; st.className = 'status';
    $('#elapsed').textContent = '00:00:00';
    const ta = absenceOn(now);
    $('#since').textContent = ta ? `${ABS_LABEL[ta.type]} heute` : ' ';
    b.textContent = 'Start'; b.classList.remove('stop'); p.hidden = true;
  }
  const d = new Date(now);
  const day0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const mon0 = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const mon1 = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  const wk0 = startOfWeek(now);
  $('#sumToday').textContent = fmtHM(sumRange(day0, day0 + 864e5));
  $('#sumWeek').textContent = fmtHM(sumRange(wk0, wk0 + 7 * 864e5));
  $('#sumMonth').textContent = fmtHM(sumRange(mon0, mon1));
  $('#todayLabel').textContent = d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: 'long' });
}
function monthEntries() {
  const m = $('#monthSel').value;
  return db.entries.filter(e => monthKey(e.start) === m).sort((a, b) => b.start - a.start);
}
function renderList() {
  const m = $('#monthSel').value;
  const list = monthEntries();
  const total = list.reduce((a, e) => a + netMs(e), 0);

  /* Abwesenheiten des Monats */
  const abs = monthAbsences(m).sort((a, b) => (a.from < b.from ? -1 : 1));
  const dayTs = new Set(list.map(e => dayStartOf(e.start)));
  for (const a of abs) {
    keyRange(a.from > m + '-01' ? a.from : m + '-01', a.to < m + '-31' ? a.to : m + '-31').forEach(t => dayTs.add(t));
  }
  const diff = [...dayTs].reduce((a, t) => a + dayStat(t).saldo, 0);
  const days = new Set(list.map(e => dayKey(e.start))).size;
  $('#monthTotal').innerHTML = `Gesamt: ${fmtHM(total)} Std. an ${days} Tag(en)<br><span class="muted">Saldo zum Soll: ${signed(diff)} Std.</span>`;
  $('#absList').innerHTML = abs.map(a => `<div class="entry" data-abs="${esc(a.id)}"><div>
      <div class="t"><span class="abs ${esc(a.type)}">${esc(ABS_LABEL[a.type] || a.type)}</span> ${fmtDE(keyToMs(a.from))}${a.to !== a.from ? ' – ' + fmtDE(keyToMs(a.to)) : ''}</div>
      <div class="sub">${esc([workdaysIn(a.from, a.to) + ' Arbeitstag(e)', a.type === 'krank' ? (a.au ? 'AU vorgelegt' : 'AU nicht vorgelegt') : '', a.note].filter(Boolean).join(' · '))}</div></div></div>`).join('');

  if (!list.length) { $('#list').innerHTML = '<div class="empty">Keine Einträge in diesem Monat.</div>'; return; }
  let html = '', cur = '';
  for (const e of list) {
    const k = dayKey(e.start);
    if (k !== cur) {
      cur = k;
      const dayTotal = list.filter(x => dayKey(x.start) === k).reduce((a, x) => a + netMs(x), 0);
      const ab = absenceOn(e.start);
      html += `<div class="day"><span>${new Date(e.start).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}${ab ? ` <span class="abs ${esc(ab.type)}">${esc(ABS_LABEL[ab.type] || ab.type)}</span>` : ''}</span><small>${fmtHM(dayTotal)} Std.</small></div>`;
    }
    html += `<div class="entry" data-id="${esc(e.id)}"><div><div class="t">${fmtTime(e.start)} – ${fmtTime(e.end)}${e.pauseMin ? ` <span class="muted">(${esc(e.pauseMin)} Min. Pause)</span>` : ''}</div>
      <div class="sub">${esc([e.project, e.note].filter(Boolean).join(' · ')) || '&nbsp;'}</div></div><div class="d">${fmtHM(netMs(e))}</div></div>`;
  }
  $('#list').innerHTML = html;
}
function renderProjects() {
  const set = [...new Set(db.entries.map(e => e.project).filter(Boolean))].sort();
  $('#projects').innerHTML = set.map(p => `<option value="${esc(p)}">`).join('');
}
function render() {
  if (db.running) { if (!$('#project').value) $('#project').value = db.running.project || ''; }
  renderTimer(); renderList(); renderProjects();
  if ($('#tab-report').classList.contains('active')) renderReport();
}

/* ---------- Dialog: Arbeitseintrag ---------- */
let editId = null;
function openDlg(e) {
  editId = e ? e.id : null;
  $('#dlgTitle').textContent = e ? 'Eintrag bearbeiten' : 'Neuer Eintrag';
  const now = Date.now();
  $('#fStart').value = toLocalInput(e ? e.start : now - 8 * 60 * MIN);
  $('#fEnd').value = toLocalInput(e ? e.end : now);
  $('#fPause').value = e ? e.pauseMin || 0 : 0;
  $('#fProject').value = e ? e.project || '' : '';
  $('#fNote').value = e ? e.note || '' : '';
  $('#fDelete').style.display = e ? '' : 'none';
  $('#dlg').showModal();
}
$('#form').addEventListener('submit', ev => {
  const start = new Date($('#fStart').value).getTime(), end = new Date($('#fEnd').value).getTime();
  const pauseMin = Math.max(0, Number($('#fPause').value) || 0);
  if (!(end > start) || pauseMin * MIN >= end - start) { ev.preventDefault(); toast('Ende muss nach Beginn liegen'); return; }
  const data = { start, end, pauseMin, project: $('#fProject').value.trim(), note: $('#fNote').value.trim() };
  if (editId) Object.assign(db.entries.find(e => e.id === editId), data);
  else db.entries.push({ id: newId(), ...data });
  save(); $('#monthSel').value = monthKey(start); render(); toast('Gespeichert');
});
$('#fCancel').onclick = () => $('#dlg').close();
$('#fDelete').onclick = () => {
  if (!confirm('Eintrag löschen?')) return;
  db.entries = db.entries.filter(e => e.id !== editId);
  save(); $('#dlg').close(); render(); toast('Gelöscht');
};

/* ---------- Dialog: Urlaub / Krankmeldung ---------- */
let absEditId = null;
function syncAbsType() { $('#aAuRow').hidden = $('#aType').value !== 'krank'; }
function openAbsDlg(a) {
  absEditId = a ? a.id : null;
  $('#absTitle').textContent = a ? 'Abwesenheit bearbeiten' : 'Abwesenheit eintragen';
  const today = dayKey(Date.now());
  $('#aType').value = a ? a.type : 'urlaub';
  $('#aFrom').value = a ? a.from : today;
  $('#aTo').value = a ? a.to : today;
  $('#aNote').value = a ? a.note || '' : '';
  $('#aAU').checked = !!(a && a.au);
  syncAbsType();
  $('#aDelete').style.display = a ? '' : 'none';
  $('#absDlg').showModal();
}
$('#aType').onchange = syncAbsType;
$('#absForm').addEventListener('submit', ev => {
  const type = $('#aType').value, from = $('#aFrom').value, to = $('#aTo').value;
  if (!from || !to || to < from) { ev.preventDefault(); toast('Bis-Datum darf nicht vor dem Von-Datum liegen'); return; }
  const data = { type, from, to, note: $('#aNote').value.trim(), au: type === 'krank' && $('#aAU').checked };
  if (absEditId) Object.assign(db.absences.find(a => a.id === absEditId), data);
  else db.absences.push({ id: newId(), ...data });
  save(); $('#monthSel').value = from.slice(0, 7); render(); toast('Gespeichert');
});
$('#aCancel').onclick = () => $('#absDlg').close();
$('#aDelete').onclick = () => {
  if (!confirm('Abwesenheit löschen?')) return;
  db.absences = db.absences.filter(a => a.id !== absEditId);
  save(); $('#absDlg').close(); render(); toast('Gelöscht');
};

/* ---------- Export / Sicherung ---------- */
function download(name, text, type) {
  if (window.Android && Android.saveFile) { Android.saveFile(name, type.split(';')[0], text); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('#btnCsv').onclick = () => {
  const list = monthEntries().reverse();
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = [['Datum', 'Beginn', 'Ende', 'Pause (Min.)', 'Arbeitszeit (Std.)', 'Projekt', 'Notiz'].join(';')];
  for (const e of list) rows.push([
    new Date(e.start).toLocaleDateString('de-DE'), fmtTime(e.start), fmtTime(e.end), e.pauseMin || 0,
    (netMs(e) / 36e5).toFixed(2).replace('.', ','), q(e.project), q(e.note)].join(';'));
  download(`arbeitszeit-${$('#monthSel').value}.csv`, '﻿' + rows.join('\r\n'), 'text/csv;charset=utf-8');
};
$('#btnBackup').onclick = () => download(`arbeitszeit-sicherung-${dayKey(Date.now())}.json`, JSON.stringify(db, null, 2), 'application/json');
/* ---------- Monat in die Excel-Jahresdatei eintragen ---------- */
/* Je Tag: erster Beginn, letztes Ende, Pause = erfasste Pausen + Lücken zwischen Einträgen. */
function xlsxMonthDays(m) {
  const days = {};
  const byDay = {};
  for (const e of db.entries) if (monthKey(e.start) === m) (byDay[dayKey(e.start)] ||= []).push(e);
  for (const [k, list] of Object.entries(byDay)) {
    list.sort((a, b) => a.start - b.start);
    let pause = 0, pauseStart = null;
    list.forEach((e, i) => {
      pause += e.pauseMin || 0;
      if (i && e.start > list[i - 1].end) { pause += Math.round((e.start - list[i - 1].end) / MIN); if (pauseStart == null) pauseStart = list[i - 1].end; }
    });
    const notes = [...new Set(list.flatMap(e => [e.project, e.note]).filter(Boolean))];
    const ab = absenceOn(list[0].start);
    if (ab) notes.unshift(ABS_LABEL[ab.type] || String(ab.type));
    days[k] = {
      start: list[0].start, end: Math.max(...list.map(e => e.end)), pauseMin: pause, pauseStart,
      soll: Number(db.settings.workHours[(new Date(list[0].start).getDay() + 6) % 7]) || 0,
      note: notes.join(' · ')
    };
  }
  for (const a of monthAbsences(m)) {
    for (const t of keyRange(a.from, a.to)) {
      const k = dayKey(t);
      if (k.slice(0, 7) !== m || days[k]) continue;
      let label = ABS_LABEL[a.type] || String(a.type);
      if (a.type === 'krank' && a.au) label += ' (AU)';
      days[k] = { absence: label, note: a.note || '', weekend: sollOn(t) === 0 };
    }
  }
  return days;
}
function bytesToB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function downloadBytes(name, bytes, type) {
  if (window.Android && Android.saveBase64) { Android.saveBase64(name, type, bytesToB64(bytes)); return; }
  if (window.Android && Android.saveFile) { toast('Diese App-Version kann keine Excel-Dateien speichern'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('#fileXlsx').onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  const m = $('#xlsxMonth').value;
  if (!m) { toast('Bitte zuerst einen Monat wählen'); return; }
  try {
    const all = xlsxMonthDays(m);
    const days = {};
    for (const [k, d] of Object.entries(all)) if (!(d.absence && d.weekend)) days[k] = d;
    if (!Object.keys(days).length) { toast('Keine Einträge in diesem Monat'); return; }
    const r = XlsxMonat.fill(new Uint8Array(await f.arrayBuffer()), days);
    if (!r.written.length) { toast('In der Datei gibt es keine Zeilen für diesen Monat'); return; }
    const stem = f.name.replace(/\.xlsx$/i, '');
    downloadBytes(`${stem}_${m}.xlsx`, r.bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    let msg = `${r.written.length} Tag(e) eingetragen`;
    if (r.skipped.length) msg += `, ${r.skipped.length} ohne Zeile in der Datei (z. B. Wochenende): ` + r.skipped.map(k => k.slice(8, 10) + '.' + k.slice(5, 7) + '.').join(', ');
    toast(msg);
  } catch (e) { console.error(e); toast('Excel-Datei konnte nicht gelesen werden'); }
};
$('#xlsxMonth').value = monthKey(Date.now());

$('#fileRestore').onchange = async ev => {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.entries)) throw 0;
    if (!confirm(`${d.entries.length} Einträge wiederherstellen? Aktuelle Daten werden ersetzt.`)) return;
    db = normalize(d); save(); render(); toast('Wiederhergestellt');
  } catch { toast('Ungültige Sicherungsdatei'); }
  ev.target.value = '';
};
$('#btnWipe').onclick = () => {
  if (confirm('Wirklich ALLE Daten löschen?') && confirm('Das kann nicht rückgängig gemacht werden.')) {
    db = normalize({ settings: db.settings }); save(); render(); toast('Alles gelöscht');
  }
};

/* ---------- Wochenbericht ---------- */
function isoWeek(t) {
  const x = new Date(t);
  const d = new Date(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d - yearStart) / 864e5 + 1) / 7);
}
function weekData(anchor) {
  const mon = new Date(startOfWeek(anchor));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const from = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i).getTime();
    const to = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i + 1).getTime();
    const st = dayStat(from);
    const entries = db.entries.filter(e => e.start >= from && e.start < to);
    const projects = [...new Set(entries.map(e => e.project).filter(Boolean))].join(', ');
    days.push({
      date: from, label: WD[i], ist: st.ist, soll: st.soll, absence: st.absence, saldo: st.saldo, projects,
      count: entries.length + (db.running && db.running.start >= from && db.running.start < to ? 1 : 0)
    });
  }
  const sum = k => days.reduce((a, d) => a + d[k], 0);
  return { mon: mon.getTime(), sun: days[6].date, days, ist: sum('ist'), soll: sum('soll'), saldo: sum('saldo') };
}
function absSummaryHtml(year) {
  const yS = `${year}-01-01`, yE = `${year}-12-31`;
  let urlaub = 0, krankTage = 0, meldungen = 0, au = 0;
  for (const a of db.absences) {
    const from = a.from > yS ? a.from : yS, to = a.to < yE ? a.to : yE;
    if (from > to) continue;
    const n = workdaysIn(from, to);
    if (a.type === 'urlaub') urlaub += n;
    else { krankTage += n; meldungen++; if (a.au) au++; }
  }
  const anspruch = Number(db.settings.urlaubJahr) || 0;
  const rest = anspruch - urlaub;
  return `<div class="total">Urlaub ${year}: ${urlaub} Tag(e) genommen${anspruch ? ` · Anspruch ${anspruch} · Rest <span class="${rest >= 0 ? 'pos' : 'neg'}">${rest}</span>` : ''}</div>
    <div class="total">Krankheit ${year}: ${krankTage} Arbeitstag(e) in ${meldungen} Meldung(en) · AU vorgelegt: ${au}</div>`;
}
function renderReport() {
  const sel = $('#weekSel').value;
  const anchor = sel ? new Date(sel + 'T12:00').getTime() : Date.now();
  const w = weekData(anchor);
  const kw = isoWeek(w.mon);
  $('#repTitle').textContent = `KW ${kw}: ${fmtDE(w.mon)} – ${fmtDE(w.sun)}`;
  const rows = w.days.map(d => {
    const tag = d.absence ? `<span class="abs ${esc(d.absence.type)}">${esc(ABS_LABEL[d.absence.type] || d.absence.type)}</span> ` : '';
    return `<tr>
      <td>${d.label} <span class="muted">${new Date(d.date).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}</span></td>
      <td class="num">${fmtHM(d.ist)}</td>
      <td class="num muted">${d.soll ? fmtHM(d.soll) : '–'}</td>
      <td class="num ${d.saldo >= 0 ? 'pos' : 'neg'}">${d.ist || d.soll ? signed(d.saldo) : '–'}</td>
      <td class="proj">${(tag + esc(d.projects)) || '&nbsp;'}</td></tr>`;
  }).join('');
  $('#repTable').innerHTML = `<thead><tr><th>Tag</th><th class="num">Ist</th><th class="num">Soll</th><th class="num">Saldo</th><th>Projekte</th></tr></thead><tbody>${rows}</tbody>`;
  $('#repSummary').innerHTML = `Gesamt: ${fmtHM(w.ist)} Std. · Soll ${fmtHM(w.soll)} Std. · Saldo <span class="${w.saldo >= 0 ? 'pos' : 'neg'}">${signed(w.saldo)} Std.</span>`;
  $('#absSum').innerHTML = absSummaryHtml(new Date(w.mon).getFullYear());
  return { w, kw };
}
function weekCsv() {
  const { w, kw } = renderReport();
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const hrs = ms => (ms / 36e5).toFixed(2).replace('.', ',');
  const rows = [['Datum', 'Tag', 'Ist (Std.)', 'Soll (Std.)', 'Saldo (Std.)', 'Abwesenheit', 'Projekte', 'Einträge'].join(';')];
  for (const d of w.days) rows.push([
    new Date(d.date).toLocaleDateString('de-DE'), d.label, hrs(d.ist), hrs(d.soll), hrs(d.saldo),
    q(d.absence ? ABS_LABEL[d.absence.type] : ''), q(d.projects), d.count].join(';'));
  rows.push(['Summe', '', hrs(w.ist), hrs(w.soll), hrs(w.saldo), '', '', ''].join(';'));
  download(`arbeitszeit-kw${kw}-${new Date(w.mon).getFullYear()}.csv`, '﻿' + rows.join('\r\n'), 'text/csv;charset=utf-8');
}
function weekText() {
  const { w, kw } = renderReport();
  const lines = [`Wochenbericht KW ${kw}: ${fmtDE(w.mon)} – ${fmtDE(w.sun)}`, ''];
  for (const d of w.days) {
    if (!d.ist && !d.soll && !d.absence) continue;
    lines.push(`${d.label} ${new Date(d.date).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}: Ist ${fmtHM(d.ist)} · Soll ${fmtHM(d.soll)} · Saldo ${signed(d.saldo)}${d.absence ? ' · ' + ABS_LABEL[d.absence.type] : ''}${d.projects ? ' · ' + d.projects : ''}`);
  }
  lines.push('', `Gesamt: ${fmtHM(w.ist)} Std. · Soll ${fmtHM(w.soll)} Std. · Saldo ${signed(w.saldo)} Std.`);
  return lines.join('\n');
}
async function shareWeek() {
  const text = weekText();
  try {
    if (navigator.share) { await navigator.share({ title: 'Wochenbericht', text }); return; }
    await navigator.clipboard.writeText(text); toast('Bericht in die Zwischenablage kopiert');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('Teilen nicht möglich');
  }
}
function setWeekToNow() { $('#weekSel').value = dayKey(Date.now()); renderReport(); }

/* ---------- Events ---------- */
$('#btnMain').onclick = () => db.running ? stopWork() : startWork();
$('#btnPause').onclick = togglePause;
$('#btnAdd').onclick = () => openDlg(null);
$('#btnAbs').onclick = () => openAbsDlg(null);
$('#list').onclick = ev => { const el = ev.target.closest('.entry'); if (el) openDlg(db.entries.find(e => e.id === el.dataset.id)); };
$('#absList').onclick = ev => { const el = ev.target.closest('[data-abs]'); if (el) openAbsDlg(db.absences.find(a => a.id === el.dataset.abs)); };
$('#monthSel').onchange = renderList;
db.settings.workHours.forEach((_, i) => {
  $('#wh' + i).onchange = () => { db.settings.workHours[i] = Math.max(0, Number($('#wh' + i).value) || 0); save(); render(); };
});
$('#urlaubJahr').onchange = () => { db.settings.urlaubJahr = Math.max(0, Number($('#urlaubJahr').value) || 0); save(); render(); };
$('#autoPause').onchange = () => { db.settings.autoPause = Number($('#autoPause').value) || 0; save(); };
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button, .tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active'); $('#tab-' + b.dataset.tab).classList.add('active');
  if (b.dataset.tab === 'list') renderList();
  if (b.dataset.tab === 'report') renderReport();
});

$('#monthSel').value = monthKey(Date.now());
$('#weekSel').value = dayKey(Date.now());
$('#weekSel').onchange = renderReport;
$('#btnWeekNow').onclick = setWeekToNow;
$('#btnWeekCsv').onclick = weekCsv;
$('#btnWeekShare').onclick = shareWeek;
db.settings.workHours.forEach((h, i) => { $('#wh' + i).value = h; });
$('#urlaubJahr').value = db.settings.urlaubJahr;
$('#autoPause').value = db.settings.autoPause;
render();
setInterval(renderTimer, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
