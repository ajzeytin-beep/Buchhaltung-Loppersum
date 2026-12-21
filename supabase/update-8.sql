-- DRK OV Loppersum – Buchhaltung, Update 8: Nachvollziehbarkeit für die Kassenprüfung
-- Einmal im Supabase „SQL Editor“ ausführen (neue Abfrage → einfügen → Run).
-- Voraussetzung: update-5.sql und update-6.sql. Bestehende Daten bleiben erhalten.
-- Das Skript kann gefahrlos mehrfach ausgeführt werden.
-- (Update 7 gehört zum Sani-Trainer, der dieselbe Datenbank nutzt. Dieses Update ändert nur Tabellen
--  und Funktionen der Buchhaltung, die mit vw_ beginnen.)
--
-- Behebt die Funde aus dem Prüfbericht vom 21.12.2026:
--   M1  Getränkepauschale zählt für das Beitragsjahr, nicht für das Buchungsdatum (auch beim Storno)
--   M2  Anfangsbestand ist in der Datenbank gesperrt, sobald es Buchungen auf dem Konto gibt
--   M3  Belege lassen sich nur nachreichen, nicht ersetzen
--   M4  Abgeschlossene Jahre sind gesperrt; Buchungsdatum höchstens 14 Tage in der Zukunft
--   N2  Doppelte Buchung bei Verbindungsabbruch wird erkannt

/* ---------------- Neue Spalten ---------------- */

alter table public.vw_bookings add column if not exists fee_year int;
alter table public.vw_bookings add column if not exists client_ref uuid;
alter table public.vw_settings add column if not exists closed_until date;

alter table public.vw_bookings drop constraint if exists vw_bookings_fee_year_check;
alter table public.vw_bookings add constraint vw_bookings_fee_year_check check (fee_year is null or fee_year between 2000 and 2100);
create unique index if not exists vw_bookings_client_ref_idx on public.vw_bookings (client_ref) where client_ref is not null;

/* ---------------- M2: Anfangsbestand sperren ---------------- */

create or replace function public._vw_accounts_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.start_getraenke_cents is distinct from old.start_getraenke_cents
      or new.start_verein_cents is distinct from old.start_verein_cents)
     and exists (select 1 from vw_bookings where account_id = old.id or to_account_id = old.id) then
    raise exception 'Der Anfangsbestand kann nicht mehr geändert werden, weil es auf diesem Konto schon Buchungen gibt';
  end if;
  return new;
end;
$$;

drop trigger if exists vw_accounts_guard on public.vw_accounts;
create trigger vw_accounts_guard before update on public.vw_accounts
  for each row execute function public._vw_accounts_guard();

/* ---------------- M4: Jahresabschluss nur über die Funktion ---------------- */

-- „Abgeschlossen bis“ darf nicht direkt geändert werden, nur über vw_close_year (Admin).
create or replace function public._vw_settings_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.closed_until is distinct from old.closed_until
     and coalesce(current_setting('vw.close_year', true), '') <> 'on' then
    raise exception 'Der Jahresabschluss kann nur vom Admin über „Jahr abschließen“ gesetzt werden';
  end if;
  return new;
end;
$$;

drop trigger if exists vw_settings_guard on public.vw_settings;
create trigger vw_settings_guard before update on public.vw_settings
  for each row execute function public._vw_settings_guard();

create or replace function public.vw_close_year(p_year int)
returns date
language plpgsql
security definer
set search_path = public
as $$
declare
  v_until date := make_date(p_year, 12, 31);
  v_old   date;
begin
  if not vw_is_admin() then
    raise exception 'Nur der Admin kann ein Jahr abschließen';
  end if;
  if p_year < 2000 or v_until >= current_date then
    raise exception 'Ein Jahr kann erst nach seinem Ende abgeschlossen werden';
  end if;
  select closed_until into v_old from vw_settings where id = 1;
  if v_old is not null and v_old >= v_until then
    raise exception 'Das Jahr % ist bereits abgeschlossen', p_year;
  end if;
  perform set_config('vw.close_year', 'on', true);
  update vw_settings set closed_until = v_until, updated_at = now() where id = 1;
  return v_until;
