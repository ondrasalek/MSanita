export type Kind = 'shift_start' | 'enroute' | 'at_pickup' | 'depart' | 'arrive' | 'failed' | 'free_arrive' | 'undo' | 'shift_end';

/** Záznam o tom, co se skutečně stalo. Vzniká v zařízení řidiče. */
export interface Ev {
  id: string;
  shift_id: string;
  kind: Kind;
  at: string;
  odometer?: number | null;
  place?: string | null;
  transport_id?: string | null;
  ref_id?: string | null;
  note?: string;
  undone?: boolean;
  vehicle_id?: string;
}

export type Status = 'unassigned' | 'planned' | 'enroute' | 'at_pickup' | 'onboard' | 'done' | 'failed' | 'cancelled';
export type Mobility = 'chodici' | 'sedici' | 'lezici';

export interface Transport {
  id: string;
  day: string;
  pickup: string;
  arrive_by: string | null;
  from_name: string;
  from_lat: number | null;
  from_lon: number | null;
  to_name: string;
  to_lat: number | null;
  to_lon: number | null;
  patient: string;
  phone: string;
  insurer: string;
  mobility: Mobility;
  oxygen: boolean;
  escorts: number;
  note: string;
  driver_id: string | null;
  driver_name: string | null;
  cancelled_at: string | null;
  version: number;
  status: Status;
  failed_note: string | null;
  /** Převozy se stejným číslem jedou společně. */
  trip_id: number;
  patient_id: string | null;
  patient_code: number | null;
  /** Jen v dispečinku, řidič číslo pojištěnce nedostane. */
  insured_no?: string;
}

export interface Shift {
  id: string;
  driver_id: string;
  driver_name: string;
  vehicle_id: string;
  plate: string;
  started_at: string;
  ended_at: string | null;
  events: Ev[];
}

export interface Vehicle { id: string; plate: string; name: string; active: boolean }
export interface Place { id: string; name: string; address: string; lat: number; lon: number }
export interface Note { id: string; title: string; body: string; day?: string | null; created_at: string; read_at: string | null }
export interface MapInfo { version: string; size: number; url: string }

export const STATUS: Record<Status, string> = {
  unassigned: 'Nepřidělen',
  planned: 'Naplánován',
  enroute: 'Jede k pacientovi',
  at_pickup: 'U pacienta',
  onboard: 'Pacient ve voze',
  done: 'Hotovo',
  failed: 'Neuskutečněn',
  cancelled: 'Zrušen',
};
export const MOBILITY: Record<Mobility, string> = { chodici: 'chodící', sedici: 'sedící', lezici: 'ležící' };

export const details = (t: Transport) =>
  [MOBILITY[t.mobility], t.oxygen && 'kyslík', t.escorts > 0 && `doprovod ${t.escorts}×`].filter(Boolean).join(', ');
