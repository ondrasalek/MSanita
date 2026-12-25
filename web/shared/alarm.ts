import { useEffect, useRef } from 'react';
import type { Note } from './types.ts';

let audio: AudioContext | undefined;
const session = () => (navigator as { audioSession?: { type: string } }).audioSession;

let unlocked: Promise<void> | undefined;
let ringing = false;

// Prohlížeč pustí zvuk až po prvním dotyku stránky, iPhone až po zvednutí prstu.
addEventListener('pointerup', () => {
  if (audio) return;
  audio = new AudioContext();
  unlocked = audio.resume().then(() => audio!.suspend());
});

/** Třikrát dva střídavé tóny, asi 2,5 sekundy. */
export async function ring() {
  navigator.vibrate?.([400, 150, 400, 150, 400]);
  if (!audio || ringing) return;
  ringing = true;
  await unlocked;
  // iPhone jinak zvuk stránky ztlumí přepínačem tichého režimu.
  if (session()) session()!.type = 'playback';
  await audio.resume();
  const gain = audio.createGain();
  gain.gain.value = 0.9;
  gain.connect(audio.destination);
  const start = audio.currentTime + 0.05;
  for (let i = 0; i < 6; i++) {
    const tone = audio.createOscillator();
    tone.type = 'square'; // pronikavější než sinus, v autě je hluk
    tone.frequency.value = i % 2 ? 1320 : 990;
    tone.connect(gain);
    const at = start + i * 0.3 + Math.floor(i / 2) * 0.25;
    tone.start(at);
    tone.stop(at + 0.28);
    // Uspat po dohrání, aby aplikace neblokovala rádio nebo navigaci.
    if (i === 5) tone.onended = () => {
      ringing = false;
      void audio!.suspend();
      if (session()) session()!.type = 'auto';
    };
  }
}

/** Zazvoní, když přibude nepřečtené oznámení. Ta, která už při otevření čekala, nezvoní. */
export function useAlarm(notes: Note[] | undefined) {
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!notes) return;
    if (known.current && notes.some((n) => !n.read_at && !known.current!.has(n.id))) void ring().catch(() => {});
    known.current = new Set(notes.map((n) => n.id));
  }, [notes]);
}
