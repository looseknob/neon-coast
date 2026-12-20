import { NeonAudio, STATIONS } from './audio';
import { BUF_H, BUF_W, FLIGHT, PAL, STORAGE_KEY, WORLD_SIZE } from './constants';
import { createBalloons, createCourse } from './course';
import { createWorldMap, type WorldMap } from './map';
import { NeonRenderer, UI_BOUNDS } from './renderer';
import { getSaltyLine, getSaltyMoodForEvent, type SaltyEvent } from './salty';
import type { BestData, GameData, Ring, SnapshotStats } from './types';

function loadBest(): BestData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { score: 0, rings: 0, combo: 0, cleared: false };
    const parsed = JSON.parse(raw) as Partial<BestData>;
    return {
      score: Number(parsed.score) || 0,
      rings: Number(parsed.rings) || 0,
      combo: Number(parsed.combo) || 0,
      cleared: parsed.cleared === true,
    };
  } catch {
    return { score: 0, rings: 0, combo: 0, cleared: false };
  }
}

function saveBest(best: BestData): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(best));
  } catch {
    // Ignore storage quota errors
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class NeonCoastEngine {
  public readonly world: WorldMap;
  public readonly renderer: NeonRenderer;
  public readonly audio: NeonAudio;
  public state: GameData;

  private rafId: number | null = null;
  private lastTs = 0;
  private djChatterTimer = 9;
  private djLineIdx = 0;
  private disposed = false;

  // Input state
  private keys = new Set<string>();
  private pointerActive = false;
  private pointerX = 0; // -1..+1 steering command
  private pointerY = 0; // -1..+1 steering command
  private lastCursorPlaying = false;

  // Bound event listeners for clean teardown
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerLeaveBound: () => void;
  private onPointerDownBound: (e: PointerEvent) => void;
  private onUnlockAudioBound: () => void;

  // Store previous plane position per step for swept ring-plane crossing check!
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private stallWarnCooldown = 0;
  private freeSaltyTimer = 18;

  constructor(host: HTMLElement) {
    this.world = createWorldMap();
    this.renderer = new NeonRenderer();
    this.audio = new NeonAudio();

    const canvas = this.renderer.canvas;
    canvas.className = 'nc-canvas';
    host.appendChild(canvas);

    this.state = this.createInitialState('TITLE');

    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerLeaveBound = () => {
      if (document.pointerLockElement !== this.renderer.canvas) {
        this.pointerActive = false;
      }
    };
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onUnlockAudioBound = () => {
      this.audio.unlock();
    };

    window.addEventListener('keydown', this.onKeyDownBound, { passive: false });
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('pointerdown', this.onUnlockAudioBound, { capture: true });
    window.addEventListener('mousedown', this.onUnlockAudioBound, { capture: true });
    window.addEventListener('touchstart', this.onUnlockAudioBound, { capture: true, passive: true });
    window.addEventListener('click', this.onUnlockAudioBound, { capture: true });
    canvas.addEventListener('pointermove', this.onPointerMoveBound);
    canvas.addEventListener('pointerleave', this.onPointerLeaveBound);
    canvas.addEventListener('pointerdown', this.onPointerDownBound);

    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  private createInitialState(mode: GameData['mode'], isFreeMode = false): GameData {
    const st = STATIONS[this.audio.getStationIndex()];
    const rx = this.world.runway.cx;
    const ry = this.world.runway.yStart - 1900;

    return {
      mode,
      isFreeMode,
      time: 0,
      timeLeft: FLIGHT.START_TIME,
      score: 0,
      ringsPassed: 0,
      currentRingIndex: 0,
      combo: 0,
      bestCombo: 0,
      balloonsHit: 0,
      missedTimer: 0,
      isOffTrack: false,
      offTrackReason: '',
      plane: {
        x: rx,
        y: ry,
        z: 36,
        heading: 0,
        pitch: 0.04,
        roll: 0,
        speed: 130,
        throttle: 0.56,
        vx: 0,
        vy: -130,
        vz: 0,
        spinRate: 0,
        crashKind: 'none',
        nearMissCooldown: 0,
      },
      takeoffTimer: 0,
      crashTimer: 0,
      shakeTimer: 0,
      shakeMag: 0,
      flashAlpha: 0,
      flashColor: '#ff4fb8',
      lowTimeWarnTimer: 0,
      lastNearMissTime: 0,
      best: loadBest(),
      newBest: false,
      salty: {
        line: '',
        mood: 'grumpy',
        timer: 0,
        duration: 3.0,
        color: PAL.TEXT_CYAN,
        lastTrigger: -10,
      },
      radio: {
        stationIndex: this.audio.getStationIndex(),
        name: st.name,
        dj: st.dj,
        djLine: st.djLines[0],
        djTimer: 0,
        muted: this.audio.isMuted(),
        bannerTimer: 0,
        staticTimer: 0,
      },
      popups: [],
      particles: [],
      rings: createCourse(this.world),
      balloons: isFreeMode ? [] : createBalloons(this.world),
      boats: this.world.initialBoats.map((b) => ({ ...b })),
      cars: this.world.initialCars.map((c) => ({ ...c })),
      lastResult: null,
      pausedFrom: 'PLAYING',
      teleportCooldown: 0,
      warpFlash: 0,
      isNearEdge: false,
      edgeWarning: '',
    };
  }

  public startNewFlight(): void {
    this.audio.unlock();
    this.audio.startMusic();
    this.audio.setPaused(false);
    this.audio.playTakeoff();

    const fresh = this.createInitialState('TAKEOFF', false);
    fresh.time = this.state.time;
    this.state = fresh;
    this.prevX = fresh.plane.x;
    this.prevY = fresh.plane.y;
    this.prevZ = fresh.plane.z;
    this.djChatterTimer = 5.5;
    this.pointerActive = false;
    this.pointerX = 0;
    this.pointerY = 0;

    this.triggerSalty('takeoff', 3.4);
    this.showRadioLine(this.audio.getStation().djLines[0], 3.8);
    this.tryRequestPointerLock();
  }

  public startFreeMode(): void {
    this.audio.unlock();
    this.audio.startMusic();
    this.audio.setPaused(false);
    this.audio.playTakeoff();

    const fresh = this.createInitialState('TAKEOFF', true);
    fresh.time = this.state.time;
    fresh.plane.z = 72;
    this.state = fresh;
    this.prevX = fresh.plane.x;
    this.prevY = fresh.plane.y;
    this.prevZ = fresh.plane.z;
    this.djChatterTimer = 6.0;
    this.freeSaltyTimer = 18;
    this.pointerActive = false;
    this.pointerX = 0;
    this.pointerY = 0;

    this.triggerSalty('freeExplore', 3.8, true);
    this.showRadioLine('FREE EXPLORE: NO CLOCK, ALL SKYLINE.', 4.0);
    this.tryRequestPointerLock();
  }

  public togglePause(): void {
    const s = this.state;
    if (s.mode === 'PLAYING' || s.mode === 'TAKEOFF') {
      s.pausedFrom = s.mode;
      s.mode = 'PAUSED';
      this.audio.setPaused(true);
    } else if (s.mode === 'PAUSED') {
      s.mode = s.pausedFrom;
      this.audio.setPaused(false);
      this.tryRequestPointerLock();
    }
  }

  public returnToTitle(): void {
    this.audio.setPaused(false);
    const keepTime = this.state.time;
    const fresh = this.createInitialState('TITLE', false);
    fresh.time = keepTime;
    this.state = fresh;
    this.prevX = fresh.plane.x;
    this.prevY = fresh.plane.y;
    this.prevZ = fresh.plane.z;
    this.keys.clear();
    this.pointerActive = false;
    this.pointerX = 0;
    this.pointerY = 0;
    this.releasePointerLock();
  }

  public cycleRadio(): void {
    this.selectRadio((this.audio.getStationIndex() + 1) % STATIONS.length);
  }

  public selectRadio(index: number): void {
    const st = this.audio.setStation(index);
    this.djLineIdx = 0;
    this.djChatterTimer = 9.5;
    this.state.radio.stationIndex = this.audio.getStationIndex();
    this.state.radio.name = st.name;
    this.state.radio.dj = st.dj;
    this.state.radio.staticTimer = 0.28;
    this.state.radio.bannerTimer = 3.2;
    this.showRadioLine(st.djLines[0], 4.2);
    if (this.state.mode === 'PLAYING' && this.state.salty.timer < 0.8) {
      this.triggerSalty('radio', 2.2);
    }
  }

  public toggleMute(): void {
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    this.state.radio.muted = next;
    this.addPopup(next ? 'AUDIO MUTED' : 'AUDIO ON', undefined, next ? PAL.TEXT_PINK : PAL.TEXT_CYAN, 1, 1.1);
  }

  private showRadioLine(line: string, duration = 3.8): void {
    this.state.radio.djLine = line;
    this.state.radio.djTimer = duration;
  }

  private triggerSalty(event: SaltyEvent, duration = 2.8, force = false): void {
    const s = this.state.salty;
    if (!force && this.state.time - s.lastTrigger < 0.5 && event !== 'nearMiss' && event !== 'lowTime') {
      return;
    }
    s.line = getSaltyLine(event);
    s.mood = getSaltyMoodForEvent(event);
    s.duration = duration;
    s.timer = duration;
    s.lastTrigger = this.state.time;
    s.color = event === 'perfect' || event === 'combo' || event === 'win'
      ? PAL.TEXT_CYAN
      : event === 'nearMiss' || event === 'lowTime' || event.startsWith('crash')
      ? PAL.TEXT_PINK_BRIGHT
      : PAL.TEXT_CYAN;
  }

  private addPopup(
    text: string,
    subtext: string | undefined,
    color: string,
    scale = 2,
    duration = 1.25,
    subColor: string = PAL.TEXT_CYAN,
  ): void {
    this.state.popups.push({
      text,
      subtext,
      color,
      subColor,
      life: duration,
      maxLife: duration,
      yOffset: 0,
      scale,
    });
    if (this.state.popups.length > 4) this.state.popups.shift();
  }

  private spawnBurst(
    x: number,
    y: number,
    z: number,
    count: number,
    colors: string[],
    speed: number,
    size: number,
    maxLife: number,
    kind: 'spark' | 'smoke' | 'splash' | 'ring' = 'spark',
  ): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = (Math.random() - 0.3) * Math.PI * 0.7;
      const sp = speed * (0.35 + Math.random() * 0.85);
      this.state.particles.push({
        x,
        y,
        z,
        vx: Math.cos(a) * Math.cos(e) * sp,
        vy: Math.sin(a) * Math.cos(e) * sp,
        vz: Math.sin(e) * sp + (kind === 'splash' ? 40 : kind === 'smoke' ? 22 : 10),
        life: maxLife * (0.65 + Math.random() * 0.55),
        maxLife,
        size,
        color: colors[i % colors.length],
        kind,
      });
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    this.audio.unlock();
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    this.keys.add(code);

    if (code === 'KeyR' && !e.repeat) {
      this.cycleRadio();
      return;
    }
    if (code === 'Digit1' && !e.repeat) {
      this.selectRadio(0);
      return;
    }
    if (code === 'Digit2' && !e.repeat) {
      this.selectRadio(1);
      return;
    }
    if (code === 'Digit3' && !e.repeat) {
      this.selectRadio(2);
      return;
    }
    if (code === 'KeyM' && !e.repeat) {
      this.toggleMute();
      return;
    }
    if (code === 'Escape' && !e.repeat) {
      this.togglePause();
      return;
    }
    if (code === 'KeyF' && !e.repeat) {
      const unlocked = this.state.best.cleared === true || this.state.mode === 'CLEAR';
      if (unlocked && (this.state.mode === 'TITLE' || this.state.mode === 'CLEAR' || this.state.mode === 'RESULT' || this.state.mode === 'PAUSED')) {
        this.startFreeMode();
      } else if (!unlocked && (this.state.mode === 'TITLE' || this.state.mode === 'RESULT' || this.state.mode === 'PAUSED')) {
        this.audio.unlock();
        this.audio.playMiss();
        this.addPopup('FREE EXPLORE LOCKED', 'CLEAR 40 RINGS TO UNLOCK', PAL.TEXT_PINK_BRIGHT, 1, 1.8, PAL.TEXT_CYAN);
      }
      return;
    }
    if (this.state.mode === 'TITLE' && (code === 'Space' || code === 'Enter')) {
      this.startNewFlight();
      return;
    }
    if ((this.state.mode === 'RESULT' || this.state.mode === 'CLEAR') && (code === 'Space' || code === 'Enter')) {
      this.startNewFlight();
      return;
    }
    if (this.state.mode === 'PAUSED' && code === 'Enter') {
      this.startNewFlight();
      return;
    }
    if (this.state.mode === 'PAUSED' && code === 'KeyQ') {
      this.returnToTitle();
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handlePointerMove(e: PointerEvent): void {
    const canvas = this.renderer.canvas;
    const isPlaying = this.state.mode === 'PLAYING' || this.state.mode === 'TAKEOFF';
    if (isPlaying && document.pointerLockElement === canvas) {
      // Smooth camera-style mouse steering delta while cursor is locked to center
      this.pointerActive = true;
      this.pointerX = clamp(this.pointerX + e.movementX * 0.0038, -1, 1);
      this.pointerY = clamp(this.pointerY + e.movementY * 0.0038, -1, 1);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerActive = true;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    this.pointerX = clamp(nx, -1, 1);
    this.pointerY = clamp(ny, -1, 1);
  }

  private tryRequestPointerLock(): void {
    const canvas = this.renderer.canvas;
    if (document.pointerLockElement === canvas) return;
    try {
      const maybePromise = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      maybePromise?.catch?.(() => {});
    } catch {
      // Sandboxed iframes may block pointer lock; fallback relative steering remains active.
    }
  }

  private releasePointerLock(): void {
    if (document.pointerLockElement === this.renderer.canvas) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore browser exit errors.
      }
    }
  }

  private syncCursorAndLock(): void {
    const isFlying = this.state.mode === 'PLAYING' || this.state.mode === 'TAKEOFF';
    if (isFlying !== this.lastCursorPlaying) {
      this.lastCursorPlaying = isFlying;
      this.renderer.canvas.classList.toggle('nc-playing', isFlying);
      if (!isFlying) {
        this.releasePointerLock();
      }
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    this.audio.unlock();
    const rect = this.renderer.canvas.getBoundingClientRect();
    const lx = rect.width > 0 ? ((e.clientX - rect.left) / rect.width) * BUF_W : BUF_W * 0.5;
    const ly = rect.height > 0 ? ((e.clientY - rect.top) / rect.height) * BUF_H : BUF_H * 0.5;
    const unlocked = this.state.best.cleared === true;
    const hit = (b: { x1: number; y1: number; x2: number; y2: number }) =>
      lx >= b.x1 && lx <= b.x2 && ly >= b.y1 && ly <= b.y2;

    if (this.state.mode === 'TITLE') {
      if (hit(UI_BOUNDS.titleRadioBtn)) {
        this.cycleRadio();
      } else if (hit(UI_BOUNDS.titleMuteBtn)) {
        this.toggleMute();
      } else if (hit(UI_BOUNDS.titleFreeBtn)) {
        if (unlocked) {
          this.startFreeMode();
        } else {
          this.audio.playMiss();
          this.addPopup('FREE EXPLORE LOCKED', 'CLEAR 40 RINGS TO UNLOCK', PAL.TEXT_PINK_BRIGHT, 1, 1.8, PAL.TEXT_CYAN);
        }
      } else if (hit(UI_BOUNDS.titlePlayBtn)) {
        this.startNewFlight();
      }
    } else if (this.state.mode === 'CLEAR') {
      if (hit(UI_BOUNDS.clearFreeBtn)) {
        this.startFreeMode();
      } else {
        this.startNewFlight();
      }
    } else if (this.state.mode === 'RESULT') {
      if (unlocked && hit(UI_BOUNDS.resultFreeBtn)) {
        this.startFreeMode();
      } else if (!unlocked && hit(UI_BOUNDS.resultFreeBtn)) {
        this.audio.playMiss();
        this.addPopup('FREE EXPLORE LOCKED', 'CLEAR 40 RINGS TO UNLOCK', PAL.TEXT_PINK_BRIGHT, 1, 1.8, PAL.TEXT_CYAN);
      } else {
        this.startNewFlight();
      }
    } else if (this.state.mode === 'PAUSED') {
      if (hit(UI_BOUNDS.pauseMenuBtn)) {
        this.returnToTitle();
      } else if (hit(UI_BOUNDS.pauseReplayBtn)) {
        this.startNewFlight();
      } else if (unlocked && hit(UI_BOUNDS.pauseFreeBtn)) {
        this.startFreeMode();
      } else {
        this.togglePause();
      }
    } else if ((this.state.mode === 'PLAYING' || this.state.mode === 'TAKEOFF') && hit(UI_BOUNDS.radioBox)) {
      // Clicking the top-left radio box switches stations immediately without pausing
      this.cycleRadio();
    } else {
      if (this.state.mode === 'PLAYING' || this.state.mode === 'TAKEOFF') {
        this.tryRequestPointerLock();
      }
      this.handlePointerMove(e);
    }
  }

  private loop(ts: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;

    this.update(dt);
    this.syncCursorAndLock();
    this.renderer.render(this.world, this.state);

    this.rafId = window.requestAnimationFrame((t) => this.loop(t));
  }

  private update(dt: number): void {
    const s = this.state;
    s.time += dt;

    // Fade effects & timers
    if (s.shakeTimer > 0) s.shakeTimer = Math.max(0, s.shakeTimer - dt);
    if (s.flashAlpha > 0) s.flashAlpha = Math.max(0, s.flashAlpha - dt * 2.2);
    if (s.warpFlash > 0) s.warpFlash = Math.max(0, s.warpFlash - dt * 1.8);
    if (s.radio.staticTimer > 0) s.radio.staticTimer = Math.max(0, s.radio.staticTimer - dt);
    if (s.radio.bannerTimer > 0) s.radio.bannerTimer = Math.max(0, s.radio.bannerTimer - dt);
    if (s.radio.djTimer > 0) s.radio.djTimer = Math.max(0, s.radio.djTimer - dt);
    if (s.salty.timer > 0) {
      s.salty.timer = Math.max(0, s.salty.timer - dt);
      if (s.salty.timer === 0 && s.combo >= 3 && s.mode === 'PLAYING') {
        s.salty.mood = 'cool';
      } else if (s.salty.timer === 0 && s.mode !== 'CRASHING' && s.mode !== 'RESULT') {
        s.salty.mood = 'idle';
      }
    }

    // Animate boats cruising up/down Starlight Bay
    for (const b of s.boats) {
      b.y += b.vy * dt;
      if (b.y < b.minY) {
        b.y = b.minY;
        b.vy = Math.abs(b.vy);
      } else if (b.y > b.maxY) {
        b.y = b.maxY;
        b.vy = -Math.abs(b.vy);
      }
    }

    // Animate 240 vehicles with lane discipline, red-light intersection stops & safe spacing
    const intXs = [2304, 3456, 4608, 5184]; // [288, 432, 576, 648] * 8
    const intYs = [4480, 6016, 7360, 9088, 10880]; // [560, 752, 920, 1136, 1360] * 8
    const cars = s.cars;
    const nCars = cars.length;
    const worldTime = s.time;
    const stopPad = 78;
    const slowPad = 210;

    for (let i = 0; i < nCars; i++) {
      const car = cars[i];
      const base = car.baseSpeed ?? car.speed;
      const dir = base >= 0 ? 1 : -1;
      const maxSpd = Math.abs(base);
      let targetSpd = maxSpd;
      let braking = false;

      // Ground-level mainland cars obey intersection traffic lights
      if (car.z <= 12 && !car.followBeach) {
        if (car.axis === 'x') {
          const cy = car.y;
          let iyIdx = -1;
          for (let k = 0; k < intYs.length; k++) {
            if (Math.abs(cy - intYs[k]) < 48) {
              iyIdx = k;
              break;
            }
          }
          if (iyIdx >= 0) {
            for (let j = 0; j < intXs.length; j++) {
              const dist = (intXs[j] - car.x) * dir;
              if (dist > 0 && dist < slowPad) {
                const ph = (worldTime + j * 2.1 + iyIdx * 1.7) % 12;
                const mustStop = ph >= 5.2;
                if (mustStop && dist > stopPad * 0.6) {
                  if (dist <= stopPad) {
                    targetSpd = 0;
                    braking = true;
                  } else {
                    const f = (dist - stopPad) / (slowPad - stopPad);
                    targetSpd = Math.min(targetSpd, maxSpd * f * 0.72);
                    braking = true;
                  }
                }
              }
            }
          }
        } else {
          const cx = car.x;
          let ixIdx = -1;
          for (let k = 0; k < intXs.length; k++) {
            if (Math.abs(cx - intXs[k]) < 48) {
              ixIdx = k;
              break;
            }
          }
          if (ixIdx >= 0) {
            for (let j = 0; j < intYs.length; j++) {
              const dist = (intYs[j] - car.y) * dir;
              if (dist > 0 && dist < slowPad) {
                const ph = (worldTime + ixIdx * 2.1 + j * 1.7) % 12;
                const mustStop = ph < 6.0 || ph >= 11.2;
                if (mustStop && dist > stopPad * 0.6) {
                  if (dist <= stopPad) {
                    targetSpd = 0;
                    braking = true;
                  } else {
                    const f = (dist - stopPad) / (slowPad - stopPad);
                    targetSpd = Math.min(targetSpd, maxSpd * f * 0.72);
                    braking = true;
                  }
                }
              }
            }
          }
        }
      }

      // Same-lane vehicle spacing so queued cars never overlap at red lights
      const myLen = car.length ?? 24;
      for (let j = 0; j < nCars; j++) {
        if (i === j) continue;
        const other = cars[j];
        if (other.axis !== car.axis || other.followBeach !== car.followBeach) continue;
        const oBase = other.baseSpeed ?? other.speed;
        if ((oBase >= 0 ? 1 : -1) !== dir) continue;
        if (Math.abs(other.z - car.z) > 6) continue;
        if (car.axis === 'x') {
          if (Math.abs(other.y - car.y) > 16) continue;
          const gap = (other.x - car.x) * dir;
          const minGap = (myLen + (other.length ?? 24)) * 0.78 + 26;
          if (gap > 0 && gap < minGap + 88) {
            if (gap <= minGap) {
              targetSpd = 0;
              braking = true;
            } else {
              const f = (gap - minGap) / 88;
              targetSpd = Math.min(targetSpd, maxSpd * f);
              if (f < 0.75) braking = true;
            }
          }
        } else {
          if (!car.followBeach && Math.abs(other.x - car.x) > 16) continue;
          if (car.followBeach && Math.abs((other.laneOffset ?? 0) - (car.laneOffset ?? 0)) > 16) continue;
          const gap = (other.y - car.y) * dir;
          const minGap = (myLen + (other.length ?? 24)) * 0.78 + 26;
          if (gap > 0 && gap < minGap + 88) {
            if (gap <= minGap) {
              targetSpd = 0;
              braking = true;
            } else {
              const f = (gap - minGap) / 88;
              targetSpd = Math.min(targetSpd, maxSpd * f);
              if (f < 0.75) braking = true;
            }
          }
        }
      }

      const prevMag = Math.abs(car.curSpeed ?? car.speed);
      const accel = targetSpd < prevMag ? 340 : 185;
      const nextMag = prevMag + Math.max(-accel * dt, Math.min(accel * dt, targetSpd - prevMag));
      car.curSpeed = dir * nextMag;
      car.speed = car.curSpeed;
      car.braking = braking || nextMag < maxSpd * 0.35;

      if (car.axis === 'x') {
        car.x += car.curSpeed * dt;
        if (car.x > car.max) car.x = car.min;
        if (car.x < car.min) car.x = car.max;
      } else {
        car.y += car.curSpeed * dt;
        if (car.y > car.max) car.y = car.min;
        if (car.y < car.min) car.y = car.max;
        if (car.followBeach === 'east') {
          car.x = this.world.beachEastX(car.y) + (car.laneOffset ?? -820);
        } else if (car.followBeach === 'west') {
          car.x = this.world.beachWestX(car.y) + (car.laneOffset ?? 384);
        }
      }
    }

    // Animate Coco flamingo balloons rising smoothly from hotel balconies up to flight height!
    for (const bl of s.balloons) {
      if (!bl.active || bl.collected) continue;
      if (s.time > bl.riseDelay && bl.z < bl.targetZ) {
        bl.z = Math.min(bl.targetZ, bl.z + bl.riseSpeed * dt);
      }
    }

    // Update popups
    for (let i = s.popups.length - 1; i >= 0; i--) {
      const p = s.popups[i];
      p.life -= dt;
      p.yOffset -= dt * 18;
      if (p.life <= 0) s.popups.splice(i, 1);
    }

    // Update particles
    for (let i = s.particles.length - 1; i >= 0; i--) {
      const p = s.particles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.kind === 'splash' || p.kind === 'spark') p.vz -= 78 * dt;
      if (p.kind === 'smoke') p.size += dt * 4;
      if (p.z < 1) {
        p.z = 1;
        p.vz *= -0.25;
      }
      if (p.life <= 0) s.particles.splice(i, 1);
    }

    // Periodic DJ radio chatter during flight
    if (s.mode === 'PLAYING') {
      this.djChatterTimer -= dt;
      if (this.djChatterTimer <= 0) {
        const st = STATIONS[this.audio.getStationIndex()];
        this.djLineIdx = (this.djLineIdx + 1) % st.djLines.length;
        this.showRadioLine(st.djLines[this.djLineIdx], 3.8);
        this.djChatterTimer = 11.5;
      }
    }

    // Update engine audio hum
    const speedRatio = (s.plane.speed - FLIGHT.MIN_SPEED) / (FLIGHT.MAX_SPEED - FLIGHT.MIN_SPEED);
    this.audio.updateEngine(s.mode === 'PLAYING' || s.mode === 'TAKEOFF', clamp(speedRatio, 0, 1));

    if (s.mode === 'TITLE' || s.mode === 'PAUSED' || s.mode === 'RESULT' || s.mode === 'CLEAR') {
      return;
    }

    if (s.mode === 'TAKEOFF') {
      this.updateTakeoff(dt);
      return;
    }

    if (s.mode === 'CRASHING') {
      this.updateCrashing(dt);
      return;
    }

    if (s.mode === 'PLAYING') {
      this.updatePlaying(dt);
    }
  }

  private updateTakeoff(dt: number): void {
    const s = this.state;
    const p = s.plane;
    s.takeoffTimer += dt;
    if (!s.isFreeMode) {
      s.timeLeft = Math.max(0, s.timeLeft - dt);
    }

    p.throttle = Math.min(0.62, 0.45 + s.takeoffTimer * 0.14);
    p.speed = Math.min(FLIGHT.CRUISE_SPEED, 168 + s.takeoffTimer * 88);
    p.heading *= 1 - dt * 5;
    p.roll *= 1 - dt * 5;

    if (s.takeoffTimer > 0.55) {
      p.pitch = Math.min(0.14, (s.takeoffTimer - 0.55) * 0.18);
      p.z = Math.min(FLIGHT.TAKEOFF_ALT + 4, p.z + dt * 62);
    }

    p.x += Math.sin(p.heading) * p.speed * dt;
    p.y -= Math.cos(p.heading) * p.speed * dt;

    if (s.takeoffTimer >= 1.65) {
      s.mode = 'PLAYING';
      p.pitch = 0.01;
      // Start centered so player never nose-dives from the start click
      this.pointerActive = false;
      this.prevX = p.x;
      this.prevY = p.y;
      this.prevZ = p.z;
    }
  }

  private updatePlaying(dt: number): void {
    const s = this.state;
    const p = s.plane;

    this.prevX = p.x;
    this.prevY = p.y;
    this.prevZ = p.z;

    if (s.teleportCooldown > 0) s.teleportCooldown -= dt;
    if (p.nearMissCooldown > 0) p.nearMissCooldown -= dt;
    if (this.stallWarnCooldown > 0) this.stallWarnCooldown -= dt;

    // Countdown clock NEVER stops during the 40-ring run (disabled in Free Explore)
    if (!s.isFreeMode) {
      const prevTimeLeft = s.timeLeft;
      s.timeLeft -= dt;
      if (prevTimeLeft > 10 && s.timeLeft <= 10) {
        this.triggerSalty('lowTime', 2.8, true);
      }
      if (s.timeLeft <= 10 && s.timeLeft > 0) {
        s.lowTimeWarnTimer -= dt;
        if (s.lowTimeWarnTimer <= 0) {
          this.audio.playLowTimeTick();
          s.lowTimeWarnTimer = s.timeLeft <= 5 ? 0.5 : 1.0;
        }
      }
      if (s.timeLeft <= 0) {
        s.timeLeft = 0;
        this.finishRun('RESULT', 'none');
        return;
      }
    } else {
      this.freeSaltyTimer -= dt;
      if (this.freeSaltyTimer <= 0) {
        this.freeSaltyTimer = 22;
        if (s.salty.timer <= 0) this.triggerSalty('freeExplore', 3.4);
      }
    }

    // Gather smooth arcade inputs (Mouse steers effortlessly + Arrow keys + W/S throttle)
    let steerX = 0;
    let steerY = 0;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) steerX -= 1;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) steerX += 1;
    if (this.keys.has('ArrowUp')) steerY -= 1;
    if (this.keys.has('ArrowDown')) steerY += 1;

    if (steerX === 0 && steerY === 0 && this.pointerActive) {
      const locked = document.pointerLockElement === this.renderer.canvas;
      const dxThresh = locked ? 0.015 : 0.035;
      const dyThresh = locked ? 0.015 : 0.045;
      const dzX = Math.abs(this.pointerX) < dxThresh ? 0 : (this.pointerX - Math.sign(this.pointerX) * dxThresh) / (1 - dxThresh);
      const dzY = Math.abs(this.pointerY) < dyThresh ? 0 : (this.pointerY - Math.sign(this.pointerY) * dyThresh) / (1 - dyThresh);
      // Responsive yet calm camera-style turn curve for relaxed scenic flying
      steerX = clamp(Math.sign(dzX) * Math.pow(Math.abs(dzX), 1.25), -1, 1);
      steerY = clamp(Math.sign(dzY) * Math.pow(Math.abs(dzY), 1.22), -1, 1);
      if (locked) {
        // Gentle self-centering when mouse stops moving so level flight feels natural
        const decay = Math.exp(-dt * 2.4);
        this.pointerX *= decay;
        this.pointerY *= decay;
        if (Math.abs(this.pointerX) < 0.005) this.pointerX = 0;
        if (Math.abs(this.pointerY) < 0.005) this.pointerY = 0;
      }
    }

    // W / S throttle control: releasing W or S smoothly eases throttle back to middle (0.5).
    const midThrottle = 0.5;
    if (this.keys.has('KeyW')) {
      p.throttle = Math.min(1, p.throttle + dt * 0.68);
    } else if (this.keys.has('KeyS')) {
      p.throttle = Math.max(0.12, p.throttle - dt * 0.68);
    } else if (p.throttle > midThrottle) {
      p.throttle = Math.max(midThrottle, p.throttle - dt * 0.65);
    } else if (p.throttle < midThrottle) {
      p.throttle = Math.min(midThrottle, p.throttle + dt * 0.65);
    }

    const targetSpeed = FLIGHT.MIN_SPEED + p.throttle * (FLIGHT.MAX_SPEED - FLIGHT.MIN_SPEED);
    // Natural engine spool inertia + real climb/dive airspeed energy exchange
    p.speed += (targetSpeed - p.speed) * Math.min(1, dt * 2.2);
    p.speed = clamp(p.speed - Math.sin(p.pitch) * 165 * dt, FLIGHT.MIN_SPEED, FLIGHT.MAX_SPEED);

    // Authentic seaplane banking & coordinated sweeping turns with smooth aileron inertia
    const targetRoll = steerX * 0.72;
    p.roll += (targetRoll - p.roll) * Math.min(1, dt * 4.2);
    const speedTurnScale = clamp(FLIGHT.CRUISE_SPEED / Math.max(150, p.speed), 0.74, 1.32);
    p.heading = normalizeAngle(p.heading + Math.sin(p.roll) * 1.42 * speedTurnScale * dt);

    // Smooth elevator pitch (pointer/arrow UP = climb, DOWN = dive)
    let targetPitch = clamp(-steerY * 0.42, -0.44, 0.44);
    const stallRatio = p.speed < FLIGHT.STALL_SPEED
      ? clamp((FLIGHT.STALL_SPEED - p.speed) / (FLIGHT.STALL_SPEED - FLIGHT.MIN_SPEED), 0, 1)
      : 0;
    if (stallRatio > 0) {
      // Noticeable aerodynamic nose-drop when airspeed falls below stall threshold
      targetPitch = Math.min(targetPitch, -0.14 - stallRatio * 0.34);
      // Subtle wing-drop buffet during deeper stall
      if (stallRatio > 0.32) {
        p.roll = clamp(p.roll + Math.sin(s.time * 16.5) * 0.22 * stallRatio * dt, -0.95, 0.95);
      }
    }
    p.pitch += (targetPitch - p.pitch) * Math.min(1, dt * 3.8);

    const fwdX = Math.sin(p.heading);
    const fwdY = -Math.cos(p.heading);
    const horizSpeed = p.speed * Math.cos(p.pitch * 0.65);
    p.vx = fwdX * horizSpeed;
    p.vy = fwdY * horizSpeed;
    // Bank-induced vertical lift loss so steep turns gently dip unless you pull back
    const bankLiftLoss = (1 - Math.cos(p.roll)) * 34;
    p.vz = Math.sin(p.pitch) * p.speed * 0.95 - bankLiftLoss;

    // Strong, convincing aerodynamic stall fall so stalling genuinely drops altitude until recovered
    if (stallRatio > 0) {
      const stallSink = 48 + stallRatio * stallRatio * 185;
      p.vz -= stallSink;
      if (stallRatio > 0.22) {
        s.shakeTimer = Math.max(s.shakeTimer, 0.10);
        s.shakeMag = Math.max(s.shakeMag, 0.9 + stallRatio * 1.6);
      }
      if (stallRatio > 0.25 && this.stallWarnCooldown <= 0) {
        this.stallWarnCooldown = 3.2;
        this.triggerSalty('stall', 2.4, true);
      }
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z = clamp(p.z + p.vz * dt, 0, FLIGHT.MAX_ALT);

    // Gentle ocean-edge turn-back steering (no hard wall stop or glitch!)
    const distFromEdge = Math.min(p.x, WORLD_SIZE - p.x, p.y, WORLD_SIZE - p.y);
    if (distFromEdge < FLIGHT.EDGE_WARN_MARGIN) {
      s.isNearEdge = true;
      s.edgeWarning = distFromEdge < FLIGHT.EDGE_TURN_MARGIN ? 'TURNING BACK' : 'COAST LIMIT';
      if (distFromEdge < FLIGHT.EDGE_TURN_MARGIN) {
        const cx = WORLD_SIZE * 0.5;
        const cy = WORLD_SIZE * 0.5;
        const toCenterAngle = Math.atan2(cx - p.x, -(cy - p.y));
        const turnDelta = normalizeAngle(toCenterAngle - p.heading);
        const strength = clamp((FLIGHT.EDGE_TURN_MARGIN - distFromEdge) / FLIGHT.EDGE_TURN_MARGIN, 0.25, 1.0);
        p.heading = normalizeAngle(p.heading + turnDelta * dt * (1.8 + strength * 2.2));
        p.roll += (clamp(turnDelta * 0.65, -0.55, 0.55) - p.roll) * Math.min(1, dt * 4.0);
      }
    } else {
      s.isNearEdge = false;
      s.edgeWarning = '';
    }

    // Absolute soft safety net deep in the outer ocean mist (never hits during normal play)
    const hardPad = 140;
    if (p.x < hardPad) p.x = hardPad;
    if (p.x > WORLD_SIZE - hardPad) p.x = WORLD_SIZE - hardPad;
    if (p.y < hardPad) p.y = hardPad;
    if (p.y > WORLD_SIZE - hardPad) p.y = WORLD_SIZE - hardPad;

    // 1. Check bonus flamingo balloon pickups (+250 pts, +5 seconds!) & active Rings (Ring mode only)
    if (!s.isFreeMode) {
      this.checkBalloons();
      this.checkRings(dt);
    }

    // 3. Check crashes (water, downtown towers, hotels, causeway bridges, landmarks) & near misses!
    this.checkCollisions();
  }

  private checkBalloons(): void {
    const s = this.state;
    const p = s.plane;
    for (const bl of s.balloons) {
      if (!bl.active || bl.collected) continue;
      const dist = Math.hypot(p.x - bl.x, p.y - bl.y, p.z - bl.z);
      if (dist <= bl.radius + 20) {
        bl.collected = true;
        s.balloonsHit++;
        s.score += FLIGHT.BALLOON_POINTS;
        s.timeLeft += FLIGHT.BALLOON_TIME_BONUS;
        s.flashColor = '#ff52b8';
        s.flashAlpha = 0.28;
        this.audio.playBalloon();
        this.spawnBurst(bl.x, bl.y, bl.z, 18, ['#ff3ea8', '#ff96d3', '#6df7ff', '#ffffff'], 95, 3, 0.75, 'spark');
        this.addPopup('COCO POP!', `+${FLIGHT.BALLOON_POINTS}  +${FLIGHT.BALLOON_TIME_BONUS}S`, PAL.TEXT_PINK_BRIGHT, 2, 1.35);
        this.triggerSalty('balloon', 2.8, true);
      }
    }
  }

  private checkRings(dt: number): void {
    const s = this.state;
    const p = s.plane;
    const ring = s.rings[s.currentRingIndex];
    if (!ring) return;

    const dx = p.x - ring.x;
    const dy = p.y - ring.y;
    const dz = p.z - ring.z;
    const dist3 = Math.hypot(dx, dy, dz);

    // Two-way swept crossing test against the ring's normal plane so fast flights NEVER tunnel
    // and looping back into a missed ring registers cleanly from EITHER direction!
    const normX = Math.sin(ring.heading);
    const normY = -Math.cos(ring.heading);
    const prevDot = (this.prevX - ring.x) * normX + (this.prevY - ring.y) * normY;
    const curDot = dx * normX + dy * normY;
    const crossedPlane = (prevDot <= 0 && curDot >= 0) || (prevDot >= 0 && curDot <= 0);

    const outerHitR = ring.radius + 54;
    const insideDirect = dist3 <= outerHitR;
    let passed = false;
    let radialDist = Math.hypot(dx, dy, dz);

    if (crossedPlane && Math.abs(curDot - prevDot) < 420) {
      const denom = curDot - prevDot;
      const t = Math.abs(denom) < 0.0001 ? 0.5 : clamp(-prevDot / denom, 0, 1);
      const ix = this.prevX + (p.x - this.prevX) * t - ring.x;
      const iy = this.prevY + (p.y - this.prevY) * t - ring.y;
      const iz = this.prevZ + (p.z - this.prevZ) * t - ring.z;
      radialDist = Math.hypot(ix, iy, iz);
      if (radialDist <= outerHitR) {
        passed = true;
      }
    } else if (insideDirect && Math.abs(curDot) < 104) {
      passed = true;
    }

    if (passed) {
      this.onRingPassed(ring, radialDist);
      return;
    }

    if (s.teleportCooldown <= 0) {
      const toRingX = ring.x - p.x;
      const toRingY = ring.y - p.y;
      const dist2 = Math.hypot(toRingX, toRingY);
      const fwdX = Math.sin(p.heading);
      const fwdY = -Math.cos(p.heading);
      const aheadDot = (toRingX * fwdX + toRingY * fwdY) / Math.max(1, dist2);

      // Generous grace margin before marking a ring missed so you can bank around comfortably
      const flewPast = aheadDot < -0.45 && dist2 > 380 && dist2 < 2800;
      const wanderedFar = dist2 > 3800 && aheadDot < 0.15;

      if (flewPast || wanderedFar) {
        if (!s.isOffTrack) {
          s.isOffTrack = true;
          s.offTrackReason = flewPast ? 'MISSED RING' : 'OFF TRACK';
          s.missedTimer = 0;
          if (!ring.missed) {
            ring.missed = true;
            if (s.combo > 0) s.combo = 0;
            this.audio.playMiss();
            this.triggerSalty('miss', 2.6, true);
          }
        }
        s.missedTimer += dt;
        if (s.missedTimer >= FLIGHT.MISS_TELEPORT_TIME) {
          this.teleportToRing(ring);
        }
      } else if (s.isOffTrack && aheadDot > 0.35 && dist2 < 1650) {
        s.isOffTrack = false;
        s.missedTimer = 0;
      }
    }
  }

  private onRingPassed(ring: Ring, radialDist: number): void {
    const s = this.state;
    const isPerfect = radialDist <= ring.innerRadius + 24;

    ring.passed = true;
    ring.passedAt = s.time;
    ring.passedPerfect = isPerfect;
    s.ringsPassed++;
    s.currentRingIndex++;
    s.isOffTrack = false;
    s.missedTimer = 0;

    const shardCols =
      ring.kind === 'pink'
        ? ['#ff3ca8', '#ff96d3', '#ffffff', '#ff64c4']
        : ring.kind === 'cyan'
        ? ['#32f4ff', '#c2feff', '#ffffff', '#6cf7ff']
        : ['#32f4ff', '#ff3ca8', '#ffffff', '#b8fdff'];

    if (isPerfect) {
      s.combo++;
      if (s.combo > s.bestCombo) s.bestCombo = s.combo;
      const pts = FLIGHT.RING_POINTS * 2 * Math.max(1, Math.min(4, 1 + Math.floor((s.combo - 1) / 3)));
      const bonusSec = FLIGHT.RING_TIME_BONUS + FLIGHT.PERFECT_TIME_BONUS;
      s.score += pts;
      s.timeLeft += bonusSec;
      s.flashColor = '#e8ffff';
      s.flashAlpha = 0.34;
      s.shakeTimer = 0.12;
      s.shakeMag = 1.4;
      this.audio.playRingPass(true, s.combo);
      this.spawnBurst(ring.x, ring.y, ring.z, 44, shardCols, 185, 3.8, 0.9, 'spark');
      this.addPopup(
        s.combo >= 3 ? `PERFECT X${s.combo}!` : 'PERFECT!',
        `+${pts}  +${bonusSec}S`,
        PAL.TEXT_CYAN,
        2,
        1.3,
        PAL.TEXT_PINK_BRIGHT,
      );
      if (s.combo >= 3 && s.combo % 2 === 1) {
        this.triggerSalty('combo', 2.8, true);
      } else {
        this.triggerSalty('perfect', 2.5, true);
      }
    } else {
      // Missed inner center: resets combo, still awards +100 & +2s!
      s.combo = 0;
      s.score += FLIGHT.RING_POINTS;
      s.timeLeft += FLIGHT.RING_TIME_BONUS;
      s.flashColor = ring.kind === 'pink' ? '#ff96d6' : '#c8ffff';
      s.flashAlpha = 0.24;
      s.shakeTimer = 0.08;
      s.shakeMag = 0.7;
      this.audio.playRingPass(false, 0);
      this.spawnBurst(ring.x, ring.y, ring.z, 28, shardCols, 138, 3.2, 0.72, 'spark');
      this.addPopup(
        `GOOD +${FLIGHT.RING_POINTS}`,
        `+${FLIGHT.RING_TIME_BONUS}S`,
        PAL.TEXT_PINK_BRIGHT,
        2,
        1.05,
        PAL.TEXT_CYAN,
      );
    }

    // Check WIN condition — ONLY after ALL 40 rings!
    if (s.ringsPassed >= FLIGHT.TOTAL_RINGS || s.currentRingIndex >= s.rings.length) {
      // Time bonus points on clear!
      s.score += Math.round(s.timeLeft * 25);
      this.finishRun('CLEAR', 'none');
    }
  }

  private teleportToRing(ring: Ring): void {
    const s = this.state;
    const p = s.plane;
    const backDist = 660;
    p.x = ring.x - Math.sin(ring.heading) * backDist;
    p.y = ring.y + Math.cos(ring.heading) * backDist;
    p.z = Math.max(FLIGHT.MIN_ALT + 18, ring.z);
    p.heading = ring.heading;
    p.pitch = 0;
    p.roll = 0;
    p.speed = FLIGHT.CRUISE_SPEED;
    s.isOffTrack = false;
    s.missedTimer = 0;
    s.teleportCooldown = 2.0;
    s.warpFlash = 0.72;
    this.prevX = p.x;
    this.prevY = p.y;
    this.prevZ = p.z;
    this.audio.playTeleport();
    this.addPopup('BACK ON TRACK', 'WARPED TO RING', PAL.TEXT_CYAN, 1, 1.3);
    this.triggerSalty('teleport', 2.8, true);
  }

  private checkCollisions(): void {
    const s = this.state;
    const p = s.plane;

    // 1. Sea vs Ground collision check (distinct splashdown vs belly-skid!)
    if (p.z <= FLIGHT.WATER_CRASH_ALT) {
      const water = this.world.isWaterAt(p.x, p.y);
      this.startCrash(water ? 'water' : 'ground');
      return;
    }

    // 2. Downtown towers & pastel Art Deco hotels (matches stepped tier height!)
    for (const b of this.world.buildings) {
      const hw = b.w * 0.5;
      const hd = b.d * 0.5;
      const dx = Math.abs(p.x - b.x);
      const dy = Math.abs(p.y - b.y);
      const roofH = b.h + (b.stepTier ? (b.isHotel ? 15 : 34) : 0);
      if (p.z < roofH - 6) {
        if (dx < hw - 4 && dy < hd - 4) {
          this.startCrash('tower');
          return;
        }
        if (dx < hw + 44 && dy < hd + 44 && p.nearMissCooldown <= 0 && s.time - s.lastNearMissTime > 3.0) {
          p.nearMissCooldown = 2.5;
          s.lastNearMissTime = s.time;
          s.score += 50;
          s.shakeTimer = 0.10;
          s.shakeMag = 0.8;
          this.audio.playNearMiss();
          this.addPopup('NEAR MISS!', '+50', PAL.TEXT_PINK_BRIGHT, 1, 1.1);
          this.triggerSalty('nearMiss', 2.4, true);
        }
      }
    }

    // 3. Causeway bridges (deck & tall cable-stayed pylon towers)
    for (const br of this.world.bridges) {
      if (p.x >= br.x1 && p.x <= br.x2) {
        const dy = Math.abs(p.y - br.y);
        if (dy < br.width * 0.45 && p.z < br.deckHeight + 4 && p.z > br.deckHeight - 12) {
          this.startCrash('bridge');
          return;
        }
        for (const px of br.pylonXs) {
          if (Math.abs(p.x - px) < 14 && dy < br.width * 0.45 && p.z < br.pylonHeight - 6) {
            this.startCrash('bridge');
            return;
          }
        }
      }
    }

    // 4. Iconic Landmarks (North Shore Lighthouse, Harbor Cargo Cranes & International ATC Tower)
    for (const lh of this.world.lighthouses) {
      if (Math.hypot(p.x - lh.x, p.y - lh.y) < lh.r + 6 && p.z < lh.h + 18) {
        this.startCrash('tower');
        return;
      }
    }
    const atc = this.world.atcTower;
    if (Math.hypot(p.x - atc.x, p.y - atc.y) < atc.cabR * 0.8 + 6 && p.z < atc.h + 12) {
      this.startCrash('tower');
      return;
    }
    for (const cr of this.world.cranes) {
      if (Math.hypot(p.x - cr.x, p.y - cr.y) < 26 && p.z < cr.h + 6) {
        this.startCrash('bridge');
        return;
      }
    }
  }

  private startCrash(kind: 'water' | 'ground' | 'tower' | 'bridge'): void {
    const s = this.state;
    const p = s.plane;
    s.mode = 'CRASHING';
    s.crashTimer = 0;
    p.crashKind = kind;
    p.spinRate =
      kind === 'water'
        ? (Math.random() < 0.5 ? -0.9 : 0.9)
        : kind === 'ground'
        ? (Math.random() < 0.5 ? -2.2 : 2.2)
        : (Math.random() < 0.5 ? -5.8 : 5.8);
    s.shakeTimer = kind === 'water' ? 0.65 : kind === 'ground' ? 0.75 : 0.95;
    s.shakeMag = kind === 'water' ? 4.2 : kind === 'ground' ? 5.2 : 7.8;
    s.flashColor =
      kind === 'water'
        ? '#5ef6ff'
        : kind === 'ground'
        ? '#ffa6dc'
        : kind === 'bridge'
        ? '#e8ffff'
        : '#ff3ea8';
    s.flashAlpha = kind === 'water' ? 0.56 : 0.68;

    this.audio.playCrash(kind === 'water');
    this.triggerSalty(
      kind === 'water'
        ? 'crashWater'
        : kind === 'ground'
        ? 'crashTower'
        : kind === 'bridge'
        ? 'crashBridge'
        : 'crashTower',
      4.5,
      true,
    );

    if (kind === 'water') {
      // Dramatic sea foam fountain + ocean spray plumes
      this.spawnBurst(p.x, p.y, Math.max(4, p.z), 42, ['#5ef6ff', '#d8ffff', '#ffffff', '#32d8f2'], 132, 4.5, 1.25, 'splash');
      this.spawnBurst(p.x, p.y, Math.max(6, p.z + 4), 16, ['#e8ffff', '#8ef9ff'], 72, 6.5, 1.4, 'smoke');
    } else if (kind === 'ground') {
      // Asphalt skid sparks + neon-tinted dust plume
      this.spawnBurst(p.x, p.y, Math.max(4, p.z), 28, ['#ffd670', '#ff64c4', '#ffffff'], 118, 3.0, 0.95, 'spark');
      this.spawnBurst(p.x, p.y, Math.max(6, p.z + 3), 20, ['#482868', '#8a68a8', '#ff96d6'], 58, 7.5, 1.5, 'smoke');
    } else if (kind === 'bridge') {
      // Sharp metallic spark shower
      this.spawnBurst(p.x, p.y, p.z, 38, ['#e8ffff', '#5ef6ff', '#ff4fb8', '#ffffff'], 155, 3.4, 1.05, 'spark');
      this.spawnBurst(p.x, p.y, p.z + 4, 12, ['#2a1842', '#52296e'], 48, 6.5, 1.4, 'smoke');
    } else {
      // Tower impact: intense fiery neon-pink & cyan explosion + heavy dark smoke
      this.spawnBurst(p.x, p.y, p.z, 44, ['#ff3ea8', '#ffdf78', '#5ef6ff', '#ffffff'], 165, 3.8, 1.15, 'spark');
      this.spawnBurst(p.x, p.y, p.z + 6, 18, ['#1f0f38', '#4b1a66', '#ff4fb8'], 54, 8.2, 1.6, 'smoke');
    }
  }

  private updateCrashing(dt: number): void {
    const s = this.state;
    const p = s.plane;
    s.crashTimer += dt;

    if (p.crashKind === 'water') {
      // Gentle wave-bobbing sea skim & deceleration with ocean spray wake
      p.roll = Math.sin(s.crashTimer * 5.2) * 0.16;
      p.heading += p.spinRate * 0.18 * dt;
      p.pitch = Math.sin(s.crashTimer * 4.0) * 0.08 - 0.04;
      p.speed *= Math.max(0, 1 - dt * 1.9);
      p.x += Math.sin(p.heading) * p.speed * dt;
      p.y -= Math.cos(p.heading) * p.speed * dt;
      p.z = Math.max(4, 7 + Math.sin(s.crashTimer * 8.5) * 2.5);

      if (Math.random() < 0.72) {
        this.spawnBurst(
          p.x + Math.sin(p.heading) * 14,
          p.y - Math.cos(p.heading) * 14,
          Math.max(3, p.z - 1),
          2,
          ['#6ef7ff', '#e8ffff', '#ffffff'],
          34,
          4.2,
          0.75,
          'splash',
        );
      }
    } else if (p.crashKind === 'ground') {
      // Belly-skid across ground/asphalt throwing sparks & dust behind
      p.roll = clamp(p.roll + p.spinRate * 0.55 * dt, -0.45, 0.45);
      p.heading += p.spinRate * 0.32 * dt;
      p.pitch = Math.max(-0.14, p.pitch - dt * 0.25);
      p.speed *= Math.max(0, 1 - dt * 2.6);
      p.x += Math.sin(p.heading) * p.speed * dt;
      p.y -= Math.cos(p.heading) * p.speed * dt;
      p.z = 6;

      if (Math.random() < 0.78) {
        this.spawnBurst(
          p.x - Math.sin(p.heading) * 10,
          p.y + Math.cos(p.heading) * 10,
          5,
          1,
          Math.random() < 0.55 ? ['#ffd670', '#ff72c9'] : ['#52296e', '#7e5c9e'],
          28,
          4.8,
          0.8,
          Math.random() < 0.55 ? 'spark' : 'smoke',
        );
      }
    } else {
      // Tower / bridge aerial spin & falling debris trail
      p.roll += p.spinRate * dt;
      p.heading += p.spinRate * 0.25 * dt;
      p.pitch = Math.max(-0.55, p.pitch - dt * 0.45);
      p.speed *= Math.max(0, 1 - dt * 2.2);
      p.x += Math.sin(p.heading) * p.speed * dt;
      p.y -= Math.cos(p.heading) * p.speed * dt;
      p.z = Math.max(4, p.z - dt * 24);

      if (Math.random() < 0.7) {
        this.spawnBurst(
          p.x + Math.sin(p.heading) * 18,
          p.y - Math.cos(p.heading) * 18,
          p.z,
          1,
          ['#4b286b', '#ff56bc'],
          18,
          6,
          0.9,
          'smoke',
        );
      }
    }

    if (s.crashTimer >= 1.75) {
      this.finishRun('RESULT', p.crashKind);
    }
  }

  private finishRun(nextMode: 'RESULT' | 'CLEAR', crashKind: 'none' | 'water' | 'ground' | 'tower' | 'bridge'): void {
    const s = this.state;
    s.mode = nextMode;

    const prevBest = loadBest();
    let isNewBest = false;
    let updatedBest: BestData = prevBest;
    if (!s.isFreeMode || nextMode === 'CLEAR') {
      isNewBest = s.score > prevBest.score || (nextMode === 'CLEAR' && !prevBest.cleared);
      updatedBest = {
        score: Math.max(prevBest.score, s.score),
        rings: Math.max(prevBest.rings, s.ringsPassed),
        combo: Math.max(prevBest.combo, s.bestCombo),
        cleared: prevBest.cleared || nextMode === 'CLEAR',
      };
      saveBest(updatedBest);
    }
    s.best = updatedBest;
    s.newBest = isNewBest;

    let comment = '';
    if (nextMode === 'CLEAR') {
      this.audio.playWin();
      this.triggerSalty('win', 8, true);
      comment = s.salty.line;
    } else if (crashKind === 'water') {
      comment = getSaltyLine('crashWater');
    } else if (crashKind === 'bridge') {
      comment = getSaltyLine('crashBridge');
    } else if (crashKind === 'tower') {
      comment = getSaltyLine('crashTower');
    } else {
      comment = 'TIME UP. MY FRIES ARE COLD.';
    }

    const stats: SnapshotStats = {
      score: s.score,
      ringsPassed: s.ringsPassed,
      totalRings: FLIGHT.TOTAL_RINGS,
      combo: s.combo,
      bestCombo: s.bestCombo,
      balloonsHit: s.balloonsHit,
      timeLeft: s.timeLeft,
      crashKind,
      newBest: isNewBest,
      bestScore: updatedBest.score,
      saltyComment: comment,
      isFreeMode: s.isFreeMode,
    };
    s.lastResult = stats;
  }

  public dispose(): void {
    this.disposed = true;
    this.releasePointerLock();
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('pointerdown', this.onUnlockAudioBound, { capture: true });
    window.removeEventListener('mousedown', this.onUnlockAudioBound, { capture: true });
    window.removeEventListener('touchstart', this.onUnlockAudioBound, { capture: true });
    window.removeEventListener('click', this.onUnlockAudioBound, { capture: true });
    const c = this.renderer.canvas;
    c.removeEventListener('pointermove', this.onPointerMoveBound);
    c.removeEventListener('pointerleave', this.onPointerLeaveBound);
    c.removeEventListener('pointerdown', this.onPointerDownBound);
    c.remove();
    this.audio.dispose();
  }
}
