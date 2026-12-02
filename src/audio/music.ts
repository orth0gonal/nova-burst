/**
 * Procedural background music: a small step sequencer on WebAudio that
 * plays pad chords, bass, an arpeggio, light drums and bell sparkles from a
 * map's `MapMusic` parameters. Nothing is sampled, so there is no licensing.
 */
import type { MapMusic } from "@/maps/types";

const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_S = 0.2;
const STEPS_PER_BAR = 16;
const MASTER_VOLUME = 0.2;
const MUTE_KEY = "nova-burst.music-muted.v1";

interface Groove {
  readonly kick: readonly number[];
  readonly snare: readonly number[];
  readonly hat: readonly number[];
  readonly bass: readonly number[];
}

const GROOVES: Record<MapMusic["groove"], Groove> = {
  soft: { kick: [0, 10], snare: [8], hat: [4, 12], bass: [0, 6, 8, 14] },
  driving: { kick: [0, 6, 8], snare: [4, 12], hat: [2, 6, 10, 14], bass: [0, 3, 6, 8, 11, 14] },
};

/** How the track should feel right now. */
export type MusicMood = "menu" | "match" | "climax";

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Looping generative soundtrack for menus and matches. */
export class MusicPlayer {
  private ctx: AudioContext | undefined;
  private master: GainNode | undefined;
  private delayIn: GainNode | undefined;
  private noise: AudioBuffer | undefined;
  private track: MapMusic | undefined;
  private mood: MusicMood = "menu";
  private timer: number | undefined;
  private nextStepTime = 0;
  private step = 0;
  private bar = 0;
  private muted: boolean;

