// Zentrale Einstellungen der Buchhaltung DRK OV Loppersum.
// Die Datenbank (Supabase) wird gemeinsam mit dem Sani-Trainer genutzt, die Daten sind über eigene Rollen getrennt.
export const CONFIG = {
  appName: "Buchhaltung",
  orgName: "DRK OV Loppersum",
  // Öffentliche Adresse dieser App (Registrierungslink, Rücksprung aus E-Mails)
  appUrl: "https://ajzeytin-beep.github.io/Buchhaltung-Loppersum/",

  supabaseUrl: "https://jvflxckjapolxueicaib.supabase.co",
  supabaseAnonKey: "sb_publishable_CVgIZwVmTOzZQyrvXimp3Q_IvUd5T4x",

  // Fehlerüberwachung (Sentry, EU). Die Adresse ist öffentlich, wie der Schlüssel oben.
  // Leer lassen schaltet die Überwachung ab. Bei Änderung auch connect-src in index.html anpassen.
  sentryDsn: "https://a61d1470b8c11831ebf2d2ce1decb806@o4512639154454528.ingest.de.sentry.io/4512639161466960",
  appVersion: "2026-12-21",
};
