-- Karta pacienta. Převoz si dál drží údaje platné v době jízdy.
create table patients (
  id uuid primary key default gen_random_uuid(),
  code int generated always as identity (start with 1001) unique,
  name text not null check (name <> ''),
  -- Číslo pojištěnce (rodné číslo) bez lomítka. Řidič ho nikdy nedostane.
  insured_no text not null default '' check (insured_no ~ '^([0-9]{9,10})?$'),
  phone text not null default '',
  insurer text not null default '',
  created_at timestamptz not null default now()
);
create unique index on patients (insured_no) where insured_no <> '';

-- Převozy se stejným číslem cesty jedou společně.
create sequence trip_numbers as int start with 1001;
alter table transports
  add column patient_id uuid references patients on delete set null,
  add column trip_id int not null default nextval('trip_numbers');
create index on transports (patient_id);
create index on transports (trip_id);

-- Dosavadní převozy: každý má vlastní kartu, podle jména se lidé slučovat nesmí.
insert into patients (id, name, phone, insurer) select id, patient, phone, insurer from transports where patient <> 'Odstraněno';
update transports set patient_id = id where patient <> 'Odstraněno';

-- Archiv a export vydají mnoho převozů najednou.
alter table audit add column transports uuid[];

create or replace view transport_full as
select t.id, t.day, to_char(t.pickup, 'HH24:MI') as pickup, to_char(t.arrive_by, 'HH24:MI') as arrive_by,
  t.from_name, t.from_lat, t.from_lon, t.to_name, t.to_lat, t.to_lon,
  t.patient, t.phone, t.insurer, t.mobility, t.oxygen, t.escorts, t.note,
  t.driver_id, u.name as driver_name, t.cancelled_at, t.version,
  e.departed_at, e.arrived_at, e.failed_note,
  case
    when e.arrived_at is not null then 'done'
    when e.departed_at is not null then 'onboard'
    when t.cancelled_at is not null then 'cancelled'
    when e.failed_note is not null then 'failed'
    when e.at_pickup then 'at_pickup'
    when e.enroute then 'enroute'
    when t.driver_id is null then 'unassigned'
    else 'planned'
  end as status,
  t.trip_id, t.patient_id, p.code as patient_code
from transports t
left join users u on u.id = t.driver_id
left join patients p on p.id = t.patient_id
left join lateral (
  -- Výjezd a příjezd platí od kohokoli, rozpracované kroky jen od současného řidiče.
  select max(e.at) filter (where e.kind = 'depart') as departed_at,
    max(e.at) filter (where e.kind = 'arrive') as arrived_at,
    max(e.note) filter (where e.kind = 'failed' and s.driver_id = t.driver_id) as failed_note,
    bool_or(e.kind = 'at_pickup' and s.driver_id = t.driver_id) as at_pickup,
    bool_or(e.kind = 'enroute' and s.driver_id = t.driver_id) as enroute
  from events e join shifts s on s.id = e.shift_id
  where e.transport_id = t.id and not e.undone
) e on true;
