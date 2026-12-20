export interface StationDef {
  name: string;
  dj: string;
  bpm: number;
  tagline: string;
  djLines: string[];
  jingleNotes: number[];
}

export const STATIONS: StationDef[] = [
  {
    name: 'FLAMINGO 98.6',
    dj: 'RICKY WAVE',
    bpm: 116,
    tagline: 'NEON SYNTHWAVE',
    jingleNotes: [523.25, 659.25, 783.99, 1046.5],
    djLines: [
      'RICKY WAVE: NIGHT IS PINK TONIGHT.',
      'KEEP THOSE WINGS ABOVE THE PALMS.',
      'FLAMINGO 98.6, ALL SYNTH ALL NIGHT.',
      'HOT NEON BREEZE OFF STARLIGHT BAY.',
      'NEXT UP: PURE CHROME HORIZONS.',
      'SPOTTED A SEAGULL ON A BIPLANE.',
    ],
  },
  {
    name: 'WAVE 102',
    dj: 'CORALINE',
    bpm: 86,
    tagline: 'SMOOTH 80S JAM',
    jingleNotes: [392.0, 493.88, 587.33, 739.99],
    djLines: [
      'CORALINE: EASY GLIDE, MY FRIENDS.',
      'WAVE 102. VELVET SKIES, ZERO RUSH.',
      'WATCH THE SUN MELT INTO THE BAY.',
      'SMOOTH LIGHTS ON NEON STRIP.',
      'COOL TIDE, WARM CHORDS, FLY SOFT.',
      'MIDNIGHT ON THE CAUSEWAY BRIDGE.',
    ],
  },
  {
    name: 'NIGHTDRIVE 88.8',
    dj: 'REX TURBO',
    bpm: 132,
    tagline: 'FAST ELECTRO',
    jingleNotes: [440.0, 440.0, 587.33, 880.0],
    djLines: [
      'REX TURBO: PUSH THE THROTTLE!',
      'NIGHTDRIVE 88.8. NO BRAKES.',
      'DOWNTOWN TOWERS, FULL SEND.',
      'BASS UP, ALTITUDE LOW, LETS GO.',
      'CAUSEWAY HEAT AT 132 BPM.',
      'REDLINE THE DIALS TO THE SPIRE.',
    ],
  },
];

