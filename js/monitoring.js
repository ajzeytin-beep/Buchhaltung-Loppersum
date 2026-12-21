// Fehlerüberwachung mit Sentry (EU-Rechenzentrum Frankfurt, ingest.de.sentry.io).
// Verschickt werden nur technische Angaben: Fehlermeldung, Stelle im Code, Browser und Seite.
// Keine Bildschirmaufnahmen, keine Anmeldedaten. E-Mail-Adressen, IBANs und Zugangs-Token
// werden vor dem Versand aus allen Texten entfernt.
// Die Bibliothek liegt in vendor/sentry/ (@sentry/browser 11.28.0, nur Fehler und Logs),
// damit die Sicherheitsrichtlinie in index.html weiter nur eigenen Code erlaubt.
import { CONFIG } from "../shared/config.js";

let sentry = null;

const RULES = [
  [/(access_token|refresh_token|token|apikey|authorization)=[^&#\s"']+/gi, "$1=[entfernt]"],
  [/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer [entfernt]"],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[E-Mail]"],
  [/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g, "[IBAN]"],
];

const clean = (s) => RULES.reduce((t, [re, to]) => t.replace(re, to), s);

// Alle Texte im Ereignis bereinigen (auch verschachtelt)
function scrub(value, depth = 0) {
  if (depth > 8 || value == null) return value;
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (typeof value === "object") {
    for (const k of Object.keys(value)) value[k] = scrub(value[k], depth + 1);
  }
  return value;
}

export async function startMonitoring() {
  if (sentry || !CONFIG.sentryDsn) return;
  if (!/\.github\.io$/.test(location.hostname)) return; // lokal und in Vorschauen nichts senden
  try {
    sentry = await import("../vendor/sentry/sentry.min.js");
  } catch {
    return; // ohne Überwachung weiterarbeiten
  }
  sentry.init({
    dsn: CONFIG.sentryDsn,
    environment: "produktion",
    release: CONFIG.appVersion,
    sendDefaultPii: false,
    enableLogs: true,
    beforeSend: (event) => {
      if (event.request?.url) event.request.url = event.request.url.split("#")[0];
      delete event.user;
      return scrub(event);
    },
    beforeBreadcrumb: (crumb) => scrub(crumb),
    beforeSendLog: (log) => scrub(log),
  });
}

// Unerwartete Fehler melden, die die App selbst abfängt (z. B. beim Aufbau einer Seite)
export function report(error) {
  try { sentry?.captureException(error); } catch { /* ignorieren */ }
}