end;
$$;

/* ---------------- Buchen (M1, M4, N2) ---------------- */

create or replace function public.vw_add_booking(p jsonb)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date    date   := coalesce(nullif(p->>'date', '')::date, current_date);
  v_year    int    := extract(year from v_date)::int;
  v_kind    text   := p->>'kind';
  v_area    text   := p->>'area';
  v_amount  bigint := nullif(p->>'amount_cents', '')::bigint;
  v_acc     bigint := nullif(p->>'account_id', '')::bigint;
  v_to      bigint := nullif(p->>'to_account_id', '')::bigint;
  v_member  bigint := nullif(p->>'member_id', '')::bigint;
  v_purpose text   := left(trim(coalesce(p->>'purpose', '')), 300);
  v_cat     text   := nullif(left(trim(coalesce(p->>'category', '')), 60), '');
  v_receipt text   := nullif(left(coalesce(p->>'receipt_path', ''), 200), '');
  v_fee     int    := nullif(p->>'fee_year', '')::int;
  v_ref     uuid   := nullif(p->>'client_ref', '')::uuid;
  v_closed  date;
  v_seq     int;
  v_num     text;
  v_id      bigint;
begin
  if not vw_can_write() then
    raise exception 'Keine Berechtigung';
  end if;
  -- Gleiche Buchung schon angekommen (zweiter Klick nach Verbindungsabbruch)? Dann nur die Nummer melden.
  if v_ref is not null then
    select id, number into v_id, v_num from vw_bookings where client_ref = v_ref;
    if v_id is not null then
      return json_build_object('id', v_id, 'number', v_num, 'duplicate', true);
    end if;
  end if;
  if v_kind not in ('einnahme', 'ausgabe', 'umbuchung') then
    raise exception 'Bitte Einnahme, Ausgabe oder Umbuchung wählen';
  end if;
  if v_area not in ('getraenke', 'verein') then
    raise exception 'Bitte Bereich wählen (Getränkekasse oder Verein)';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Der Betrag muss größer als 0 sein';
  end if;
  if v_amount > 100000000 then
    raise exception 'Der Betrag ist zu hoch';
  end if;
  if v_date > current_date + 14 or v_date < date '2000-01-01' then
    raise exception 'Das Datum ist ungültig (höchstens 14 Tage in der Zukunft)';
  end if;
  select closed_until into v_closed from vw_settings where id = 1;
  if v_closed is not null and v_date <= v_closed then
    raise exception 'Das Jahr % ist abgeschlossen. Bitte mit einem Datum ab % buchen', extract(year from v_closed)::int, to_char(v_closed + 1, 'DD.MM.YYYY');
  end if;
  if v_purpose = '' then
    raise exception 'Der Verwendungszweck fehlt';
  end if;
  if not exists (select 1 from vw_accounts where id = v_acc and active) then
    raise exception 'Bitte ein Konto wählen';
  end if;
  if v_kind = 'umbuchung' then
    if v_to is null or v_to = v_acc or not exists (select 1 from vw_accounts where id = v_to and active) then
      raise exception 'Bitte ein anderes Zielkonto wählen';
    end if;
  else
    v_to := null;
  end if;
  if v_member is not null and not exists (select 1 from vw_members where id = v_member) then
    v_member := null;
  end if;
  -- Beitragsjahr nur bei einer Getränkepauschale eines Mitglieds; ohne Angabe das Jahr des Buchungsdatums
  if v_cat = 'Getränkepauschale' and v_member is not null and v_kind = 'einnahme' then
    v_fee := coalesce(v_fee, v_year);
    if v_fee < 2000 or v_fee > v_year + 1 then
      raise exception 'Das Beitragsjahr ist ungültig';
    end if;
  else
    v_fee := null;
  end if;

  select o_seq, o_number into v_seq, v_num from _vw_next_number(v_year);
  insert into vw_bookings (number, year, seq, booking_date, area, kind, account_id, to_account_id,
                           amount_cents, purpose, category, member_id, receipt_path, fee_year, client_ref,
                           created_by, created_by_name)
  values (v_num, v_year, v_seq, v_date, v_area, v_kind, v_acc, v_to,
          v_amount, v_purpose, v_cat, v_member, v_receipt, v_fee, v_ref, auth.uid(),
          (select coalesce(nullif(name, ''), email) from vw_users where id = auth.uid()))
  returning id into v_id;
  return json_build_object('id', v_id, 'number', v_num);
