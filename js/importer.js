// Mitglieder aus Excel (.xlsx/.xls) oder CSV übernehmen.
// Die Spalten werden anhand der Überschriften erkannt, Reihenfolge und Groß-/Kleinschreibung sind egal.
import { parseDate, parseMoney, downloadCsv } from "./util.js";


const COLUMNS = {
  full_name: ["vollständiger name", "name, vorname", "nachname, vorname", "vor- und nachname", "mitglied"],
  last_name: ["nachname", "familienname", "name"],
  first_name: ["vorname", "rufname"],
  street: ["straße", "strasse", "str", "adresse", "anschrift", "straße und hausnummer", "hausnummer"],
  zip: ["plz", "postleitzahl"],
  city: ["ort", "wohnort", "stadt"],
  birthday: ["geburtstag", "geburtsdatum", "geb", "geboren", "geb.datum", "geb. am"],
  entry_date: ["eintritt", "eintrittsdatum", "mitglied seit", "eingetreten", "beitritt", "beitrittsdatum"],
  exit_date: ["austritt", "austrittsdatum", "ausgetreten"],
  period: ["zeitraum", "pauschale pro", "intervall", "turnus", "zahlweise"],
  drinks: ["getränkepauschale", "getraenkepauschale", "pauschale", "getränke", "getraenke"],
  phone: ["telefon", "tel", "handy", "mobil", "telefonnummer"],
  email: ["e-mail", "email", "mail"],
  note: ["bemerkung", "notiz", "notizen", "hinweis", "info"],
};

const norm = (s) => String(s ?? "").toLowerCase().replace(/[_:]/g, " ").replace(/\s+/g, " ").trim();

function mapHeaders(headers) {
  const map = {};
  const used = new Set();
  // Erst exakte Überschriften, dann Überschriften, die so anfangen (z. B. „Geburtsdatum (TT.MM.JJJJ)“)
  for (const exact of [true, false]) {
    headers.forEach((h, i) => {
      const n = norm(h);
      if (!n || used.has(i)) return;
      for (const [field, names] of Object.entries(COLUMNS)) {
        if (map[field] != null) continue;
        if (exact ? names.includes(n) : names.some((x) => x.length > 3 && n.startsWith(x))) { map[field] = i; used.add(i); break; }
      }
    });
  }
  // Nur eine Spalte „Name“ und keine „Vorname“-Spalte → vollständiger Name
  if (map.last_name != null && map.first_name == null && norm(headers[map.last_name]) === "name") {
    map.full_name = map.last_name;
    delete map.last_name;
  }
  return map;
}

function splitName(full) {
  const s = String(full ?? "").trim().replace(/\s+/g, " ");
  if (!s) return ["", ""];
  if (s.includes(",")) {
    const [last, first] = s.split(",").map((x) => x.trim());
    return [first || "", last || ""];
  }
  const parts = s.split(" ");
  const last = parts.pop();
  return [parts.join(" "), last];
}

function drinksValue(v, defaultFee) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v > 0 ? Math.round(v * 100) : null;
  const s = String(v).trim().toLowerCase();
  if (["nein", "n", "no", "0", "-", "keine", "false"].includes(s)) return null;
  const m = parseMoney(s);
  if (m != null) return m > 0 ? m : null;
  if (["ja", "j", "x", "yes", "true", "✓", "✔"].includes(s)) return defaultFee || 0;
  return null;
}

const MAX_SIZE = 5 * 1024 * 1024;
const TIMEOUT_MS = 20000;

// Datei im abgeschotteten Worker lesen → Tabelle als Liste von Zeilen
function readTable(msg, transfer) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL("./xlsx-worker.js", import.meta.url));
    } catch {
      reject(new Error("Excel-Leser konnte nicht gestartet werden."));
      return;
    }
    const timer = setTimeout(() => { worker.terminate(); reject(new Error("Die Datei konnte nicht gelesen werden (Zeitüberschreitung).")); }, TIMEOUT_MS);
    worker.onmessage = (e) => {
      clearTimeout(timer);
      worker.terminate();
      if (e.data?.ok) resolve(e.data.table);
      else reject(new Error(`Die Datei konnte nicht gelesen werden: ${e.data?.error || "unbekannter Fehler"}`));
    };
    worker.onerror = () => { clearTimeout(timer); worker.terminate(); reject(new Error("Excel-Leser konnte nicht geladen werden.")); };
    worker.postMessage(msg, transfer || []);
  });
}

