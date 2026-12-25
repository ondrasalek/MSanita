-- Ukázková data podle příkladů z bakalářské práce. Pacienti jsou smyšlení.
insert into vehicles (plate, name) values
  ('6Z1 4702', 'VW Transporter'), ('4A2 3000', 'Mercedes Sprinter'), ('7Z5 1180', 'Ford Transit');

insert into places (name, address, lat, lon) values
  ('KNTB Zlín', 'Havlíčkovo nábřeží 600, Zlín', 49.22826, 17.69849),
  ('Lukov DS', 'Domov pro seniory, Lukov', 49.29233, 17.73310),
  ('Obeciny IX', 'Obeciny IX, Zlín', 49.22377, 17.69650),
  ('Náměstí Míru, Zlín', 'náměstí Míru, Zlín', 49.22657, 17.66695),
  ('FN Olomouc', 'I. P. Pavlova 185/6, Olomouc', 49.58376, 17.23658),
  ('FN Brno Bohunice', 'Jihlavská 20, Brno', 49.17541, 16.57387),
  ('Nemocnice Kroměříž', 'Havlíčkova 660, Kroměříž', 49.29119, 17.37969),
  ('Nemocnice Uherské Hradiště', 'J. E. Purkyně 365, Uherské Hradiště', 49.06325, 17.45361);

insert into transports (day, pickup, arrive_by, from_name, from_lat, from_lon, to_name, to_lat, to_lon,
  patient, phone, insurer, mobility, oxygen, escorts, note, driver_id, updated_by)
select (now() at time zone 'Europe/Prague')::date, x.pickup::time, x.arrive::time, f.name, f.lat, f.lon, t.name, t.lat, t.lon,
  x.patient, x.phone, x.insurer, x.mobility, x.oxygen, x.escorts, x.note,
  (select id from users where login = x.driver), (select id from users where login = 'dispecer')
from (values
  ('10:30', '11:00', 'Lukov DS', 'KNTB Zlín', 'p. Macek', '+420 700 000 001', '111', 'lezici', false, 1, 'Doprovod: manželka', 'jan'),
  ('11:10', '12:30', 'Obeciny IX', 'FN Olomouc', 'p. Novák', '+420 700 000 002', '211', 'chodici', true, 0, 'Kardiologie', 'jan'),
  ('11:00', '12:40', 'Náměstí Míru, Zlín', 'FN Brno Bohunice', 'p. Kopecký', '+420 700 000 003', '205', 'sedici', false, 0, '', 'petr'),
  ('14:00', '14:45', 'Nemocnice Kroměříž', 'KNTB Zlín', 'pí Dvořáková', '+420 700 000 004', '111', 'sedici', false, 0, 'Překlad na interní oddělení', null)
) as x(pickup, arrive, from_name, to_name, patient, phone, insurer, mobility, oxygen, escorts, note, driver)
join places f on f.name = x.from_name join places t on t.name = x.to_name;

insert into patients (id, name, phone, insurer) select id, patient, phone, insurer from transports;
update transports set patient_id = id;
