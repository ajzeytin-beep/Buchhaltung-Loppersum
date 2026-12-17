-- DRK OV Loppersum – Datenbank wach halten (für Sani-Trainer und Buchhaltung)
-- Einmal im Supabase „SQL Editor“ ausführen (neue Abfrage → einfügen → Run).
-- Das Skript kann gefahrlos mehrfach ausgeführt werden.
--
-- Kostenlose Supabase-Projekte pausieren nach 7 Tagen ohne Nutzung. Die GitHub-Aufgaben
-- „Datenbank wach halten“ rufen diese Funktion zweimal pro Woche auf. Sie ist ohne Anmeldung
-- aufrufbar, liest und ändert keine Daten und gibt nur die Uhrzeit des Servers zurück.

create or replace function public.wachhalten()
returns timestamptz
language sql
stable
set search_path = public
as $$
  select now();
$$;

revoke all on function public.wachhalten() from public;
grant execute on function public.wachhalten() to anon, authenticated;