// MIDI helper
function mtof(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export class NeonAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private delaySend: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSub: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private schedulerTimer: number | null = null;
  private nextStepTime = 0;
  private step = 0;
  private stationIndex = 0;
  private muted = false;
  private active = false;
  private paused = false;
  private jingleUntil = 0;

  public unlock(): void {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;

      // Master limiter keeps punchy loudness without clipping
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -5;
      comp.knee.value = 12;
      comp.ratio.value = 5;
      comp.attack.value = 0.003;
      comp.release.value = 0.12;
      comp.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.94;
      master.connect(comp);
      this.masterGain = master;

      const music = ctx.createGain();
      music.gain.value = 0.82;
      music.connect(master);
      this.musicGain = music;

      // Lush 1980s low-pass filtered slapback echo bus for pads, arps, leads & snares
      const delaySend = ctx.createGain();
      delaySend.gain.value = 0.44;
      const delayNode = ctx.createDelay(1.0);
      delayNode.delayTime.value = 0.34;
      const delayFilter = ctx.createBiquadFilter();
      delayFilter.type = 'lowpass';
      delayFilter.frequency.value = 2200;
      const delayFeedback = ctx.createGain();
      delayFeedback.gain.value = 0.34;
      const delayWet = ctx.createGain();
      delayWet.gain.value = 0.38;

      delaySend.connect(delayNode);
      delayNode.connect(delayFilter);
      delayFilter.connect(delayFeedback);
      delayFeedback.connect(delayNode);
      delayFilter.connect(delayWet);
      delayWet.connect(music);
      this.delaySend = delaySend;

      const sfx = ctx.createGain();
      sfx.gain.value = 0.92;
      sfx.connect(master);
      this.sfxGain = sfx;

      // Reusable white noise buffer for drums, static burst, wind, splashes
      const len = ctx.sampleRate * 1.5;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      // Subtle dynamic prop/jet hum
      const engOsc = ctx.createOscillator();
      engOsc.type = 'sawtooth';
      engOsc.frequency.value = 72;
      const engSub = ctx.createOscillator();
      engSub.type = 'triangle';
      engSub.frequency.value = 36;
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 190;
      const engGain = ctx.createGain();
      engGain.gain.value = 0;

      engOsc.connect(engFilter);
      engSub.connect(engFilter);
      engFilter.connect(engGain);
      engGain.connect(sfx);
      engOsc.start();
      engSub.start();

      this.engineOsc = engOsc;
      this.engineSub = engSub;
      this.engineFilter = engFilter;
      this.engineGain = engGain;
    }

    if (this.ctx && this.ctx.state !== 'running') {
      this.ctx
        .resume()
        .then(() => {
          if (!this.ctx) return;
          this.jingleUntil = 0;
          this.nextStepTime = this.ctx.currentTime + 0.02;
          if (!this.paused) {
            try {
              const st = STATIONS[this.stationIndex];
              const stepDur = 60 / st.bpm / 4;
              this.scheduleStep(this.stationIndex, this.step, this.nextStepTime, stepDur);
              this.nextStepTime += stepDur;
              this.step = (this.step + 1) % 128;
            } catch {
              // Ignore transient scheduling errors on rapid unlock
            }
          }
        })
        .catch(() => {});
    }

    if (!this.active) {
      this.active = true;
      this.startScheduler();
    }
  }

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public startMusic(): void {
    this.unlock();
    if (this.ctx) {
      this.jingleUntil = 0;
      this.nextStepTime = this.ctx.currentTime + 0.03;
    }
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.94, now, 0.02);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setPaused(p: boolean): void {
    this.paused = p;
    if (this.ctx && this.engineGain && p) {
      this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  public getStation(): StationDef {
    return STATIONS[this.stationIndex];
  }

  public getStationIndex(): number {
    return this.stationIndex;
  }

  public cycleStation(): StationDef {
    return this.setStation((this.stationIndex + 1) % STATIONS.length);
  }

  public setStation(index: number): StationDef {
    this.unlock();
    const clamped = ((index % STATIONS.length) + STATIONS.length) % STATIONS.length;
    this.stationIndex = clamped;
    this.step = 0;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      this.jingleUntil = now + 0.9;
      this.nextStepTime = now + 0.92;
      this.playStaticBurst(0.24);
      this.playJingle(STATIONS[this.stationIndex], now + 0.2);
    }
    return STATIONS[this.stationIndex];
  }

  public updateEngine(activeFlight: boolean, speedRatio: number): void {
    if (!this.ctx || !this.engineGain || !this.engineOsc || !this.engineSub || !this.engineFilter) return;
    const now = this.ctx.currentTime;
    if (!activeFlight || this.paused) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }
    const clamped = Math.max(0, Math.min(1.2, speedRatio));
    this.engineOsc.frequency.setTargetAtTime(62 + clamped * 52, now, 0.06);
    this.engineSub.frequency.setTargetAtTime(31 + clamped * 26, now, 0.06);
    this.engineFilter.frequency.setTargetAtTime(160 + clamped * 180, now, 0.08);
    this.engineGain.gain.setTargetAtTime(0.048 + clamped * 0.036, now, 0.08);
  }

  private startScheduler(): void {
    if (this.schedulerTimer !== null) return;
    if (this.ctx) this.nextStepTime = this.ctx.currentTime + 0.03;
    this.schedulerTimer = window.setInterval(() => {
      if (!this.ctx || this.paused) return;
      if (this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      if (now < this.jingleUntil) return;
      const st = STATIONS[this.stationIndex];
      const stepDur = 60 / st.bpm / 4; // 16th notes
      if (this.nextStepTime < now - 0.15) this.nextStepTime = now + 0.015;
      let count = 0;
      while (this.nextStepTime < now + 0.14 && count < 4) {
        try {
          this.scheduleStep(this.stationIndex, this.step, Math.max(now + 0.004, this.nextStepTime), stepDur);
        } catch {
          // Keep scheduler alive across any transient Web Audio quirk
        }
        this.nextStepTime += stepDur;
        this.step = (this.step + 1) % 128; // Full 8-bar looping arrangements!
        count++;
      }
    }, 24);
  }

  private scheduleStep(station: number, step: number, t: number, stepDur: number): void {
    if (!this.ctx || !this.musicGain) return;
    if (station === 0) this.playFlamingoStep(step, t, stepDur);
    else if (station === 1) this.playWaveStep(step, t, stepDur);
    else this.playNightdriveStep(step, t, stepDur);
  }

  // Station 1: FLAMINGO 98.6 — Lush Sunset Synthwave (116 BPM, 8 bars: Am-F-C-G -> Am-F-Dm-G)
  private playFlamingoStep(step: number, t: number, dur: number): void {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const roots = [45, 41, 48, 43, 45, 41, 50, 43];
    const root = roots[bar % 8];

    // Punchy four-on-the-floor kick with layered click
    if (s % 4 === 0) {
      this.kick(t, 0.54, 145, 38, 0.17);
      this.kick(t, 0.16, 420, 120, 0.03);
    }
    // Gated reverb 80s snare on 2 & 4 with echo tail
    if (s === 4 || s === 12) this.gatedSnare(t, 0.34, 0.24, 0.22);
    // Classic 80s tom cascade fills at end of bars 4 & 8
    if ((bar === 3 || bar === 7) && (s === 11 || s === 13 || s === 14 || s === 15)) {
      const tomFreqs: Record<number, number> = { 11: 240, 13: 195, 14: 150, 15: 112 };
      this.kick(t, 0.34, tomFreqs[s], tomFreqs[s] * 0.45, 0.16);
    }
    // Open/closed hat pocket
    if (s % 2 === 1) {
      this.hat(t, s % 4 === 3 ? 0.085 : 0.055, s % 4 === 3 ? 0.09 : 0.038, 7600);
    } else if (s % 4 === 0 && s > 0) {
      this.hat(t, 0.025, 0.024, 9200);
    }

    // Driving warm rolling 16th-note analog octave bass + subtle filter breathe
    const oct = s % 4 === 2 ? 12 : s % 2 === 1 ? 12 : 0;
    const bassCutoff = 440 + Math.sin(step * 0.18) * 160;
    this.dualSynth(t, dur * 0.88, mtof(root - 12 + oct), 'sawtooth', 0.135, 0.004, bassCutoff, 180, 0.004, 0);

    // Lush sidechain-pumped analog string pads on beat 1 (ducks smoothly on kicks)
    const chords: number[][] = [
      [57, 60, 64, 67], // Am7
      [53, 57, 60, 64], // Fmaj7
      [60, 64, 67, 71], // Cmaj7
      [55, 59, 62, 67], // G
      [57, 60, 64, 71], // Am9
      [53, 57, 60, 67], // Fmaj9
      [50, 57, 60, 65], // Dm7
      [55, 59, 62, 65], // G7
    ];
    if (s === 0) {
      for (const n of chords[bar % 8]) {
        this.dualSynth(t, dur * 15.2, mtof(n), 'sawtooth', 0.026, 0.006, 980, 520, 0.14, 0.35);
      }
    }

    // Shimmering delayed synth sparkle arp across upper chord tones
    const arpOrder = [0, 1, 2, 3, 2, 1, 3, 2];
    if (s % 2 === 0) {
      const ch = chords[bar % 8];
      const n = ch[arpOrder[(s / 2) % arpOrder.length]] + 12;
      this.dualSynth(t, dur * 1.35, mtof(n), 'triangle', 0.048, 0.003, 2600, 900, 0.005, 0.48);
    }

    // Soaring two-phrase 8-bar retro lead anthem
    const leadPattern: Array<[number, number, number, number]> = [
      // Phrase A (bars 0-3)
      [0, 0, 76, 3], [0, 3, 72, 2], [0, 6, 74, 2], [0, 8, 76, 4], [0, 12, 79, 4],
      [1, 0, 77, 4], [1, 4, 76, 2], [1, 6, 72, 3], [1, 10, 69, 5],
      [2, 0, 72, 3], [2, 3, 76, 3], [2, 6, 79, 4], [2, 10, 81, 2], [2, 12, 79, 4],
      [3, 0, 74, 4], [3, 4, 71, 4], [3, 8, 67, 3], [3, 12, 71, 2], [3, 14, 74, 2],
      // Phrase B (bars 4-7, higher lift!)
      [4, 0, 81, 3], [4, 3, 79, 2], [4, 6, 76, 2], [4, 8, 79, 4], [4, 12, 84, 4],
      [5, 0, 81, 4], [5, 4, 79, 2], [5, 6, 77, 3], [5, 10, 72, 5],
      [6, 0, 74, 3], [6, 3, 77, 3], [6, 6, 81, 4], [6, 10, 79, 2], [6, 12, 77, 4],
      [7, 0, 79, 4], [7, 4, 74, 3], [7, 8, 71, 3], [7, 12, 74, 2], [7, 14, 76, 2],
    ];
    for (const [b, stp, midi, len] of leadPattern) {
      if (bar === b && s === stp) {
        this.leadWithVibrato(t, dur * (len + 0.4), mtof(midi), 0.068, 2800, 1100, 0.45);
      }
    }
  }

  // Station 2: WAVE 102 — Midnight Smooth 80s Coastal Jam (86 BPM, 8 bars)
  private playWaveStep(step: number, t: number, dur: number): void {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const roots = [50, 43, 48, 45, 50, 43, 52, 45]; // Dm9-G13-Cmaj9-Am9 -> Dm9-G13-Em7-A7
    const root = roots[bar % 8];

    // Laid-back coastal kick + rimshot pocket + soft brushed hats
    if (s === 0 || s === 10 || (bar % 2 === 1 && s === 14)) {
      this.kick(t, 0.36, 98, 36, 0.24);
    }
    if (s === 4 || s === 12) {
      this.hat(t, 0.11, 0.06, 2400);
      this.kick(t, 0.11, 520, 290, 0.04); // crisp warm rim click
    }
    if (s % 2 === 0) this.hat(t, s % 4 === 2 ? 0.055 : 0.032, 0.048, 6200);

    // Warm bouncy fretless bass with fifths & subtle octave drops
    if (s === 0 || s === 6 || s === 10 || (s === 14 && bar % 2 === 0)) {
      const midi = s === 6 ? root + 7 : s === 14 ? root + 5 : root;
      this.synthTone(t, dur * 3.6, mtof(midi - 12), 'triangle', 0.23, 560, 260, 0.018);
      this.synthTone(t, dur * 2.2, mtof(midi - 12), 'sine', 0.12, 300, 180, 0.02);
    }

    // Lush warm electric-piano chords with crystalline bell overtone
    const chords: number[][] = [
      [62, 65, 69, 72, 76], // Dm9
      [59, 64, 65, 69, 74], // G13
      [60, 64, 67, 71, 74], // Cmaj9
      [57, 60, 64, 67, 71], // Am9
      [62, 65, 69, 72, 76], // Dm9
      [59, 64, 65, 69, 74], // G13
      [59, 62, 67, 71, 74], // Em7
      [57, 61, 67, 71, 73], // A7sus/9
    ];
    if (s === 0 || s === 8) {
      const ch = chords[bar % 8];
      for (const n of ch) {
        const hz = mtof(n);
        this.synthTone(t, dur * 7.5, hz, 'sine', 0.042, 1800, 720, 0.025, 0.28);
        this.synthTone(t, dur * 1.8, hz * 2, 'sine', 0.012, 3200, 1200, 0.008, 0.35);
      }
    }

    // Subtle warm breeze pad beneath
    if (s === 0) {
      for (const n of chords[bar % 8].slice(0, 3)) {
        this.dualSynth(t, dur * 15.0, mtof(n - 12), 'triangle', 0.022, 0.005, 760, 420, 0.22, 0.4);
      }
    }

    // Expressive smooth vibrato sax/flute-style coastal melody
    const melody: Array<[number, number, number, number]> = [
      [0, 2, 76, 5], [0, 8, 74, 4], [0, 12, 72, 4],
      [1, 0, 71, 6], [1, 8, 74, 5], [1, 14, 72, 2],
      [2, 2, 79, 5], [2, 8, 76, 4], [2, 12, 74, 4],
      [3, 0, 72, 6], [3, 9, 69, 5],
      [4, 2, 77, 4], [4, 6, 76, 3], [4, 10, 74, 5],
      [5, 0, 76, 5], [5, 7, 79, 5], [5, 13, 76, 3],
      [6, 0, 74, 5], [6, 8, 71, 4], [6, 12, 74, 4],
      [7, 0, 73, 6], [7, 8, 76, 4], [7, 13, 74, 3],
    ];
    for (const [b, stp, midi, len] of melody) {
      if (bar === b && s === stp) {
        this.leadWithVibrato(t, dur * (len + 0.6), mtof(midi), 0.068, 1750, 780, 0.52);
      }
    }
  }

  // Station 3: NIGHTDRIVE 88.8 — High-Energy Outrun Electro (132 BPM, 8 bars: Fm-Db-Ab-Eb -> Fm-Db-Bbm-C7)
  private playNightdriveStep(step: number, t: number, dur: number): void {
    const bar = Math.floor(step / 16);
    const s = step % 16;
    const roots = [41, 37, 44, 39, 41, 37, 46, 36]; // F, Db, Ab, Eb, F, Db, Bb, C
    const root = roots[bar % 8];

    // Hard-hitting syncopated outrun kick
    if (s === 0 || s === 4 || s === 8 || s === 12) {
      this.kick(t, 0.54, 165, 36, 0.14);
    } else if (s === 14 && bar % 2 === 1) {
      this.kick(t, 0.42, 145, 38, 0.12);
    }
    // Layered electro snare/clap on 2 & 4
    if (s === 4 || s === 12) this.gatedSnare(t, 0.36, 0.16, 0.25);
    // Driving crisp hi-hat groove with open off-beat accents
    this.hat(t, s % 2 === 0 ? 0.036 : 0.088, s % 4 === 2 ? 0.08 : 0.028, 9200);
    // Dramatic tom turnarounds on bars 4 & 8
    if ((bar === 3 || bar === 7) && s >= 12) {
      this.kick(t, 0.36, 260 - (s - 12) * 38, 84, 0.11);
    }

    // Thick detuned aggressive octave bassline
    const bassPattern = [0, 0, 12, 0, 7, 0, 12, 3, 0, 0, 12, 0, 10, 7, 3, 12];
    const semi = bassPattern[s];
    const bCut = 620 + (bar % 4) * 110 + (s % 4 === 2 ? 320 : 0);
    this.dualSynth(t, dur * 0.84, mtof(root - 12 + semi), 'sawtooth', 0.14, 0.008, bCut, 200, 0.003, 0);

    // Wide echoing neon electro pad hits on bar starts
    const chords: number[][] = [
      [53, 56, 60], // Fm
      [49, 53, 56], // Db
      [56, 60, 63], // Ab
      [51, 55, 58], // Eb
      [53, 56, 60], // Fm
      [49, 53, 56], // Db
      [58, 61, 65], // Bbm
      [55, 58, 60, 64], // C7
    ];
    if (s === 0) {
      for (const n of chords[bar % 8]) {
        this.dualSynth(t, dur * 14.5, mtof(n), 'sawtooth', 0.024, 0.007, 1300, 480, 0.06, 0.32);
      }
    }

    // Rapid shimmering 16th electro arpeggio
    const arpSteps = [0, 3, 7, 12, 7, 3, 10, 12];
    if (s % 2 === 0) {
      const note = root + 24 + arpSteps[(s / 2 + bar) % arpSteps.length];
      this.synthTone(t, dur * 1.1, mtof(note), 'square', 0.042, 3000, 950, 0.004, 0.42);
    }

    // Bold soaring 8-bar anthem lead
    const anthem: Array<[number, number, number, number]> = [
      [0, 0, 77, 4], [0, 6, 75, 2], [0, 8, 72, 4], [0, 12, 75, 4],
      [1, 0, 73, 6], [1, 8, 72, 4], [1, 12, 68, 4],
      [2, 0, 72, 4], [2, 4, 75, 4], [2, 8, 80, 4], [2, 12, 79, 4],
      [3, 0, 75, 6], [3, 8, 70, 4], [3, 12, 72, 4],
      [4, 0, 80, 4], [4, 4, 79, 2], [4, 6, 77, 2], [4, 8, 75, 4], [4, 12, 77, 4],
      [5, 0, 82, 4], [5, 4, 80, 4], [5, 8, 77, 4], [5, 12, 73, 4],
      [6, 0, 77, 4], [6, 4, 80, 4], [6, 8, 82, 4], [6, 12, 85, 4],
      [7, 0, 84, 6], [7, 8, 79, 4], [7, 12, 76, 4],
    ];
    for (const [b, stp, midi, len] of anthem) {
      if (bar === b && s === stp) {
        this.leadWithVibrato(t, dur * (len + 0.3), mtof(midi), 0.062, 3400, 1200, 0.48);
      }
    }
  }

  // Dual-detuned analog synth voice (authentic lush 80s chorus warmth!)
  private dualSynth(
    t: number,
    dur: number,
    freq: number,
    type: OscillatorType,
    vol: number,
    detune: number,
    filterStart: number,
    filterEnd: number,
    attack: number,
    delayAmt = 0,
  ): void {
    if (!this.ctx || !this.musicGain) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    osc1.type = type;
    osc2.type = type;
    osc1.frequency.setValueAtTime(freq * (1 - detune), t);
    osc2.frequency.setValueAtTime(freq * (1 + detune), t);

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 1.6;
    flt.frequency.setValueAtTime(filterStart, t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(80, filterEnd), t + Math.max(0.03, dur));

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + Math.min(attack, dur * 0.45));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.04, dur));

    osc1.connect(flt);
    osc2.connect(flt);
    flt.connect(gain);
    gain.connect(this.musicGain);
    if (delayAmt > 0 && this.delaySend) {
      const send = this.ctx.createGain();
      send.gain.value = delayAmt;
      gain.connect(send);
      send.connect(this.delaySend);
    }
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + dur + 0.04);
    osc2.stop(t + dur + 0.04);
  }

  // Expressive analog lead with subtle pitch vibrato & warm slapback echo
  private leadWithVibrato(
    t: number,
    dur: number,
    freq: number,
    vol: number,
    filterStart: number,
    filterEnd: number,
    delayAmt = 0.4,
  ): void {
    if (!this.ctx || !this.musicGain) return;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.005, t);

    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 5.4;
    lfoGain.gain.setValueAtTime(0, t);
    lfoGain.gain.linearRampToValueAtTime(freq * 0.006, t + Math.min(0.22, dur * 0.45));
    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);
    lfoGain.connect(osc2.frequency);

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 2.1;
    flt.frequency.setValueAtTime(filterStart, t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(120, filterEnd), t + Math.max(0.05, dur));

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.05, dur));

    osc1.connect(flt);
    osc2.connect(flt);
    flt.connect(gain);
    gain.connect(this.musicGain);
    if (delayAmt > 0 && this.delaySend) {
      const send = this.ctx.createGain();
      send.gain.value = delayAmt;
      gain.connect(send);
      send.connect(this.delaySend);
    }

    lfo.start(t);
    osc1.start(t);
    osc2.start(t);
    lfo.stop(t + dur + 0.04);
    osc1.stop(t + dur + 0.04);
    osc2.stop(t + dur + 0.04);
  }

  private synthTone(
    t: number,
    dur: number,
    freq: number,
    type: OscillatorType,
    vol: number,
    filterStart: number,
    filterEnd: number,
    attack: number,
    delayAmt = 0,
  ): void {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(filterStart, t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(80, filterEnd), t + Math.max(0.02, dur));

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + Math.min(attack, dur * 0.4));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.03, dur));

    osc.connect(flt);
    flt.connect(gain);
    gain.connect(this.musicGain);
    if (delayAmt > 0 && this.delaySend) {
      const send = this.ctx.createGain();
      send.gain.value = delayAmt;
      gain.connect(send);
      send.connect(this.delaySend);
    }
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  private kick(t: number, vol: number, startHz: number, endHz: number, dur: number): void {
    if (!this.ctx || !this.musicGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startHz, t);
    osc.frequency.exponentialRampToValueAtTime(endHz, t + dur * 0.7);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(this.musicGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private gatedSnare(t: number, vol: number, dur: number, delayAmt = 0): void {
    if (!this.ctx || !this.musicGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1900;
    flt.Q.value = 0.75;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.setValueAtTime(vol * 0.72, t + dur * 0.65);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(this.musicGain);
    if (delayAmt > 0 && this.delaySend) {
      const send = this.ctx.createGain();
      send.gain.value = delayAmt;
      gain.connect(send);
      send.connect(this.delaySend);
    }
    src.start(t);
    src.stop(t + dur + 0.02);
    // Punchy snare body pop
    this.kick(t, vol * 0.56, 235, 118, 0.09);
  }

  private hat(t: number, vol: number, dur: number, freq: number): void {
    if (!this.ctx || !this.musicGain || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'highpass';
    flt.frequency.value = freq;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(this.musicGain);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  private playStaticBurst(dur: number): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(2200, now);
    flt.Q.value = 1.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  private playJingle(st: StationDef, startTime: number): void {
    st.jingleNotes.forEach((hz, idx) => {
      const t = startTime + idx * 0.13;
      this.sfxTone(t, 0.24, hz, idx === st.jingleNotes.length - 1 ? 'triangle' : 'square', 0.13);
    });
  }

  private sfxTone(
    t: number,
    dur: number,
    freq: number,
    type: OscillatorType,
    vol: number,
    endFreq?: number,
  ): void {
    if (!this.ctx || !this.sfxGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t + dur);
    }
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(vol, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  public playRingPass(perfect: boolean, combo: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Ascending pentatonic harmonic pitch climb makes streaks feel super addicting!
    const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19];
    const semi = scale[Math.min(scale.length - 1, Math.max(0, combo - 1))];
    const mult = Math.pow(2, semi / 12);

    // Tactile sub-bass gate-pass thump
    this.sfxTone(now, 0.16, perfect ? 140 : 112, 'sine', perfect ? 0.34 : 0.25, 42);

    if (perfect) {
      // Sparkling major-9th arpeggio + airy neon shimmer swoosh
      this.sfxTone(now, 0.18, 523.25 * mult, 'triangle', 0.26);
      this.sfxTone(now + 0.045, 0.20, 659.25 * mult, 'triangle', 0.25);
      this.sfxTone(now + 0.09, 0.24, 783.99 * mult, 'triangle', 0.24);
      this.sfxTone(now + 0.135, 0.34, 1046.5 * mult, 'square', 0.15);
      this.sfxTone(now + 0.18, 0.38, 1174.66 * mult, 'sine', 0.18);
      if (this.sfxGain && this.noiseBuffer) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const flt = this.ctx.createBiquadFilter();
        flt.type = 'bandpass';
        flt.frequency.setValueAtTime(1400, now);
        flt.frequency.exponentialRampToValueAtTime(4800, now + 0.18);
        flt.Q.value = 1.8;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.16, now + 0.025);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
        src.connect(flt);
        flt.connect(g);
        g.connect(this.sfxGain);
        src.start(now);
        src.stop(now + 0.24);
      }
    } else {
      // Satisfying bright double-chime confirming ring pass
      this.sfxTone(now, 0.14, 440, 'triangle', 0.22);
      this.sfxTone(now + 0.055, 0.24, 659.25, 'triangle', 0.21);
      this.sfxTone(now + 0.11, 0.22, 880, 'sine', 0.14);
    }
  }

  public playBalloon(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Playful pop + sparkle chime
    this.sfxTone(now, 0.09, 280, 'sine', 0.26, 760);
    this.sfxTone(now + 0.07, 0.14, 880, 'triangle', 0.18);
    this.sfxTone(now + 0.13, 0.24, 1174, 'triangle', 0.18);
  }

  public playNearMiss(): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(600, now);
    flt.frequency.exponentialRampToValueAtTime(2800, now + 0.12);
    flt.frequency.exponentialRampToValueAtTime(400, now + 0.28);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.07);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.3);
  }

  public playMiss(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.sfxTone(now, 0.14, 210, 'sawtooth', 0.14, 160);
    this.sfxTone(now + 0.12, 0.18, 165, 'sawtooth', 0.12, 115);
  }

  public playTeleport(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.sfxTone(now, 0.28, 220, 'sawtooth', 0.15, 1320);
    this.sfxTone(now + 0.08, 0.24, 660, 'triangle', 0.14, 260);
  }

  public playLowTimeTick(): void {
    if (!this.ctx) return;
    this.sfxTone(this.ctx.currentTime, 0.07, 940, 'square', 0.085);
  }

  public playCrash(water: boolean): void {
    if (!this.ctx || !this.sfxGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(water ? 1600 : 1200, now);
    flt.frequency.exponentialRampToValueAtTime(160, now + 0.9);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
    src.connect(flt);
    flt.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 1.0);
    this.sfxTone(now, 0.55, water ? 180 : 130, 'sawtooth', 0.25, 36);
  }

  public playTakeoff(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.sfxTone(now, 0.45, 180, 'triangle', 0.12, 420);
  }

  public playWin(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 987.77, 1046.5, 1318.5];
    notes.forEach((hz, i) => {
      this.sfxTone(now + i * 0.12, 0.34, hz, i % 2 === 0 ? 'square' : 'triangle', 0.15);
    });
  }

  public dispose(): void {
    if (this.schedulerTimer !== null) {
      window.clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
