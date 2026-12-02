/**
 * Procedural sound effects via WebAudio — no audio files to license.
 */
export type SfxName = "place" | "explode" | "pickup" | "purchase" | "trapped" | "pop" | "freed" | "denied" | "win";

/** Tiny synth that plays one-shot effects. */
export class Sfx {
  private ctx: AudioContext | undefined;
  muted = false;

  /** The shared AudioContext once unlocked (music plays through it too). */
  get context(): AudioContext | undefined {
    return this.ctx;
  }

  /** Must be called from a user gesture before sounds can play. */
  unlock(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
  }

  play(name: SfxName): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) {
      return;
    }
    const t = ctx.currentTime;
    switch (name) {
      case "place":
        this.tone(ctx, t, "sine", 660, 990, 0.12, 0.15);
        break;
      case "explode":
        this.noise(ctx, t, 0.45, 0.35, 900);
        this.tone(ctx, t, "sawtooth", 180, 40, 0.4, 0.18);
        break;
      case "pickup":
        this.tone(ctx, t, "triangle", 880, 1320, 0.09, 0.15);
        this.tone(ctx, t + 0.08, "triangle", 1320, 1760, 0.1, 0.12);
        break;
      case "purchase":
        this.tone(ctx, t, "square", 1568, 1568, 0.07, 0.08);
        this.tone(ctx, t + 0.07, "square", 2093, 2093, 0.14, 0.08);
        break;
      case "trapped":
        this.tone(ctx, t, "sine", 520, 220, 0.4, 0.2);
        break;
      case "pop":
        this.noise(ctx, t, 0.15, 0.3, 3000);
        this.tone(ctx, t, "square", 300, 80, 0.25, 0.15);
        break;
      case "freed":
        this.tone(ctx, t, "sine", 400, 1200, 0.25, 0.18);
        break;
      case "denied":
        this.tone(ctx, t, "square", 200, 160, 0.18, 0.1);
        break;
      case "win":
        [523, 659, 784, 1047].forEach((f, i) => this.tone(ctx, t + i * 0.12, "triangle", f, f, 0.25, 0.18));
        break;
    }
  }

  private tone(
    ctx: AudioContext,
    start: number,
    type: OscillatorType,
    from: number,
    to: number,
    duration: number,
    volume: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + duration);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  private noise(ctx: AudioContext, start: number, duration: number, volume: number, cutoff: number): void {
    const length = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start(start);
  }
}
