// Tests für die Rechenfunktionen der Buchhaltung (ohne Browser und ohne Datenbank).
// Ausführen im Repository-Ordner:  node --test tests/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { data } from "../js/api.js";
import {
  parseMoney, parseDate, effect, balance, totals, nextNumber, drinksPaid, drinksStatus, drinksSuggestion, feeYearOf, addDays,
} from "../js/util.js";

const acc = (id, sg = 0, sv = 0) => ({ id, name: `K${id}`, kind: "bar", start_getraenke_cents: sg, start_verein_cents: sv, active: true });
const bk = (o) => ({ id: Math.random(), area: "verein", kind: "einnahme", account_id: 1, to_account_id: null, amount_cents: 0, booking_date: "2026-03-01", year: 2026, seq: 1, category: null, member_id: null, fee_year: null, ...o });
const setData = (o) => Object.assign(data, { accounts: [], members: [], bookings: [], settings: { drinks_fee_cents: 0 }, ...o });

test("Geldbeträge werden richtig gelesen", () => {
  for (const [s, c] of [["12,50", 1250], ["12.50", 1250], ["1.234,56", 123456], ["1,234.56", 123456], ["12 €", 1200], ["1.234", 123400], ["0,99", 99], ["-43,47", -4347]]) assert.equal(parseMoney(s), c, s);
  for (const s of ["", "abc", "12,5,0x"]) assert.equal(parseMoney(s), null, s);
});

test("Datumsangaben werden richtig gelesen", () => {
  assert.equal(parseDate("31.12.2026"), "2026-12-31");
  assert.equal(parseDate("1.2.26"), "2026-02-01");
  assert.equal(parseDate("15.07.50"), "1950-07-15");
  assert.equal(parseDate("2026-02-30"), null);
  assert.equal(parseDate("45000"), "2023-03-15"); // Excel-Seriennummer
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
});

test("Salden: Einnahme, Ausgabe, Umbuchung und Anfangsbestand", () => {
  setData({ accounts: [acc(1, 1000, 5000), acc(2)], bookings: [
    bk({ kind: "einnahme", amount_cents: 2000 }),
    bk({ kind: "ausgabe", amount_cents: 500, area: "getraenke" }),
    bk({ kind: "umbuchung", amount_cents: 3000, to_account_id: 2, area: "verein" }),
  ] });
  assert.equal(balance(), 1000 + 5000 + 2000 - 500, "gesamt: Umbuchung ändert nichts");
  assert.equal(balance({ accountId: 1 }), 6000 + 2000 - 500 - 3000);
  assert.equal(balance({ accountId: 2 }), 3000);
  assert.equal(balance({ accountId: 1, area: "getraenke" }), 1000 - 500);
  assert.equal(effect(data.bookings[2], null), 0);
  assert.deepEqual(totals(data.bookings), { inc: 2000, exp: 500, net: 1500 });
});

test("Storno gleicht die Buchung aus", () => {
  setData({ accounts: [acc(1)], bookings: [bk({ kind: "ausgabe", amount_cents: 2390 }), bk({ kind: "ausgabe", amount_cents: -2390 })] });
  assert.equal(balance(), 0);
  assert.deepEqual(totals(data.bookings), { inc: 0, exp: 0, net: 0 });
});

test("Nächste Belegnummer pro Jahr", () => {
  setData({ bookings: [bk({ year: 2026, seq: 7 }), bk({ year: 2025, seq: 40 })] });
  assert.equal(nextNumber(2026), "00008-26");
  assert.equal(nextNumber(2027), "00001-27");
});

const pausch = (o) => bk({ area: "getraenke", kind: "einnahme", category: "Getränkepauschale", member_id: 1, ...o });

test("M1: Pauschale zählt für das Beitragsjahr, nicht für das Buchungsdatum", () => {
  setData({ bookings: [pausch({ amount_cents: 6000, booking_date: "2026-12-21", fee_year: 2025 })] });
  assert.equal(drinksPaid(1, 2025), 6000);
  assert.equal(drinksPaid(1, 2026), 0);
});

test("M1: Storno im neuen Jahr belastet das alte Beitragsjahr", () => {
  setData({ bookings: [
    pausch({ amount_cents: 6000, booking_date: "2026-12-10", fee_year: 2026 }),
    pausch({ amount_cents: -6000, booking_date: "2027-01-05", fee_year: 2026 }),
  ] });
  assert.equal(drinksPaid(1, 2026), 0, "2026 wieder offen");
  assert.equal(drinksPaid(1, 2027), 0, "2027 unberührt");
});

test("Ältere Buchungen ohne Beitragsjahr zählen für ihr Buchungsjahr", () => {
  assert.equal(feeYearOf(pausch({ booking_date: "2026-05-01", fee_year: null })), 2026);
});

test("Monatspauschale: offen ab Eintritt bis zum laufenden Monat", () => {
  const y = new Date().getFullYear() - 1; // abgeschlossenes Vorjahr: alle 12 Monate fällig
  setData({ bookings: [pausch({ amount_cents: 2500, fee_year: y, booking_date: `${y}-06-01` })] });
  const m = { id: 1, drinks_fee_cents: 500, drinks_period: "monat", entry_date: `${y}-03-01` };
  const s = drinksStatus(m, y);
  assert.equal(s.due, 10 * 500, "März bis Dezember");
  assert.equal(s.open, 5 * 500);
  assert.equal(s.paidUntil, 7, "bezahlt bis Juli");
  const sug = drinksSuggestion(m, y);
  assert.equal(sug.amount, 2500);
  assert.equal(sug.label, `August–Dezember ${y}`);
});

test("Jahrespauschale: nicht fällig vor dem Eintrittsjahr", () => {
  setData({ bookings: [] });
  assert.equal(drinksStatus({ id: 1, drinks_fee_cents: 6000, drinks_period: "jahr", entry_date: "2030-01-01" }, 2029).due, 0);
});
