create table settings (key text primary key, value text not null);

create table users (
  id uuid primary key default gen_random_uuid(),
  login text not null unique check (login <> ''),
  name text not null check (name <> ''),
  password_hash text not null,
  role text not null check (role in ('ridic', 'dispecink')),
  active boolean not null default true
);

create table sessions (
  token_hash bytea primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);

create table vehicles (
  id uuid primary key default gen_random_uuid(),
  plate text not null unique check (plate <> ''),
  name text not null default '',
  active boolean not null default true
);

create table places (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name <> ''),
  address text not null default '',
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180)
);

-- Plán: vlastní ho dispečer.
create table transports (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  pickup time not null,
  arrive_by time,
  from_name text not null check (from_name <> ''),
  from_lat double precision, from_lon double precision,
  to_name text not null check (to_name <> ''),
  to_lat double precision, to_lon double precision,
  patient text not null check (patient <> ''),
  phone text not null default '',
  insurer text not null default '',
  mobility text not null check (mobility in ('chodici', 'sedici', 'lezici')),
  oxygen boolean not null default false,
  escorts int not null default 0 check (escorts between 0 and 3),
  note text not null default '',
  driver_id uuid references users,
  -- Kdo převoz měl dřív: offline řidič ho mohl odvézt, než se o změně dozvěděl.
  prev_drivers uuid[] not null default '{}',
  cancelled_at timestamptz,
  version int not null default 1,
  updated_by uuid not null references users,
  updated_at timestamptz not null default now()
);
create index on transports (day);

create table shifts (
  id uuid primary key,
  driver_id uuid not null references users,
  vehicle_id uuid not null references vehicles,
  started_at timestamptz not null,
  ended_at timestamptz
);
create index on shifts (started_at);

-- Skutečnost: vlastní ji řidič. Pouze přibývá, id vzniká v zařízení.
create table events (
  id uuid primary key,
  shift_id uuid not null references shifts,
  kind text not null check (kind in ('shift_start', 'enroute', 'at_pickup', 'depart', 'arrive', 'failed', 'free_arrive', 'undo', 'shift_end')),
  at timestamptz not null,
  odometer int check (odometer between 0 and 9999999),
  place text,
  transport_id uuid references transports,
  ref_id uuid,
  note text not null default '',
  undone boolean not null default false,
  received_at timestamptz not null default now()
);
create index on events (shift_id);
create index on events (transport_id);

create table positions (
  shift_id uuid not null references shifts,
  at timestamptz not null,
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  speed double precision,
  accuracy double precision,
  primary key (shift_id, at)
);

-- user_id null = společná schránka dispečinku.
create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users,
  title text not null,
  body text not null default '',
  day date,
  created_at timestamptz not null default clock_timestamp(),
  read_at timestamptz
);
create index on notifications (user_id, created_at desc);

create table push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references users on delete cascade,
  p256dh text not null,
  auth text not null
);

create view transport_full as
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
  end as status
from transports t
left join users u on u.id = t.driver_id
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

create view shift_full as
select s.id, s.driver_id, u.name as driver_name, s.vehicle_id, v.plate, s.started_at, s.ended_at,
  (select coalesce(json_agg(x order by x.at, x.received_at), '[]') from (
    select id, shift_id, kind, at, odometer, place, transport_id, ref_id, note, undone, received_at
    from events where shift_id = s.id) x) as events
from shifts s join users u on u.id = s.driver_id join vehicles v on v.id = s.vehicle_id;