// Liefert { rows: [Mitglied …], skipped, columns: [erkannte Felder] }
function periodValue(v, fallback) {
  const s = String(v ?? "").trim().toLowerCase();
  if (/monat|mtl|monthly/.test(s)) return "monat";
  if (/jahr|jährl|jaehrl|year/.test(s)) return "jahr";
  return fallback;
}

// defaultPeriod = null: Datenbank kennt noch keinen Zeitraum (vor update-6.sql)
export async function readMembersFile(file, defaultFee = 0, defaultPeriod = null) {
  if (file.size > MAX_SIZE) throw new Error("Die Datei ist zu groß (maximal 5 MB).");
  const buf = await file.arrayBuffer();
  let table;
  if (/\.csv$|\.txt$/i.test(file.name)) {
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.includes("�")) text = new TextDecoder("windows-1252").decode(buf);
    table = await readTable({ kind: "csv", text: text.replace(/^﻿/, ""), sep: detectSeparator(text) });
  } else {
    table = await readTable({ kind: "excel", buf }, [buf]);
  }
  // Überschriftenzeile suchen (die erste Zeile mit mindestens zwei erkannten Spalten)
  let headIdx = table.findIndex((r) => Object.keys(mapHeaders(r)).length >= 2);
  if (headIdx < 0) throw new Error("Keine passenden Spaltenüberschriften gefunden. Nutze am besten die Vorlage.");
  const map = mapHeaders(table[headIdx]);
  const get = (r, f) => (map[f] == null ? "" : r[map[f]]);
  const rows = [];
  let skipped = 0;
  for (const r of table.slice(headIdx + 1)) {
    if (!r.some((c) => String(c).trim() !== "")) continue;
    let first = String(get(r, "first_name") ?? "").trim();
    let last = String(get(r, "last_name") ?? "").trim();
    if (!first && !last && map.full_name != null) [first, last] = splitName(get(r, "full_name"));
    if (!first && !last) { skipped++; continue; }
    const txt = (f) => String(get(r, f) ?? "").trim() || null;
    rows.push({
      first_name: first.slice(0, 60),
      last_name: last.slice(0, 60),
      street: txt("street"),
      zip: txt("zip"),
      city: txt("city"),
      birthday: parseDate(get(r, "birthday")),
      entry_date: parseDate(get(r, "entry_date")),
      exit_date: parseDate(get(r, "exit_date")),
      drinks_fee_cents: drinksValue(get(r, "drinks"), defaultFee),
      ...(defaultPeriod ? { drinks_period: periodValue(get(r, "period"), defaultPeriod) } : {}),
      phone: txt("phone"),
      email: txt("email"),
      note: txt("note"),
    });
  }
  return { rows, skipped, columns: Object.keys(map) };
}

function detectSeparator(text) {
  const first = text.split(/\r?\n/)[0] || "";
  const count = (c) => first.split(c).length - 1;
  return [";", ",", "\t"].sort((a, b) => count(b) - count(a))[0];
}

export function downloadTemplate() {
  downloadCsv("Vorlage-Mitglieder.csv", [
    ["Vorname", "Nachname", "Straße", "PLZ", "Ort", "Geburtstag", "Eintrittsdatum", "Getränkepauschale", "Zeitraum", "Telefon", "E-Mail", "Bemerkung"],
    ["Max", "Mustermann", "Hauptstraße 1", "26736", "Krummhörn", "01.02.1980", "15.03.2010", "60,00", "Jahr", "", "", ""],
    ["Gesa", "Janssen", "Kirchweg 4", "26736", "Krummhörn", "11.06.1992", "01.09.2019", "5,00", "Monat", "", "", ""],
    ["Erika", "Musterfrau", "Am Deich 7", "26736", "Krummhörn", "24.12.1975", "01.01.2001", "nein", "", "", "", ""],
  ]);
}
