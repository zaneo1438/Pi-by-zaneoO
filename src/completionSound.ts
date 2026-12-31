// Soft two-note completion chime synthesized with Web Audio API (no audio assets).

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (audioCtx) return audioCtx;

  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
    return audioCtx;
  } catch {
    return null;
  }
}

/** Initialize/resume the AudioContext from a user gesture (e.g. clicking Send). */
export function unlockCompletionSound(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
}

/**
 * Play a restrained C5 -> G5 sine chime.
 * First note ~0.12s, second note ~0.25s with a slight overlap, peak gain 0.10.
 */
interface ToneNote {
  frequency: number;
  start: number;
  duration: number;
  peak: number;
}

function playTones(notes: ToneNote[]): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const play = () => {
    try {
      const now = ctx.currentTime;
      for (const note of notes) {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        const t0 = now + note.start;
        const t1 = t0 + note.duration;
        const attackEnd = t0 + 0.02;

        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(note.frequency, t0);

        // Fast fade-in to avoid clicks, then smooth exponential decay.
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(note.peak, attackEnd);
        gain.gain.exponentialRampToValueAtTime(0.0001, t1);

        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(t0);
        oscillator.stop(t1 + 0.02);
      }
    } catch {
      /* audio is best-effort; never break the UI */
    }
  };

  if (ctx.state === "suspended") {
    void ctx
      .resume()
      .then(play)
      .catch(() => {});
  } else {
    play();
  }
}

/**
 * Play a restrained C5 -> G5 sine chime for task completion.
 * First note ~0.12s, second note ~0.25s with a slight overlap, peak gain 0.10.
 */
export function playCompletionSound(): void {
  playTones([
    { frequency: 523.25, start: 0, duration: 0.12, peak: 0.1 },
    { frequency: 783.99, start: 0.1, duration: 0.25, peak: 0.095 },
  ]);
}

/**
 * Play a lower, gently descending G4 -> C4 sine reminder for task errors.
 */
export function playErrorSound(): void {
  playTones([
    { frequency: 392.0, start: 0, duration: 0.18, peak: 0.09 },
    { frequency: 261.63, start: 0.15, duration: 0.32, peak: 0.085 },
  ]);
}
