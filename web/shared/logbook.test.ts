import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peakLoad, people, replay } from './logbook.ts';
import { addDays, hm5, pragueDay } from './time.ts';
import type { Ev, Kind, Transport } from './types.ts';

let n = 0;
const ev = (time: string, kind: Kind, odometer: number | null, place: string | null, transport_id: string | null = null, more: Partial<Ev> = {}): Ev => ({
  id: `e${n++}`, shift_id: 's', kind, at: `2022-12-17T${time}:00+01:00`, odometer, place, transport_id, ...more,
});

// Tabulka 1 z bakalářské práce.
const table1 = () => [
  ev('10:00', 'shift_start', 355637, 'KNTB'),
  ev('10:15', 'enroute', null, 'Lukov DS', 'macek'),
  ev('10:30', 'at_pickup', 355647, 'Lukov DS', 'macek'),
  ev('10:35', 'depart', 355647, 'Lukov DS', 'macek'),
  ev('10:50', 'arrive', 355657, 'KNTB', 'macek'),
  ev('10:55', 'enroute', null, 'Obeciny IX', 'novak'),
  ev('11:05', 'at_pickup', 355658, 'Obeciny IX', 'novak'),
  ev('11:10', 'depart', 355658, 'Obeciny IX', 'novak'),
  ev('12:20', 'arrive', 355733, 'FN Olomouc', 'novak'),
  ev('12:30', 'enroute', null, 'KNTB'),
  ev('13:45', 'free_arrive', 355807, 'KNTB'),
  ev('14:00', 'shift_end', 355807, 'KNTB'),
];

test('kniha jízd odpovídá Tabulce 1', () => {
  const book = replay(table1());
  assert.deepEqual(
    book.legs.map((l) => [hm5(l.departAt), hm5(l.arriveAt), l.from, l.to, l.onboard.join(), l.km]),
    [
      ['10:15', '10:30', 'KNTB', 'Lukov DS', '', 10],
      ['10:35', '10:50', 'Lukov DS', 'KNTB', 'macek', 10],
      ['10:55', '11:05', 'KNTB', 'Obeciny IX', '', 1],
      ['11:10', '12:20', 'Obeciny IX', 'FN Olomouc', 'novak', 75],
      ['12:30', '13:45', 'FN Olomouc', 'KNTB', '', 74],
    ],
  );
  assert.equal(book.fullKm, 85);
  assert.equal(book.emptyKm, 85);
  assert.equal(book.delivered.length, 2);
  assert.equal(people(book.boarded, [{ id: 'macek', escorts: 1 }, { id: 'novak', escorts: 0 }] as Transport[]), 3);
});

test('stačí jen Výjezd a Příjezd, prázdné km se dopočítají', () => {
  const book = replay(table1().filter((e) => !['enroute', 'at_pickup', 'free_arrive'].includes(e.kind)));
  assert.equal(book.fullKm, 85);
  assert.equal(book.emptyKm, 85);
});

test('společná jízda dvou pacientů nezapočte km dvakrát', () => {
  const book = replay([
    ev('08:00', 'shift_start', 100, 'A'),
    ev('08:10', 'depart', 110, 'B', 'x'),
    ev('08:20', 'depart', 115, 'C', 'y'),
    ev('08:40', 'arrive', 135, 'D', 'x'),
    ev('08:41', 'arrive', 135, 'D', 'y'),
  ]);
  assert.deepEqual(book.legs.map((l) => [l.km, l.onboard.join()]), [[10, ''], [5, 'x'], [20, 'x,y']]);
  assert.equal(book.fullKm, 25);
  assert.deepEqual(book.onboard, []);
});

test('vrácený krok se nepočítá, ani když se vrací ještě offline', () => {
  const wrong = ev('08:10', 'depart', 999, 'B', 'x');
  const book = replay([ev('08:00', 'shift_start', 100, 'A'), wrong, ev('08:11', 'undo', null, null, null, { ref_id: wrong.id })]);
  assert.deepEqual([book.legs.length, book.odometer, book.onboard.length], [0, 100, 0]);
  assert.equal(replay([ev('08:00', 'shift_start', 100, 'A'), { ...wrong, undone: true }]).odometer, 100);
});

test('kapacita počítá jen převozy, které se časově kryjí', () => {
  const t = (id: string, pickup: string, arrive_by: string, escorts = 0) => ({ id, day: 'd', pickup, arrive_by, escorts, driver_id: 'r', status: 'planned' as const });
  const all = [t('a', '08:00', '09:00', 1), t('b', '08:30', '09:30', 1), t('c', '09:00', '10:00', 3)];
  assert.equal(peakLoad(all[0], all), 4);
  assert.equal(peakLoad(all[1], all), 6);
  assert.equal(peakLoad(t('d', '12:00', '13:00'), all), 1);
});

test('české datum po půlnoci a zaokrouhlení nahoru', () => {
  assert.equal(pragueDay('2022-12-16T23:30:00Z'), '2022-12-17');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(hm5('2022-12-17T10:31:00+01:00'), '10:35');
  assert.equal(hm5('2022-12-17T10:35:00+01:00'), '10:35');
});
