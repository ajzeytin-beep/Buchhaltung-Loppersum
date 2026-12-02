// Liest Excel- und CSV-Dateien abgeschottet in einem eigenen Worker.
// Die Bibliothek (SheetJS 0.18.5) hat bekannte Schwachstellen bei präparierten Dateien.
// Im Worker kann eine solche Datei die App nicht beeinflussen, und hängt das Lesen,
// bricht die App es nach einer Zeitgrenze ab.
importScripts("../vendor/xlsx.full.min.js");

onmessage = (e) => {
  const { kind, text, sep, buf } = e.data || {};
  try {
    const wb = kind === "csv"
      ? XLSX.read(text, { type: "string", raw: true, FS: sep })
      : XLSX.read(buf, { type: "array", cellDates: true });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const table = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });
    // Nur einfache Werte zurückgeben (Text, Zahl, Wahrheitswert, Datum)
    const clean = (c) => (c instanceof Date || ["string", "number", "boolean"].includes(typeof c) ? c : c == null ? "" : String(c));
    postMessage({ ok: true, table: table.slice(0, 5000).map((r) => (Array.isArray(r) ? r.slice(0, 60).map(clean) : [])) });
  } catch (err) {
    postMessage({ ok: false, error: String((err && err.message) || err) });
  }
};
