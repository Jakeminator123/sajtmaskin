"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

const NOTES = [
  { note: "C4", key: "a", hz: 261.63 },
  { note: "D4", key: "s", hz: 293.66 },
  { note: "E4", key: "d", hz: 329.63 },
  { note: "F4", key: "f", hz: 349.23 },
  { note: "G4", key: "g", hz: 392 },
  { note: "A4", key: "h", hz: 440 },
  { note: "B4", key: "j", hz: 493.88 },
  { note: "C5", key: "k", hz: 523.25 },
] as const;

export function PlayablePiano({
  label = "Spelbart piano",
  instructions = "Tryck på en tangent eller använd A S D F G H J K när pianot har fokus.",
}: {
  label?: string;
  instructions?: string;
}) {
  const titleId = useId();
  const instructionsId = useId();
  const audio = useRef<AudioContext | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [audioAvailable, setAudioAvailable] = useState(true);

  useEffect(() => () => {
    const context = audio.current;
    audio.current = null;
    if (context && context.state !== "closed") void context.close().catch(() => undefined);
  }, []);

  async function play(pitch: (typeof NOTES)[number]) {
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      if (context.state !== "running" && context.state !== "closed") await context.resume();
      if (context !== audio.current) return;
      if (context.state !== "running") {
        setAudioAvailable(false);
        return;
      }

      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime;
      oscillator.type = "triangle";
      oscillator.frequency.value = pitch.hz;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.46);
      oscillator.connect(gain).connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
      oscillator.start(start);
      oscillator.stop(start + 0.48);
      setAudioAvailable(true);
      setNote(pitch.note);
    } catch {
      setAudioAvailable(false);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    const pitch = NOTES.find(({ key }) => key === event.key.toLowerCase());
    if (!pitch) return;
    event.preventDefault();
    void play(pitch);
  }

  return (
    <section aria-labelledby={titleId} aria-describedby={instructionsId} onKeyDown={handleKey} className="space-y-3">
      <h2 id={titleId} className="text-xl font-semibold">{label}</h2>
      <p id={instructionsId} className="text-sm">{instructions}</p>
      <div className="grid grid-cols-4 gap-1 min-[400px]:grid-cols-8">
        {NOTES.map((pitch) => (
          <button
            key={pitch.note}
            type="button"
            aria-label={`Spela ${pitch.note}`}
            aria-keyshortcuts={pitch.key.toUpperCase()}
            data-last-played={note === pitch.note}
            onClick={() => void play(pitch)}
            className="flex min-h-14 min-w-0 flex-col items-center justify-between gap-4 rounded-b-md border border-current/35 px-1 py-2 active:bg-current/20 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-1 data-[last-played=true]:bg-current/10"
          >
            <span>{pitch.note}</span>
            <kbd aria-hidden="true" className="text-xs opacity-70">{pitch.key.toUpperCase()}</kbd>
          </button>
        ))}
      </div>
      <p role="status" className="min-h-5 text-sm">
        {audioAvailable ? (note ? `Senast spelad ton: ${note}` : "") : "Ljudet är inte tillgängligt i den här webbläsaren."}
      </p>
    </section>
  );
}