  constructor() {
    let saved = false;
    try {
      saved = localStorage.getItem(MUTE_KEY) === "1";
    } catch (err) {
      console.warn("Could not read music preference", err);
    }
    this.muted = saved;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Bind to an unlocked AudioContext (shared with sound effects). */
  attach(ctx: AudioContext): void {
    if (this.ctx === ctx) {
      return;
    }
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 3;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER_VOLUME;
    this.master.connect(comp);

    // Dotted-eighth echo: the "space" feel on arps and bells.
    this.delayIn = ctx.createGain();
    const delay = ctx.createDelay(1);
    const feedback = ctx.createGain();
    const tone = ctx.createBiquadFilter();
    const wet = ctx.createGain();
    delay.delayTime.value = 0.36;
    feedback.gain.value = 0.38;
    tone.type = "lowpass";
    tone.frequency.value = 2400;
    wet.gain.value = 0.35;
    this.delayIn.connect(delay);
    delay.connect(tone).connect(feedback).connect(delay);
    tone.connect(wet).connect(this.master);

    const length = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    if (this.track) {
      this.startClock();
    }
  }

  /** Start (or switch to) a track. Switching keeps the clock running. */
  play(track: MapMusic, mood: MusicMood): void {
    const changed = this.track !== track;
    this.track = track;
    this.mood = mood;
    if (changed) {
      this.step = 0;
      this.bar = 0;
      if (this.ctx) {
        this.nextStepTime = this.ctx.currentTime + 0.1;
      }
    }
    this.startClock();
  }

  setMood(mood: MusicMood): void {
    this.mood = mood;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : MASTER_VOLUME, this.ctx.currentTime, 0.05);
    }
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? "1" : "0");
    } catch (err) {
      console.warn("Could not save music preference", err);
    }
    return this.muted;
  }

  private startClock(): void {
    if (!this.ctx || this.timer !== undefined) {
      return;
    }
    this.nextStepTime = this.ctx.currentTime + 0.1;
    this.timer = window.setInterval(() => this.schedule(), LOOKAHEAD_MS);
  }

  private schedule(): void {
    const ctx = this.ctx;
    const track = this.track;
    if (!ctx || !track) {
      return;
    }
    // After a long background-tab stall, resync instead of bursting notes.
    if (this.nextStepTime < ctx.currentTime - 0.5) {
      this.nextStepTime = ctx.currentTime + 0.05;
    }
    while (this.nextStepTime < ctx.currentTime + SCHEDULE_AHEAD_S) {
      this.playStep(track, this.step, this.nextStepTime);
      const bpm = this.mood === "climax" ? track.bpm * 1.08 : track.bpm;
      this.nextStepTime += 60 / bpm / 4;
      this.step = (this.step + 1) % STEPS_PER_BAR;
      if (this.step === 0) {
        this.bar += 1;
      }
    }
  }

  /** Chord tones for a bar: triad on the degree, plus the same an octave up. */
  private chord(track: MapMusic, bar: number): number[] {
    const degree = track.progression[bar % track.progression.length];
    const tones: number[] = [];
    for (let octave = 0; octave < 2; octave++) {
      for (const offset of [0, 2, 4]) {
        const idx = degree + offset;
        const semis = track.scale[idx % 7] + 12 * Math.floor(idx / 7) + 12 * octave;
        tones.push(track.rootMidi + 12 + semis);
      }
    }
    return tones;
  }

  private playStep(track: MapMusic, step: number, t: number): void {
    const chord = this.chord(track, this.bar);
    const groove = GROOVES[track.groove];
    const stepLen = 60 / track.bpm / 4;
    const inMatch = this.mood !== "menu";

    if (step === 0) {
      for (const note of chord.slice(0, 3)) {
        this.pad(track, midiToHz(note), t, stepLen * STEPS_PER_BAR);
      }
    }
    if (groove.bass.includes(step)) {
      const octaveJump = step === 8 && track.groove === "driving" ? 12 : 0;
      this.bass(midiToHz(chord[0] - 12 + octaveJump), t, stepLen * 1.6);
    }
    const arpIndex = track.arpPattern[step];
    if (arpIndex >= 0 && (inMatch || step % 2 === 0)) {
      this.arp(track, midiToHz(chord[arpIndex % chord.length] + 12), t, stepLen * 0.9);
    }
    if (Math.random() < track.sparkle) {
      const note = chord[Math.floor(Math.random() * chord.length)] + 24;
      this.bell(midiToHz(note), t);
    }
    if (!inMatch) {
      return;
    }
    if (groove.kick.includes(step)) {
      this.kick(t);
    }
    if (groove.snare.includes(step)) {
      this.snare(t);
    }
    const climaxHat = this.mood === "climax" && step % 2 === 0;
    if (groove.hat.includes(step) || climaxHat) {
      this.hat(t, step % 4 === 2 ? 0.07 : 0.045);
    }
  }

  private voice(
    type: OscillatorType,
    freq: number,
    t: number,
    dur: number,
    peak: number,
    attack: number,
    cutoff: number,
    send = false,
    detune = 0,
  ): void {
    const ctx = this.ctx as AudioContext;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    osc.detune.value = detune;
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(peak, t + attack);
    gain.gain.setTargetAtTime(0.0001, t + Math.max(attack, dur * 0.6), dur * 0.25);
    osc.connect(filter).connect(gain).connect(this.master as GainNode);
    if (send && this.delayIn) {
      gain.connect(this.delayIn);
    }
    osc.start(t);
    osc.stop(t + dur * 1.8 + 0.1);
  }

  private pad(track: MapMusic, freq: number, t: number, dur: number): void {
    for (const detune of [-7, 7]) {
      this.voice(track.padWave, freq, t, dur, 0.05, dur * 0.25, track.brightness * 0.7, false, detune);
    }
  }

  private bass(freq: number, t: number, dur: number): void {
    this.voice("sine", freq, t, dur, 0.32, 0.01, 600);
    this.voice("triangle", freq * 2, t, dur * 0.6, 0.06, 0.01, 900);
  }

  private arp(track: MapMusic, freq: number, t: number, dur: number): void {
    this.voice(track.arpWave, freq, t, dur, track.arpWave === "square" ? 0.035 : 0.07, 0.005, track.brightness, true);
  }

  private bell(freq: number, t: number): void {
    this.voice("sine", freq, t, 0.9, 0.05, 0.003, 8000, true);
    this.voice("sine", freq * 2.76, t, 0.4, 0.015, 0.003, 9000, true);
  }

  private kick(t: number): void {
    const ctx = this.ctx as AudioContext;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    gain.gain.setValueAtTime(0.55, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(gain).connect(this.master as GainNode);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  private noiseHit(t: number, dur: number, volume: number, type: BiquadFilterType, freq: number): void {
    const ctx = this.ctx as AudioContext;
    const src = ctx.createBufferSource();
    src.buffer = this.noise as AudioBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(gain).connect(this.master as GainNode);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  private snare(t: number): void {
    this.noiseHit(t, 0.16, 0.16, "bandpass", 1800);
  }

  private hat(t: number, volume: number): void {
    this.noiseHit(t, 0.045, volume, "highpass", 7500);
  }
}
