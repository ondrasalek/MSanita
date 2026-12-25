-- Relace se neruší smazáním: odhlášené zařízení se musí dozvědět, že má smazat údaje o pacientech.
alter table sessions
  add column id uuid not null unique default gen_random_uuid(),
  -- full = přihlášen, totp = čeká na kód, enroll = musí si nastavit druhé ověření
  add column stage text not null default 'full' check (stage in ('full', 'totp', 'enroll')),
  add column created_at timestamptz not null default now(),
  add column last_seen_at timestamptz not null default now(),
  add column revoked_at timestamptz;

alter table users
  add column totp_secret text,
  add column totp_pending text,
  -- Naposledy použitý časový krok, každý kód platí jen jednou.
  add column totp_step bigint not null default 0;

create table passkeys (
  id bytea primary key,
  user_id uuid not null references users on delete cascade,
  name text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

-- Kdo co viděl a změnil. Jméno pacienta se sem nekopíruje, jen odkaz na převoz.
create table audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid references users,
  action text not null,
  detail text not null default '',
  transport_id uuid references transports,
  day date,
  ip text not null default ''
);
create index on audit (at);
create index on audit (transport_id);
create index on audit (day) where day is not null;