end;
$$;

-- Storno: übernimmt das Beitragsjahr, damit die Pauschale im richtigen Jahr wieder als offen gilt
create or replace function public.vw_cancel_booking(p_id bigint, p_reason text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  b        vw_bookings%rowtype;
  v_year   int := extract(year from current_date)::int;
  v_closed date;
  v_seq    int;
  v_num    text;
  v_id     bigint;
begin
  if not vw_can_write() then
    raise exception 'Keine Berechtigung';
  end if;
  select * into b from vw_bookings where id = p_id for update;
  if b.id is null then
    raise exception 'Buchung nicht gefunden';
  end if;
  if b.storno_of is not null then
    raise exception 'Eine Storno-Buchung kann nicht storniert werden';
  end if;
  if b.cancelled_by is not null then
    raise exception 'Diese Buchung wurde bereits storniert';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Bitte einen Grund für das Storno angeben';
  end if;
  select closed_until into v_closed from vw_settings where id = 1;
  if v_closed is not null and current_date <= v_closed then
    raise exception 'Das laufende Jahr ist bereits abgeschlossen';
  end if;

  select o_seq, o_number into v_seq, v_num from _vw_next_number(v_year);
  insert into vw_bookings (number, year, seq, booking_date, area, kind, account_id, to_account_id,
                           amount_cents, purpose, category, member_id, fee_year, storno_of, created_by, created_by_name)
  values (v_num, v_year, v_seq, current_date, b.area, b.kind, b.account_id, b.to_account_id,
          -b.amount_cents, left('Storno zu ' || b.number || ': ' || trim(p_reason), 300), b.category, b.member_id,
          b.fee_year, b.id, auth.uid(),
          (select coalesce(nullif(name, ''), email) from vw_users where id = auth.uid()))
  returning id into v_id;
  update vw_bookings set cancelled_by = v_id where id = b.id;
  return json_build_object('id', v_id, 'number', v_num);
end;
$$;

/* ---------------- M3: Beleg nur nachreichen, nicht ersetzen ---------------- */

create or replace function public.vw_set_receipt(p_id bigint, p_path text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_path text := nullif(left(coalesce(p_path, ''), 200), '');
begin
  if not vw_can_write() then
    raise exception 'Keine Berechtigung';
  end if;
  if v_path is null then
    raise exception 'Kein Beleg angegeben';
  end if;
  update vw_bookings set receipt_path = v_path where id = p_id and receipt_path is null;
  if not found then
    if exists (select 1 from vw_bookings where id = p_id) then
      raise exception 'Diese Buchung hat schon einen Beleg. Ein Beleg kann nicht ersetzt werden – bei einem Fehler bitte stornieren und neu buchen';
    end if;
    raise exception 'Buchung nicht gefunden';
  end if;
  return true;
end;
$$;

/* ---------------- Rechte ---------------- */

revoke all on function public._vw_accounts_guard()            from public, anon, authenticated;
revoke all on function public._vw_settings_guard()            from public, anon, authenticated;
revoke all on function public.vw_close_year(int)              from public, anon;
revoke all on function public.vw_add_booking(jsonb)           from public, anon;
revoke all on function public.vw_cancel_booking(bigint, text) from public, anon;
revoke all on function public.vw_set_receipt(bigint, text)    from public, anon;
grant execute on function public.vw_close_year(int)              to authenticated;
grant execute on function public.vw_add_booking(jsonb)           to authenticated;
grant execute on function public.vw_cancel_booking(bigint, text) to authenticated;
grant execute on function public.vw_set_receipt(bigint, text)    to authenticated;
