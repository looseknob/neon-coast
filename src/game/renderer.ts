import { BUF_H, BUF_W, FLIGHT, PAL, PHYS_H, PHYS_W, RENDER_SCALE, TEX_SIZE, WORLD_TO_TEX, packABGR } from './constants';
import {
  drawPixelText,
  drawPixelTextOutlined,
  drawPixelTitle,
  measurePixelText,
  wrapPixelText,
} from './font';
import type { WorldMap } from './map';
import { drawSaltyOnWing } from './salty';
import type {
  AtcTower,
  Boat,
  Bridge,
  Building,
  CargoCrane,
  CarLight,
  FlamingoBalloon,
  GameData,
  LifeguardTower,
  Lighthouse,
  PalmTree,
  Particle,
  Ring,
} from './types';

// Native 1:1 crisp pixel-art logical space (640x360 = exact 2x2 at 1280x720, 3x3 at 1920x1080)
const UI_W = BUF_W;
const UI_H = BUF_H;

// Shared clickable hitboxes so renderer & engine never drift out of sync
export const UI_BOUNDS = {
  radioBox: { x1: 8, y1: 6, x2: 204, y2: 44 },
  titlePlayBtn: { x1: 118, y1: 242, x2: 316, y2: 280 },
  titleFreeBtn: { x1: 326, y1: 242, x2: 522, y2: 280 },
  titleRadioBtn: { x1: 10, y1: 10, x2: 154, y2: 38 },
  titleMuteBtn: { x1: 10, y1: 41, x2: 92, y2: 58 },
  clearFreeBtn: { x1: 326, y1: 276, x2: 524, y2: 304 },
  resultFreeBtn: { x1: 326, y1: 276, x2: 524, y2: 304 },
  pauseReplayBtn: { x1: 168, y1: 210, x2: 472, y2: 234 },
  pauseFreeBtn: { x1: 168, y1: 240, x2: 472, y2: 264 },
  pauseMenuBtn: { x1: 168, y1: 270, x2: 472, y2: 294 },
} as const;

// 4x4 Bayer ordered dither matrix normalized to [0..15] for silky smooth retro pixel gradients
const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

interface CamVec {
  side: number;
  fwd: number;
  dz: number;
}

interface ProjectedPoint {
  x: number;
  y: number;
  d: number;
  scale: number;
  ok: boolean;
}

interface DrawItem {
  distSq: number;
  draw: () => void;
}

// Convert internal flight speed (140..470) to realistic seaplane indicated airspeed in knots (55..165 KTS)
function speedToKnots(speed: number): number {
  const t = (speed - FLIGHT.MIN_SPEED) / (FLIGHT.MAX_SPEED - FLIGHT.MIN_SPEED);
  return Math.max(0, Math.round(55 + t * 110));
}

interface Star {
  bearing: number;
  elev: number;
  big: boolean;
  phase: number;
  pink: boolean;
}

interface SunsetCloud {
  bearing: number;
  elev: number;
  width: number;
  height: number;
  speed: number;
  puffs: number;
  warmth: number;
  seed: number;
}

interface DistantGull {
  bearing: number;
  elev: number;
  speed: number;
  span: number;
  phase: number;
}

function parseHexRGB(hex: string): [number, number, number] {
  const c = hex.startsWith('#') ? hex.slice(1) : hex;
  return [
    parseInt(c.slice(0, 2), 16) || 0,
    parseInt(c.slice(2, 4), 16) || 0,
    parseInt(c.slice(4, 6), 16) || 0,
  ];
}

const hazeColorCache = new Map<string, string>();
function blendFog(hex: string, fog: number, fogR = 112, fogG = 28, fogB = 114): string {
  if (fog <= 0.03) return hex;
  const q = Math.round(Math.min(0.88, fog) * 14);
  if (q <= 0) return hex;
  const key = `${hex}|${q}`;
  const cached = hazeColorCache.get(key);
  if (cached) return cached;
  const f = q / 14;
  const inv = 1 - f;
  const [r, g, b] = parseHexRGB(hex);
  const out = `rgb(${Math.round(r * inv + fogR * f)},${Math.round(g * inv + fogG * f)},${Math.round(b * inv + fogB * f)})`;
  if (hazeColorCache.size < 6000) hazeColorCache.set(key, out);
  return out;
}

// Smooth chamfered pixel-art box path (authentic 1980s neon arcade corners, zero soft web pills!)
function chamferRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut = 4,
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  const iw = Math.round(w);
  const ih = Math.round(h);
  const c = Math.min(cut, Math.floor(iw * 0.25), Math.floor(ih * 0.25));
  ctx.beginPath();
  ctx.moveTo(ix + c, iy);
  ctx.lineTo(ix + iw - c, iy);
  ctx.lineTo(ix + iw, iy + c);
  ctx.lineTo(ix + iw, iy + ih - c);
  ctx.lineTo(ix + iw - c, iy + ih);
  ctx.lineTo(ix + c, iy + ih);
  ctx.lineTo(ix, iy + ih - c);
  ctx.lineTo(ix, iy + c);
  ctx.closePath();
}

export class NeonRenderer {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly frameCanvas: HTMLCanvasElement;
  private readonly frameCtx: CanvasRenderingContext2D;
  private readonly frameImg: ImageData;
  private readonly frameU32: Uint32Array;
  private readonly stars: Star[] = [];
  private readonly clouds: SunsetCloud[] = [];
  private readonly gulls: DistantGull[] = [];
  private readonly skyStops: Array<{ t: number; r: number; g: number; b: number }> = [];
  private readonly sinLut = new Float32Array(512);
  private readonly hazeR = 92;
  private readonly hazeG = 22;
  private readonly hazeB = 104;
  private readonly farOceanABGR: number;
  private readonly horizonBandABGR: number;
  private readonly cockpitStaticCanvas: HTMLCanvasElement;

  // Fixed world azimuth for the synthwave sunset sun (WNW behind downtown skyline) & opposite crescent moon over open ocean
  private readonly sunBearing = -0.95;
  private readonly moonBearing = -0.95 + Math.PI;

  // Per-frame camera basis
  private camX = 0;
  private camY = 0;
  private camZ = 92;
  private fwdX = 0;
  private fwdY = -1;
  private rightX = 1;
  private rightY = 0;
  private visualRoll = 0;
  private cosR = 1;
  private sinR = 0;
  private horizonY = 132;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = PHYS_W;
    this.canvas.height = PHYS_H;
    const ctx = this.canvas.getContext('2d', { alpha: false })!;
    ctx.imageSmoothingEnabled = false;
    this.ctx = ctx;

    // Dedicated pixel-buffer layer for crisp 960x540 Bayer-dithered sky + bilinear Mode-7 ground!
    this.frameCanvas = document.createElement('canvas');
    this.frameCanvas.width = PHYS_W;
    this.frameCanvas.height = PHYS_H;
    this.frameCtx = this.frameCanvas.getContext('2d')!;
    this.frameImg = this.frameCtx.createImageData(PHYS_W, PHYS_H);
    this.frameU32 = new Uint32Array(this.frameImg.data.buffer);

    this.farOceanABGR = packABGR('#180a48');
    this.horizonBandABGR = packABGR('#5c1668');
    this.cockpitStaticCanvas = this.buildStaticCockpitCache();

    for (let i = 0; i < 512; i++) {
      this.sinLut[i] = Math.sin((i / 512) * Math.PI * 2);
    }

    const rawStops: Array<[number, string]> = [
      [0.0, '#040114'],
      [0.20, '#0d0630'],
      [0.42, '#1d0e58'],
      [0.62, '#4a0d72'],
      [0.78, '#961284'],
      [0.91, '#e61f92'],
      [1.0, '#ff4cb4'],
    ];
    for (const [t, hex] of rawStops) {
      const [r, g, b] = parseHexRGB(hex);
      this.skyStops.push({ t, r, g, b });
    }

    // Lush world-anchored twilight starfield (240 stars across upper sky)
    for (let i = 0; i < 240; i++) {
      const s = Math.sin(i * 12.9898) * 43758.5453;
      const frac = s - Math.floor(s);
      const s2 = Math.sin(i * 78.233) * 19234.12;
      const frac2 = s2 - Math.floor(s2);
      this.stars.push({
        bearing: (frac * 2 - 1) * Math.PI,
        elev: 0.06 + frac2 * 0.48,
        big: i % 13 === 0,
        phase: frac * Math.PI * 2,
        pink: i % 3 === 0,
      });
    }

    // Two-depth layered sunset & moonlit pixel-art clouds anchored around the 360° horizon
    const cloudDefs: Array<[number, number, number, number, number, number, number]> = [
      [-0.98, 0.145, 164, 24, 0.004, 6, 1.0],
      [-0.62, 0.112, 134, 20, 0.005, 5, 0.92],
      [-1.34, 0.125, 146, 22, 0.0035, 6, 0.94],
      [-0.20, 0.165, 122, 18, 0.0048, 5, 0.72],
      [0.34, 0.138, 138, 20, 0.0038, 6, 0.65],
      [0.95, 0.172, 126, 18, 0.0042, 5, 0.60],
      [1.65, 0.128, 148, 22, 0.0032, 6, 0.64],
      [2.28, 0.155, 124, 18, 0.0052, 5, 0.70],
      [-2.18, 0.135, 144, 22, 0.004, 6, 0.82],
      [-1.72, 0.21, 108, 14, 0.006, 4, 0.78],
      // High delicate wispy cirrus layer for cinematic depth
      [-0.84, 0.275, 168, 11, 0.0022, 5, 0.96],
      [-0.36, 0.305, 140, 10, 0.0026, 4, 0.84],
      [0.14, 0.265, 152, 10, 0.0024, 5, 0.62],
      [0.72, 0.295, 136, 9, 0.0020, 4, 0.56],
      [1.36, 0.245, 156, 11, 0.0025, 5, 0.45],
      [2.05, 0.278, 144, 10, 0.0028, 4, 0.48],
      [-2.62, 0.260, 138, 10, 0.0023, 5, 0.66],
      [-1.48, 0.290, 132, 9, 0.0021, 4, 0.88],
    ];
    for (let i = 0; i < cloudDefs.length; i++) {
      const [bearing, elev, width, height, speed, puffs, warmth] = cloudDefs[i];
      this.clouds.push({ bearing, elev, width, height, speed, puffs, warmth, seed: i * 17.3 + 1.1 });
    }

    // Graceful flock of distant soaring pixel seabirds
    for (let i = 0; i < 10; i++) {
      this.gulls.push({
        bearing: -1.32 + i * 0.24 + (i % 2) * 0.06,
        elev: 0.068 + (i % 4) * 0.036,
        speed: 0.011 + (i % 4) * 0.0032,
        span: 5 + (i % 3) * 2,
        phase: i * 1.37,
      });
    }
  }

  public render(world: WorldMap, game: GameData): void {
    const { ctx } = this;
    const plane = game.plane;

    let sxOff = 0;
    let syOff = 0;
    if (game.shakeTimer > 0) {
      const mag = game.shakeMag * Math.min(1, game.shakeTimer * 4);
      sxOff = Math.round((Math.random() - 0.5) * 2 * mag);
      syOff = Math.round((Math.random() - 0.5) * 2 * mag);
    }

    let heading = plane.heading;
    let pitch = plane.pitch;
    let roll = plane.roll;
    if (game.mode === 'TITLE') {
      const t = game.time * 0.048;
      this.camX = 11420 + Math.cos(t) * 980;
      this.camY = 11720 + Math.sin(t) * 680;
      this.camZ = 665 + Math.sin(game.time * 0.32) * 24;
      const lookX = 4820;
      const lookY = 7240;
      heading = Math.atan2(lookX - this.camX, -(lookY - this.camY));
      pitch = -0.132;
      roll = Math.sin(t * 1.1) * 0.012;
    } else if (game.mode === 'CLEAR') {
      const t = game.time * 0.18;
      this.camX = world.spireBuilding.x + Math.cos(t) * 1840;
      this.camY = world.spireBuilding.y + Math.sin(t) * 1840;
      this.camZ = 840 + Math.sin(t * 1.4) * 32;
      heading = Math.atan2(world.spireBuilding.x - this.camX, -(world.spireBuilding.y - this.camY));
      pitch = -0.17;
      roll = 0.022;
    } else {
      this.camX = plane.x;
      this.camY = plane.y;
      this.camZ = plane.z;
    }

    this.fwdX = Math.sin(heading);
    this.fwdY = -Math.cos(heading);
    this.rightX = Math.cos(heading);
    this.rightY = Math.sin(heading);
    this.visualRoll = game.mode === 'CRASHING' ? roll : roll * 0.48;
    this.cosR = Math.cos(-this.visualRoll);
    this.sinR = Math.sin(-this.visualRoll);
    this.horizonY = Math.max(74, Math.min(206, Math.round(BUF_H * 0.365 + pitch * 185) + syOff));

    // 1. Crisp 960x540 Bayer-dithered pixel-art sky + bilinear Mode-7 coastal map + live animated water shader
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.renderSkyAndGroundBuffer(world, heading, sxOff, game.time);
    ctx.drawImage(this.frameCanvas, 0, 0);
    // Switch back to 640x360 logical coordinates rendered natively onto the crisp 960x540 backing canvas!
    ctx.setTransform(RENDER_SCALE, 0, 0, RENDER_SCALE, 0, 0);

    // 2. Twinkling pixel stars, sliced sunset sun, thin pink pixel clouds & soaring gulls
    this.renderSkyDetails(heading, game.time, sxOff);

    // 3. Ethereal pink/cyan neon city glow aura behind the downtown skyline
    this.renderSkylineAura(world, game.time);

    // 4. Shimmering horizon haze ribbon, sunset water reflection river, skyline & ring water reflections & sparkles
    this.renderHorizonAndSunGlint(heading, game.time, sxOff);
    this.renderSkylineBayReflections(world, game);
    this.renderWaterSparkles(world, heading, game.time);

    // 5. Distance-sorted 3D buildings, suspension causeways, palms, yachts, cars, landmarks, balloons & rings
    this.renderWorldObjects(world, game);

    // 6. Gentle twilight pixel vignette + ultra-light 1980s scanline texture
    this.renderVignetteAndScanlines();

    // 7. High-speed neon wind streaks + punchy ring-pass warp pulse
    let ringBoost = 0;
    if (!game.isFreeMode && (game.mode === 'PLAYING' || game.mode === 'TAKEOFF')) {
      for (const r of game.rings) {
        if (r.passed && r.passedAt !== undefined) {
          const dt = game.time - r.passedAt;
          if (dt >= 0 && dt < 0.42) {
            ringBoost = Math.max(ringBoost, (1 - dt / 0.42) * (r.passedPerfect ? 1.0 : 0.72));
          }
        }
      }
    }
    const speedIntensity =
      plane.speed > FLIGHT.CRUISE_SPEED + 48
        ? (plane.speed - FLIGHT.CRUISE_SPEED) / (FLIGHT.MAX_SPEED - FLIGHT.CRUISE_SPEED)
        : 0;
    const totalStreaks = Math.max(speedIntensity, ringBoost);
    if ((game.mode === 'PLAYING' || game.mode === 'TAKEOFF') && totalStreaks > 0.04) {
      this.renderSpeedLines(game.time, Math.min(1, totalStreaks));
    }

    // 8. Pixel-art right wing + hand-crafted pixel Salty + 1980s cockpit instrument pod
    if (game.mode !== 'TITLE') {
      this.renderWingAndSalty(game);
      this.renderCockpitDashboard(game, heading);
    }

    // 9. Native 640x360 pixel-art HUD & overlays (100% hand-crafted pixel bitmap typography!)
    if (game.mode === 'TITLE') {
      this.renderTitleOverlay(game);
    } else if (game.mode === 'TAKEOFF' || game.mode === 'PLAYING') {
      this.renderHUD(game, heading);
    } else if (game.mode === 'PAUSED') {
      this.renderHUD(game, heading);
      this.renderPauseOverlay(game);
    } else if (game.mode === 'CRASHING') {
      this.renderHUD(game, heading);
      drawPixelTitle(
        ctx,
        plane.crashKind === 'water'
          ? 'SPLASH DOWN!'
          : plane.crashKind === 'ground'
          ? 'HARD LANDING!'
          : plane.crashKind === 'bridge'
          ? 'BRIDGE IMPACT!'
          : 'MAYDAY!',
        UI_W / 2,
        78,
        4,
        'center',
      );
    } else if (game.mode === 'RESULT') {
      this.renderResultOverlay(game);
    } else if (game.mode === 'CLEAR') {
      this.renderClearOverlay(game);
      this.renderFireworks(game);
    }

    if (game.flashAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.85, game.flashAlpha);
      ctx.fillStyle = game.flashColor;
      ctx.fillRect(0, 0, BUF_W, BUF_H);
      ctx.restore();
    }

    if (game.warpFlash > 0.01) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.45, game.warpFlash);
      ctx.fillStyle = '#4cf2ff';
      for (let y = 0; y < BUF_H; y += 6) {
        if ((y + Math.floor(game.time * 60)) % 12 === 0) ctx.fillRect(0, y, BUF_W, 2);
      }
      ctx.restore();
    }

    if (game.radio.staticTimer > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.32, game.radio.staticTimer * 1.15);
      for (let i = 0; i < 18; i++) {
        const sy = Math.floor(Math.random() * BUF_H);
        ctx.fillStyle = i % 2 === 0 ? '#8ef9ff' : '#ff52b8';
        ctx.fillRect(0, sy, BUF_W, 1);
      }
      ctx.restore();
    }
  }

  // Unified pixel-buffer pass: Bayer 4x4 ordered-dithered twilight sky above horizon,
  // silky bilinear Mode-7 ground map + real-time animated magenta/indigo ocean shader below!
  private renderSkyAndGroundBuffer(world: WorldMap, heading: number, sxOff: number, time: number): void {
    const out = this.frameU32;
    const src = world.groundPixels;
    const wMask = world.waterMask;
    const sinLut = this.sinLut;
    const tSize = TEX_SIZE;
    const tMax = tSize - 2;
    const wToT = WORLD_TO_TEX;
    const cx = this.camX;
    const cy = this.camY;
    const cz = Math.max(12, this.camZ);
    const fx = this.fwdX;
    const fy = this.fwdY;
    const rx = this.rightX;
    const ry = this.rightY;
    const cosR = this.cosR;
    const sinR = this.sinR;
    const sScale = RENDER_SCALE;
    const hY = this.horizonY * sScale;
    const fov = FLIGHT.FOV * sScale;
    const stops = this.skyStops;
    const skySpan = Math.max(120, 210) * sScale;

    const fogStart = 3900;
    const fogSpan = 13400;
    const maxDist = fogStart + fogSpan;
    const bilerpLimit = 12800;
    const tSlow = time * 14;
    const tMed = time * 30;
    const tFoam = time * 26;

    // Precompute screen-space sun azimuth for seamless shimmering sunset water reflection path
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    const sunVis = Math.max(0, 1 - Math.abs(sunDiff) / 1.85);
    const sunXNorm = Math.abs(sunDiff) < 1.3 ? 0.5 + (Math.tan(sunDiff) * fov) / PHYS_W : sunDiff > 0 ? 1.35 : -0.35;

    for (let sy = 0; sy < PHYS_H; sy++) {
      const rowOff = sy * PHYS_W;
      const dyScreen = sy - hY;
      const startDx = -PHYS_W * 0.5 - sxOff * sScale;
      let u = startDx * cosR + dyScreen * sinR;
      let v = -startDx * sinR + dyScreen * cosR;
      const bRow = (sy & 3) * 4;

      for (let sx = 0; sx < PHYS_W; sx++) {
        if (v <= 0.4 * sScale) {
          // Bayer-dithered sunset sky gradient (deep purple top, magenta band, hot pink horizon)
          const tRaw = Math.max(0, Math.min(1, 1 + v / skySpan));
          let sIdx = 0;
          while (sIdx < stops.length - 2 && tRaw > stops[sIdx + 1].t) sIdx++;
          const a = stops[sIdx];
          const b = stops[sIdx + 1];
          const localT = Math.max(0, Math.min(1, (tRaw - a.t) / (b.t - a.t || 1)));
          const thresh = (BAYER4[bRow + (sx & 3)] - 7.5) * 0.015;
          const qt = Math.max(0, Math.min(1, localT + thresh));
          const r = (a.r + (b.r - a.r) * qt) | 0;
          const g = (a.g + (b.g - a.g) * qt) | 0;
          const bl = (a.b + (b.b - a.b) * qt) | 0;
          out[rowOff + sx] = ((255 << 24) | (bl << 16) | (g << 8) | r) >>> 0;
        } else {
          const dist = (cz * fov) / v;
          if (dist >= maxDist) {
            out[rowOff + sx] = this.horizonBandABGR;
          } else {
            const lat = (u * dist) / fov;
            const wx = cx + fx * dist + rx * lat;
            const wy = cy + fy * dist + ry * lat;
            const tfx = wx * wToT;
            const tfy = wy * wToT;
            const tx = tfx | 0;
            const ty = tfy | 0;

            let r: number;
            let g: number;
            let b: number;
            let isWater = false;
            if (tx >= 0 && ty >= 0 && tx < tMax && ty < tMax && dist < bilerpLimit) {
              const fx0 = tfx - tx;
              const fy0 = tfy - ty;
              const w00 = (1 - fx0) * (1 - fy0);
              const w10 = fx0 * (1 - fy0);
              const w01 = (1 - fx0) * fy0;
              const w11 = fx0 * fy0;
              const idx = ty * tSize + tx;
              const c00 = src[idx];
              const c10 = src[idx + 1];
              const c01 = src[idx + tSize];
              const c11 = src[idx + tSize + 1];
              r = (c00 & 255) * w00 + (c10 & 255) * w10 + (c01 & 255) * w01 + (c11 & 255) * w11;
              g =
                ((c00 >> 8) & 255) * w00 +
                ((c10 >> 8) & 255) * w10 +
                ((c01 >> 8) & 255) * w01 +
                ((c11 >> 8) & 255) * w11;
              b =
                ((c00 >> 16) & 255) * w00 +
                ((c10 >> 16) & 255) * w10 +
                ((c01 >> 16) & 255) * w01 +
                ((c11 >> 16) & 255) * w11;
              isWater = wMask[idx] === 1;
            } else if (tx >= 0 && ty >= 0 && tx < tSize && ty < tSize) {
              const idx = ty * tSize + tx;
              const col = src[idx];
              r = col & 255;
              g = (col >> 8) & 255;
              b = (col >> 16) & 255;
              isWater = wMask[idx] === 1;
            } else {
              const col = this.farOceanABGR;
              r = col & 255;
              g = (col >> 8) & 255;
              b = (col >> 16) & 255;
              isWater = true;
            }

            // Smoothly dissolve all 4 square map edges & corners into seamless ocean or dusk hills
            const eLeft = tfx;
            const eRight = tSize - 1 - tfx;
            const eTop = tfy;
            const eBot = tSize - 1 - tfy;
            const eDist = Math.min(eLeft, eRight, eTop, eBot);
            const edgeMargin = 460;
            let edgeSeaMix = 0;
            if (eDist <= 0) {
              edgeSeaMix = 1;
            } else if (eDist < edgeMargin) {
              const et = 1 - eDist / edgeMargin;
              edgeSeaMix = et * et * (3 - 2 * et);
            }
            const westLandFade = !isWater && eLeft < edgeMargin && eTop > 220 && eBot > 220
              ? Math.max(0, Math.min(1, (edgeMargin - eLeft) / edgeMargin))
              : 0;

            if (isWater || edgeSeaMix > 0) {
              // Preserve crisp turquoise shallows & breathing white-cyan shoreline surf foam
              const cyanExcess = g - r * 0.62;
              const shoreProtect = isWater && cyanExcess > 30 ? Math.min(1, (cyanExcess - 30) / 108) * (1 - edgeSeaMix) : 0;
              const deepAmt = 1 - shoreProtect;

              // Smooth 3-wave coastal swell synthesis (zero noisy pixel confetti!)
              const w1 = sinLut[((wx * 0.013 + wy * 0.042 + tSlow) | 0) & 511];
              const w2 = sinLut[((wx * 0.022 - wy * 0.031 - tSlow * 0.68) | 0) & 511];
              const w3 = sinLut[((wx * 0.038 + wy * 0.132 + tMed + w1 * 18) | 0) & 511];
              const swell = w1 * 0.42 + w2 * 0.24 + w3 * 0.34;
              const ribbonWave = sinLut[((wy * 0.19 + wx * 0.026 + tMed * 0.85 + w1 * 24) | 0) & 511];

              // Unified smooth open-ocean transition across ALL 4 sides (zero hard square edge!)
              const dfx = tfx * 0.5;
              let eastOuter = 0;
              if (dfx > 1060) {
                const ot = Math.min(1, (dfx - 1060) / 520);
                eastOuter = ot * ot * (3 - 2 * ot);
              }
              const outerOcean = Math.max(eastOuter, edgeSeaMix * 0.88);

              const distNorm = Math.min(1, dist / 7600);
              const distCurve = distNorm * (2 - distNorm);
              const sxNorm = sx * (1 / PHYS_W);
              const sunDistX = Math.abs(sxNorm - sunXNorm);
              const sunCol = sunVis > 0.01 ? Math.max(0, 1 - sunDistX * 1.95) * sunVis : 0;
              const sunCore = sunVis > 0.01 ? Math.max(0, 1 - sunDistX * 4.2) * sunVis : 0;

              if (deepAmt > 0.01) {
                // Base silky water gradient: deep royal indigo -> plum-violet horizon dusk
                let wr = 18 + outerOcean * 26 + distCurve * 44;
                let wg = 9 + outerOcean * 5 + distCurve * 11;
                let wb = 72 + outerOcean * 18 + distCurve * 36;

                // Subtle eastern sunset sheen smoothly fading out into horizon dusk (no neon void!)
                const eastGlow = outerOcean * Math.max(0, 0.14 + distCurve * 0.30 + (sxNorm - 0.16) * 0.22);
                if (eastGlow > 0.01) {
                  const em = Math.min(0.62, eastGlow);
                  const ei = 1 - em;
                  wr = wr * ei + 168 * em;
                  wg = wg * ei + 28 * em;
                  wb = wb * ei + 128 * em;
                }

                // Dynamic horizon sunset reflection column aligned with the sun bearing
                if (sunCol > 0.01) {
                  const sc = Math.min(0.82, sunCol * (0.28 + distCurve * 0.58 + outerOcean * 0.18));
                  const sci = 1 - sc;
                  wr = wr * sci + 244 * sc;
                  wg = wg * sci + 58 * sc;
                  wb = wb * sci + 168 * sc;
                }

                // Deep silky wave troughs give liquid depth and velvet indigo shadow away from shore
                if (swell < -0.08) {
                  const tAmt = Math.min(0.62, (-swell - 0.08) * (0.64 + outerOcean * 0.20));
                  const ti = 1 - tAmt;
                  wr = wr * ti + 11 * tAmt;
                  wg = wg * ti + 7 * tAmt;
                  wb = wb * ti + 54 * tAmt;
                }

                // Sleek perspective-compressed horizontal crest shimmer ribbons & dual magenta/cyan glints
                const crest = Math.max(0, (ribbonWave - 0.24) * 1.48) * Math.max(0, 0.42 + swell * 0.58);
                if (crest > 0.04) {
                  const fade = 1 - distCurve * 0.26;
                  const cMix = Math.min(0.80, crest * (0.28 + outerOcean * 0.42 + sunCol * 0.36) * fade);
                  const ci = 1 - cMix;
                  if (sunCore > 0.26 && ribbonWave > 0.54) {
                    wr = wr * ci + 255 * cMix;
                    wg = wg * ci + 220 * cMix;
                    wb = wb * ci + 238 * cMix;
                  } else if (w2 > 0.28 && outerOcean < 0.65) {
                    // Crisp electric-cyan crest glint contrasting the deep indigo bay
                    wr = wr * ci + 82 * cMix;
                    wg = wg * ci + 238 * cMix;
                    wb = wb * ci + 255 * cMix;
                  } else if (outerOcean > 0.22 || sunCol > 0.20) {
                    wr = wr * ci + 255 * cMix;
                    wg = wg * ci + 86 * cMix;
                    wb = wb * ci + 196 * cMix;
                  } else {
                    wr = wr * ci + 112 * cMix;
                    wg = wg * ci + 150 * cMix;
                    wb = wb * ci + 248 * cMix;
                  }
                }

                // Keep soft base texture color influence right near shores & bridges
                const texKeep = Math.min(0.42, (1 - outerOcean) * 0.28 + shoreProtect * 0.16);
                const rShaded = wr * (1 - texKeep) + r * texKeep;
                const gShaded = wg * (1 - texKeep) + g * texKeep;
                const bShaded = wb * (1 - texKeep) + b * texKeep;

                if (isWater) {
                  r = r * shoreProtect + rShaded * deepAmt;
                  g = g * shoreProtect + gShaded * deepAmt;
                  b = b * shoreProtect + bShaded * deepAmt;
                } else if (westLandFade > 0.01) {
                  // Landward west border fades gently into dark wooded dusk hills (never a hard ocean cliff)
                  const wf = westLandFade * westLandFade;
                  const wi = 1 - wf;
                  r = r * wi + (30 + distCurve * 42) * wf;
                  g = g * wi + (14 + distCurve * 10) * wf;
                  b = b * wi + (54 + distCurve * 34) * wf;
                } else {
                  // Smoothly dissolve ocean-side & corner map edges into infinite open sea
                  r = r * (1 - edgeSeaMix) + rShaded * edgeSeaMix;
                  g = g * (1 - edgeSeaMix) + gShaded * edgeSeaMix;
                  b = b * (1 - edgeSeaMix) + bShaded * edgeSeaMix;
                }
              }

              // Breathing animated foam lines hugging the beach edge
              if (isWater && shoreProtect > 0.10) {
                const surfPulse = sinLut[((wx * 0.052 + wy * 0.052 - tFoam) | 0) & 511];
                const surfRidge = sinLut[((wx * 0.095 - wy * 0.032 - tFoam * 1.45) | 0) & 511];
                const foamBand = surfRidge > 0.62 && shoreProtect > 0.22 && shoreProtect < 0.78 ? 38 : 0;
                const foamBoost = surfPulse * 24 * shoreProtect + foamBand;
                r += foamBoost * 0.74 + (shoreProtect > 0.72 ? 26 : 0);
                g += foamBoost * 1.06 + (shoreProtect > 0.72 ? 28 : 0);
                b += foamBoost * 1.10 + (shoreProtect > 0.72 ? 30 : 0);
              }
            }

            if (dist > fogStart) {
              const ft = (dist - fogStart) / fogSpan;
              const dither = (BAYER4[bRow + (sx & 3)] - 7.5) * 0.01;
              const fog = Math.max(0, Math.min(1, ft * ft + dither));
              const inv = 1 - fog;
              r = r * inv + this.hazeR * fog;
              g = g * inv + this.hazeG * fog;
              b = b * inv + this.hazeB * fog;
            }
            const ri = r < 0 ? 0 : r > 255 ? 255 : r | 0;
            const gi = g < 0 ? 0 : g > 255 ? 255 : g | 0;
            const bi = b < 0 ? 0 : b > 255 ? 255 : b | 0;
            out[rowOff + sx] = ((255 << 24) | (bi << 16) | (gi << 8) | ri) >>> 0;
          }
        }
        u += cosR;
        v -= sinR;
      }
    }

    this.frameCtx.putImageData(this.frameImg, 0, 0);
  }

  private renderSkyDetails(heading: number, time: number, sxOff: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(BUF_W / 2 + sxOff, this.horizonY);
    ctx.rotate(-this.visualRoll);

    // 1. Subtle 360° coastal nightglow gradient (cool ocean-cyan shimmer opposite the hot-pink sunset!)
    let moonDiff = this.moonBearing - heading;
    while (moonDiff > Math.PI) moonDiff -= Math.PI * 2;
    while (moonDiff < -Math.PI) moonDiff += Math.PI * 2;
    if (Math.abs(moonDiff) < 1.55) {
      const mx = Math.round(Math.tan(moonDiff) * FLIGHT.FOV);
      const glowW = 300;
      const aurora = ctx.createRadialGradient(mx, -42, 16, mx, -28, glowW);
      aurora.addColorStop(0.0, 'rgba(72, 240, 255, 0.16)');
      aurora.addColorStop(0.45, 'rgba(32, 178, 224, 0.09)');
      aurora.addColorStop(1.0, 'rgba(18, 42, 112, 0)');
      ctx.fillStyle = aurora;
      ctx.fillRect(mx - glowW, -220, glowW * 2, 224);
    }

    // 2. Soft arching Milky-Way stardust band across the upper twilight sky
    ctx.save();
    for (let i = 0; i < 42; i++) {
      const b = -2.8 + i * 0.145;
      let diff = b - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.15) continue;
      const sx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      const arch = Math.sin(b * 1.1 + 0.6) * 0.09 + 0.30;
      const sy = Math.round(-Math.tan(arch) * FLIGHT.FOV);
      if (sy < -215 || sy > -30) continue;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(130, 242, 255, 0.06)' : 'rgba(255, 118, 210, 0.06)';
      ctx.fillRect(sx - 18, sy - 6 + ((i * 7) % 11), 36, 4);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(218, 252, 255, 0.32)' : 'rgba(255, 186, 232, 0.28)';
      ctx.fillRect(sx + ((i * 19) % 21) - 10, sy + ((i * 13) % 15) - 7, 1, 1);
    }
    ctx.restore();

    // 3. Crisp pixel-art twilight stars with twinkling 4-point pixel sparkle crosses
    for (const st of this.stars) {
      let diff = st.bearing - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.08) continue;
      const sx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      if (sx < -BUF_W * 0.65 || sx > BUF_W * 0.65) continue;
      const sy = Math.round(-Math.tan(st.elev) * FLIGHT.FOV);
      if (sy < -220 || sy > -14) continue;
      const twinkle = 0.42 + Math.sin(time * 2.1 + st.phase) * 0.46;
      ctx.globalAlpha = twinkle;
      ctx.fillStyle = st.pink ? '#ff9ee0' : '#ccfdff';
      ctx.fillRect(sx, sy, 1, 1);
      if (st.big && twinkle > 0.56) {
        ctx.fillRect(sx - 1, sy, 3, 1);
        ctx.fillRect(sx, sy - 1, 1, 3);
        ctx.globalAlpha = twinkle * 0.46;
        ctx.fillStyle = st.pink ? '#ff4eb8' : '#4cf2ff';
        ctx.fillRect(sx - 2, sy, 1, 1);
        ctx.fillRect(sx + 2, sy, 1, 1);
        ctx.fillRect(sx, sy - 2, 1, 1);
        ctx.fillRect(sx, sy + 2, 1, 1);
      }
    }
    ctx.globalAlpha = 1;

    // 4. Occasional streaking neon shooting stars arcing gracefully through the upper sky
    for (let m = 0; m < 2; m++) {
      const period = m === 0 ? 11.5 : 15.2;
      const local = (time + m * 6.3) % period;
      if (local > 1.15) continue;
      const prog = local / 1.15;
      const baseB = (m === 0 ? -0.45 : 1.45) + prog * 0.24;
      let diff = baseB - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.1) continue;
      const mx = Math.tan(diff) * FLIGHT.FOV;
      const my = -Math.tan((m === 0 ? 0.34 : 0.28) - prog * 0.11) * FLIGHT.FOV;
      const tailDx = -28;
      const tailDy = -13;
      const fade = Math.sin(prog * Math.PI);
      const col = m === 0 ? '92, 244, 255' : '255, 118, 208';
      const sg = ctx.createLinearGradient(mx, my, mx + tailDx, my + tailDy);
      sg.addColorStop(0.0, `rgba(255, 255, 255, ${(fade * 0.92).toFixed(3)})`);
      sg.addColorStop(0.28, `rgba(${col}, ${(fade * 0.72).toFixed(3)})`);
      sg.addColorStop(1.0, `rgba(${col}, 0)`);
      ctx.strokeStyle = sg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + tailDx, my + tailDy);
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 255, 255, ${(fade * 0.95).toFixed(3)})`;
      ctx.fillRect(Math.round(mx) - 1, Math.round(my) - 1, 2, 2);
    }

    // 5. Iconic retro sliced pixel-art sunset sun + diagonal crepuscular rays behind downtown skyline
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    if (Math.abs(sunDiff) < 1.24) {
      const sunX = Math.round(Math.tan(sunDiff) * FLIGHT.FOV);
      if (Math.abs(sunX) < BUF_W * 0.9) {
        const sunR = 54;
        const sunY = -14;

        // Delicate diagonal crepuscular light rays fanning upward from the horizon sun
        ctx.save();
        for (let r = 0; r < 5; r++) {
          const ang = -Math.PI * 0.88 + r * 0.36 + Math.sin(time * 0.25 + r) * 0.025;
          const spread = 0.085;
          const len = 210 + (r % 2) * 35;
          const rayGrad = ctx.createLinearGradient(
            sunX,
            sunY,
            sunX + Math.cos(ang) * len,
            sunY + Math.sin(ang) * len,
          );
          rayGrad.addColorStop(0.0, r % 2 === 0 ? 'rgba(255, 114, 206, 0.14)' : 'rgba(130, 242, 255, 0.08)');
          rayGrad.addColorStop(1.0, 'rgba(255, 78, 178, 0)');
          ctx.fillStyle = rayGrad;
          ctx.beginPath();
          ctx.moveTo(sunX, sunY);
          ctx.lineTo(sunX + Math.cos(ang - spread) * len, sunY + Math.sin(ang - spread) * len);
          ctx.lineTo(sunX + Math.cos(ang + spread) * len, sunY + Math.sin(ang + spread) * len);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();

        // Lush concentric glowing neon-pink & cyan-kissed sunset halo
        const haloOuter = ctx.createRadialGradient(sunX, sunY, sunR * 0.42, sunX, sunY, sunR * 3.8);
        haloOuter.addColorStop(0.0, 'rgba(255, 224, 244, 0.52)');
        haloOuter.addColorStop(0.24, 'rgba(255, 86, 188, 0.34)');
        haloOuter.addColorStop(0.52, 'rgba(218, 42, 168, 0.16)');
        haloOuter.addColorStop(0.78, 'rgba(72, 230, 255, 0.07)');
        haloOuter.addColorStop(1.0, 'rgba(72, 24, 138, 0)');
        ctx.fillStyle = haloOuter;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR * 3.8, 0, Math.PI * 2);
        ctx.fill();

        // Crisp retro sliced pixel-art sunset disc (bright pearl-pink crest -> hot neon pink -> vivid magenta-pink!)
        const sliceBands: Array<[number, number, string]> = [
          [0, 12, '#fff4fa'],
          [12, 24, '#ffc2ea'],
          [24, 38, '#ff82ce'],
          [38, 52, '#ff50b6'],
          [52, 68, '#f0269c'],
          [68, 108, '#c61888'],
        ];
        const cutRows = new Set<number>();
        for (const [cy, ch] of [[11, 1], [19, 2], [28, 2], [38, 3], [49, 4]] as Array<[number, number]>) {
          for (let k = 0; k < ch; k++) cutRows.add(sunY + cy + k);
        }
        for (let dy = -sunR; dy <= sunR; dy++) {
          const py = sunY + dy;
          if (py >= 0 || cutRows.has(py)) continue;
          const hw = Math.round(Math.sqrt(Math.max(0, sunR * sunR - dy * dy)));
          if (hw <= 0) continue;
          const bandY = dy + sunR;
          let col = '#ff6ea4';
          for (const [y0, y1, c] of sliceBands) {
            if (bandY >= y0 && bandY < y1) {
              col = c;
              break;
            }
          }
          ctx.fillStyle = col;
          ctx.fillRect(sunX - hw, py, hw * 2, 1);
        }
      }
    }

    // 6. Luminous pixel-art Crescent Moon over the opposite open eastern ocean sky!
    if (Math.abs(moonDiff) < 1.18) {
      const moonX = Math.round(Math.tan(moonDiff) * FLIGHT.FOV);
      const moonY = Math.round(-Math.tan(0.245) * FLIGHT.FOV);
      const moonR = 20;
      const mHalo = ctx.createRadialGradient(moonX, moonY, moonR * 0.4, moonX, moonY, moonR * 4.2);
      mHalo.addColorStop(0.0, 'rgba(220, 254, 255, 0.44)');
      mHalo.addColorStop(0.32, 'rgba(72, 240, 255, 0.22)');
      mHalo.addColorStop(0.68, 'rgba(32, 152, 224, 0.08)');
      mHalo.addColorStop(1.0, 'rgba(18, 42, 128, 0)');
      ctx.fillStyle = mHalo;
      ctx.beginPath();
      ctx.arc(moonX, moonY, moonR * 4.2, 0, Math.PI * 2);
      ctx.fill();

      // Pixel-crisp glowing crescent silhouette using merged horizontal span fills
      for (let dy = -moonR; dy <= moonR; dy++) {
        const hw = Math.round(Math.sqrt(Math.max(0, moonR * moonR - dy * dy)));
        const cxCut = -7;
        const cutR = moonR * 0.88;
        const cutSq = cutR * cutR - (dy + 2) * (dy + 2);
        const cutHw = cutSq > 0 ? Math.sqrt(cutSq) : -1;
        let runStart = -hw - 1;
        let runCol = '';
        const flush = (endX: number) => {
          if (runStart <= endX && runCol) {
            ctx.fillStyle = runCol;
            ctx.fillRect(moonX + runStart, moonY + dy, endX - runStart + 1, 1);
          }
          runStart = -hw - 1;
          runCol = '';
        };
        for (let dx = -hw; dx <= hw; dx++) {
          const inCut = cutHw >= 0 && dx > cxCut - cutHw && dx < cxCut + cutHw;
          if (inCut) {
            flush(dx - 1);
            continue;
          }
          const col = dx > 12 || dy > 12 ? '#eaffff' : cutHw >= 0 && dx < cxCut + cutHw + 2 ? '#6df6ff' : '#c2fcff';
          if (col !== runCol) {
            flush(dx - 1);
            runStart = dx;
            runCol = col;
          }
        }
        flush(hw);
      }
    }

    // 7. Two-depth rim-lit pixel-art cloudscape (pink-lit near sunset, cyan-lit over moonlit ocean!)
    for (const cl of this.clouds) {
      const bearing = cl.bearing + time * cl.speed;
      let diff = bearing - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.28) continue;
      const cx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      if (cx < -BUF_W * 0.88 || cx > BUF_W * 0.88) continue;
      const cy = Math.round(-Math.tan(cl.elev) * FLIGHT.FOV);
      if (cy < -195 || cy > -10) continue;

      const w = cl.width;
      const h = cl.height;
      const isCirrus = cl.elev > 0.22;

      // Dynamic sun-side (hot neon pink) vs moon-side (electric cyan) atmospheric rim lighting!
      let dSun = bearing - this.sunBearing;
      while (dSun > Math.PI) dSun -= Math.PI * 2;
      while (dSun < -Math.PI) dSun += Math.PI * 2;
      const coolBias = Math.max(0, Math.min(1, (Math.abs(dSun) - 1.05) / 1.45));

      const halo = ctx.createRadialGradient(cx, cy + h * 0.15, 2, cx, cy + h * 0.15, w * 0.56);
      if (coolBias > 0.45) {
        halo.addColorStop(0.0, `rgba(92, 240, 255, ${(isCirrus ? 0.12 : 0.19).toFixed(3)})`);
        halo.addColorStop(1.0, 'rgba(24, 92, 168, 0)');
      } else {
        halo.addColorStop(0.0, `rgba(255, 118, 204, ${(0.18 + cl.warmth * 0.14).toFixed(3)})`);
        halo.addColorStop(1.0, 'rgba(180, 50, 148, 0)');
      }
      ctx.save();
      ctx.translate(cx, cy + h * 0.15);
      ctx.scale(1, 0.34);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, w * 0.56, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (isCirrus) {
        // High wispy retro neon cirrus ribbons
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(96, 244, 255, 0.26)' : 'rgba(255, 116, 206, 0.28)';
        ctx.fillRect(Math.round(cx - w * 0.52), cy, Math.round(w * 1.04), 2);
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(218, 254, 255, 0.32)' : 'rgba(255, 214, 238, 0.34)';
        ctx.fillRect(Math.round(cx - w * 0.30), cy + 2, Math.round(w * 0.62), 1);
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(60, 198, 240, 0.16)' : 'rgba(220, 62, 178, 0.18)';
        ctx.fillRect(Math.round(cx - w * 0.42), cy - 2, Math.round(w * 0.72), 2);
        continue;
      }

      // Sculptural stepped horizon cloud deck with crisp backlit neon under-rim
      const bandH = Math.max(2, Math.round(h * 0.22));
      ctx.fillStyle = coolBias > 0.45 ? 'rgba(72, 236, 255, 0.28)' : 'rgba(255, 76, 178, 0.38)';
      ctx.fillRect(Math.round(cx - w * 0.60), cy + 1, Math.round(w * 1.20), bandH);
      ctx.fillStyle = coolBias > 0.45 ? 'rgba(196, 252, 255, 0.40)' : 'rgba(255, 206, 232, 0.48)';
      ctx.fillRect(Math.round(cx - w * 0.46), cy + bandH, Math.round(w * 0.92), 1);

      for (let p = 0; p < cl.puffs; p++) {
        const pt = p / Math.max(1, cl.puffs - 1);
        const px = Math.round(cx + (pt - 0.5) * w * 0.74);
        const py = Math.round(cy + Math.sin(pt * Math.PI * 1.7 + cl.seed) * h * 0.08 - 1);
        const rx = Math.round(w * (0.145 + Math.sin(pt * Math.PI) * 0.095));
        const ry = Math.max(2, Math.round(h * 0.20));
        // Deep indigo-violet core body
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(22, 18, 68, 0.74)' : 'rgba(46, 12, 86, 0.72)';
        ctx.fillRect(px - rx, py - ry + 1, rx * 2, ry);
        ctx.fillRect(px - Math.round(rx * 0.68), py - ry - 1, Math.round(rx * 1.36), 2);
        // Subtle sunlit/moonlit top edge glint & under-rim bounce light
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(148, 250, 255, 0.24)' : 'rgba(255, 166, 224, 0.26)';
        ctx.fillRect(px - Math.round(rx * 0.56), py - ry - 1, Math.round(rx * 1.12), 1);
        ctx.fillStyle = coolBias > 0.45 ? 'rgba(72, 238, 255, 0.22)' : 'rgba(255, 118, 206, 0.26)';
        ctx.fillRect(px - Math.round(rx * 0.64), py + 1, Math.round(rx * 1.28), 1);
      }
    }

    // 8. Graceful flock of distant soaring pixel seagulls with subtle neon rim glints
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i];
      const gb = g.bearing + Math.sin(time * g.speed + g.phase) * 0.18;
      let diff = gb - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.08) continue;
      const gx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      const gy = Math.round(-Math.tan(g.elev + Math.sin(time * 0.6 + g.phase) * 0.008) * FLIGHT.FOV);
      const flap = Math.round(Math.sin(time * 3.4 + g.phase) * 1.5);
      const s = g.span;
      ctx.fillStyle = 'rgba(22, 6, 42, 0.86)';
      ctx.fillRect(gx - s, gy - flap, Math.max(2, s - 1), 1);
      ctx.fillRect(gx - 1, gy, 3, 1);
      ctx.fillRect(gx + 2, gy - flap, Math.max(2, s - 1), 1);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 152, 218, 0.45)' : 'rgba(138, 248, 255, 0.42)';
      ctx.fillRect(gx - s, gy - flap - 1, 2, 1);
      ctx.fillRect(gx + s - 1, gy - flap - 1, 2, 1);
    }

    ctx.restore();
  }

  private renderSkylineAura(world: WorldMap, time: number): void {
    const p = this.project(world.spireBuilding.x, world.spireBuilding.y, 180);
    if (!p.ok || p.x < -300 || p.x > BUF_W + 300) return;
    const ctx = this.ctx;
    const pulse = 1 + Math.sin(time * 1.4) * 0.06;
    const r = Math.max(96, Math.min(270, p.scale * 2380 * pulse));

    ctx.save();
    // Primary hot-magenta city light dome rising behind downtown towers
    const aura = ctx.createRadialGradient(p.x, Math.min(this.horizonY + 6, p.y + 18), r * 0.06, p.x, this.horizonY, r);
    aura.addColorStop(0.0, 'rgba(255, 86, 188, 0.42)');
    aura.addColorStop(0.30, 'rgba(226, 48, 178, 0.24)');
    aura.addColorStop(0.60, 'rgba(72, 232, 255, 0.14)');
    aura.addColorStop(1.0, 'rgba(120, 22, 128, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(p.x, this.horizonY, r, 0, Math.PI * 2);
    ctx.fill();

    // Secondary electric-cyan rim glow offsetting the skyline core
    const cyanR = r * 0.68;
    const cAura = ctx.createRadialGradient(p.x + r * 0.24, this.horizonY - 8, 4, p.x + r * 0.24, this.horizonY, cyanR);
    cAura.addColorStop(0.0, 'rgba(84, 244, 255, 0.22)');
    cAura.addColorStop(1.0, 'rgba(84, 244, 255, 0)');
    ctx.fillStyle = cAura;
    ctx.beginPath();
    ctx.arc(p.x + r * 0.24, this.horizonY, cyanR, 0, Math.PI * 2);
    ctx.fill();

    // Iconic sweeping Miami nightlife searchlight beams rising gracefully behind the towers
    const beamBaseY = Math.min(this.horizonY + 4, p.y + 34);
    for (let i = 0; i < 4; i++) {
      const originX = p.x + (i - 1.5) * Math.min(54, r * 0.28);
      const sway = Math.sin(time * (0.42 + i * 0.11) + i * 1.9) * 0.48 + (i - 1.5) * 0.14;
      const len = Math.max(90, Math.min(210, r * 1.05));
      const tipX = originX + Math.sin(sway) * len;
      const tipY = beamBaseY - Math.cos(sway) * len;
      const beamCol = i % 2 === 0 ? '82, 244, 255' : '255, 92, 194';
      const bg = ctx.createLinearGradient(originX, beamBaseY, tipX, tipY);
      bg.addColorStop(0.0, `rgba(${beamCol}, 0.17)`);
      bg.addColorStop(0.55, `rgba(${beamCol}, 0.06)`);
      bg.addColorStop(1.0, `rgba(${beamCol}, 0)`);
      ctx.fillStyle = bg;
      const halfSpread = 16;
      ctx.beginPath();
      ctx.moveTo(originX - 2, beamBaseY);
      ctx.lineTo(tipX - halfSpread, tipY);
      ctx.lineTo(tipX + halfSpread, tipY);
      ctx.lineTo(originX + 2, beamBaseY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private renderHorizonAndSunGlint(heading: number, time: number, sxOff: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(BUF_W / 2 + sxOff, this.horizonY);
    ctx.rotate(-this.visualRoll);

    // Crisp blazing neon hot-pink horizon band kissing the deep indigo ocean
    const hGlow = ctx.createLinearGradient(0, -18, 0, 28);
    hGlow.addColorStop(0.0, 'rgba(255, 42, 152, 0)');
    hGlow.addColorStop(0.32, 'rgba(255, 46, 158, 0.56)');
    hGlow.addColorStop(0.46, 'rgba(255, 114, 206, 0.72)');
    hGlow.addColorStop(0.56, 'rgba(220, 24, 138, 0.44)');
    hGlow.addColorStop(1.0, 'rgba(72, 14, 108, 0)');
    ctx.fillStyle = hGlow;
    ctx.fillRect(-BUF_W, -18, BUF_W * 2, 46);

    // Atmospheric distant wooded hills & tree-line silhouettes along landward (west) bearings
    // smoothly tapering away to zero toward the open eastern ocean!
    const drawHorizonRidge = (amp: number, freq: number, phase: number, color: string, stepW: number, rimColor?: string) => {
      ctx.beginPath();
      ctx.moveTo(-BUF_W, 4);
      const pts: Array<[number, number]> = [];
      for (let sx = -BUF_W * 0.68; sx <= BUF_W * 0.68; sx += stepW) {
        const b = heading + Math.atan2(sx, FLIGHT.FOV);
        const landWeight = Math.max(0, -Math.sin(b));
        const taper = landWeight * landWeight;
        if (taper < 0.01) {
          ctx.lineTo(sx, 2);
          pts.push([sx, 2]);
          continue;
        }
        const wave =
          Math.sin(b * freq + phase) * 0.52 +
          Math.sin(b * (freq * 2.13) + phase * 1.7) * 0.30 +
          Math.sin(b * (freq * 4.7) + phase * 0.6) * 0.18;
        const h = Math.max(0, (wave * 0.5 + 0.55) * amp * taper);
        const ry = 2 - h;
        ctx.lineTo(sx, ry);
        pts.push([sx, ry]);
      }
      ctx.lineTo(BUF_W, 4);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (rimColor && pts.length > 1) {
        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
      }
    };
    drawHorizonRidge(24, 5.2, 0.7, 'rgba(38, 12, 62, 0.56)', 8, 'rgba(255, 96, 198, 0.22)');
    drawHorizonRidge(13, 9.5, 2.2, 'rgba(22, 8, 42, 0.74)', 6, 'rgba(84, 240, 255, 0.14)');

    // 1. Silky glowing hot-pink/rose sunset reflection river on western water
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    if (Math.abs(sunDiff) < 1.24) {
      const sunX = Math.round(Math.tan(sunDiff) * FLIGHT.FOV);
      if (Math.abs(sunX) < BUF_W * 0.88) {
        const reflGrad = ctx.createLinearGradient(0, 2, 0, 128);
        reflGrad.addColorStop(0.0, 'rgba(255, 224, 240, 0.42)');
        reflGrad.addColorStop(0.24, 'rgba(255, 86, 186, 0.28)');
        reflGrad.addColorStop(0.65, 'rgba(218, 28, 146, 0.16)');
        reflGrad.addColorStop(1.0, 'rgba(130, 32, 168, 0)');
        ctx.fillStyle = reflGrad;
        for (let dy = 3; dy <= 120; dy += 4) {
          const t = dy / 120;
          const hw = Math.round((92 * (1 - t * 0.56)) + Math.sin(time * 2.1 + dy * 0.38) * (10 - t * 5));
          const sway = Math.round(Math.sin(time * 1.45 + dy * 0.22) * 5);
          ctx.globalAlpha = Math.max(0.18, 1 - t * 0.72);
          ctx.fillRect(sunX + sway - hw, dy, hw * 2, 2);
        }
        ctx.globalAlpha = 1;
      }
    }

    // 2. Shimmering electric-cyan crescent moonpath on open eastern ocean water
    let moonDiff = this.moonBearing - heading;
    while (moonDiff > Math.PI) moonDiff -= Math.PI * 2;
    while (moonDiff < -Math.PI) moonDiff += Math.PI * 2;
    if (Math.abs(moonDiff) < 1.24) {
      const moonX = Math.round(Math.tan(moonDiff) * FLIGHT.FOV);
      if (Math.abs(moonX) < BUF_W * 0.88) {
        const moonRefl = ctx.createLinearGradient(0, 2, 0, 118);
        moonRefl.addColorStop(0.0, 'rgba(220, 254, 255, 0.34)');
        moonRefl.addColorStop(0.30, 'rgba(72, 240, 255, 0.20)');
        moonRefl.addColorStop(1.0, 'rgba(24, 108, 186, 0)');
        ctx.fillStyle = moonRefl;
        for (let dy = 4; dy <= 112; dy += 4) {
          const t = dy / 112;
          const hw = Math.round((56 * (1 - t * 0.52)) + Math.sin(time * 2.3 + dy * 0.42) * (7 - t * 3));
          const sway = Math.round(Math.cos(time * 1.2 + dy * 0.26) * 4);
          ctx.globalAlpha = Math.max(0.14, 1 - t * 0.76);
          ctx.fillRect(moonX + sway - hw, dy, hw * 2, 2);
        }
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
  }

  // Vertical shimmering reflection streaks strictly masked onto water beneath shoreline buildings
  private renderSkylineBayReflections(world: WorldMap, game: GameData): void {
    const ctx = this.ctx;
    const time = game.time;
    ctx.save();

    // Shoreline hotels & skyline towers reflecting vertically onto bay & ocean water
    for (let i = 0; i < world.buildings.length; i += 2) {
      const b = world.buildings[i];
      if (!b.isHotel && b.h < 130) continue;
      const toCamX = this.camX - b.x;
      const toCamY = this.camY - b.y;
      const dist = Math.hypot(toCamX, toCamY) || 1;
      if (dist > 9400) continue;
      const ndx = toCamX / dist;
      const ndy = toCamY / dist;
      const bx = b.x + ndx * (b.w * 0.56);
      const by = b.y + ndy * (b.d * 0.56);
      const base = this.project(bx, by, 1);
      if (!base.ok || base.x < -40 || base.x > BUF_W + 40 || base.y < this.horizonY + 2) continue;

      const reflH = Math.max(8, Math.min(54, Math.round(b.h * base.scale * 0.46)));
      const rw = Math.max(2, Math.min(12, Math.round(b.w * base.scale * 0.54)));
      const baseAlpha = Math.max(0.08, Math.min(0.26, (1 - base.d / 9600) * 0.3));
      const hash = (b.id * 31 + Math.round(b.x)) >>> 0;
      ctx.fillStyle = hash % 3 === 0 ? '#4ef4ff' : hash % 3 === 1 ? '#ff4eb8' : '#ffd2a8';

      for (let ry = 2; ry < reflH; ry += 3) {
        const step = ry * 28;
        if (!world.isWaterAt(bx + ndx * step, by + ndy * step)) continue;
        const ripple = Math.sin(time * 3.4 + b.id * 1.1 + ry * 0.45) * 1.6;
        const w = Math.max(1, rw - Math.floor(ry / 12));
        ctx.globalAlpha = baseAlpha * (1 - ry / (reflH + 10));
        ctx.fillRect(Math.round(base.x + ripple - w * 0.5), Math.round(base.y) + ry, w, 2);
      }
    }

    // Active & nearby floating rings over water cast shimmering cyan/pink vertical reflections!
    const curIdx = game.isFreeMode ? 9999 : game.currentRingIndex;
    for (let i = Math.max(0, curIdx); i < Math.min(game.rings.length, curIdx + 6); i++) {
      const ring = game.rings[i];
      if (ring.passed) continue;
      if (!world.isWaterAt(ring.x, ring.y)) continue;
      const dx = ring.x - this.camX;
      const dy = ring.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq > 8600 * 8600 || dx * this.fwdX + dy * this.fwdY < 80) continue;
      const surf = this.project(ring.x, ring.y, 1.5);
      if (!surf.ok || surf.x < -48 || surf.x > BUF_W + 48 || surf.y < this.horizonY + 2) continue;

      const reflH = Math.max(10, Math.min(44, Math.round(ring.radius * surf.scale * 0.95)));
      const baseW = Math.max(6, Math.min(34, Math.round(ring.radius * surf.scale * 1.15)));
      const distAlpha = Math.max(0.10, Math.min(0.32, (1 - surf.d / 8600) * 0.34));
      ctx.fillStyle = ring.kind === 'pink' ? '#ff52b8' : ring.kind === 'mixed' ? '#ff8fd3' : '#4ef4ff';
      for (let ry = 0; ry < reflH; ry += 3) {
        const ripple = Math.sin(time * 5.2 + ring.index * 1.7 + ry * 0.55) * (1.8 + ry * 0.08);
        const w = Math.max(2, Math.round(baseW * (1 - ry / (reflH + 8))));
        ctx.globalAlpha = distAlpha * (1 - ry / (reflH + 6));
        ctx.fillRect(Math.round(surf.x + ripple - w * 0.5), Math.round(surf.y) + ry, w, 2);
      }
    }

    ctx.restore();
  }

  private renderWaterSparkles(world: WorldMap, heading: number, time: number): void {
    const ctx = this.ctx;
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    const sunXScreen = Math.abs(sunDiff) < 1.3 ? BUF_W * 0.5 + Math.tan(sunDiff) * FLIGHT.FOV : -999;

    let moonDiff = this.moonBearing - heading;
    while (moonDiff > Math.PI) moonDiff -= Math.PI * 2;
    while (moonDiff < -Math.PI) moonDiff += Math.PI * 2;
    const moonXScreen = Math.abs(moonDiff) < 1.3 ? BUF_W * 0.5 + Math.tan(moonDiff) * FLIGHT.FOV : -999;

    ctx.save();
    for (let i = 0; i < 96; i++) {
      const s1 = Math.sin(i * 41.7 + 3.1) * 43758.5453;
      const fx = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 93.2 + 7.4) * 24634.6345;
      const fy = s2 - Math.floor(s2);
      const inOuterOcean = i < 68;
      const wx = inOuterOcean ? 10200 + fx * 5600 : 5800 + fx * 4300;
      const wy = 1200 + fy * 14000;
      const tx = (wx * WORLD_TO_TEX) | 0;
      const ty = (wy * WORLD_TO_TEX) | 0;
      if (tx < 0 || ty < 0 || tx >= TEX_SIZE || ty >= TEX_SIZE) continue;
      if (world.waterMask[ty * TEX_SIZE + tx] !== 1) continue;

      const phase = Math.sin(time * (1.8 + (i % 5) * 0.24) + i * 1.65);
      if (phase < 0.20) continue;
      const p = this.project(wx, wy, 1);
      if (!p.ok || p.y < this.horizonY + 4 || p.y > BUF_H - 18 || p.d > 9600) continue;

      const nearSun = sunXScreen > -200 ? Math.max(0, 1 - Math.abs(p.x - sunXScreen) / 220) : 0;
      const nearMoon = moonXScreen > -200 ? Math.max(0, 1 - Math.abs(p.x - moonXScreen) / 200) : 0;
      const distFade = Math.max(0.18, 1 - p.d / 9800);
      ctx.globalAlpha = (phase - 0.20) * (inOuterOcean ? 0.62 : 0.38) * distFade * (0.72 + Math.max(nearSun, nearMoon) * 0.60);
      ctx.fillStyle = nearSun > 0.42
        ? '#ffd6ef'
        : nearMoon > 0.42
        ? '#d8ffff'
        : inOuterOcean
        ? i % 3 === 0
          ? '#ff74cc'
          : i % 3 === 1
          ? '#ff4eb8'
          : '#6df6ff'
        : '#9ee8ff';

      // Sleek elongated horizontal shimmer ribbons instead of square confetti speckles
      const rw = Math.max(6, Math.min(30, Math.round(p.scale * (inOuterOcean ? 116 : 74))));
      ctx.fillRect(Math.round(p.x - rw * 0.5), Math.round(p.y), rw, 1);
    }
    ctx.restore();
  }

  private renderVignetteAndScanlines(): void {
    const ctx = this.ctx;
    ctx.save();
    const vg = ctx.createRadialGradient(BUF_W * 0.5, BUF_H * 0.44, BUF_W * 0.34, BUF_W * 0.5, BUF_H * 0.5, BUF_W * 0.72);
    vg.addColorStop(0.0, 'rgba(8, 2, 24, 0)');
    vg.addColorStop(0.76, 'rgba(10, 3, 28, 0.08)');
    vg.addColorStop(1.0, 'rgba(6, 2, 20, 0.28)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, BUF_W, BUF_H);

    // Whisper-light horizontal scanline sheen unifying the smooth 1980s pixel-art look
    ctx.fillStyle = 'rgba(8, 2, 22, 0.075)';
    for (let y = 1; y < BUF_H; y += 2) {
      ctx.fillRect(0, y, BUF_W, 1);
    }
    ctx.restore();
  }

  private toCam(wx: number, wy: number, wz: number): CamVec {
    const dx = wx - this.camX;
    const dy = wy - this.camY;
    return {
      side: dx * this.rightX + dy * this.rightY,
      fwd: dx * this.fwdX + dy * this.fwdY,
      dz: wz - this.camZ,
    };
  }

  private camToScreen(c: CamVec): { x: number; y: number; scale: number } {
    const scale = FLIGHT.FOV / c.fwd;
    const su = c.side * scale;
    const sv = -c.dz * scale;
    return {
      x: BUF_W * 0.5 + su * this.cosR - sv * this.sinR,
      y: this.horizonY + su * this.sinR + sv * this.cosR,
      scale,
    };
  }

  private project(wx: number, wy: number, wz: number): ProjectedPoint {
    const c = this.toCam(wx, wy, wz);
    if (c.fwd < FLIGHT.NEAR_CLIP) return { x: 0, y: 0, d: c.fwd, scale: 0, ok: false };
    const p = this.camToScreen(c);
    return { x: p.x, y: p.y, d: c.fwd, scale: p.scale, ok: true };
  }

  private drawClippedQuad(
    v0: CamVec,
    v1: CamVec,
    v2: CamVec,
    v3: CamVec,
    color: string | CanvasGradient,
    outline?: string,
    lineWidth = 1,
  ): void {
    const near = FLIGHT.NEAR_CLIP;
    const input = [v0, v1, v2, v3];
    const out: CamVec[] = [];
    for (let i = 0; i < 4; i++) {
      const curr = input[i];
      const next = input[(i + 1) & 3];
      const cIn = curr.fwd >= near;
      const nIn = next.fwd >= near;
      if (cIn && nIn) out.push(next);
      else if (cIn && !nIn) {
        const t = (near - curr.fwd) / (next.fwd - curr.fwd);
        out.push({ side: curr.side + (next.side - curr.side) * t, fwd: near, dz: curr.dz + (next.dz - curr.dz) * t });
      } else if (!cIn && nIn) {
        const t = (near - curr.fwd) / (next.fwd - curr.fwd);
        out.push({ side: curr.side + (next.side - curr.side) * t, fwd: near, dz: curr.dz + (next.dz - curr.dz) * t });
        out.push(next);
      }
    }
    if (out.length < 3) return;
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < out.length; i++) {
      const sp = this.camToScreen(out[i]);
      if (i === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    }
    ctx.closePath();
    ctx.fill();
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  private drawClippedLine(a: CamVec, b: CamVec, color: string, width = 1): void {
    const near = FLIGHT.NEAR_CLIP;
    const aIn = a.fwd >= near;
    const bIn = b.fwd >= near;
    if (!aIn && !bIn) return;
    let pA = a;
    let pB = b;
    if (!aIn) {
      const t = (near - a.fwd) / (b.fwd - a.fwd);
      pA = { side: a.side + (b.side - a.side) * t, fwd: near, dz: a.dz + (b.dz - a.dz) * t };
    } else if (!bIn) {
      const t = (near - a.fwd) / (b.fwd - a.fwd);
      pB = { side: a.side + (b.side - a.side) * t, fwd: near, dz: a.dz + (b.dz - a.dz) * t };
    }
    const sA = this.camToScreen(pA);
    const sB = this.camToScreen(pB);
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, width);
    ctx.beginPath();
    ctx.moveTo(sA.x, sA.y);
    ctx.lineTo(sB.x, sB.y);
    ctx.stroke();
  }

  private lerpVec(a: CamVec, b: CamVec, t: number): CamVec {
    return {
      side: a.side + (b.side - a.side) * t,
      fwd: a.fwd + (b.fwd - a.fwd) * t,
      dz: a.dz + (b.dz - a.dz) * t,
    };
  }

  private renderWorldObjects(world: WorldMap, game: GameData): void {
    const items: DrawItem[] = [];
    const maxDistSq = 13200 * 13200;

    for (const boat of game.boats) {
      const dx = boat.x - this.camX;
      const dy = boat.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < 6800 * 6800 && dx * this.fwdX + dy * this.fwdY > -240) {
        items.push({ distSq: dSq, draw: () => this.drawBoat(boat, game.time) });
      }
    }

    for (const car of game.cars) {
      const dx = car.x - this.camX;
      const dy = car.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < 4900 * 4900 && dx * this.fwdX + dy * this.fwdY > 24) {
        items.push({ distSq: dSq, draw: () => this.drawCarLight(car, dSq) });
      }
    }

    for (const br of world.bridges) {
      const segCount = 12;
      const segLen = (br.x2 - br.x1) / segCount;
      for (let i = 0; i < segCount; i++) {
        const sx1 = br.x1 + i * segLen;
        const sx2 = sx1 + segLen;
        const midX = (sx1 + sx2) * 0.5;
        const dx = midX - this.camX;
        const dy = br.y - this.camY;
        const dSq = dx * dx + dy * dy;
        if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -segLen) {
          items.push({ distSq: dSq + 3600, draw: () => this.drawBridgeSegment(br, sx1, sx2, Math.sqrt(dSq)) });
        }
      }
      const dxB = (br.x1 + br.x2) * 0.5 - this.camX;
      const dyB = br.y - this.camY;
      const bDistSq = dxB * dxB + dyB * dyB;
      if (bDistSq < maxDistSq) {
        items.push({ distSq: bDistSq + 1600, draw: () => this.drawBridgeCables(br, Math.sqrt(bDistSq)) });
      }
      for (const px of br.pylonXs) {
        const dx = px - this.camX;
        const dy = br.y - this.camY;
        const dSq = dx * dx + dy * dy;
        if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -360) {
          items.push({ distSq: dSq, draw: () => this.drawBridgePylon(br, px, game.time, Math.sqrt(dSq)) });
        }
      }
    }

    for (const p of world.palms) {
      const dx = p.x - this.camX;
      const dy = p.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < 4600 * 4600 && dx * this.fwdX + dy * this.fwdY > 24) {
        items.push({ distSq: dSq, draw: () => this.drawPalm(p, Math.sqrt(dSq)) });
      }
    }

    for (const b of world.buildings) {
      const dx = b.x - this.camX;
      const dy = b.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -b.w * 1.4) {
        items.push({ distSq: dSq, draw: () => this.drawBuilding(b, game.time, Math.sqrt(dSq)) });
      }
    }

    for (const lh of world.lighthouses) {
      const dx = lh.x - this.camX;
      const dy = lh.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -180) {
        items.push({ distSq: dSq, draw: () => this.drawLighthouse(lh, game.time, Math.sqrt(dSq)) });
      }
    }

    for (const cr of world.cranes) {
      const dx = cr.x - this.camX;
      const dy = cr.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -360) {
        items.push({ distSq: dSq, draw: () => this.drawCargoCrane(cr, game.time, Math.sqrt(dSq)) });
      }
    }

    {
      const atc = world.atcTower;
      const dx = atc.x - this.camX;
      const dy = atc.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < maxDistSq && dx * this.fwdX + dy * this.fwdY > -180) {
        items.push({ distSq: dSq, draw: () => this.drawAtcTower(atc, game.time, Math.sqrt(dSq)) });
      }
    }

    for (const lg of world.lifeguardTowers) {
      const dx = lg.x - this.camX;
      const dy = lg.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < 4200 * 4200 && dx * this.fwdX + dy * this.fwdY > 20) {
        items.push({ distSq: dSq, draw: () => this.drawLifeguardTower(lg, Math.sqrt(dSq)) });
      }
    }

    if (!game.isFreeMode) {
      for (const bl of game.balloons) {
        if (bl.collected || !bl.active) continue;
        const dx = bl.x - this.camX;
        const dy = bl.y - this.camY;
        const dSq = dx * dx + dy * dy;
        if (dSq < 6800 * 6800 && dx * this.fwdX + dy * this.fwdY > 24) {
          items.push({ distSq: dSq, draw: () => this.drawFlamingoBalloon(bl, game.time) });
        }
      }
    }

    if (!game.isFreeMode) {
      for (const ring of game.rings) {
        // Keep recently passed rings briefly for white-flare + expanding shockwave animation!
        if (ring.passed) {
          if (ring.passedAt !== undefined && game.time - ring.passedAt < 0.65) {
            const elapsed = game.time - ring.passedAt;
            const dSq = (ring.x - this.camX) ** 2 + (ring.y - this.camY) ** 2;
            items.push({ distSq: dSq - 1200, draw: () => this.drawRingPassBurst(ring, elapsed) });
          }
          continue;
        }
        const ahead = ring.index - game.currentRingIndex;
        if (ahead < 0) continue;
        const isActive = ahead === 0;
        if (game.mode !== 'TITLE' && ahead > 2 && !ring.isFinal) continue;
        if (game.mode === 'TITLE' && ahead > 4 && !ring.isFinal) continue;
        const dx = ring.x - this.camX;
        const dy = ring.y - this.camY;
        const dSq = dx * dx + dy * dy;
        const limit = ring.isFinal ? 13200 : 8800;
        if (dSq < limit * limit && dx * this.fwdX + dy * this.fwdY > 18) {
          items.push({ distSq: dSq - 900, draw: () => this.drawRing(ring, isActive, ahead, game.time) });
        }
      }
    }

    for (const pt of game.particles) {
      if (pt.screenSpace) continue;
      const dx = pt.x - this.camX;
      const dy = pt.y - this.camY;
      const dSq = dx * dx + dy * dy;
      if (dSq < 6400 * 6400 && dx * this.fwdX + dy * this.fwdY > 18) {
        items.push({ distSq: dSq, draw: () => this.drawParticle(pt) });
      }
    }

    items.sort((a, b) => b.distSq - a.distSq);
    for (let i = 0; i < items.length; i++) items[i].draw();

    // Subtle 5-dot pixel beacon chain leading straight from the current ring to the next ring
    if (!game.isFreeMode && (game.mode === 'PLAYING' || game.mode === 'TAKEOFF')) {
      const rA = game.rings[game.currentRingIndex];
      const rB = game.rings[game.currentRingIndex + 1];
      if (rA && rB && !rA.passed) {
        const ctx = this.ctx;
        ctx.save();
        for (let k = 1; k <= 5; k++) {
          const t = k / 6;
          const gp = this.project(
            rA.x + (rB.x - rA.x) * t,
            rA.y + (rB.y - rA.y) * t,
            rA.z + (rB.z - rA.z) * t,
          );
          if (!gp.ok || gp.x < -8 || gp.x > BUF_W + 8 || gp.y < -8 || gp.y > BUF_H + 8) continue;
          const pulse = Math.sin(game.time * 6 - k * 0.9) > 0;
          const sz = pulse ? 3 : 2;
          const half = Math.floor(sz * 0.5);
          ctx.globalAlpha = pulse ? 0.78 : 0.42;
          ctx.fillStyle = k % 2 === 0 ? '#9afcff' : '#ff72c9';
          ctx.fillRect(Math.round(gp.x) - half, Math.round(gp.y) - half, sz, sz);
        }
        ctx.restore();
      }
    }
  }

  private drawLighthouse(lh: Lighthouse, time: number, dist: number): void {
    const fog = dist > 3200 ? Math.min(0.68, ((dist - 3200) / 8600) * 0.72) : 0;
    const base = this.project(lh.x, lh.y, 0);
    const top = this.project(lh.x, lh.y, lh.h);
    if (!base.ok || !top.ok) return;

    const ctx = this.ctx;
    const rBot = Math.max(2.5, lh.r * base.scale * 1.15);
    const rTop = Math.max(1.6, lh.r * 0.56 * top.scale * 1.15);
    const stripes = 5;

    ctx.save();
    ctx.fillStyle = 'rgba(10, 4, 24, 0.55)';
    ctx.fillRect(Math.round(base.x - rBot * 1.4), Math.round(base.y - 1), Math.round(rBot * 2.8), 3);
    ctx.fillStyle = blendFog('#2d1658', fog);
    ctx.fillRect(Math.round(base.x - rBot * 1.25), Math.round(base.y - 2), Math.round(rBot * 2.5), 3);

    for (let i = 0; i < stripes; i++) {
      const t0 = i / stripes;
      const t1 = (i + 1) / stripes;
      const p0 = this.project(lh.x, lh.y, lh.h * t0);
      const p1 = this.project(lh.x, lh.y, lh.h * t1);
      if (!p0.ok || !p1.ok) continue;
      const w0 = rBot + (rTop - rBot) * t0;
      const w1 = rBot + (rTop - rBot) * t1;
      ctx.fillStyle = blendFog(i % 2 === 0 ? '#f6f2ff' : '#ff4fa6', fog);
      ctx.beginPath();
      ctx.moveTo(p0.x - w0, p0.y);
      ctx.lineTo(p0.x + w0, p0.y);
      ctx.lineTo(p1.x + w1, p1.y);
      ctx.lineTo(p1.x - w1, p1.y);
      ctx.closePath();
      ctx.fill();
    }

    const galW = Math.round(rTop * 1.5);
    ctx.fillStyle = blendFog('#6cf7ff', fog * 0.4);
    ctx.fillRect(Math.round(top.x - galW), Math.round(top.y - 2), galW * 2, 2);

    const lanH = Math.max(4, Math.round(rTop * 1.1));
    ctx.fillStyle = '#fff5cc';
    ctx.fillRect(Math.round(top.x - rTop * 0.72), Math.round(top.y - lanH - 2), Math.max(2, Math.round(rTop * 1.44)), lanH);

    ctx.fillStyle = blendFog('#ff4fb8', fog);
    ctx.beginPath();
    ctx.moveTo(top.x - rTop * 1.05, top.y - lanH - 2);
    ctx.lineTo(top.x, top.y - lanH - Math.max(5, rTop * 1.15));
    ctx.lineTo(top.x + rTop * 1.05, top.y - lanH - 2);
    ctx.closePath();
    ctx.fill();

    const beamAng = time * 0.85;
    const beamLen = 920;
    const endA = this.project(lh.x + Math.cos(beamAng) * beamLen, lh.y + Math.sin(beamAng) * beamLen, lh.h + 18);
    const endL = this.project(lh.x + Math.cos(beamAng - 0.14) * beamLen, lh.y + Math.sin(beamAng - 0.14) * beamLen, lh.h - 24);
    const endR = this.project(lh.x + Math.cos(beamAng + 0.14) * beamLen, lh.y + Math.sin(beamAng + 0.14) * beamLen, lh.h + 44);
    if (endA.ok && endL.ok && endR.ok) {
      const ly = top.y - lanH * 0.5;
      const bg = ctx.createLinearGradient(top.x, ly, endA.x, endA.y);
      bg.addColorStop(0.0, 'rgba(255, 240, 178, 0.52)');
      bg.addColorStop(0.45, 'rgba(255, 210, 152, 0.16)');
      bg.addColorStop(1.0, 'rgba(255, 190, 140, 0)');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(top.x, ly);
      ctx.lineTo(endL.x, endL.y);
      ctx.lineTo(endR.x, endR.y);
      ctx.closePath();
      ctx.fill();
    }

    const glowR = Math.max(7, rTop * 4);
    const gl = ctx.createRadialGradient(top.x, top.y - lanH * 0.5, 1, top.x, top.y - lanH * 0.5, glowR);
    gl.addColorStop(0.0, 'rgba(255, 250, 210, 0.85)');
    gl.addColorStop(1.0, 'rgba(255, 160, 100, 0)');
    ctx.fillStyle = gl;
    ctx.beginPath();
    ctx.arc(top.x, top.y - lanH * 0.5, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawCargoCrane(cr: CargoCrane, time: number, dist: number): void {
    const fog = dist > 3200 ? Math.min(0.68, ((dist - 3200) / 8600) * 0.72) : 0;
    const frameCol = blendFog(cr.color, fog * 0.65);
    const darkLeg = blendFog('#2d1852', fog);

    const legDX = 26;
    const legDY = 44;
    const bFL = this.toCam(cr.x + legDX, cr.y - legDY, 0);
    const bFR = this.toCam(cr.x + legDX, cr.y + legDY, 0);
    const bBL = this.toCam(cr.x - legDX, cr.y - legDY, 0);
    const bBR = this.toCam(cr.x - legDX, cr.y + legDY, 0);
    const tFL = this.toCam(cr.x + 12, cr.y - 26, cr.h);
    const tFR = this.toCam(cr.x + 12, cr.y + 26, cr.h);
    const tBL = this.toCam(cr.x - 16, cr.y - 26, cr.h);
    const tBR = this.toCam(cr.x - 16, cr.y + 26, cr.h);
    const boomZ = cr.h * 0.72;
    const boomBack = this.toCam(cr.x - cr.boomLen * 0.48, cr.y, boomZ);
    const boomTip = this.toCam(cr.x + cr.boomLen, cr.y, boomZ + 18);
    const boomBackTop = this.toCam(cr.x - cr.boomLen * 0.48, cr.y, boomZ + 16);
    const boomTipTop = this.toCam(cr.x + cr.boomLen, cr.y, boomZ + 32);
    const apex = this.toCam(cr.x, cr.y, cr.h + 44);
    const mFL = this.lerpVec(bFL, tFL, 0.45);
    const mFR = this.lerpVec(bFR, tFR, 0.45);
    const mBL = this.lerpVec(bBL, tBL, 0.45);
    const mBR = this.lerpVec(bBR, tBR, 0.45);

    this.drawClippedLine(bFL, tFL, darkLeg, 2.5);
    this.drawClippedLine(bFR, tFR, darkLeg, 2.5);
    this.drawClippedLine(bBL, tBL, frameCol, 1.8);
    this.drawClippedLine(bBR, tBR, frameCol, 1.8);
    this.drawClippedLine(mFL, tFR, 'rgba(130, 248, 255, 0.48)', 1);
    this.drawClippedLine(mFR, tFL, 'rgba(130, 248, 255, 0.48)', 1);
    this.drawClippedLine(mFL, mFR, frameCol, 1.2);
    this.drawClippedLine(mBL, mBR, frameCol, 1.2);
    this.drawClippedLine(tFL, tFR, frameCol, 1.8);
    this.drawClippedLine(tBL, tBR, frameCol, 1.8);
    this.drawClippedLine(boomBack, boomTip, frameCol, 2.2);
    this.drawClippedLine(boomBackTop, boomTipTop, frameCol, 1.2);
    this.drawClippedLine(apex, boomTipTop, '#a6fcff', 1);
    this.drawClippedLine(apex, boomBackTop, '#ff8fd3', 1);

    const sway = cr.boomLen * (0.48 + Math.sin(time * 0.4 + cr.y) * 0.16);
    const trolley = this.toCam(cr.x + sway, cr.y, boomZ + 10);
    const hook = this.toCam(cr.x + sway, cr.y, 72);
    this.drawClippedLine(trolley, hook, 'rgba(200, 250, 255, 0.8)', 1);
    if (hook.fwd >= FLIGHT.NEAR_CLIP) {
      const hs = this.camToScreen(hook);
      const cw = Math.max(4, Math.min(13, Math.round((FLIGHT.FOV / hook.fwd) * 34)));
      const ch = Math.max(3, Math.round(cw * 0.52));
      this.ctx.fillStyle = cr.color;
      this.ctx.fillRect(Math.round(hs.x - cw * 0.5), Math.round(hs.y), cw, ch);
      this.ctx.fillStyle = '#ffffff';
      this.ctx.fillRect(Math.round(hs.x - cw * 0.5), Math.round(hs.y), cw, 1);
    }

    if (apex.fwd >= FLIGHT.NEAR_CLIP && Math.sin(time * 4.2 + cr.y) > 0) {
      const sp = this.camToScreen(apex);
      this.ctx.fillStyle = '#ff8fd3';
      this.ctx.fillRect(Math.round(sp.x - 1), Math.round(sp.y - 1), 3, 3);
    }
  }

  private drawAtcTower(atc: AtcTower, time: number, dist: number): void {
    const fog = dist > 3200 ? Math.min(0.68, ((dist - 3200) / 8600) * 0.72) : 0;
    const base = this.project(atc.x, atc.y, 0);
    const neck = this.project(atc.x, atc.y, atc.h * 0.76);
    const cabBot = this.project(atc.x, atc.y, atc.h * 0.80);
    const cabTop = this.project(atc.x, atc.y, atc.h);
    if (!base.ok || !neck.ok || !cabBot.ok || !cabTop.ok) return;

    const ctx = this.ctx;
    ctx.save();
    const shaftW = Math.max(3, atc.cabR * 0.42 * base.scale * 1.15);
    const neckW = Math.max(2, atc.cabR * 0.56 * neck.scale * 1.15);
    const cabBotW = Math.max(4, atc.cabR * 0.88 * cabBot.scale * 1.15);
    const cabTopW = Math.max(5, atc.cabR * 1.24 * cabTop.scale * 1.15);

    ctx.fillStyle = blendFog('#382468', fog);
    ctx.beginPath();
    ctx.moveTo(base.x - shaftW, base.y);
    ctx.lineTo(base.x + shaftW, base.y);
    ctx.lineTo(neck.x + neckW, neck.y);
    ctx.lineTo(neck.x - neckW, neck.y);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = blendFog('#6cf7ff', fog * 0.35);
    ctx.beginPath();
    ctx.moveTo(cabBot.x - cabBotW, cabBot.y);
    ctx.lineTo(cabBot.x + cabBotW, cabBot.y);
    ctx.lineTo(cabTop.x + cabTopW, cabTop.y);
    ctx.lineTo(cabTop.x - cabTopW, cabTop.y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#e0ffff';
    ctx.lineWidth = 1;
    ctx.stroke();

    const capH = Math.max(3, Math.round(cabTopW * 0.25));
    ctx.fillStyle = blendFog('#231048', fog);
    ctx.fillRect(Math.round(cabTop.x - cabTopW * 1.06), Math.round(cabTop.y - capH), Math.round(cabTopW * 2.12), capH);
    const radarTip = this.project(atc.x, atc.y, atc.h + 44);
    if (radarTip.ok) {
      ctx.strokeStyle = '#ff6bc8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cabTop.x, cabTop.y - capH);
      ctx.lineTo(radarTip.x, radarTip.y);
      ctx.stroke();
      const dishSpan = Math.max(3, Math.abs(Math.cos(time * 2.2)) * cabTopW * 0.85);
      ctx.strokeStyle = '#b5fcff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(radarTip.x - dishSpan, radarTip.y);
      ctx.lineTo(radarTip.x + dishSpan, radarTip.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawLifeguardTower(lg: LifeguardTower, dist: number): void {
    const fog = dist > 2600 ? Math.min(0.62, ((dist - 2600) / 4200) * 0.65) : 0;
    const base = this.project(lg.x, lg.y, 0);
    const deck = this.project(lg.x, lg.y, lg.h * 0.45);
    const roof = this.project(lg.x, lg.y, lg.h);
    if (!base.ok || !deck.ok || !roof.ok) return;
    const ctx = this.ctx;
    const w = Math.max(4, Math.min(18, Math.round(deck.scale * 42)));
    const hutH = Math.max(3, Math.round(base.y - roof.y) * 0.55);
    const sx = Math.round(deck.x);
    const dy = Math.round(deck.y);

    // Shadow pad
    ctx.fillStyle = 'rgba(10, 4, 24, 0.42)';
    ctx.fillRect(Math.round(base.x - w * 0.7), Math.round(base.y - 1), Math.round(w * 1.4), 2);
    // Stilts
    ctx.strokeStyle = blendFog('#d8c8ff', fog);
    ctx.lineWidth = Math.max(1, w * 0.1);
    ctx.beginPath();
    ctx.moveTo(sx - w * 0.42, dy);
    ctx.lineTo(base.x - w * 0.55, base.y);
    ctx.moveTo(sx + w * 0.42, dy);
    ctx.lineTo(base.x + w * 0.55, base.y);
    ctx.stroke();
    // Deck + pastel hut body
    ctx.fillStyle = blendFog(lg.color, fog);
    ctx.fillRect(Math.round(sx - w * 0.5), Math.round(dy - hutH), w, hutH);
    // Dark window band
    ctx.fillStyle = blendFog('#1a0a38', fog);
    ctx.fillRect(Math.round(sx - w * 0.36), Math.round(dy - hutH * 0.72), Math.max(2, Math.round(w * 0.72)), Math.max(1, Math.round(hutH * 0.34)));
    // Neon handrail trim
    ctx.fillStyle = blendFog(lg.trim, fog * 0.4);
    ctx.fillRect(Math.round(sx - w * 0.62), dy - 1, Math.round(w * 1.24), 2);
    // Pitched roof
    ctx.fillStyle = blendFog(lg.roof, fog);
    ctx.beginPath();
    ctx.moveTo(sx - w * 0.68, dy - hutH + 1);
    ctx.lineTo(sx, Math.round(dy - hutH - Math.max(3, w * 0.38)));
    ctx.lineTo(sx + w * 0.68, dy - hutH + 1);
    ctx.closePath();
    ctx.fill();
  }

  // Coastal neon skyline architecture with 576+ deterministic position-hashed facade designs per type:
  // pastel art deco beach hotels & tall glass towers with stepped/ziggurat crowns, corner towers,
  // vertical neon fins, neon trim & rooftop signs, continuous lit window strips, balconies, lobby glow & rooftop pools!
  private drawBuilding(b: Building, _time: number, dist: number): void {
    const hw = b.w * 0.5;
    const hd = b.d * 0.5;
    const topZ = b.h;

    const b0 = this.toCam(b.x - hw, b.y - hd, 0);
    const b1 = this.toCam(b.x + hw, b.y - hd, 0);
    const b2 = this.toCam(b.x + hw, b.y + hd, 0);
    const b3 = this.toCam(b.x - hw, b.y + hd, 0);
    const t0 = this.toCam(b.x - hw, b.y - hd, topZ);
    const t1 = this.toCam(b.x + hw, b.y - hd, topZ);
    const t2 = this.toCam(b.x + hw, b.y + hd, topZ);
    const t3 = this.toCam(b.x - hw, b.y + hd, topZ);

    if (b0.fwd < 0 && b1.fwd < 0 && b2.fwd < 0 && b3.fwd < 0) return;

    // Deterministic position hash (never flickers, 1,152 unique architectural variations across types!)
    const posHash = Math.imul((Math.round(b.x) * 73856093) ^ (Math.round(b.y) * 19349663) ^ (b.id * 83492791), 2654435761) >>> 0;
    const palIdx = posHash % 6;
    const winPattern = (posHash >>> 4) % 4;
    const crownStyle = (posHash >>> 7) % 4;
    const finStyle = (posHash >>> 10) % 2;
    const trimIdx = (posHash >>> 12) % 3;

    // Distinct coastal pastel Art Deco palettes (hotels) & neon glass tower palettes (downtown)
    // Deeper shadowed faces sharpen sun-vs-shadow 3D separation and strengthen city scale.
    const hotelWalls: Array<[string, string, string]> = [
      ['#f29eb8', '#703472', '#3c144e'], // orchid pink
      ['#ffb296', '#763854', '#3d163c'], // coral cream
      ['#78d6cc', '#20586e', '#122a4d'], // mint teal
      ['#f5d292', '#744c4c', '#3b1c40'], // warm butter gold
      ['#c9a6f0', '#4f2d78', '#2a124e'], // pearl lavender
      ['#ffd2bc', '#744064', '#361644'], // seafoam peach
    ];
    const towerWalls: Array<[string, string, string]> = [
      ['#267c9e', '#0c2d52', '#071432'], // deep teal glass
      ['#7c2c8e', '#2a0e48', '#14062b'], // neon pink glass
      ['#98486c', '#361538', '#190829'], // coral sunset glass
      ['#6e6288', '#241e42', '#110c2b'], // cream-gold deco glass
      ['#4c369c', '#1a0f4a', '#0c062e'], // electric lavender glass
      ['#36688e', '#122647', '#09122e'], // champagne-cyan glass
    ];
    const trimPairs: Array<[string, string]> = [
      ['#42f4ff', '#ff4cb8'],
      ['#ff9c78', '#ffe28a'],
      ['#c49eff', '#4cf2ff'],
    ];

    const wallSet = b.isHotel ? hotelWalls[palIdx] : towerWalls[palIdx];
    const [trimPrimary, trimSecondary] = trimPairs[trimIdx];

    const fog = dist > 3800 ? Math.min(0.68, ((dist - 3800) / 10200) * 0.72) : 0;
    const wallLit = blendFog(wallSet[0], fog);
    const wallShade = blendFog(wallSet[1], fog);
    const baseDark = blendFog(wallSet[2], Math.min(0.75, fog * 0.92));
    const roofCol = blendFog(b.isHotel ? '#481c62' : '#140a34', fog * 0.85);
    const trimCol = blendFog(trimPrimary, fog * 0.35);
    const trimAlt = blendFog(trimSecondary, fog * 0.38);

    const winGold = blendFog('#ffe29c', fog * 0.36);
    const winCyan = blendFog('#7cf8ff', fog * 0.34);
    const winPink = blendFog('#ff8cd6', fog * 0.36);
    const winCoral = blendFog('#ffaa8e', fog * 0.38);
    const winWarm = blendFog('#fff0d2', fog * 0.34);
    const darkGlass = blendFog(b.isHotel ? '#2c124c' : '#0b0422', fog * 0.72);
    const winPalette = [winGold, winCyan, winPink, winCoral, winWarm];

    const makeFaceGrad = (bl: CamVec, br: CamVec, tr: CamVec, tl: CamVec, lit: boolean): string | CanvasGradient => {
      if (bl.fwd < FLIGHT.NEAR_CLIP || tl.fwd < FLIGHT.NEAR_CLIP || dist > 7800) {
        return lit ? wallLit : wallShade;
      }
      const bMid = this.camToScreen(this.lerpVec(bl, br, 0.5));
      const tMid = this.camToScreen(this.lerpVec(tl, tr, 0.5));
      if (Math.abs(tMid.y - bMid.y) < 8) return lit ? wallLit : wallShade;
      const g = this.ctx.createLinearGradient(tMid.x, tMid.y, bMid.x, bMid.y);
      if (b.isHotel) {
        g.addColorStop(0.0, lit ? blendFog(trimIdx === 1 ? '#ffc8a8' : '#ffaee0', fog * 0.45) : blendFog('#9c56a4', fog * 0.6));
        g.addColorStop(0.32, lit ? wallLit : wallShade);
        g.addColorStop(0.86, baseDark);
        g.addColorStop(1.0, '#1e0b38');
      } else {
        g.addColorStop(0.0, lit ? blendFog(trimPrimary, fog * 0.46) : blendFog(trimSecondary, fog * 0.64));
        g.addColorStop(0.18, lit ? wallLit : wallShade);
        g.addColorStop(0.82, baseDark);
        g.addColorStop(1.0, '#0a031e');
      }
      return g;
    };

    const faces: Array<{ bl: CamVec; br: CamVec; tr: CamVec; tl: CamVec; lit: boolean }> = [];
    if (this.camY < b.y - hd) faces.push({ bl: b0, br: b1, tr: t1, tl: t0, lit: false });
    if (this.camY > b.y + hd) faces.push({ bl: b3, br: b2, tr: t2, tl: t3, lit: true });
    if (this.camX < b.x - hw) faces.push({ bl: b0, br: b3, tr: t3, tl: t0, lit: true });
    if (this.camX > b.x + hw) faces.push({ bl: b1, br: b2, tr: t2, tl: t1, lit: false });

    for (const f of faces) {
      this.drawClippedQuad(f.bl, f.br, f.tr, f.tl, makeFaceGrad(f.bl, f.br, f.tr, f.tl, f.lit));

      // Street-level glowing lobby band & canopy marquee (gives realistic grounded glow!)
      if (dist < 4600) {
        this.drawClippedQuad(
          f.bl,
          f.br,
          this.lerpVec(f.br, f.tr, 0.11),
          this.lerpVec(f.bl, f.tl, 0.11),
          f.lit ? (b.isHotel ? 'rgba(255, 198, 152, 0.62)' : 'rgba(104, 240, 255, 0.42)') : 'rgba(12, 4, 28, 0.5)',
        );
        if (f.lit && dist < 3400) {
          this.drawClippedLine(
            this.lerpVec(f.bl, f.tl, 0.115),
            this.lerpVec(f.br, f.tr, 0.115),
            trimAlt,
            1.4,
          );
        }
      }

      // Continuous lit window strips & varied Deco window bays
      if (dist < 8400) {
        if (!b.isHotel && (winPattern === 0 || winPattern === 1 || b.kind === 'glass' || b.kind === 'spire')) {
          const rows = dist > 4200 ? Math.min(7, Math.max(4, Math.floor(b.rows * 0.45))) : Math.min(13, Math.max(6, b.rows));
          for (let r = 1; r < rows; r++) {
            const wave = Math.sin(r * 0.85 + posHash * 0.001 + (f.lit ? 0 : 1.3));
            const v0 = (r - 0.17) / rows;
            const v1 = (r + 0.17) / rows;
            const l0 = this.lerpVec(f.bl, f.tl, v0);
            const r0 = this.lerpVec(f.br, f.tr, v0);
            const l1 = this.lerpVec(f.bl, f.tl, v1);
            const r1 = this.lerpVec(f.br, f.tr, v1);
            if (winPattern === 0 ? wave > -0.22 : wave > 0.08) {
              const s0 = winPattern === 1 && wave < 0.48 ? 0.14 : 0.06;
              const s1 = winPattern === 1 && wave < 0.48 ? 0.86 : 0.94;
              const col = winPalette[(posHash + r + (f.lit ? 0 : 2)) % 5];
              this.drawClippedQuad(
                this.lerpVec(l0, r0, s0),
                this.lerpVec(l0, r0, s1),
                this.lerpVec(l1, r1, s1),
                this.lerpVec(l1, r1, s0),
                col,
              );
            } else if (dist < 3200) {
              this.drawClippedQuad(
                this.lerpVec(l0, r0, 0.06),
                this.lerpVec(l0, r0, 0.94),
                this.lerpVec(l1, r1, 0.94),
                this.lerpVec(l1, r1, 0.06),
                darkGlass,
              );
            }
          }
        } else {
          const rows = dist > 3800 ? Math.min(5, Math.max(3, Math.floor(b.rows * 0.5))) : Math.min(9, Math.max(4, b.rows));
          const cols = dist > 3800 ? 3 : winPattern === 2 ? 4 : Math.min(6, Math.max(3, b.cols));
          for (let r = 1; r < rows; r++) {
            const v0 = (r - 0.18) / rows;
            const v1 = (r + 0.18) / rows;
            const l0 = this.lerpVec(f.bl, f.tl, v0);
            const r0 = this.lerpVec(f.br, f.tr, v0);
            const l1 = this.lerpVec(f.bl, f.tl, v1);
            const r1 = this.lerpVec(f.br, f.tr, v1);
            for (let c = 0; c < cols; c++) {
              const u0 = 0.09 + (c / cols) * 0.82;
              const u1 = u0 + (0.82 / cols) * (winPattern === 2 ? 0.52 : 0.72);
              const hVal = Math.sin(posHash * 0.01 + r * 1.65 + c * 1.15);
              const col =
                hVal > 0.25 ? winGold : hVal < -0.5 ? winCyan : hVal > -0.05 ? winPink : hVal > -0.25 ? winCoral : darkGlass;
              this.drawClippedQuad(
                this.lerpVec(l0, r0, u0),
                this.lerpVec(l0, r0, u1),
                this.lerpVec(l1, r1, u1),
                this.lerpVec(l1, r1, u0),
                col,
              );
            }
            // Horizontal pastel hotel balcony ledges
            if (b.isHotel && dist < 3400 && (r % 2 === 0 || winPattern === 3)) {
              this.drawClippedLine(l0, r0, f.lit ? 'rgba(255, 224, 245, 0.42)' : 'rgba(130, 88, 168, 0.28)', 1.0);
            }
          }
        }
      }

      // Luminous vertical neon corner light edges, Art Deco fins & vertical blade signs
      if (dist < 6200) {
        this.drawClippedLine(f.bl, f.tl, f.lit ? trimCol : 'rgba(98,236,255,0.34)', f.lit ? 1.4 : 1.0);
        this.drawClippedLine(f.br, f.tr, f.lit ? trimAlt : 'rgba(150,70,170,0.34)', f.lit ? 1.2 : 0.9);
        this.drawClippedLine(f.tl, f.tr, f.lit ? trimCol : trimAlt, 1.3);

        if (b.isHotel && dist < 4400) {
          this.drawClippedLine(this.lerpVec(f.bl, f.tl, 0.92), this.lerpVec(f.br, f.tr, 0.92), trimCol, 1.5);
          this.drawClippedLine(this.lerpVec(f.bl, f.tl, 0.56), this.lerpVec(f.br, f.tr, 0.56), trimAlt, 1.0);

          // Vertical facade fins rising above roofline for crisp Art Deco silhouette
          const finUs = finStyle === 0 ? [0.5] : [0.22, 0.78];
          for (const fu of finUs) {
            const fb = this.lerpVec(f.bl, f.br, fu);
            const ft = this.lerpVec(f.tl, f.tr, fu);
            this.drawClippedLine(fb, this.lerpVec(fb, ft, 1.07), f.lit ? trimCol : trimAlt, finStyle === 0 ? 1.8 : 1.3);
          }

          // Glowing vertical neon hotel sign blade on alternating strip facades
          if (f.lit && (posHash & 1) === 0 && dist < 3600) {
            const sb = this.lerpVec(f.br, f.tr, 0.22);
            const st = this.lerpVec(f.br, f.tr, 0.80);
            this.drawClippedLine(sb, st, trimAlt, 3.0);
            this.drawClippedLine(sb, st, '#ffffff', 1.0);
          }
        } else if (!b.isHotel && finStyle === 1 && dist < 4200) {
          // Tall glass tower vertical neon accent spine
          const mb = this.lerpVec(f.bl, f.br, 0.5);
          const mt = this.lerpVec(f.tl, f.tr, 0.5);
          this.drawClippedLine(mb, mt, f.lit ? trimAlt : 'rgba(92,236,255,0.28)', 1.2);
        }
      }
    }

    // Rooftop deck, neon parapet trim, glowing pools, lower-roof palms & rooftop neon sign bars
    if (this.camZ > topZ) {
      this.drawClippedQuad(t0, t1, t2, t3, roofCol, trimCol, 1);
      if (dist < 5600) {
        const iw = hw * 0.82;
        const id = hd * 0.82;
        this.drawClippedQuad(
          this.toCam(b.x - iw, b.y - id, topZ + 0.5),
          this.toCam(b.x + iw, b.y - id, topZ + 0.5),
          this.toCam(b.x + iw, b.y + id, topZ + 0.5),
          this.toCam(b.x - iw, b.y + id, topZ + 0.5),
          blendFog(b.isHotel ? '#4e2472' : '#180c3a', fog * 0.8),
        );

        // Glowing cyan rooftop pool on lower beach hotels
        if (b.isHotel && b.w >= 64) {
          this.drawClippedQuad(
            this.toCam(b.x - hw * 0.44, b.y - hd * 0.30, topZ + 1),
            this.toCam(b.x + hw * 0.20, b.y - hd * 0.30, topZ + 1),
            this.toCam(b.x + hw * 0.20, b.y + hd * 0.24, topZ + 1),
            this.toCam(b.x - hw * 0.44, b.y + hd * 0.24, topZ + 1),
            blendFog('#2deaff', fog * 0.42),
            blendFog('#e6ffff', fog * 0.42),
            1,
          );
        } else if (!b.isHotel && !b.stepTier && dist < 4400) {
          // Mechanical penthouse with glowing neon parapet & rooftop HVAC/skylight accents
          const mw = hw * 0.38;
          const md = hd * 0.38;
          const mh = 12;
          const mb0 = this.toCam(b.x - mw, b.y - md, topZ);
          const mb1 = this.toCam(b.x + mw, b.y - md, topZ);
          const mb2 = this.toCam(b.x + mw, b.y + md, topZ);
          const mb3 = this.toCam(b.x - mw, b.y + md, topZ);
          const mt0 = this.toCam(b.x - mw, b.y - md, topZ + mh);
          const mt1 = this.toCam(b.x + mw, b.y - md, topZ + mh);
          const mt2 = this.toCam(b.x + mw, b.y + md, topZ + mh);
          const mt3 = this.toCam(b.x - mw, b.y + md, topZ + mh);
          if (this.camY > b.y + md) this.drawClippedQuad(mb3, mb2, mt2, mt3, wallLit);
          if (this.camX < b.x - mw) this.drawClippedQuad(mb0, mb3, mt3, mt0, wallShade);
          if (this.camZ > topZ + mh) {
            this.drawClippedQuad(mt0, mt1, mt2, mt3, roofCol, trimAlt, 0.9);
            // Glowing rooftop skylight strip
            this.drawClippedLine(
              this.lerpVec(mt0, mt3, 0.5),
              this.lerpVec(mt1, mt2, 0.5),
              trimCol,
              1.6,
            );
          }
          // Subtle blinking aviation beacon atop tall towers
          if (b.h >= 195 && Math.sin(_time * 3.1 + b.id * 1.7) > 0.35) {
            const bk = this.project(b.x, b.y, topZ + mh + 5);
            if (bk.ok && bk.scale > 0.02) {
              this.ctx.fillStyle = (b.id & 1) === 0 ? '#ff4fb8' : '#7cf7ff';
              this.ctx.fillRect(Math.round(bk.x - 1), Math.round(bk.y - 1), 2, 2);
            }
          }
        }
      }
    } else {
      this.drawClippedLine(t0, t1, trimCol, 1.3);
      this.drawClippedLine(t1, t2, trimAlt, 1.3);
      this.drawClippedLine(t2, t3, trimCol, 1.3);
      this.drawClippedLine(t3, t0, trimAlt, 1.3);
    }

    // Bold, unmistakable skyline landmark crowns (pure architectural silhouettes, zero names or labels)
    const isHeroSpire = b.kind === 'spire';
    const isSailTower = b.kind === 'glass' && b.h >= 330;
    const isTieredCrown = b.kind === 'stepped' && b.h >= 340;
    const isPortalTwin = b.kind === 'twin' && b.h >= 310;
    const isDiamondFin = b.kind === 'tower' && b.h >= 360;
    const isHaloCylinder = b.kind === 'tower' && b.h >= 300 && b.h < 360;
    const isLandmark = isHeroSpire || isSailTower || isTieredCrown || isPortalTwin || isDiamondFin || isHaloCylinder;

    if (isLandmark && dist < 13600) {
      if (isHeroSpire) {
        // Grand multi-tier stepped centerpiece tower glowing brightly across the entire bay
        const tiers: Array<[number, number, string]> = [
          [0.84, 38, '#4cf2ff'],
          [0.64, 36, '#ffffff'],
          [0.44, 34, '#ff4eb8'],
          [0.24, 28, '#78f9ff'],
        ];
        let zCur = topZ;
        for (const [ratio, th, col] of tiers) {
          const rw = hw * ratio;
          const rd = hd * ratio;
          const c = blendFog(col, fog * 0.22);
          const lb0 = this.toCam(b.x - rw, b.y - rd, zCur);
          const lb1 = this.toCam(b.x + rw, b.y - rd, zCur);
          const lb2 = this.toCam(b.x + rw, b.y + rd, zCur);
          const lb3 = this.toCam(b.x - rw, b.y + rd, zCur);
          const lt0 = this.toCam(b.x - rw, b.y - rd, zCur + th);
          const lt1 = this.toCam(b.x + rw, b.y - rd, zCur + th);
          const lt2 = this.toCam(b.x + rw, b.y + rd, zCur + th);
          const lt3 = this.toCam(b.x - rw, b.y + rd, zCur + th);
          if (this.camY < b.y - rd) this.drawClippedQuad(lb0, lb1, lt1, lt0, blendFog(col === '#ffffff' ? '#bceeff' : col, fog * 0.35));
          if (this.camY > b.y + rd) this.drawClippedQuad(lb3, lb2, lt2, lt3, blendFog(col === '#ffffff' ? '#e8ffff' : col, fog * 0.3));
          if (this.camX < b.x - rw) this.drawClippedQuad(lb0, lb3, lt3, lt0, blendFog(col === '#ffffff' ? '#e8ffff' : col, fog * 0.3));
          if (this.camX > b.x + rw) this.drawClippedQuad(lb1, lb2, lt2, lt1, blendFog(col === '#ffffff' ? '#bceeff' : col, fog * 0.35));
          this.drawClippedLine(lt0, lt1, '#ffffff', 2.0);
          this.drawClippedLine(lt1, lt2, c, 2.0);
          this.drawClippedLine(lt2, lt3, '#ffffff', 2.0);
          this.drawClippedLine(lt3, lt0, c, 2.0);
          if (this.camZ > zCur + th) this.drawClippedQuad(lt0, lt1, lt2, lt3, roofCol, c, 1.4);
          zCur += th;
        }
        // Full-height glowing corner light pillars ascending the shaft & soaring spire
        this.drawClippedLine(b0, t0, '#a8ffff', 2.6);
        this.drawClippedLine(b1, t1, '#ff72c9', 2.2);
        this.drawClippedLine(b2, t2, '#a8ffff', 2.6);
        this.drawClippedLine(b3, t3, '#ff72c9', 2.2);
        const sBase = this.toCam(b.x, b.y, zCur);
        const sTip = this.toCam(b.x, b.y, zCur + (b.spireHeight ?? 118));
        this.drawClippedLine(sBase, sTip, blendFog('#78f9ff', fog * 0.2), 3.6);
        this.drawClippedLine(sBase, sTip, '#ffffff', 1.4);
      } else if (isSailTower) {
        // Dramatic sweeping curved sail-blade skyscraper crown visible across the bay
        const lowZ = topZ + 18;
        const highZ = topZ + 102;
        const fL = this.toCam(b.x - hw * 0.96, b.y, topZ);
        const fR = this.toCam(b.x + hw * 0.96, b.y, topZ);
        const fTopL = this.toCam(b.x - hw * 0.96, b.y, highZ);
        const fMid = this.toCam(b.x, b.y + hd * 0.28, topZ + 76);
        const fTopR = this.toCam(b.x + hw * 0.96, b.y, lowZ);
        const sailCol = blendFog('#1e7ca8', fog * 0.55);
        const sailRim = blendFog('#b5fcff', fog * 0.22);
        this.drawClippedQuad(fL, fR, fTopR, fTopL, sailCol, sailRim, 1.8);
        this.drawClippedLine(fTopL, fMid, '#ffffff', 2.8);
        this.drawClippedLine(fMid, fTopR, sailRim, 2.4);
        // Gleaming full-height silver-cyan vertical ribs on the sail facade
        for (let fi = -2; fi <= 2; fi++) {
          const fu = 0.5 + fi * 0.16;
          const fb = this.lerpVec(fL, fR, fu);
          const ft = this.lerpVec(fTopL, fTopR, fu);
          this.drawClippedLine(fb, ft, blendFog('#9cfcff', fog * 0.35), 1.3);
        }
        this.drawClippedLine(b0, t0, sailRim, 1.8);
        this.drawClippedLine(b3, t3, sailRim, 1.8);
      } else if (isTieredCrown) {
        // Iconic 3-tier blazing illuminated stepped light-band crown (unmistakable night skyline hero!)
        const bands: Array<[number, number, string]> = [
          [0.92, 34, '#ff6ec7'],
          [0.72, 38, '#f5ffff'],
          [0.50, 36, '#4cf2ff'],
        ];
        let zCur = topZ;
        for (const [ratio, bh, glow] of bands) {
          const rw = hw * ratio;
          const rd = hd * ratio;
          const glowCol = blendFog(glow, fog * 0.22);
          const sb0 = this.toCam(b.x - rw, b.y - rd, zCur);
          const sb1 = this.toCam(b.x + rw, b.y - rd, zCur);
          const sb2 = this.toCam(b.x + rw, b.y + rd, zCur);
          const sb3 = this.toCam(b.x - rw, b.y + rd, zCur);
          const st0 = this.toCam(b.x - rw, b.y - rd, zCur + bh);
          const st1 = this.toCam(b.x + rw, b.y - rd, zCur + bh);
          const st2 = this.toCam(b.x + rw, b.y + rd, zCur + bh);
          const st3 = this.toCam(b.x - rw, b.y + rd, zCur + bh);
          if (this.camY < b.y - rd) this.drawClippedQuad(sb0, sb1, st1, st0, glowCol);
          if (this.camY > b.y + rd) this.drawClippedQuad(sb3, sb2, st2, st3, glowCol);
          if (this.camX < b.x - rw) this.drawClippedQuad(sb0, sb3, st3, st0, glowCol);
          if (this.camX > b.x + rw) this.drawClippedQuad(sb1, sb2, st2, st1, glowCol);
          this.drawClippedLine(st0, st1, '#ffffff', 1.8);
          this.drawClippedLine(st2, st3, '#ffffff', 1.8);
          if (this.camZ > zCur + bh) this.drawClippedQuad(st0, st1, st2, st3, roofCol, glowCol, 1.2);
          zCur += bh;
        }
        // Vertical glowing light strips tying the dark tower shaft into the luminous crown
        this.drawClippedLine(this.lerpVec(b0, b1, 0.5), this.lerpVec(t0, t1, 0.5), '#78f9ff', 1.8);
        this.drawClippedLine(this.lerpVec(b3, b2, 0.5), this.lerpVec(t3, t2, 0.5), '#ff86d2', 1.8);
      } else if (isPortalTwin) {
        // Soaring twin-shaft towers bridged at the summit by a glowing illuminated sky-portal arch
        const wingW = hw * 0.34;
        const wingH = 82;
        const pCol = blendFog('#2d1668', fog * 0.7);
        const neonC = blendFog('#4cf2ff', fog * 0.22);
        const neonP = blendFog('#ff4eb8', fog * 0.22);
        for (const side of [-1, 1]) {
          const wx0 = b.x + side * (hw * 0.62) - wingW * 0.5;
          const wx1 = b.x + side * (hw * 0.62) + wingW * 0.5;
          const wy0 = b.y - hd * 0.62;
          const wy1 = b.y + hd * 0.62;
          const wb0 = this.toCam(wx0, wy0, topZ);
          const wb1 = this.toCam(wx1, wy0, topZ);
          const wb2 = this.toCam(wx1, wy1, topZ);
          const wb3 = this.toCam(wx0, wy1, topZ);
          const wt0 = this.toCam(wx0, wy0, topZ + wingH);
          const wt1 = this.toCam(wx1, wy0, topZ + wingH);
          const wt2 = this.toCam(wx1, wy1, topZ + wingH);
          const wt3 = this.toCam(wx0, wy1, topZ + wingH);
          if (this.camY < wy0) this.drawClippedQuad(wb0, wb1, wt1, wt0, pCol, neonC, 1.3);
          if (this.camY > wy1) this.drawClippedQuad(wb3, wb2, wt2, wt3, pCol, neonP, 1.3);
          if (this.camX < wx0) this.drawClippedQuad(wb0, wb3, wt3, wt0, wallLit, neonC, 1.3);
          if (this.camX > wx1) this.drawClippedQuad(wb1, wb2, wt2, wt1, wallShade, neonP, 1.3);
        }
        // Bright glowing sky-bridge beam uniting both towering peaks
        const aL = this.toCam(b.x - hw * 0.72, b.y, topZ + wingH - 10);
        const aR = this.toCam(b.x + hw * 0.72, b.y, topZ + wingH - 10);
        this.drawClippedLine(aL, aR, neonC, 7.2);
        this.drawClippedLine(aL, aR, '#ffffff', 2.4);
      } else if (isDiamondFin) {
        // Towering asymmetrical diamond-prism wing crowning a deep-glass skyscraper
        const dBot = this.toCam(b.x, b.y, topZ);
        const dL = this.toCam(b.x - hw * 0.84, b.y, topZ + 38);
        const dR = this.toCam(b.x + hw * 0.84, b.y, topZ + 62);
        const dTop = this.toCam(b.x + hw * 0.14, b.y, topZ + 112);
        const dRim = blendFog('#78f9ff', fog * 0.22);
        this.drawClippedQuad(dBot, dR, dTop, dL, blendFog('#1c3278', fog * 0.55), dRim, 2.2);
        this.drawClippedLine(dL, dTop, '#ffffff', 2.4);
        this.drawClippedLine(dR, dTop, blendFog('#ff58bc', fog * 0.25), 2.2);
        if (b.hasSpire) {
          this.drawClippedLine(dTop, this.toCam(b.x + hw * 0.14, b.y, topZ + 165), '#ffffff', 2.2);
        }
      } else if (isHaloCylinder) {
        // Luminous stacked ring tower capped by a large floating neon halo crown
        const capH = 42;
        const cw = hw * 0.58;
        const cd = hd * 0.58;
        const cb0 = this.toCam(b.x - cw, b.y - cd, topZ);
        const cb1 = this.toCam(b.x + cw, b.y - cd, topZ);
        const cb2 = this.toCam(b.x + cw, b.y + cd, topZ);
        const cb3 = this.toCam(b.x - cw, b.y + cd, topZ);
        const ct0 = this.toCam(b.x - cw, b.y - cd, topZ + capH);
        const ct1 = this.toCam(b.x + cw, b.y - cd, topZ + capH);
        const ct2 = this.toCam(b.x + cw, b.y + cd, topZ + capH);
        const ct3 = this.toCam(b.x - cw, b.y + cd, topZ + capH);
        if (this.camY < b.y - cd) this.drawClippedQuad(cb0, cb1, ct1, ct0, wallShade);
        if (this.camY > b.y + cd) this.drawClippedQuad(cb3, cb2, ct2, ct3, wallLit);
        if (this.camX < b.x - cw) this.drawClippedQuad(cb0, cb3, ct3, ct0, wallLit);
        if (this.camX > b.x + cw) this.drawClippedQuad(cb1, cb2, ct2, ct1, wallShade);

        const haloZ = topZ + capH + 28;
        const hr = hw * 0.88;
        const hCol = blendFog('#ff58bc', fog * 0.22);
        const hPts: CamVec[] = [];
        for (let hi = 0; hi < 8; hi++) {
          const ang = (hi / 8) * Math.PI * 2;
          hPts.push(this.toCam(b.x + Math.cos(ang) * hr, b.y + Math.sin(ang) * hr * 0.92, haloZ));
        }
        for (let hi = 0; hi < 8; hi++) {
          this.drawClippedLine(hPts[hi], hPts[(hi + 1) % 8], hi % 2 === 0 ? hCol : '#a8ffff', 3.0);
          if (hi % 2 === 0) {
            this.drawClippedLine(this.toCam(b.x, b.y, topZ + capH - 6), hPts[hi], trimCol, 1.3);
          }
        }
      }
      return;
    }

    // Distinct silhouette crowns: stepped ziggurat setbacks, curved/chamfered caps, rooftop neon signs!
    const doSetback = b.stepTier || (crownStyle === 0 && b.h >= 120);
    if (doSetback && dist < 5600) {
      const shw = hw * (crownStyle === 1 ? 0.68 : 0.56);
      const shd = hd * (crownStyle === 1 ? 0.68 : 0.56);
      const sh = b.isHotel ? 16 : crownStyle === 0 ? 36 : 26;
      const sb0 = this.toCam(b.x - shw, b.y - shd, topZ);
      const sb1 = this.toCam(b.x + shw, b.y - shd, topZ);
      const sb2 = this.toCam(b.x + shw, b.y + shd, topZ);
      const sb3 = this.toCam(b.x - shw, b.y + shd, topZ);
      const st0 = this.toCam(b.x - shw, b.y - shd, topZ + sh);
      const st1 = this.toCam(b.x + shw, b.y - shd, topZ + sh);
      const st2 = this.toCam(b.x + shw, b.y + shd, topZ + sh);
      const st3 = this.toCam(b.x - shw, b.y + shd, topZ + sh);
      if (this.camY < b.y - shd) this.drawClippedQuad(sb0, sb1, st1, st0, makeFaceGrad(sb0, sb1, st1, st0, false));
      if (this.camY > b.y + shd) this.drawClippedQuad(sb3, sb2, st2, st3, makeFaceGrad(sb3, sb2, st2, st3, true));
      if (this.camX < b.x - shw) this.drawClippedQuad(sb0, sb3, st3, st0, makeFaceGrad(sb0, sb3, st3, st0, true));
      if (this.camX > b.x + shw) this.drawClippedQuad(sb1, sb2, st2, st1, makeFaceGrad(sb1, sb2, st2, st1, false));
      if (this.camZ > topZ + sh) this.drawClippedQuad(st0, st1, st2, st3, roofCol, trimAlt, 1);
      else {
        this.drawClippedLine(st0, st1, trimCol, 1.3);
        this.drawClippedLine(st2, st3, trimAlt, 1.3);
      }
      // Second sleek ziggurat tier or neon sign bar atop taller crowns
      if ((crownStyle === 0 || b.kind === 'twin') && dist < 4400) {
        const cL = this.toCam(b.x - shw * 0.72, b.y, topZ + sh + (b.isHotel ? 12 : 22));
        const cR = this.toCam(b.x + shw * 0.72, b.y, topZ + sh + (b.isHotel ? 12 : 22));
        const bL = this.toCam(b.x - shw * 0.72, b.y, topZ + sh);
        const bR = this.toCam(b.x + shw * 0.72, b.y, topZ + sh);
        this.drawClippedLine(bL, cL, trimCol, 1.6);
        this.drawClippedLine(bR, cR, trimAlt, 1.6);
        this.drawClippedLine(cL, cR, winCyan, 2.2);
      }
    } else if (crownStyle === 2 && dist < 4400) {
      // Horizontal rooftop neon sign rail crowning beach hotels & mid-rises
      const sL = this.toCam(b.x - hw * 0.56, b.y, topZ + 11);
      const sR = this.toCam(b.x + hw * 0.56, b.y, topZ + 11);
      const sBL = this.toCam(b.x - hw * 0.56, b.y, topZ);
      const sBR = this.toCam(b.x + hw * 0.56, b.y, topZ);
      this.drawClippedLine(sBL, sL, trimCol, 1.2);
      this.drawClippedLine(sBR, sR, trimCol, 1.2);
      this.drawClippedLine(sL, sR, trimAlt, 2.6);
      this.drawClippedLine(sL, sR, '#ffffff', 0.9);
    }

    // Rooftop mechanical clutter (HVAC units, elevator penthouse, dish) when viewed from above at close/mid range
    if (dist < 4800 && this.camZ > topZ - 12 && !isLandmark && b.w >= 68 && b.d >= 68) {
      const ch = ((b.id * 73 + Math.round(b.x) * 19 + Math.round(b.y) * 37) >>> 0);
      const ux = b.x + (((ch & 7) - 3.5) / 8) * hw;
      const uy = b.y + ((((ch >> 3) & 7) - 3.5) / 8) * hd;
      const uw = Math.min(20, hw * 0.28);
      const ud = Math.min(18, hd * 0.28);
      const uz = topZ + 11;
      const uCol = blendFog('#322658', fog * 0.5);
      const uTop = blendFog('#514084', fog * 0.45);
      const uRim = blendFog((ch & 1) === 0 ? '#78f9ff' : '#ff6ec8', fog * 0.3);
      const ut0 = this.toCam(ux - uw, uy - ud, uz);
      const ut1 = this.toCam(ux + uw, uy - ud, uz);
      const ut2 = this.toCam(ux + uw, uy + ud, uz);
      const ut3 = this.toCam(ux - uw, uy + ud, uz);
      this.drawClippedQuad(ut0, ut1, ut2, ut3, uTop, uCol, 0.9);
      if ((ch & 3) === 0) {
        // Tiny satellite dish mast or rooftop AC rail glow
        const dBase = this.toCam(ux + uw * 0.4, uy - ud * 0.4, uz);
        const dTip = this.toCam(ux + uw * 0.4, uy - ud * 0.4, uz + 14);
        this.drawClippedLine(dBase, dTip, uRim, 1.3);
      }
      if (b.isHotel && (ch & 2) === 0) {
        // Rooftop lounge skylight strip on pastel beach hotels
        const sl0 = this.toCam(b.x - hw * 0.34, b.y - hd * 0.24, topZ + 1.5);
        const sl1 = this.toCam(b.x + hw * 0.34, b.y - hd * 0.24, topZ + 1.5);
        const sl2 = this.toCam(b.x + hw * 0.34, b.y + hd * 0.24, topZ + 1.5);
        const sl3 = this.toCam(b.x - hw * 0.34, b.y + hd * 0.24, topZ + 1.5);
        this.drawClippedQuad(sl0, sl1, sl2, sl3, blendFog('#2ad8f5', fog * 0.4), '#e8ffff', 0.8);
      }
    }

    // Clean structural spire mast only (zero scattered blinking roof beacons!)
    if (b.hasSpire) {
      const spBaseZ = topZ + (doSetback ? (b.isHotel ? 16 : crownStyle === 0 ? 36 : 26) : 0);
      const spH = b.spireHeight ?? 42;
      const base = this.toCam(b.x, b.y, spBaseZ);
      const tip = this.toCam(b.x, b.y, spBaseZ + spH);
      this.drawClippedLine(base, tip, trimCol, 1.2);
    }
  }

  // Detailed coastal cable-stayed causeway deck: box girders, vertical fascia ribs, twin piers,
  // approach abutments, 4-lane markings, jersey barriers with neon rails & cobrahead streetlamps.
  private drawBridgeSegment(br: Bridge, x1: number, x2: number, dist: number): void {
    const hw = br.width * 0.5;
    const z = br.deckHeight;
    const isWestEnd = Math.abs(x1 - br.x1) < 2;
    const isEastEnd = Math.abs(x2 - br.x2) < 2;
    const z1 = isWestEnd ? Math.max(4, z - 16) : z;
    const z2 = isEastEnd ? Math.max(4, z - 16) : z;
    const fog = dist > 3800 ? Math.min(0.62, ((dist - 3800) / 10200) * 0.68) : 0;
    const deckCol = blendFog('#1c143c', fog);
    const shoulderCol = blendFog('#2d2158', fog);
    const girderCol = blendFog('#311d60', fog);
    const girderShade = blendFog('#190d36', fog);
    const trimCol = blendFog(br.trimColor, fog * 0.38);
    const altCol = blendFog(br.id === 1 ? '#5cf5ff' : '#ff52b8', fog * 0.42);
    const pierCol = blendFog('#382166', fog);
    const pierLit = blendFog('#6443a0', fog);

    const p1 = this.toCam(x1, br.y - hw, z1);
    const p2 = this.toCam(x2, br.y - hw, z2);
    const p3 = this.toCam(x2, br.y + hw, z2);
    const p4 = this.toCam(x1, br.y + hw, z1);
    const g1 = this.toCam(x1, br.y - hw, Math.max(0, z1 - 13));
    const g2 = this.toCam(x2, br.y - hw, Math.max(0, z2 - 13));
    const g3 = this.toCam(x2, br.y + hw, Math.max(0, z2 - 13));
    const g4 = this.toCam(x1, br.y + hw, Math.max(0, z1 - 13));

    // Concrete support piers with cross-cap beam & crisp water-line foam collar
    if (!isWestEnd) {
      const pierX = x1;
      const pTopL = this.toCam(pierX, br.y - hw * 0.86, z1 - 10);
      const pBotL = this.toCam(pierX, br.y - hw * 0.86, 0);
      const pTopR = this.toCam(pierX, br.y + hw * 0.86, z1 - 10);
      const pBotR = this.toCam(pierX, br.y + hw * 0.86, 0);
      this.drawClippedLine(pBotL, pTopL, pierCol, 4.4);
      this.drawClippedLine(pBotL, pTopL, pierLit, 1.6);
      this.drawClippedLine(pBotR, pTopR, pierCol, 4.4);
      this.drawClippedLine(pBotR, pTopR, pierLit, 1.6);
      this.drawClippedLine(pTopL, pTopR, girderCol, 3.2);
      if (dist < 5600) {
        for (const side of [-1, 1]) {
          const py = br.y + side * hw;
          this.drawClippedQuad(
            this.toCam(pierX - 20, py - 11, 1),
            this.toCam(pierX + 20, py - 11, 1),
            this.toCam(pierX + 20, py + 11, 1),
            this.toCam(pierX - 20, py + 11, 1),
            'rgba(130, 248, 255, 0.24)',
          );
          this.drawClippedQuad(
            this.toCam(pierX - 11, py - 6, 1.2),
            this.toCam(pierX + 11, py - 6, 1.2),
            this.toCam(pierX + 11, py + 6, 1.2),
            this.toCam(pierX - 11, py + 6, 1.2),
            'rgba(220, 254, 255, 0.34)',
          );
        }
      }
    }

    // Steel box-girder fascia sides with structural vertical stiffener ribs
    if (this.camY < br.y - hw) {
      this.drawClippedQuad(g1, g2, p2, p1, girderShade);
      this.drawClippedLine(g1, g2, trimCol, 1.3);
      if (dist < 4200) {
        for (const t of [0.25, 0.5, 0.75]) {
          this.drawClippedLine(this.lerpVec(g1, g2, t), this.lerpVec(p1, p2, t), pierLit, 1.0);
        }
      }
    }
    if (this.camY > br.y + hw) {
      this.drawClippedQuad(g4, g3, p3, p4, girderCol);
      this.drawClippedLine(g4, g3, trimCol, 1.3);
      if (dist < 4200) {
        for (const t of [0.25, 0.5, 0.75]) {
          this.drawClippedLine(this.lerpVec(g4, g3, t), this.lerpVec(p4, p3, t), pierLit, 1.0);
        }
      }
    }

    // Asphalt deck + raised concrete curb shoulders + expansion joint seam
    this.drawClippedQuad(p1, p2, p3, p4, deckCol);
    this.drawClippedQuad(
      this.toCam(x1, br.y - hw, z1 + 0.5),
      this.toCam(x2, br.y - hw, z2 + 0.5),
      this.toCam(x2, br.y - hw + 18, z2 + 0.5),
      this.toCam(x1, br.y - hw + 18, z1 + 0.5),
      shoulderCol,
    );
    this.drawClippedQuad(
      this.toCam(x1, br.y + hw - 18, z1 + 0.5),
      this.toCam(x2, br.y + hw - 18, z2 + 0.5),
      this.toCam(x2, br.y + hw, z2 + 0.5),
      this.toCam(x1, br.y + hw, z1 + 0.5),
      shoulderCol,
    );
    if (dist < 4600) {
      this.drawClippedLine(p1, p4, 'rgba(130, 140, 198, 0.28)', 0.9);
    }

    // 4-lane deck striping: dashed lane dividers on both sides + solid jersey median barrier
    const m1 = this.toCam(x1, br.y, z1 + 1.4);
    const m2 = this.toCam(x2, br.y, z2 + 1.4);
    this.drawClippedLine(m1, m2, shoulderCol, 2.6);
    this.drawClippedLine(m1, m2, altCol, 1.1);
    if (dist < 5000) {
      const laneOff = hw * 0.46;
      const laneCol = blendFog('rgba(224, 248, 255, 0.58)', fog);
      for (const side of [-1, 1]) {
        const ly = br.y + side * laneOff;
        for (const [ta, tb] of [[0.10, 0.36], [0.58, 0.84]]) {
          const lxA = x1 + (x2 - x1) * ta;
          const lxB = x1 + (x2 - x1) * tb;
          const lzA = z1 + (z2 - z1) * ta + 0.8;
          const lzB = z1 + (z2 - z1) * tb + 0.8;
          this.drawClippedLine(this.toCam(lxA, ly, lzA), this.toCam(lxB, ly, lzB), laneCol, 1.0);
        }
      }
    }

    // Crisp glowing outer parapet barriers + subtle wet-asphalt light pools under lamps
    this.drawClippedLine(p1, p2, trimCol, 2.0);
    this.drawClippedLine(p4, p3, trimCol, 2.0);
    if (dist < 6400) {
      const lx = (x1 + x2) * 0.5;
      const lz = (z1 + z2) * 0.5;
      for (const side of [-1, 1]) {
        const ly = br.y + side * (hw - 4);
        const lArmY = br.y + side * (hw - 22);
        const lBase = this.toCam(lx, ly, lz);
        const lTop = this.toCam(lx, ly, lz + 19);
        const lArm = this.toCam(lx, lArmY, lz + 19);
        this.drawClippedLine(lBase, lTop, girderCol, 1.3);
        this.drawClippedLine(lTop, lArm, pierLit, 1.0);
        const lampHead = this.project(lx, lArmY, lz + 19);
        if (lampHead.ok && lampHead.scale > 0.03) {
          this.ctx.fillStyle = side < 0 ? 'rgba(130, 248, 255, 0.32)' : 'rgba(255, 130, 212, 0.32)';
          this.ctx.fillRect(Math.round(lampHead.x - 2), Math.round(lampHead.y - 2), 4, 4);
          this.ctx.fillStyle = side < 0 ? '#d8ffff' : '#ffe2f5';
          this.ctx.fillRect(Math.round(lampHead.x - 1), Math.round(lampHead.y - 1), 2, 2);
        }
        // Soft neon lamp reflection on bridge deck asphalt
        if (dist < 3800) {
          this.drawClippedQuad(
            this.toCam(lx - 26, br.y + side * (hw * 0.32), lz + 0.6),
            this.toCam(lx + 26, br.y + side * (hw * 0.32), lz + 0.6),
            this.toCam(lx + 26, br.y + side * (hw - 12), lz + 0.6),
            this.toCam(lx - 26, br.y + side * (hw - 12), lz + 0.6),
            side < 0 ? 'rgba(82, 244, 255, 0.09)' : 'rgba(255, 96, 194, 0.09)',
          );
        }
      }
    }
  }

  // Dramatic suspension catenary + crisp diagonal fan cable-stays radiating from both pylons
  private drawBridgeCables(br: Bridge, dist: number): void {
    const hw = br.width * 0.46;
    const pLeft = br.pylonXs[0];
    const pRight = br.pylonXs[1];
    const span = pRight - pLeft;
    const fog = dist > 3800 ? Math.min(0.6, ((dist - 3800) / 10200) * 0.65) : 0;
    const mainCol = blendFog(br.trimColor, fog * 0.42);
    const coreCol = blendFog('#e8fbff', fog * 0.55);
    const stayCol = br.id === 1 ? 'rgba(255, 130, 212, 0.54)' : 'rgba(130, 248, 255, 0.54)';
    const suspCol = br.id === 1 ? 'rgba(255, 130, 212, 0.36)' : 'rgba(130, 248, 255, 0.36)';
    const topZ = br.pylonHeight - 10;
    const lowZ = br.deckHeight + 18;

    const steps = 12;
    for (const sideSign of [-1, 1]) {
      const yPos = br.y + sideSign * hw;
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        const x0 = pLeft + span * t0;
        const x1 = pLeft + span * t1;
        const z0 = lowZ + (topZ - lowZ) * Math.pow(t0 * 2 - 1, 2);
        const z1 = lowZ + (topZ - lowZ) * Math.pow(t1 * 2 - 1, 2);
        const a = this.toCam(x0, yPos, z0);
        const b = this.toCam(x1, yPos, z1);
        this.drawClippedLine(a, b, mainCol, 2.2);
        this.drawClippedLine(a, b, coreCol, 0.85);
        if (i > 0) {
          this.drawClippedLine(a, this.toCam(x0, yPos, br.deckHeight), suspCol, 0.95);
        }
      }
      // Diagonal fan cable-stays radiating from each pylon top to main & outer approach decks
      for (let k = 1; k <= 4; k++) {
        const reach = k * 95;
        this.drawClippedLine(this.toCam(pLeft, yPos, topZ - k * 6), this.toCam(pLeft + reach, yPos, br.deckHeight), stayCol, 1.05);
        this.drawClippedLine(this.toCam(pLeft, yPos, topZ - k * 6), this.toCam(pLeft - reach, yPos, br.deckHeight), stayCol, 1.05);
        this.drawClippedLine(this.toCam(pRight, yPos, topZ - k * 6), this.toCam(pRight - reach, yPos, br.deckHeight), stayCol, 1.05);
        this.drawClippedLine(this.toCam(pRight, yPos, topZ - k * 6), this.toCam(pRight + reach, yPos, br.deckHeight), stayCol, 1.05);
      }
      // Back-span anchor cables down to bridge abutments
      this.drawClippedLine(this.toCam(pLeft, yPos, topZ), this.toCam(br.x1 + 56, yPos, br.deckHeight - 10), mainCol, 1.6);
      this.drawClippedLine(this.toCam(pRight, yPos, topZ), this.toCam(br.x2 - 56, yPos, br.deckHeight - 10), mainCol, 1.6);
    }
  }

  // Sculpted 3D twin-column H-frame suspension tower with shaded legs, plinths, cross-beams, neon ribs & X-bracing
  private drawBridgePylon(br: Bridge, px: number, time: number, dist: number): void {
    const hw = br.width * 0.50 + 6;
    const pW = 14;
    const fog = dist > 3800 ? Math.min(0.6, ((dist - 3800) / 10200) * 0.65) : 0;
    const faceLit = blendFog('#6442a8', fog);
    const faceShade = blendFog('#321a62', fog);
    const trimCol = blendFog(br.trimColor, fog * 0.35);
    const crownGlow = blendFog(br.id === 1 ? '#ffa6dc' : '#b5fcff', fog * 0.38);

    const plinthW = 24;
    for (const side of [-1, 1]) {
      const cy = br.y + side * hw;
      this.drawClippedQuad(
        this.toCam(px - plinthW, cy - 18, 1),
        this.toCam(px + plinthW, cy - 18, 1),
        this.toCam(px + plinthW, cy + 18, 1),
        this.toCam(px - plinthW, cy + 18, 1),
        'rgba(130, 246, 255, 0.28)',
      );
      const by0 = cy - 11;
      const by1 = cy + 11;
      const ty0 = cy - 7;
      const ty1 = cy + 7;
      const tw = pW * 0.72;
      const c0 = this.toCam(px - pW, by0, 0);
      const c1 = this.toCam(px + pW, by0, 0);
      const c2 = this.toCam(px + pW, by1, 0);
      const c3 = this.toCam(px - pW, by1, 0);
      const ct0 = this.toCam(px - tw, ty0, br.pylonHeight);
      const ct1 = this.toCam(px + tw, ty0, br.pylonHeight);
      const ct2 = this.toCam(px + tw, ty1, br.pylonHeight);
      const ct3 = this.toCam(px - tw, ty1, br.pylonHeight);
      if (this.camY < cy) this.drawClippedQuad(c0, c1, ct1, ct0, faceShade);
      if (this.camY > cy) this.drawClippedQuad(c3, c2, ct2, ct3, faceLit);
      if (this.camX < px) this.drawClippedQuad(c0, c3, ct3, ct0, faceLit, trimCol, 0.9);
      if (this.camX > px) this.drawClippedQuad(c1, c2, ct2, ct1, faceShade, trimCol, 0.9);
      this.drawClippedLine(c0, ct0, crownGlow, 1.2);
      this.drawClippedLine(c2, ct2, trimCol, 1.2);
      // Subtle horizontal Art-Deco neon collar bands on each pylon leg
      for (const frac of [0.35, 0.68, 0.88]) {
        const bz = br.pylonHeight * frac;
        this.drawClippedLine(this.toCam(px - pW * 0.9, by0, bz), this.toCam(px - pW * 0.9, by1, bz), trimCol, 1.1);
        this.drawClippedLine(this.toCam(px + pW * 0.9, by0, bz), this.toCam(px + pW * 0.9, by1, bz), trimCol, 1.1);
      }
    }

    // Two structural portal cross-beams & lower diagonal X-bracing uniting the twin legs
    const midZ = br.pylonHeight * 0.56;
    const topZ = br.pylonHeight - 10;
    const botL = this.toCam(px, br.y - hw, br.deckHeight - 8);
    const botR = this.toCam(px, br.y + hw, br.deckHeight - 8);
    const lowL = this.toCam(px, br.y - hw, br.deckHeight + 24);
    const lowR = this.toCam(px, br.y + hw, br.deckHeight + 24);
    const midL = this.toCam(px, br.y - hw, midZ);
    const midR = this.toCam(px, br.y + hw, midZ);
    const topL = this.toCam(px, br.y - hw, topZ);
    const topR = this.toCam(px, br.y + hw, topZ);

    this.drawClippedLine(botL, lowR, faceLit, 1.6);
    this.drawClippedLine(botR, lowL, faceLit, 1.6);
    this.drawClippedLine(midL, midR, faceLit, 5.4);
    this.drawClippedLine(midL, midR, trimCol, 2.0);
    this.drawClippedLine(topL, topR, faceLit, 6.8);
    this.drawClippedLine(topL, topR, crownGlow, 2.4);

    // Subtle aviation beacon tips atop the two pylon crowns
    if (Math.sin(time * 3.8 + px) > 0.1) {
      for (const tip of [
        this.toCam(px, br.y - hw, br.pylonHeight + 4),
        this.toCam(px, br.y + hw, br.pylonHeight + 4),
      ]) {
        if (tip.fwd >= FLIGHT.NEAR_CLIP) {
          const s = this.camToScreen(tip);
          this.ctx.fillStyle = br.id === 1 ? 'rgba(255, 114, 198, 0.45)' : 'rgba(92, 244, 255, 0.45)';
          this.ctx.fillRect(Math.round(s.x - 2), Math.round(s.y - 2), 4, 4);
          this.ctx.fillStyle = '#ffffff';
          this.ctx.fillRect(Math.round(s.x - 1), Math.round(s.y - 1), 2, 2);
        }
      }
    }
  }

  private drawPalm(p: PalmTree, dist: number): void {
    const base = this.toCam(p.x, p.y, 0);
    const mid = this.toCam(p.x + p.lean * 12, p.y, p.h * 0.55);
    const top = this.toCam(p.x + p.lean * 22, p.y, p.h);
    if (top.fwd < FLIGHT.NEAR_CLIP) return;
    const tp = this.camToScreen(top);
    if (tp.x < -30 || tp.x > BUF_W + 30) return;

    const fog = dist > 2600 ? Math.min(0.65, ((dist - 2600) / 3800) * 0.7) : 0;
    const r = Math.max(3, Math.min(16, p.h * tp.scale * 0.48));
    const trunkW = Math.max(1, Math.min(3, tp.scale * 6.2));
    this.drawClippedLine(base, mid, blendFog('#271242', fog), trunkW + 0.6);
    this.drawClippedLine(mid, top, blendFog('#421e60', fog), trunkW);

    const ctx = this.ctx;
    const tx = tp.x;
    const ty = tp.y;
    const frondLit = blendFog('#1e7c86', fog);
    const frondDark = blendFog('#0f3d4d', fog);
    const rimCol = blendFog(p.variant === 0 ? '#ff96d6' : '#8ef9ff', fog * 0.55);
    const angles = [-2.92, -2.26, -1.57, -0.88, -0.22, 0.46, 2.02, 2.66];
    ctx.lineCap = 'round';
    for (let i = 0; i < angles.length; i++) {
      const a = angles[i];
      const fx = tx + Math.cos(a) * r;
      const fy = ty + Math.sin(a) * r * 0.62 + 1.5;
      const ctrlX = (tx + fx) * 0.5;
      const ctrlY = ty - r * 0.36;
      ctx.strokeStyle = i < 5 ? frondLit : frondDark;
      ctx.lineWidth = Math.max(1.2, r * 0.22);
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.quadraticCurveTo(ctrlX, ctrlY, fx, fy);
      ctx.stroke();
      if (r > 6 && i < 4) {
        ctx.strokeStyle = rimCol;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }
    ctx.fillStyle = blendFog('#2d1246', fog);
    ctx.fillRect(Math.round(tx - 1), Math.round(ty), 2, 2);
  }

  private drawCarLight(car: CarLight, distSq = 0): void {
    const dir = (car.baseSpeed ?? car.speed) >= 0 ? 1 : -1;
    const mag = Math.abs(car.curSpeed ?? car.speed);
    const braking = !!car.braking;
    const isX = car.axis === 'x';
    const trailLen = 30 + Math.min(36, mag * 0.15);
    const coneLen = 48 + (car.kind === 'sports' ? 16 : car.kind === 'bus' ? 14 : 0);

    const head = this.project(car.x, car.y, car.z);
    if (!head.ok || head.x < -18 || head.x > BUF_W + 18 || head.y < -12 || head.y > BUF_H + 12) return;

    const ctx = this.ctx;
    const tailX = isX ? car.x - dir * trailLen : car.x;
    const tailY = isX ? car.y : car.y - dir * trailLen;
    const tailV = this.toCam(tailX, tailY, car.z);
    const headV = this.toCam(car.x, car.y, car.z);

    // 1. Soft red taillight streak trail (brighter & crisper when braking)
    const lw = Math.max(1, Math.min(2.6, head.scale * 5.2));
    this.drawClippedLine(
      tailV,
      headV,
      braking ? 'rgba(255, 36, 88, 0.94)' : 'rgba(255, 58, 128, 0.54)',
      braking ? lw * 1.18 : lw * 0.85,
    );

    // 2. Far-distance fast path: crisp sparkling headlight + taillight pair
    if (distSq > 2600 * 2600) {
      const sz = Math.max(1, Math.min(2.1, head.scale * 6.8));
      ctx.fillStyle = braking ? '#ff3a72' : (car.headlight ?? '#fff3c4');
      ctx.fillRect(Math.round(head.x - sz * 0.5), Math.round(head.y - sz * 0.5), sz, sz);
      return;
    }

    // 3. Dual-layer headlight beam cone (bright inner core + soft wet-asphalt outer spread)
    const hlX = isX ? car.x + dir * (car.length ?? 24) * 0.55 : car.x;
    const hlY = isX ? car.y : car.y + dir * (car.length ?? 24) * 0.55;
    const coneTipX = isX ? hlX + dir * coneLen : hlX;
    const coneTipY = isX ? hlY : hlY + dir * coneLen;
    const coneTip = this.project(coneTipX, coneTipY, Math.max(0.5, car.z - 2));
    const headP = this.project(hlX, hlY, Math.max(0.5, car.z - 1));
    if (coneTip.ok && headP.ok) {
      const spread = Math.max(2, Math.min(13, coneTip.scale * 17));
      const dx = coneTip.x - headP.x;
      const dy = coneTip.y - headP.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      ctx.fillStyle = car.kind === 'sports' ? 'rgba(130, 248, 255, 0.16)' : 'rgba(255, 236, 168, 0.15)';
      ctx.beginPath();
      ctx.moveTo(headP.x, headP.y);
      ctx.lineTo(coneTip.x + nx * spread, coneTip.y + ny * spread);
      ctx.lineTo(coneTip.x - nx * spread, coneTip.y - ny * spread);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = car.kind === 'sports' ? 'rgba(204, 254, 255, 0.24)' : 'rgba(255, 248, 206, 0.22)';
      ctx.beginPath();
      ctx.moveTo(headP.x, headP.y);
      ctx.lineTo(coneTip.x * 0.72 + headP.x * 0.28 + nx * spread * 0.45, coneTip.y * 0.72 + headP.y * 0.28 + ny * spread * 0.45);
      ctx.lineTo(coneTip.x * 0.72 + headP.x * 0.28 - nx * spread * 0.45, coneTip.y * 0.72 + headP.y * 0.28 - ny * spread * 0.45);
      ctx.closePath();
      ctx.fill();
    }

    // 4. Solid 3D extruded miniature vehicle hull oriented cleanly along its lane
    const vLen = (car.length ?? 24) * 0.5;
    const vWid = (car.width ?? 10.5) * 0.5;
    const vBelt = car.kind === 'bus' ? 5.8 : car.kind === 'van' ? 4.4 : car.kind === 'sports' ? 2.5 : 3.1;
    const vHeight = car.kind === 'bus' ? 10.2 : car.kind === 'van' ? 8.2 : car.kind === 'sports' ? 5.0 : 6.1;
    const bodyCol = car.bodyColor ?? '#d8e6ff';
    const sideDark = car.kind === 'taxi' ? '#c99c18' : car.kind === 'bus' ? '#1e6e94' : '#261e4a';
    const roofCol =
      car.kind === 'bus'
        ? '#e8fbff'
        : car.kind === 'taxi'
          ? '#ffe46a'
          : car.kind === 'van'
            ? '#f0f5ff'
            : car.kind === 'sports'
              ? '#ffffff'
              : '#c4d2f4';

    const fx = isX ? dir * vLen : 0;
    const fy = isX ? 0 : dir * vLen;
    const sx = isX ? 0 : vWid;
    const sy = isX ? vWid : 0;

    const zBot = Math.max(0.6, car.z - 0.8);
    const zBelt = zBot + vBelt;
    const zTop = zBot + vHeight;

    // Grounded contact shadow pad directly beneath vehicle
    const sh0 = this.toCam(car.x + fx * 1.12 + sx * 1.2 + 1.4, car.y + fy * 1.12 + sy * 1.2 + 1.4, Math.max(0.3, zBot - 0.4));
    const sh1 = this.toCam(car.x + fx * 1.12 - sx * 1.2 + 1.4, car.y + fy * 1.12 - sy * 1.2 + 1.4, Math.max(0.3, zBot - 0.4));
    const sh2 = this.toCam(car.x - fx * 1.12 - sx * 1.2 + 1.4, car.y - fy * 1.12 - sy * 1.2 + 1.4, Math.max(0.3, zBot - 0.4));
    const sh3 = this.toCam(car.x - fx * 1.12 + sx * 1.2 + 1.4, car.y - fy * 1.12 + sy * 1.2 + 1.4, Math.max(0.3, zBot - 0.4));
    this.drawClippedQuad(sh3, sh2, sh1, sh0, car.kind === 'sports' ? 'rgba(64, 240, 255, 0.30)' : 'rgba(6, 4, 18, 0.56)');

    // Ground footprint & extruded beltline corners
    const bfl = this.toCam(car.x + fx + sx, car.y + fy + sy, zBot);
    const bfr = this.toCam(car.x + fx - sx, car.y + fy - sy, zBot);
    const brl = this.toCam(car.x - fx + sx, car.y - fy + sy, zBot);
    const brr = this.toCam(car.x - fx - sx, car.y - fy - sy, zBot);

    const mfl = this.toCam(car.x + fx + sx, car.y + fy + sy, zBelt);
    const mfr = this.toCam(car.x + fx - sx, car.y + fy - sy, zBelt);
    const mrl = this.toCam(car.x - fx + sx, car.y - fy + sy, zBelt);
    const mrr = this.toCam(car.x - fx - sx, car.y - fy - sy, zBelt);

    // Draw visible solid extruded chassis side walls
    if (distSq < 1400 * 1400) {
      this.drawClippedQuad(brl, bfl, mfl, mrl, sideDark);
      this.drawClippedQuad(brr, bfr, mfr, mrr, sideDark);
      this.drawClippedQuad(brl, brr, mrr, mrl, bodyCol);
      this.drawClippedQuad(bfl, bfr, mfr, mfl, bodyCol);
    }
    this.drawClippedQuad(mrl, mrr, mfr, mfl, bodyCol, 'rgba(12, 8, 28, 0.72)', 0.7);

    // Raised cabin greenhouse roof & tinted glass windows
    const rfF = car.kind === 'bus' ? 0.92 : car.kind === 'van' ? 0.78 : car.kind === 'sports' ? 0.36 : 0.48;
    const rfR = car.kind === 'bus' ? 0.92 : car.kind === 'van' ? 0.86 : 0.52;
    const rfl = this.toCam(car.x + fx * rfF + sx * 0.76, car.y + fy * rfF + sy * 0.76, zTop);
    const rfr = this.toCam(car.x + fx * rfF - sx * 0.76, car.y + fy * rfF - sy * 0.76, zTop);
    const rrl = this.toCam(car.x - fx * rfR + sx * 0.76, car.y - fy * rfR + sy * 0.76, zTop);
    const rrr = this.toCam(car.x - fx * rfR - sx * 0.76, car.y - fy * rfR - sy * 0.76, zTop);
    if (distSq < 1100 * 1100) {
      const glassCol = car.kind === 'bus' ? 'rgba(118, 244, 255, 0.68)' : 'rgba(26, 48, 92, 0.82)';
      this.drawClippedQuad(mrl, mfl, rfl, rrl, glassCol);
      this.drawClippedQuad(mrr, mfr, rfr, rrr, glassCol);
    }
    this.drawClippedQuad(rrl, rrr, rfr, rfl, roofCol, 'rgba(20, 16, 44, 0.55)', 0.6);

    // Crisp front windshield specular highlight & rear window bar
    this.drawClippedLine(rfl, rfr, car.kind === 'sports' ? '#8ef9ff' : '#d2f8ff', 1.0);
    if (car.kind === 'bus') {
      this.drawClippedLine(
        this.lerpVec(rfl, rrl, 0.10),
        this.lerpVec(rfl, rrl, 0.90),
        'rgba(176, 252, 255, 0.90)',
        1.25,
      );
      this.drawClippedLine(
        this.lerpVec(rfr, rrr, 0.10),
        this.lerpVec(rfr, rrr, 0.90),
        'rgba(176, 252, 255, 0.90)',
        1.25,
      );
      // Warm amber front transit destination lightbar
      this.drawClippedLine(rfl, rfr, '#ffd978', 1.2);
    } else if (car.kind === 'taxi') {
      const txP = this.project(car.x, car.y, zTop + 1.4);
      if (txP.ok) {
        ctx.fillStyle = '#fff5a0';
        ctx.fillRect(Math.round(txP.x - 1.2), Math.round(txP.y - 1), 2.8, 1.5);
      }
      // Subtle dark checkered accent stripe along roof rail
      this.drawClippedLine(this.lerpVec(mrl, mfl, 0.2), this.lerpVec(mrl, mfl, 0.8), '#1c1830', 0.9);
    } else if (car.kind === 'sports') {
      this.drawClippedLine(mrl, mrr, '#ff4eb8', 1.3);
    }

    // Crisp twin headlights & twin brake/taillights (+ center third brake bar on brake!)
    const lampSz = Math.max(1, Math.min(2.4, head.scale * 5.6));
    const hL = this.project(car.x + fx + sx * 0.66, car.y + fy + sy * 0.66, zBot + 1.8);
    const hR = this.project(car.x + fx - sx * 0.66, car.y + fy - sy * 0.66, zBot + 1.8);
    ctx.fillStyle = car.kind === 'sports' ? '#d8ffff' : (car.headlight ?? '#fff6d6');
    if (hL.ok) ctx.fillRect(Math.round(hL.x - lampSz * 0.5), Math.round(hL.y - lampSz * 0.5), lampSz, lampSz);
    if (hR.ok) ctx.fillRect(Math.round(hR.x - lampSz * 0.5), Math.round(hR.y - lampSz * 0.5), lampSz, lampSz);

    const tL = this.project(car.x - fx + sx * 0.66, car.y - fy + sy * 0.66, zBot + 1.8);
    const tR = this.project(car.x - fx - sx * 0.66, car.y - fy - sy * 0.66, zBot + 1.8);
    ctx.fillStyle = braking ? '#ff1a56' : '#ff4d94';
    const bSz = braking ? lampSz * 1.35 : lampSz;
    if (tL.ok) ctx.fillRect(Math.round(tL.x - bSz * 0.5), Math.round(tL.y - bSz * 0.5), bSz, bSz);
    if (tR.ok) ctx.fillRect(Math.round(tR.x - bSz * 0.5), Math.round(tR.y - bSz * 0.5), bSz, bSz);
    if (braking) {
      this.drawClippedLine(rrl, rrr, '#ff2660', 1.2);
    }
  }

  private drawBoat(boat: Boat, time: number): void {
    const dir = boat.vy >= 0 ? 1 : -1;
    const hw = boat.len * 0.2;
    const bow = this.toCam(boat.x, boat.y + dir * boat.len * 0.62, 3);
    const stL = this.toCam(boat.x - hw, boat.y - dir * boat.len * 0.45, 3);
    const stR = this.toCam(boat.x + hw, boat.y - dir * boat.len * 0.45, 3);
    const shL = this.toCam(boat.x - hw * 0.85, boat.y + dir * boat.len * 0.2, 3);
    const shR = this.toCam(boat.x + hw * 0.85, boat.y + dir * boat.len * 0.2, 3);
    const wakeLen = boat.len * 4.2 + Math.sin(time * 4.2 + boat.wakePhase) * 20;
    const wL = this.toCam(boat.x - hw * 2.9, boat.y - dir * wakeLen, 0.5);
    const wR = this.toCam(boat.x + hw * 2.9, boat.y - dir * wakeLen, 0.5);
    const wMidL = this.toCam(boat.x - hw * 1.85, boat.y - dir * wakeLen * 0.85, 0.5);
    const wMidR = this.toCam(boat.x + hw * 1.85, boat.y - dir * wakeLen * 0.85, 0.5);
    const wInnerL = this.toCam(boat.x - hw * 1.0, boat.y - dir * wakeLen * 0.64, 0.5);
    const wInnerR = this.toCam(boat.x + hw * 1.0, boat.y - dir * wakeLen * 0.64, 0.5);
    this.drawClippedLine(stL, wL, 'rgba(92, 244, 255, 0.58)', 1.7);
    this.drawClippedLine(stR, wR, 'rgba(92, 244, 255, 0.58)', 1.7);
    this.drawClippedLine(stL, wMidL, 'rgba(255, 112, 206, 0.34)', 1.2);
    this.drawClippedLine(stR, wMidR, 'rgba(255, 112, 206, 0.34)', 1.2);
    this.drawClippedLine(stL, wInnerL, 'rgba(232, 255, 255, 0.68)', 1.1);
    this.drawClippedLine(stR, wInnerR, 'rgba(232, 255, 255, 0.68)', 1.1);
    // Soft water glow halo under yacht hull
    this.drawClippedQuad(
      this.toCam(boat.x - hw * 1.35, boat.y - dir * boat.len * 0.55, 0.8),
      this.toCam(boat.x + hw * 1.35, boat.y - dir * boat.len * 0.55, 0.8),
      this.toCam(boat.x + hw * 1.15, boat.y + dir * boat.len * 0.58, 0.8),
      this.toCam(boat.x - hw * 1.15, boat.y + dir * boat.len * 0.58, 0.8),
      'rgba(72, 240, 255, 0.16)',
    );
    // Soft cabin & hull
    this.drawClippedQuad(stL, stR, shR, shL, '#f2fbff', boat.color, 1);
    // Elevated yacht deckhouse with glowing neon cabin stripe
    const cbL = this.toCam(boat.x - hw * 0.58, boat.y - dir * boat.len * 0.24, 6.2);
    const cbR = this.toCam(boat.x + hw * 0.58, boat.y - dir * boat.len * 0.24, 6.2);
    const cfL = this.toCam(boat.x - hw * 0.52, boat.y + dir * boat.len * 0.12, 6.2);
    const cfR = this.toCam(boat.x + hw * 0.52, boat.y + dir * boat.len * 0.12, 6.2);
    this.drawClippedQuad(cbL, cbR, cfR, cfL, '#dffaff', 'rgba(255, 96, 198, 0.72)', 0.8);
    this.drawClippedLine(cfL, cfR, '#3cf2ff', 1.1);

    if (bow.fwd >= FLIGHT.NEAR_CLIP && shL.fwd >= FLIGHT.NEAR_CLIP && shR.fwd >= FLIGHT.NEAR_CLIP) {
      const bS = this.camToScreen(bow);
      const lS = this.camToScreen(shL);
      const rS = this.camToScreen(shR);
      const ctx = this.ctx;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(lS.x, lS.y);
      ctx.lineTo(bS.x, bS.y);
      ctx.lineTo(rS.x, rS.y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = boat.color;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Maritime port (pink/red) & starboard (cyan/green) bow shoulder nav lights
      ctx.fillStyle = '#ff3ea8';
      ctx.fillRect(Math.round(lS.x - 1), Math.round(lS.y - 1), 2, 2);
      ctx.fillStyle = '#4cf2ff';
      ctx.fillRect(Math.round(rS.x - 1), Math.round(rS.y - 1), 2, 2);

      // Tiny mast beacon light
      const mast = this.project(boat.x, boat.y - dir * boat.len * 0.08, 12.5);
      if (mast.ok) {
        ctx.fillStyle = Math.sin(time * 6 + boat.wakePhase) > 0 ? '#ffffff' : boat.color;
        ctx.fillRect(Math.round(mast.x - 1), Math.round(mast.y - 1), 2, 2);
      }
    }
  }

  // Clean, snappy pass animation: quick snap ring, smooth expanding shockwave & light diamond sparks
  private drawRingPassBurst(ring: Ring, elapsed: number): void {
    const center = this.project(ring.x, ring.y, ring.z);
    if (!center.ok) return;
    const t = Math.min(1, elapsed / 0.58);
    const easeOut = 1 - (1 - t) * (1 - t) * (1 - t);
    const outerR = Math.max(10, Math.min(280, ring.radius * center.scale * (0.98 + easeOut * 1.45)));
    const toCamX = this.camX - ring.x;
    const toCamY = this.camY - ring.y;
    const dist2 = Math.hypot(toCamX, toCamY) || 1;
    const dot = Math.abs((toCamX * Math.sin(ring.heading) - toCamY * Math.cos(ring.heading)) / dist2);
    const aspectX = Math.max(0.58, 0.48 + dot * 0.52);
    const ctx = this.ctx;
    const primary = ring.passedPerfect ? '#6cf8ff' : ring.kind === 'pink' ? '#ff48b8' : '#32f4ff';
    const secondary = ring.passedPerfect ? '#ff48b8' : '#d8ffff';

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-this.visualRoll);

    // 1. Crisp initial cyan-white radial snap ring
    if (t < 0.24) {
      const fAlpha = 1 - t / 0.24;
      ctx.globalAlpha = fAlpha * 0.85;
      ctx.strokeStyle = '#e8ffff';
      ctx.lineWidth = Math.max(2, 9 * fAlpha);
      ctx.beginPath();
      ctx.ellipse(0, 0, outerR * 0.72 * aspectX, outerR * 0.72, 0, 0, Math.PI * 2);
      ctx.closePath();
      ctx.stroke();
    }

    // 2. Primary expanding shockwave ring
    ctx.globalAlpha = (1 - t) * 0.9;
    ctx.strokeStyle = primary;
    ctx.lineWidth = Math.max(1.2, (1 - t) * 5.2);
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * aspectX, outerR, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.stroke();

    // 3. Soft trailing inner wave
    ctx.globalAlpha = (1 - t) * 0.62;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = Math.max(1, (1 - t) * 2.2);
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * 0.82 * aspectX, outerR * 0.82, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.stroke();

    // 4. Radial diamond pixel shards
    const shardCount = ring.passedPerfect ? 12 : 8;
    for (let i = 0; i < shardCount; i++) {
      const ang = (i / shardCount) * Math.PI * 2 + (ring.passedPerfect ? t * 0.45 : -t * 0.2);
      const rad = outerR * (0.64 + easeOut * (0.42 + (i % 2) * 0.12));
      const sx = Math.cos(ang) * rad * aspectX;
      const sy = Math.sin(ang) * rad;
      const sz = Math.max(2, Math.round((1 - t) * (ring.passedPerfect ? 5 : 4)));
      ctx.globalAlpha = Math.max(0, (1 - t) * 0.92);
      ctx.fillStyle = i % 2 === 0 ? primary : secondary;
      ctx.beginPath();
      ctx.moveTo(sx, sy - sz);
      ctx.lineTo(sx + sz * 0.7, sy);
      ctx.lineTo(sx, sy + sz);
      ctx.lineTo(sx - sz * 0.7, sy);
      ctx.closePath();
      ctx.fill();
    }

    // 5. Delicate center glint cross on PERFECT inner passes
    if (ring.passedPerfect && t < 0.36) {
      const st = 1 - t / 0.36;
      const arm = Math.max(8, outerR * 0.32 * st);
      ctx.globalAlpha = st * 0.76;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-arm, -1, arm * 2, 2);
      ctx.fillRect(-1, -arm, 2, arm * 2);
    }

    ctx.restore();
  }

  // Clean, glitch-free luminous neon-tube gates in pure cyan & hot neon pink,
  // with crisp hollow PERFECT inner ring and classic flight-game 4-corner square lock-on brackets!
  private drawRing(ring: Ring, isActive: boolean, ahead: number, time: number): void {
    const center = this.project(ring.x, ring.y, ring.z);
    if (!center.ok) return;
    if (center.x < -300 || center.x > BUF_W + 300 || center.y < -300 || center.y > BUF_H + 300) return;

    const ctx = this.ctx;
    const isMissed = Boolean(ring.missed && isActive);
    const missFlash = isMissed && Math.sin(time * 14) > 0;

    if (ring.isFinal) {
      const rimTop = this.project(ring.x, ring.y, ring.z + ring.radius * 1.05);
      const topSky = this.project(ring.x, ring.y, ring.z + ring.radius + 420);
      if (rimTop.ok && topSky.ok) {
        ctx.save();
        ctx.globalAlpha = 0.30 + Math.sin(time * 3.2) * 0.08;
        ctx.strokeStyle = '#ff48b8';
        ctx.lineWidth = Math.max(3, Math.min(10, ring.radius * center.scale * 0.14));
        ctx.beginPath();
        ctx.moveTo(rimTop.x, rimTop.y);
        ctx.lineTo(topSky.x, topSky.y);
        ctx.stroke();
        ctx.strokeStyle = '#b8fdff';
        ctx.lineWidth = Math.max(1.2, Math.min(3, ring.radius * center.scale * 0.04));
        ctx.stroke();
        ctx.restore();
      }
    }

    // Smooth perspective sizing with proportional inner target ring and smooth near-windshield fade
    const rawOuterR = ring.radius * center.scale;
    const outerR = Math.max(6, Math.min(260, rawOuterR));
    const innerR = outerR * (ring.innerRadius / (ring.radius || 1));
    const nearFade = center.d < 130 ? Math.max(0, (center.d - 22) / 108) : 1;
    if (nearFade <= 0.02) return;

    const toCamX = this.camX - ring.x;
    const toCamY = this.camY - ring.y;
    const dist2 = Math.hypot(toCamX, toCamY) || 1;
    const normX = Math.sin(ring.heading);
    const normY = -Math.cos(ring.heading);
    const dot = Math.abs((toCamX * normX + toCamY * normY) / dist2);
    // Keep ring ellipse calm & rock-steady even when banking sharply close to the gate
    const aspectX = Math.max(0.58, 0.48 + dot * 0.52);

    // Rock-steady ring geometry (ZERO time*prox phase jitter or size shaking!)
    const rx = outerR * aspectX;
    const ry = outerR;
    const glowBreath = 0.90 + Math.sin(time * 2.8) * 0.10;
    const alpha =
      nearFade *
      (isMissed
        ? missFlash ? 0.88 : 0.34
        : isActive
        ? 1
        : ring.isFinal
        ? 0.78 + Math.sin(time * 2.8) * 0.1
        : ahead === 1
        ? 0.66
        : 0.42);

    const cyan = isMissed ? '#3a7a88' : '#32f4ff';
    const cyanBody = '#0a4864';
    const cyanHot = '#e8ffff';
    const pink = isMissed ? '#82285c' : '#ff3ca8';
    const pinkBody = '#5c0e42';
    const pinkHot = '#ffe6f6';

    // Seamless full closed-path ring helper (ZERO butt-cap seams or moiré flicker!)
    const drawClosedEllipse = (rX: number, rY: number, lw: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, lw);
      ctx.beginPath();
      ctx.ellipse(0, 0, rX, rY, 0, 0, Math.PI * 2);
      ctx.closePath();
      ctx.stroke();
    };

    const outerMain = ring.kind === 'pink' ? pink : cyan;
    const outerBody = ring.kind === 'pink' ? pinkBody : cyanBody;
    const outerHot = ring.kind === 'pink' ? pinkHot : cyanHot;
    const innerMain = ring.kind === 'cyan' ? pink : ring.kind === 'pink' ? cyan : pink;
    const innerHot = ring.kind === 'cyan' ? pinkHot : ring.kind === 'pink' ? cyanHot : pinkHot;

    const lwMain = isActive
      ? Math.max(2.2, Math.min(7.2, outerR * 0.085))
      : Math.max(1.5, Math.min(4.2, outerR * 0.072));
    const lwInner = Math.max(1.2, lwMain * 0.56);

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-this.visualRoll);

    // 1. Smooth layered neon glow -> dark tube rim -> vibrant neon tube -> crisp hot core
    ctx.globalAlpha = alpha * (isActive ? 0.16 * glowBreath : 0.08);
    drawClosedEllipse(rx, ry, lwMain * 2.8, outerMain);
    ctx.globalAlpha = alpha * (isActive ? 0.30 * glowBreath : 0.15);
    drawClosedEllipse(rx, ry, lwMain * 1.7, outerMain);
    ctx.globalAlpha = alpha * 0.94;
    drawClosedEllipse(rx, ry, lwMain * 1.15, outerBody);
    ctx.globalAlpha = alpha;
    drawClosedEllipse(rx, ry, lwMain * 0.78, outerMain);
    drawClosedEllipse(rx, ry, Math.max(1, lwMain * 0.28), outerHot);

    // 2. Clean hollow inner PERFECT core target ring (always contrasting cyan vs neon pink!)
    const irx = innerR * aspectX;
    const iry = innerR;
    if (iry > 3) {
      ctx.globalAlpha = alpha * (isActive ? 0.20 * glowBreath : 0.10);
      drawClosedEllipse(irx, iry, lwInner * 2.4, innerMain);
      ctx.globalAlpha = alpha * (isActive ? 0.96 : 0.72);
      drawClosedEllipse(irx, iry, lwInner, innerMain);
      drawClosedEllipse(irx, iry, Math.max(0.9, lwInner * 0.32), innerHot);
    }

    // 3. Four flush cardinal neon marker pips on the outer ring rim
    if (rx > 9) {
      const mSize = isActive ? Math.max(2, Math.min(4, Math.round(lwMain * 0.62))) : 2;
      const halfM = mSize * 0.5;
      ctx.globalAlpha = alpha;
      const cardinals: Array<[number, number, string]> = [
        [0, -ry, cyanHot],
        [rx, 0, pinkHot],
        [0, ry, cyanHot],
        [-rx, 0, pinkHot],
      ];
      for (const [mx, my, mCol] of cardinals) {
        ctx.fillStyle = mCol;
        ctx.fillRect(mx - halfM, my - halfM, mSize, mSize);
      }
    }

    // 4. Grand finale calm orbiting crown lights
    if (ring.isFinal && rx > 12) {
      ctx.globalAlpha = alpha * 0.95;
      for (let i = 0; i < 8; i++) {
        const a = time * 1.1 + (i * Math.PI) / 4;
        const dx = Math.round(Math.cos(a) * (rx + lwMain * 1.65));
        const dy = Math.round(Math.sin(a) * (ry + lwMain * 1.65));
        ctx.fillStyle = i % 2 === 0 ? cyanHot : pinkHot;
        ctx.fillRect(dx - 2, dy - 2, 4, 4);
      }
    }
    ctx.restore();

    // 5. Classic flight-game SQUARE 4-CORNER LOCK-ON BRACKETS (L-angles only, NOT a full square!)
    // Shown strictly on the NEXT active target ring the player must fly through!
    if (isActive && outerR <= 135) {
      const cxI = center.x;
      const cyI = center.y;
      const pad = Math.max(6, Math.min(12, outerR * 0.16));
      const halfSize = Math.max(rx, ry) + pad;
      const arm = Math.max(6, Math.min(18, halfSize * 0.34));
      const thick = outerR > 16 ? 2 : 1;
      const bAlpha = (outerR > 105 ? alpha * Math.max(0, (135 - outerR) / 30) : alpha * 0.96) * glowBreath;

      if (bAlpha > 0.04 && halfSize >= 6) {
        const x0 = cxI - halfSize;
        const x1 = cxI + halfSize;
        const y0 = cyI - halfSize;
        const y1 = cyI + halfSize;

        const cTopLeft = isMissed ? '#ff48b8' : '#5ef8ff';
        const cTopRight = isMissed ? '#ff48b8' : '#ff48b8';
        const cBotLeft = isMissed ? '#ff48b8' : '#ff48b8';
        const cBotRight = isMissed ? '#ff48b8' : '#5ef8ff';

        const drawCornerL = (cx: number, cy: number, dx: number, dy: number, col: string) => {
          // Crisp 1px dark contrast backing so brackets pop against sunset & bright towers
          ctx.fillStyle = PAL.BLACK;
          const hx = dx > 0 ? cx - 1 : cx - arm;
          const hy = dy > 0 ? cy - 1 : cy - thick;
          ctx.fillRect(hx, hy, arm + 2, thick + 2);
          const vx = dx > 0 ? cx - 1 : cx - thick;
          const vy = dy > 0 ? cy - 1 : cy - arm;
          ctx.fillRect(vx, vy, thick + 2, arm + 2);

          // Luminous cyan / neon pink L-angle stroke
          ctx.fillStyle = col;
          ctx.fillRect(dx > 0 ? cx : cx - arm + 1, dy > 0 ? cy : cy - thick + 1, arm, thick);
          ctx.fillRect(dx > 0 ? cx : cx - thick + 1, dy > 0 ? cy : cy - arm + 1, thick, arm);
        };

        ctx.save();
        ctx.globalAlpha = bAlpha;
        // Classic 4 L-shaped square lock-on corners (cyan & neon pink diagonal pairing!)
        drawCornerL(x0, y0, 1, 1, cTopLeft);
        drawCornerL(x1, y0, -1, 1, cTopRight);
        drawCornerL(x0, y1, 1, -1, cBotLeft);
        drawCornerL(x1, y1, -1, -1, cBotRight);

        // Crisp center reticle pips on the active target ring outer edges
        if (halfSize > 20) {
          ctx.fillStyle = cyanHot;
          ctx.fillRect(cxI - 1, y0 - 2, 2, 3);
          ctx.fillRect(cxI - 1, y1, 2, 3);
          ctx.fillStyle = pinkHot;
          ctx.fillRect(x0 - 2, cyI - 1, 3, 2);
          ctx.fillRect(x1, cyI - 1, 3, 2);
        }
        ctx.restore();
      }
    }
  }

  // Unmistakable inflatable pink flamingo balloon with true perspective scaling, ground shadow & tether beam
  // (never clamps too large at distance and never resembles a music note!)
  private drawFlamingoBalloon(bl: FlamingoBalloon, time: number): void {
    const bob = Math.sin(time * 2.5 + bl.phase) * 7;
    const sway = Math.cos(time * 1.8 + bl.phase) * 5;
    const bx = bl.x + sway;
    const by = bl.y;
    const bz = bl.z + bob;
    const p = this.project(bx, by, bz);
    if (!p.ok || p.x < -48 || p.x > BUF_W + 48) return;

    const ctx = this.ctx;

    // 1. Soft elliptical shadow directly on the ground or water beneath the balloon for true depth perception
    const gnd = this.project(bl.x, bl.y, 2);
    if (gnd.ok && gnd.y > this.horizonY + 2 && gnd.y < BUF_H) {
      const shR = Math.max(3, Math.min(24, bl.radius * gnd.scale * 0.62));
      ctx.save();
      ctx.globalAlpha = 0.34;
      ctx.fillStyle = '#090318';
      ctx.beginPath();
      ctx.ellipse(gnd.x, gnd.y, shR, shR * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = '#ff4eb8';
      ctx.beginPath();
      ctx.ellipse(gnd.x, gnd.y, shR * 0.52, shR * 0.18, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Visible tether cord + soft vertical neon guide beam straight down to balcony/ground anchor
    const anchorZ = Math.max(2, bl.baseZ - 64);
    const beamTop = this.toCam(bx, by, bz - 10);
    const beamBot = this.toCam(bl.x, bl.y, anchorZ);
    const beamGlowW = Math.max(1.8, Math.min(7, p.scale * 14));
    this.drawClippedLine(beamTop, beamBot, 'rgba(255, 86, 186, 0.22)', beamGlowW);
    this.drawClippedLine(beamTop, beamBot, 'rgba(255, 226, 244, 0.72)', 1.1);

    // 3. True distance-accurate scale (no fake large floor so near vs far is instantly obvious!)
    const s = Math.max(0.32, Math.min(3.1, p.scale * 1.48));
    const pulse = 0.55 + Math.sin(time * 4.5 + bl.phase) * 0.25;

    ctx.save();
    ctx.translate(Math.round(p.x), Math.round(p.y));

    // Soft pink atmospheric rim halo behind silhouette so it pops sharply against night skyline & sky
    const haloR = Math.max(s < 0.7 ? 7 : 5, Math.round(16 * s));
    const halo = ctx.createRadialGradient(0, -2 * s, 1, 0, -2 * s, haloR);
    halo.addColorStop(0.0, `rgba(255, 78, 184, ${(0.42 * pulse).toFixed(3)})`);
    halo.addColorStop(0.55, `rgba(255, 130, 214, ${(0.20 * pulse).toFixed(3)})`);
    halo.addColorStop(1.0, 'rgba(255, 78, 184, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -2 * s, haloR, 0, Math.PI * 2);
    ctx.fill();

    ctx.scale(s, s);

    // Thin string & wicker gondola basket anchored beneath the flamingo belly
    ctx.fillStyle = '#090318';
    ctx.fillRect(-4, 11, 7, 6);
    ctx.fillStyle = '#ffe0f2';
    ctx.fillRect(-1, 5, 1, 7);
    ctx.fillStyle = '#532574';
    ctx.fillRect(-3, 12, 5, 4);
    ctx.fillStyle = '#6cf7ff';
    ctx.fillRect(-3, 12, 5, 1);

    // High-contrast dark outline backing so silhouette reads cleanly from afar (horizontal flamingo profile!)
    ctx.fillStyle = '#120426';
    ctx.fillRect(-13, -4, 5, 6);  // tail outline
    ctx.fillRect(-9, -6, 17, 12); // plump oval body outline
    ctx.fillRect(5, -13, 5, 9);   // lower-mid S-neck outline
    ctx.fillRect(6, -18, 9, 6);   // head + beak outline
    ctx.fillRect(13, -15, 4, 5);  // hooked beak outline

    // Tail feather fan (left rear)
    ctx.fillStyle = '#d41a84';
    ctx.fillRect(-12, -3, 4, 4);
    ctx.fillStyle = '#ff6ec8';
    ctx.fillRect(-11, -3, 3, 2);

    // Chunky wide horizontal flamingo body
    ctx.fillStyle = '#ff2ea0';
    ctx.fillRect(-8, -4, 15, 8);
    ctx.fillRect(-6, -5, 11, 10);
    // Warm shaded underbelly
    ctx.fillStyle = '#c8167c';
    ctx.fillRect(-6, 2, 11, 3);

    // Folded wing silhouette with bright cyan/white inflatable highlight ridge
    ctx.fillStyle = '#ff72c9';
    ctx.fillRect(-6, -2, 8, 4);
    ctx.fillStyle = '#fff0fa';
    ctx.fillRect(-5, -3, 5, 2);
    ctx.fillStyle = '#7ff9ff';
    ctx.fillRect(-3, -4, 4, 1);

    // Classic horizontal-forward curved S-neck (distinctly bird-shaped, never a vertical music-note stem!)
    ctx.fillStyle = '#ff2ea0';
    ctx.fillRect(4, -5, 4, 4);
    ctx.fillRect(6, -9, 3, 5);
    ctx.fillRect(5, -13, 4, 5);
    ctx.fillRect(7, -16, 4, 4);
    // Bright specular neck ridge
    ctx.fillStyle = '#ffa4dd';
    ctx.fillRect(6, -12, 1, 3);
    ctx.fillRect(7, -8, 1, 3);

    // Small round flamingo head & dark eye with crisp glint
    ctx.fillStyle = '#ff52b8';
    ctx.fillRect(7, -17, 6, 4);
    ctx.fillRect(8, -18, 4, 1);
    ctx.fillStyle = '#090318';
    ctx.fillRect(11, -16, 1, 1);
    ctx.fillStyle = '#8ef9ff';
    ctx.fillRect(10, -17, 1, 1);

    // Classic downward-hooked flamingo beak (white base + black tip)
    ctx.fillStyle = '#fff5fb';
    ctx.fillRect(13, -16, 2, 2);
    ctx.fillStyle = '#120426';
    ctx.fillRect(14, -15, 2, 3);
    ctx.fillRect(13, -12, 2, 1);

    ctx.restore();
  }

  private drawParticle(pt: Particle): void {
    const p = this.project(pt.x, pt.y, pt.z);
    if (!p.ok) return;
    const alpha = Math.max(0, pt.life / pt.maxLife);
    const sz = Math.max(1, Math.min(7, Math.round(pt.size * p.scale)));
    const ctx = this.ctx;
    const px = Math.round(p.x);
    const py = Math.round(p.y);
    ctx.save();
    if (sz >= 2 && pt.kind !== 'smoke') {
      ctx.globalAlpha = alpha * 0.34;
      ctx.fillStyle = pt.color;
      ctx.fillRect(px - sz, py - sz, sz * 2, sz * 2);
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = pt.color;
    ctx.fillRect(px - Math.floor(sz * 0.5), py - Math.floor(sz * 0.5), sz, sz);
    if (sz >= 3 && pt.kind !== 'smoke') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
    ctx.restore();
  }

  private renderSpeedLines(time: number, intensity: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = Math.min(0.32, intensity * 0.34);
    for (let i = 0; i < 8; i++) {
      const a = i * 0.785 + Math.floor(time * 22) * 0.13;
      const r1 = 152 + ((i * 38 + Math.floor(time * 240)) % 92);
      const r2 = r1 + 22 + intensity * 26;
      ctx.strokeStyle = i % 2 === 0 ? '#7cf7ff' : '#ff56bc';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(UI_W / 2 + Math.cos(a) * r1 * 1.45, UI_H / 2 - 20 + Math.sin(a) * r1 * 0.85);
      ctx.lineTo(UI_W / 2 + Math.cos(a) * r2 * 1.45, UI_H / 2 - 20 + Math.sin(a) * r2 * 0.85);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Pixel-art swept wing + hand-crafted pixel Salty perched cleanly on top!
  private renderWingAndSalty(game: GameData): void {
    const ctx = this.ctx;
    const plane = game.plane;
    const speedRatio = (plane.speed - FLIGHT.MIN_SPEED) / (FLIGHT.MAX_SPEED - FLIGHT.MIN_SPEED);
    const wingTilt = Math.max(-5, Math.min(5, Math.round(this.visualRoll * 14)));
    const tipY = 292 + wingTilt;
    const rootY = 318;
    const rootX = 422;

    ctx.save();
    const wingGrad = ctx.createLinearGradient(rootX, rootY, UI_W, tipY + 32);
    wingGrad.addColorStop(0.0, '#461a7e');
    wingGrad.addColorStop(0.45, '#2b1154');
    wingGrad.addColorStop(1.0, '#1a0a38');
    ctx.fillStyle = wingGrad;
    ctx.beginPath();
    ctx.moveTo(rootX, rootY);
    ctx.lineTo(UI_W, tipY);
    ctx.lineTo(UI_W, UI_H);
    ctx.lineTo(414, UI_H);
    ctx.closePath();
    ctx.fill();

    // Crisp hot-pink neon wing leading edge trim
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rootX - 2, rootY);
    ctx.lineTo(UI_W, tipY);
    ctx.stroke();

    // Subtle cyan wing seam & pixel rivets
    ctx.strokeStyle = 'rgba(120, 248, 255, 0.52)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rootX + 12, rootY + 9);
    ctx.lineTo(UI_W, tipY + 10);
    ctx.stroke();
    ctx.fillStyle = 'rgba(160, 250, 255, 0.6)';
    for (let i = 0; i < 6; i++) {
      const rx = rootX + 26 + i * 32;
      const t = (rx - rootX) / (UI_W - rootX);
      const ry = Math.round(rootY + (tipY - rootY) * t + 12);
      ctx.fillRect(rx, ry, 1, 1);
    }

    if (Math.sin(game.time * 7.5) > 0.55) {
      ctx.fillStyle = '#ff4fb8';
      ctx.fillRect(UI_W - 7, tipY - 2, 5, 5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(UI_W - 5, tipY, 2, 2);
    }
    ctx.restore();

    const saltyX = 556;
    const t = (saltyX - rootX) / (UI_W - rootX);
    const wingEdgeAtSalty = rootY + (tipY - rootY) * t;
    const saltyY = Math.round(wingEdgeAtSalty - 26);

    drawSaltyOnWing(
      ctx,
      saltyX,
      saltyY,
      game.time,
      this.visualRoll,
      Math.max(0, speedRatio),
      game.salty.mood,
      game.salty.timer > 0,
    );
  }

  // Detailed 1980s single-seat aerobatic plane cockpit: canopy struts, sculpted nose cowling & prop blur,
  // Build the static high-craft cockpit cabin ONCE into an offscreen 640x360 canvas
  // so every frame only blits the shell and redraws moving needles, yoke, throttle & glass light!
  private buildStaticCockpitCache(): HTMLCanvasElement {
    const off = document.createElement('canvas');
    off.width = PHYS_W;
    off.height = PHYS_H;
    const ctx = off.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.scale(RENDER_SCALE, RENDER_SCALE);

    // 1. Curved wrap-around canopy side pillars with weather seals & rivets (center view wide open!)
    const drawPillar = (isRight: boolean) => {
      ctx.save();
      if (isRight) {
        ctx.translate(UI_W, 0);
        ctx.scale(-1, 1);
      }
      // Subtle top corner curved bow frame peeking only in outer corners
      const bowGrad = ctx.createLinearGradient(0, 0, 56, 48);
      bowGrad.addColorStop(0.0, 'rgba(20, 8, 40, 0.96)');
      bowGrad.addColorStop(1.0, 'rgba(10, 4, 24, 0.94)');
      ctx.fillStyle = bowGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(54, 0);
      ctx.quadraticCurveTo(18, 12, 8, 62);
      ctx.lineTo(0, 62);
      ctx.closePath();
      ctx.fill();

      // Main swept side canopy strut reaching new y=304 side console lip
      const pGrad = ctx.createLinearGradient(0, 214, 26, 314);
      pGrad.addColorStop(0.0, 'rgba(34, 14, 62, 0.95)');
      pGrad.addColorStop(0.5, 'rgba(20, 9, 38, 0.97)');
      pGrad.addColorStop(1.0, 'rgba(8, 3, 20, 0.99)');
      ctx.fillStyle = pGrad;
      ctx.beginPath();
      ctx.moveTo(0, 198);
      ctx.lineTo(7, 202);
      ctx.quadraticCurveTo(14, 258, 25, 310);
      ctx.lineTo(0, 326);
      ctx.closePath();
      ctx.fill();

      // Dark rubber weather seal & brushed metal rim
      ctx.strokeStyle = '#070212';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(7, 202);
      ctx.quadraticCurveTo(14, 258, 25, 310);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 88, 190, 0.48)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8, 206);
      ctx.quadraticCurveTo(15, 258, 26, 309);
      ctx.stroke();

      // Upper corner bow inner highlight
      ctx.strokeStyle = 'rgba(92, 244, 255, 0.42)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(52, 0.5);
      ctx.quadraticCurveTo(18, 12, 8.5, 60);
      ctx.stroke();

      // Rivets along side pillar & upper corner bow
      ctx.fillStyle = '#9cf8ff';
      for (let r = 0; r < 5; r++) {
        ctx.fillRect(3 + r * 3.5, 222 + r * 18, 2, 2);
      }
      ctx.fillStyle = '#ff98d4';
      ctx.fillRect(10, 12, 2, 2);
      ctx.fillRect(24, 5, 2, 2);
      ctx.fillRect(40, 2, 2, 2);
      ctx.restore();
    };
    drawPillar(false);
    drawPillar(true);

    // 2. Sculpted wide 1980s avionics glareshield & brushed anodized cabinet
    const dashGrad = ctx.createLinearGradient(0, 286, 0, UI_H);
    dashGrad.addColorStop(0.0, '#321b64');
    dashGrad.addColorStop(0.12, '#1c0d3f');
    dashGrad.addColorStop(0.45, '#110728');
    dashGrad.addColorStop(1.0, '#070213');
    ctx.fillStyle = dashGrad;
    ctx.beginPath();
    ctx.moveTo(0, 304);
    ctx.lineTo(178, 304);
    ctx.lineTo(188, 286);
    ctx.lineTo(452, 286);
    ctx.lineTo(462, 304);
    ctx.lineTo(UI_W, 304);
    ctx.lineTo(UI_W, UI_H);
    ctx.lineTo(0, UI_H);
    ctx.closePath();
    ctx.fill();

    // Fine carbon-fiber weave pattern on outer cabinet shoulders
    ctx.fillStyle = 'rgba(138, 118, 218, 0.085)';
    for (let y = 306; y < UI_H; y += 3) {
      for (let x = (y % 6 === 0 ? 2 : 0); x < UI_W; x += 4) {
        if (x > 176 && x < 464) continue;
        ctx.fillRect(x, y, 2, 1);
      }
    }

    // Center recessed matte-black instrument bay backing (wide flat hood gives generous label room!)
    ctx.fillStyle = '#060215';
    ctx.beginPath();
    ctx.moveTo(182, 305);
    ctx.lineTo(191, 290);
    ctx.lineTo(449, 290);
    ctx.lineTo(458, 305);
    ctx.lineTo(458, UI_H);
    ctx.lineTo(182, UI_H);
    ctx.closePath();
    ctx.fill();

    // Subtle horizontal brushed-metal rib texture inside center bay
    ctx.fillStyle = 'rgba(110, 96, 176, 0.06)';
    for (let y = 294; y < UI_H; y += 4) {
      ctx.fillRect(186, y, 268, 1);
    }

    // Electric cyan & hot neon pink overhead instrument-bay light spill beneath glareshield
    const bayGlow = ctx.createLinearGradient(0, 290, 0, UI_H);
    bayGlow.addColorStop(0.0, 'rgba(72, 242, 255, 0.16)');
    bayGlow.addColorStop(0.22, 'rgba(255, 72, 184, 0.12)');
    bayGlow.addColorStop(0.62, 'rgba(72, 236, 255, 0.05)');
    bayGlow.addColorStop(1.0, 'rgba(8, 2, 22, 0)');
    ctx.fillStyle = bayGlow;
    ctx.fillRect(182, 290, 276, 70);

    // Outer neon pink glareshield lip + warm amber under-brow highlight + crisp cyan inner bezel
    ctx.strokeStyle = '#ff3ea8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 304);
    ctx.lineTo(178, 304);
    ctx.lineTo(188, 286);
    ctx.lineTo(452, 286);
    ctx.lineTo(462, 304);
    ctx.lineTo(UI_W, 304);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(116, 248, 255, 0.48)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(190, 288.5);
    ctx.lineTo(450, 288.5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(88, 243, 255, 0.85)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(192, 290.5);
    ctx.lineTo(448, 290.5);
    ctx.stroke();

    // Heavy machined seam grooves framing left, center & right cabinet bays
    ctx.strokeStyle = 'rgba(4, 1, 12, 0.94)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(179, 305);
    ctx.lineTo(179, UI_H);
    ctx.moveTo(461, 305);
    ctx.lineTo(461, UI_H);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(130, 244, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(180.5, 306);
    ctx.lineTo(180.5, UI_H);
    ctx.moveTo(459.5, 306);
    ctx.lineTo(459.5, UI_H);
    ctx.stroke();

    // Helper: machined dark anodized cabinet plate with inner bevel highlight & drop shadow
    const drawCabinetPlate = (x: number, y: number, w: number, h: number, borderCol: string) => {
      ctx.fillStyle = 'rgba(3, 1, 10, 0.72)';
      ctx.fillRect(x + 1, y + 1, w, h);
      ctx.fillStyle = '#09031c';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.fillRect(x + 1, y + 1, w - 2, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(x + 1, y + h - 2, w - 2, 1);
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    };

    // Helper: recessed corner screw with metallic head & cross slot
    const drawScrew = (x: number, y: number) => {
      ctx.fillStyle = '#050210';
      ctx.fillRect(x - 1, y - 1, 4, 4);
      ctx.fillStyle = '#4f4378';
      ctx.fillRect(x, y, 2, 2);
      ctx.fillStyle = '#9ef8ff';
      ctx.fillRect(x, y, 1, 1);
    };

    // 3. LEFT CONSOLE CABINET (x=10..176, y=308..356): Throttle + Ring Timer + Radar
    drawCabinetPlate(10, 308, 166, 48, 'rgba(76, 242, 255, 0.48)');
    // Vertical sub-bay divider grooves
    ctx.fillStyle = 'rgba(76, 242, 255, 0.24)';
    ctx.fillRect(80, 312, 1, 40);
    ctx.fillRect(128, 312, 1, 40);
    ctx.fillStyle = 'rgba(4, 1, 14, 0.85)';
    ctx.fillRect(81, 312, 1, 40);
    ctx.fillRect(129, 312, 1, 40);

    // Throttle sub-bay (x=14..78): top label row (312..319), lever track (322..343), bottom MIN/MAX (347..354)
    drawPixelText(ctx, 'THR', 16, 312, '#ff72cb', 1);
    ctx.fillStyle = '#04010d';
    ctx.fillRect(16, 322, 60, 22);
    ctx.strokeStyle = 'rgba(100, 188, 224, 0.26)';
    ctx.lineWidth = 1;
    ctx.strokeRect(16.5, 322.5, 59, 21);
    ctx.fillStyle = '#201042';
    ctx.fillRect(18, 332, 56, 2);
    drawPixelText(ctx, 'MIN', 16, 347, 'rgba(142, 249, 255, 0.56)', 1);
    drawPixelText(ctx, 'MAX', 76, 347, 'rgba(255, 114, 198, 0.72)', 1, 'right');

    // 4. RIGHT CONSOLE CABINET (x=464..630, y=308..356): 1980s Stereo & Course Deck
    drawCabinetPlate(464, 308, 166, 48, 'rgba(255, 79, 184, 0.54)');
    drawPixelText(ctx, 'RADIO', 470, 313, '#8ef9ff', 1);
    // Wide recessed station LCD display (fits FULL "NIGHTDRIVE 88.8" cleanly!)
    ctx.fillStyle = '#04010e';
    ctx.fillRect(470, 323, 118, 13);
    ctx.strokeStyle = 'rgba(76, 242, 255, 0.36)';
    ctx.lineWidth = 1;
    ctx.strokeRect(470.5, 323.5, 117, 12);
    // Subtle LCD screen inner scanline tint
    ctx.fillStyle = 'rgba(60, 242, 255, 0.06)';
    ctx.fillRect(471, 324, 116, 5);
    // Recessed equalizer well
    ctx.fillStyle = '#04010e';
    ctx.fillRect(592, 323, 32, 13);
    ctx.strokeStyle = 'rgba(255, 79, 184, 0.32)';
    ctx.strokeRect(592.5, 323.5, 31, 12);
    // Deck divider groove
    ctx.fillStyle = 'rgba(255, 79, 184, 0.24)';
    ctx.fillRect(468, 339, 158, 1);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(468, 340, 158, 1);

    // 5. Recessed beveled instrument rings in center bay & left console
    const bezelDefs: Array<[number, number, number, string]> = [
      [206, 321, 17.5, '#ff4fb8'], // KTS
      [248, 323, 14.2, '#4cf2ff'], // VSI
      [320, 317, 22.8, '#48f3ff'], // Artificial Horizon
      [392, 323, 14.2, '#4cf2ff'], // HDG
      [434, 321, 17.5, '#ff4fb8'], // ALT
      [104, 326, 12.2, 'rgba(255, 79, 184, 0.80)'], // Timer arc
      [151, 326, 13.2, 'rgba(72, 242, 255, 0.80)'],  // Radar scope
    ];
    for (const [bx, by, br, col] of bezelDefs) {
      // Deep drop cavity
      ctx.fillStyle = '#03010c';
      ctx.beginPath();
      ctx.arc(bx, by, br + 2.6, 0, Math.PI * 2);
      ctx.fill();
      // Brushed outer flange ring
      ctx.strokeStyle = 'rgba(130, 108, 192, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(bx, by, br + 2.0, 0, Math.PI * 2);
      ctx.stroke();
      // Subtle neon rim accent
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.52;
      ctx.beginPath();
      ctx.arc(bx, by, br + 1.0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Dedicated recessed LCD readout boxes beneath dials (clear gap from every bezel!)
    const lcdBoxes: Array<[number, number, number, number]> = [
      [188, 342, 36, 12], // KTS readout
      [234, 342, 28, 12], // VSI climb/sink readout
      [378, 342, 28, 12], // HDG readout
      [416, 342, 36, 12], // ALT readout
      [86, 342, 36, 11],  // TMR readout
      [135, 342, 32, 11], // RDR label
    ];
    for (const [lx, ly, lw, lh] of lcdBoxes) {
      ctx.fillStyle = '#04010e';
      ctx.fillRect(lx, ly, lw, lh);
      ctx.fillStyle = 'rgba(72, 240, 255, 0.05)';
      ctx.fillRect(lx + 1, ly + 1, lw - 2, 4);
      ctx.strokeStyle = 'rgba(110, 210, 240, 0.34)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, lw - 1, lh - 1);
    }

    // Center yoke mounting pedestal base
    ctx.fillStyle = '#13082e';
    ctx.beginPath();
    ctx.moveTo(298, UI_H);
    ctx.lineTo(306, 346);
    ctx.lineTo(334, 346);
    ctx.lineTo(342, UI_H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(76, 242, 255, 0.34)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Recessed panel hex screws on all cabinet plates
    const screws: Array<[number, number]> = [
      [186, 302], [186, 353], [296, 294], [344, 294], [452, 302], [452, 353],
      [4, 310], [4, 352], [634, 310], [634, 352],
    ];
    for (const [rx, ry] of screws) drawScrew(rx, ry);

    // Crisp etched static micro-labels in spacious dedicated slots (ZERO overlap!)
    drawPixelText(ctx, 'KTS', 206, 293, 'rgba(142, 249, 255, 0.86)', 1, 'center');
    drawPixelText(ctx, 'VSI', 248, 298, 'rgba(142, 249, 255, 0.82)', 1, 'center');
    drawPixelText(ctx, 'HDG', 392, 298, 'rgba(142, 249, 255, 0.82)', 1, 'center');
    drawPixelText(ctx, 'ALT', 434, 293, 'rgba(142, 249, 255, 0.86)', 1, 'center');
    drawPixelText(ctx, 'RDR', 151, 344, 'rgba(142, 249, 255, 0.86)', 1, 'center');

    return off;
  }

  // Blit cached static cabin shell + draw only dynamic reflections, gauges, timer, radar, LEDs & yoke!
  private renderCockpitDashboard(game: GameData, heading: number): void {
    const ctx = this.ctx;
    const plane = game.plane;
    const pitchPx = Math.max(-4, Math.min(4, Math.round(plane.pitch * 12)));
    const bankShift = Math.max(-4, Math.min(4, Math.round(this.visualRoll * 10)));

    ctx.save();

    // 1. Dynamic canopy glass reflection streaks reacting to neon city glow & ring-pass flash
    const flashBoost = Math.min(0.45, game.flashAlpha * 0.65);
    const cityPulse = 0.08 + 0.03 * Math.sin(game.time * 2.4 + heading * 2);
    ctx.save();
    ctx.strokeStyle = `rgba(156, 250, 255, ${cityPulse + flashBoost * 0.5})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(20 - bankShift * 0.4, 232);
    ctx.quadraticCurveTo(42, 272, 66, 303);
    ctx.moveTo(UI_W - 20 - bankShift * 0.4, 232);
    ctx.quadraticCurveTo(UI_W - 42, 272, UI_W - 66, 303);
    ctx.stroke();

    ctx.strokeStyle =
      game.flashAlpha > 0.04
        ? game.flashColor
        : `rgba(255, 118, 210, ${0.07 + 0.025 * Math.cos(game.time * 1.9)})`;
    ctx.globalAlpha = game.flashAlpha > 0.04 ? Math.min(0.42, game.flashAlpha * 0.6) : 1;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(32 - bankShift * 0.25, 248);
    ctx.quadraticCurveTo(54, 278, 82, 303);
    ctx.moveTo(UI_W - 32 - bankShift * 0.25, 248);
    ctx.quadraticCurveTo(UI_W - 54, 278, UI_W - 82, 303);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle =
      game.flashAlpha > 0.05
        ? 'rgba(255, 255, 255, 0.35)'
        : 'rgba(72, 240, 255, 0.16)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(10, 212);
    ctx.quadraticCurveTo(17, 258, 28, 304);
    ctx.moveTo(UI_W - 10, 212);
    ctx.quadraticCurveTo(UI_W - 17, 258, UI_W - 28, 304);
    ctx.stroke();

    // 2. Sculpted nose cowling & translucent spinning prop blur peeking above glareshield
    const cowlCx = 320 - bankShift;
    const cowlTop = 278 + Math.round(pitchPx * 0.45);
    ctx.save();
    const propSpin = game.time * (18 + plane.throttle * 34);
    const propAlpha = 0.06 + plane.throttle * 0.07;
    ctx.strokeStyle = `rgba(196, 252, 255, ${propAlpha})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cowlCx, cowlTop + 14, 72, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    ctx.strokeStyle = `rgba(255, 118, 206, ${propAlpha * 1.35})`;
    ctx.lineWidth = 2;
    const bladeAng = propSpin % Math.PI;
    if (Math.sin(bladeAng) > 0.2) {
      const bx = Math.cos(bladeAng) * 68;
      ctx.beginPath();
      ctx.moveTo(cowlCx - bx, cowlTop + 12);
      ctx.lineTo(cowlCx + bx, cowlTop + 12);
      ctx.stroke();
    }

    const cowlGrad = ctx.createLinearGradient(0, cowlTop, 0, 294);
    cowlGrad.addColorStop(0.0, '#3a1a74');
    cowlGrad.addColorStop(0.45, '#210e4a');
    cowlGrad.addColorStop(1.0, '#12062a');
    ctx.fillStyle = cowlGrad;
    ctx.beginPath();
    ctx.moveTo(cowlCx - 54, 292);
    ctx.quadraticCurveTo(cowlCx - 38, cowlTop, cowlCx, cowlTop - 1);
    ctx.quadraticCurveTo(cowlCx + 38, cowlTop, cowlCx + 54, 292);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ff4fb8';
    ctx.fillRect(cowlCx - 2, cowlTop, 4, 8);
    ctx.fillStyle = '#58f3ff';
    ctx.fillRect(cowlCx - 1, cowlTop + 1, 2, 6);
    ctx.fillStyle = '#090318';
    ctx.fillRect(cowlCx - 26, cowlTop + 4, 14, 2);
    ctx.fillRect(cowlCx + 12, cowlTop + 4, 14, 2);
    ctx.strokeStyle = 'rgba(255, 79, 184, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cowlCx - 48, 290);
    ctx.quadraticCurveTo(cowlCx - 34, cowlTop, cowlCx, cowlTop - 1);
    ctx.quadraticCurveTo(cowlCx + 34, cowlTop, cowlCx + 48, 290);
    ctx.stroke();
    ctx.restore();

    // 3. Blit cached static cabinet shell at crisp 960x540 in ONE draw call
    ctx.drawImage(this.cockpitStaticCanvas, 0, 0, BUF_W, BUF_H);

    // Subtle warning ambient wash under center glareshield on stall or low timer
    const blinkFast = Math.sin(game.time * 12) > 0;
    const isStall = plane.speed < FLIGHT.STALL_SPEED + 14;
    const isLow = plane.z < 52 && game.mode === 'PLAYING';
    const lowTimer = !game.isFreeMode && game.timeLeft < 10;
    if ((isStall || lowTimer) && blinkFast) {
      ctx.fillStyle = 'rgba(255, 52, 160, 0.08)';
      ctx.fillRect(184, 291, 272, 12);
    }

    // 4. Center bay instruments — clean analog faces + etched headers + recessed LCD readouts!
    this.drawAirspeedGauge(206, 321, 16, plane.speed);
    const rawVz = plane.vz || Math.sin(plane.pitch) * plane.speed;
    const vsiNorm = Math.max(-1, Math.min(1, rawVz / 95));
    this.drawVsiGauge(248, 323, 13, vsiNorm);
    const vsiNum = Math.max(-99, Math.min(99, Math.round(rawVz)));
    const vsiStr = vsiNum === 0 ? '00' : `${vsiNum > 0 ? '+' : '-'}${String(Math.abs(vsiNum)).padStart(2, '0')}`;
    drawPixelText(ctx, vsiStr, 248, 345, vsiNum >= 0 ? PAL.TEXT_CYAN : PAL.TEXT_PINK, 1, 'center');
    this.drawArtificialHorizon(320, 317, 21, plane.pitch, this.visualRoll);
    this.drawCompassRose(392, 323, 13, heading);
    this.drawAltimeterGauge(434, 321, 16, plane.z * 3);

    // Crisp subtle glass glare highlight arcs across dials
    ctx.strokeStyle = 'rgba(220, 252, 255, 0.18)';
    ctx.lineWidth = 1.2;
    for (const [gx, gy, gr] of [
      [206, 321, 13.5],
      [248, 323, 10.5],
      [320, 317, 17.8],
      [392, 323, 10.5],
      [434, 321, 13.5],
      [104, 326, 9.2],
      [151, 326, 10.2],
    ] as Array<[number, number, number]>) {
      ctx.beginPath();
      ctx.arc(gx, gy, gr, Math.PI * 1.12, Math.PI * 1.56);
      ctx.stroke();
    }

    // 5. Spacious 24x11px annunciator warning lamps (4px vertical gaps, 3.5px side padding!)
    const isClimbing = vsiNorm > 0.22;
    this.drawAnnunciator(266, 297, 'STL', isStall && blinkFast, '#ff3ea8');
    this.drawAnnunciator(266, 312, 'LOW', isLow && blinkFast, '#ff56bc');
    this.drawAnnunciator(266, 327, 'TMR', lowTimer && blinkFast, '#ff3ea8');

    this.drawAnnunciator(350, 297, 'CLM', isClimbing, '#4cf2ff');
    this.drawAnnunciator(350, 312, game.isFreeMode ? 'FRE' : 'CRS', true, game.isFreeMode ? '#4cf2ff' : '#ff68c4');
    this.drawAnnunciator(350, 327, 'EDG', game.isNearEdge && blinkFast, '#ff3ea8');

    // 6. LEFT CONSOLE: Throttle quadrant, Ring Timer, and Radar
    const thrNorm = Math.max(0, Math.min(1, plane.throttle));
    drawPixelText(ctx, `${Math.round(thrNorm * 100)}%`, 76, 312, PAL.TEXT_CYAN, 1, 'right');

    const thrX = Math.round(22 + thrNorm * 48);
    for (let i = 0; i < 6; i++) {
      const tx = 19 + i * 9;
      const lit = tx + 3 <= thrX;
      ctx.fillStyle = lit ? (i >= 5 ? '#ff3ea8' : i >= 3 ? '#ff72c9' : '#4cf2ff') : '#21103d';
      ctx.fillRect(tx, 326, 7, 4);
      ctx.fillRect(tx, 337, 7, 4);
    }
    // Chunky 3D-shaded sliding throttle lever T-handle (stays strictly inside recessed track!)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(thrX - 3, 325, 8, 19);
    ctx.fillStyle = '#ff3ea8';
    ctx.fillRect(thrX - 4, 324, 8, 18);
    ctx.fillStyle = '#ffb8e4';
    ctx.fillRect(thrX - 3, 325, 6, 3);
    ctx.fillStyle = '#58f3ff';
    ctx.fillRect(thrX - 2, 332, 4, 2);

    this.drawRingTimerGauge(104, 326, 11, game);
    this.drawMiniRadar(151, 326, 12, game, heading);

    // 7. RIGHT CONSOLE: Tactile station buttons, full-width LCD, live 6-bar EQ & course strip
    for (let i = 0; i < 3; i++) {
      const on = i === game.radio.stationIndex;
      const bx = 514 + i * 12;
      ctx.fillStyle = on ? '#28104a' : '#120728';
      ctx.fillRect(bx, 312, 9, 8);
      ctx.strokeStyle = on ? '#ff4fb8' : 'rgba(110, 88, 152, 0.48)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, 312.5, 8, 7);
      ctx.fillStyle = on ? '#ff64c4' : '#322052';
      ctx.fillRect(bx + 2, 314, 5, 2);
      if (on) {
        ctx.fillStyle = '#e8ffff';
        ctx.fillRect(bx + 3, 317, 3, 1);
      }
    }
    const chLabel = game.radio.muted ? 'MUTE' : `CH${game.radio.stationIndex + 1}`;
    drawPixelText(ctx, chLabel, 623, 313, game.radio.muted ? PAL.TEXT_PINK : PAL.TEXT_CYAN, 1, 'right');

    const deckTag = game.radio.muted ? 'AUDIO MUTED' : game.radio.name;
    drawPixelText(ctx, deckTag, 476, 326, game.radio.muted ? PAL.TEXT_PINK : PAL.TEXT_CYAN, 1);

    for (let i = 0; i < 6; i++) {
      const h = game.radio.muted
        ? 1
        : Math.max(2, Math.min(9, Math.round(5 + Math.sin(game.time * (8.5 + i * 2.1) + i * 1.4) * 4)));
      ctx.fillStyle = i % 2 === 0 ? '#4cf2ff' : '#ff52b8';
      ctx.fillRect(594 + i * 5, 334 - h, 3, h);
    }

    if (game.isFreeMode) {
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#4cf2ff' : '#ff52b8';
        ctx.fillRect(470 + i * 9, 344, 7, 6);
      }
      drawPixelText(ctx, 'FREE', 623, 344, PAL.TEXT_CYAN, 1, 'right');
    } else {
      const prog = Math.round((game.ringsPassed / FLIGHT.TOTAL_RINGS) * 12);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = i < prog ? '#4cf2ff' : '#210e3d';
        ctx.fillRect(470 + i * 9, 344, 7, 6);
        if (i < prog) {
          ctx.fillStyle = '#c8ffff';
          ctx.fillRect(471 + i * 9, 345, 5, 1);
        }
      }
      drawPixelText(ctx, `${game.ringsPassed}/${FLIGHT.TOTAL_RINGS}`, 623, 344, PAL.TEXT_PINK, 1, 'right');
    }

    // 8. Articulated control yoke / stick grip tilting with roll & pitch (clears AH bezel!)
    const stickX = Math.round(320 + this.visualRoll * 16);
    const stickY = Math.round(353 - plane.pitch * 4);
    ctx.save();
    ctx.translate(stickX, stickY);
    ctx.rotate(this.visualRoll * 0.52);
    ctx.fillStyle = '#0d0420';
    ctx.fillRect(-5, 0, 10, 16);
    ctx.fillStyle = '#1e0d42';
    ctx.fillRect(-16, -2, 32, 5);
    ctx.fillRect(-17, -6, 5, 9);
    ctx.fillRect(12, -6, 5, 9);
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1;
    ctx.strokeRect(-16, -2, 32, 5);
    ctx.fillStyle = '#4cf2ff';
    ctx.fillRect(-2, -1, 4, 2);
    ctx.restore();

    ctx.restore();
  }

  private drawRingTimerGauge(cx: number, cy: number, r: number, game: GameData): void {
    const ctx = this.ctx;
    const isFree = game.isFreeMode;
    const maxRef = 45;
    const norm = isFree ? 1 : Math.max(0, Math.min(1, game.timeLeft / maxRef));
    const low = !isFree && game.timeLeft < 10;
    const accent = low ? '#ff3ea8' : '#4cf2ff';

    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Clean analog countdown sweep (NO text inside circle colliding with needle!)
    ctx.strokeStyle = low ? '#ff2a70' : '#4cf2ff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2.6, -Math.PI * 0.5, -Math.PI * 0.5 + norm * Math.PI * 2);
    ctx.stroke();

    if (!isFree) {
      const ang = -Math.PI * 0.5 + norm * Math.PI * 2;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * (r - 3.5), cy + Math.sin(ang) * (r - 3.5));
      ctx.stroke();
    }
    ctx.fillStyle = accent;
    ctx.fillRect(cx - 1, cy - 1, 2, 2);

    // Crisp digital readout safely centered inside dedicated LCD well below dial!
    const label = isFree ? 'INF' : `${String(Math.max(0, Math.ceil(game.timeLeft))).padStart(2, '0')}S`;
    drawPixelText(ctx, label, cx, 344, low ? PAL.TEXT_PINK_BRIGHT : PAL.TEXT_CYAN, 1, 'center');
  }

  private drawMiniRadar(cx: number, cy: number, r: number, game: GameData, heading: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#041224';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.clip();

    ctx.strokeStyle = 'rgba(72, 240, 255, 0.24)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.52, 0, Math.PI * 2);
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    const sweep = (game.time * 2.2) % (Math.PI * 2);
    ctx.strokeStyle = 'rgba(82, 244, 255, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweep) * r, cy + Math.sin(sweep) * r);
    ctx.stroke();

    const fwdX = Math.sin(heading);
    const fwdY = -Math.cos(heading);
    const rightX = Math.cos(heading);
    const rightY = Math.sin(heading);
    const radarRange = 5400;

    for (const bl of game.balloons) {
      if (!bl.active || bl.collected) continue;
      const dx = bl.x - game.plane.x;
      const dy = bl.y - game.plane.y;
      const d = Math.hypot(dx, dy);
      if (d > radarRange * 1.15) continue;
      const f = (dx * fwdX + dy * fwdY) / radarRange;
      const s = (dx * rightX + dy * rightY) / radarRange;
      const rad = Math.min(r - 2.5, Math.hypot(f, s) * (r - 2));
      const ang = Math.atan2(-f, s);
      ctx.fillStyle = '#ff6bc8';
      ctx.fillRect(Math.round(cx + Math.cos(ang) * rad - 1), Math.round(cy + Math.sin(ang) * rad - 1), 2, 2);
    }

    if (!game.isFreeMode && game.currentRingIndex < game.rings.length) {
      const target = game.rings[game.currentRingIndex];
      const dx = target.x - game.plane.x;
      const dy = target.y - game.plane.y;
      const f = dx * fwdX + dy * fwdY;
      const s = dx * rightX + dy * rightY;
      const dist = Math.hypot(f, s);
      const frac = Math.min(1, dist / radarRange);
      const bx = cx + (s / (dist || 1)) * frac * (r - 2.5);
      const by = cy - (f / (dist || 1)) * frac * (r - 2.5);
      ctx.fillStyle = target.kind === 'pink' ? '#ff4fb8' : '#5cf5ff';
      ctx.beginPath();
      ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(Math.round(bx - 0.7), Math.round(by - 0.7), 1.4, 1.4);
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, cy - 1, 2, 2);
    ctx.restore();

    ctx.strokeStyle = '#4cf2ff';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  private drawAnnunciator(x: number, y: number, label: string, active: boolean, col: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = active ? '#1e0a3c' : '#0a0318';
    ctx.fillRect(x, y, 24, 11);
    ctx.strokeStyle = active ? col : 'rgba(92, 66, 138, 0.42)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, 23, 10);
    drawPixelText(ctx, label, x + 12, y + 2, active ? col : '#4a356e', 1, 'center');
  }

  private drawAirspeedGauge(cx: number, cy: number, r: number, speed: number): void {
    const ctx = this.ctx;
    const kts = speedToKnots(speed);
    const stallKts = speedToKnots(FLIGHT.STALL_SPEED);
    const v = Math.max(0, Math.min(1, (kts - 40) / 135));
    const stallEnd = Math.max(0.05, Math.min(1, (stallKts - 40) / 135));

    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 56, 152, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2.6, Math.PI * 0.78, Math.PI * 0.78 + stallEnd * Math.PI * 1.44);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(76, 242, 255, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2.6, Math.PI * 0.78 + stallEnd * Math.PI * 1.44, Math.PI * 2.22);
    ctx.stroke();

    ctx.strokeStyle = '#8ef9ff';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI * 0.78 + (i / 8) * Math.PI * 1.44;
      const inR = i % 2 === 0 ? r - 5.2 : r - 3.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inR, cy + Math.sin(a) * inR);
      ctx.lineTo(cx + Math.cos(a) * (r - 1.2), cy + Math.sin(a) * (r - 1.2));
      ctx.stroke();
    }

    const ang = Math.PI * 0.78 + v * Math.PI * 1.44;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 4.2), cy + Math.sin(ang) * (r - 4.2));
    ctx.stroke();
    ctx.fillStyle = '#ff52b8';
    ctx.fillRect(cx - 2, cy - 2, 4, 4);

    // Clean numeric airspeed centered inside recessed LCD well below dial (ZERO collision with ticks!)
    drawPixelText(ctx, `${kts}K`, cx, 345, PAL.TEXT_CYAN, 1, 'center');
  }

  private drawVsiGauge(cx: number, cy: number, r: number, normClimb: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4cf2ff';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.strokeStyle = '#ff7ad0';
    ctx.lineWidth = 1;
    for (let i = -3; i <= 3; i++) {
      const a = Math.PI + i * 0.42;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 3.5), cy + Math.sin(a) * (r - 3.5));
      ctx.lineTo(cx + Math.cos(a) * (r - 1.2), cy + Math.sin(a) * (r - 1.2));
      ctx.stroke();
    }
    const ang = Math.PI - normClimb * 1.26;
    ctx.strokeStyle = normClimb >= 0 ? '#58f3ff' : '#ff52b8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 3.2), cy + Math.sin(ang) * (r - 3.2));
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, cy - 1, 2, 2);
  }

  private drawArtificialHorizon(cx: number, cy: number, r: number, pitch: number, roll: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#180c4a';
    ctx.fill();
    ctx.clip();

    ctx.translate(cx, cy);
    ctx.rotate(-roll);
    const pOff = Math.round(pitch * 24);

    ctx.fillStyle = '#241468';
    ctx.fillRect(-r - 4, -r - 4, r * 2 + 8, r + 4 + pOff);
    ctx.fillStyle = '#5e145e';
    ctx.fillRect(-r - 4, pOff, r * 2 + 8, r + 12);

    ctx.fillStyle = '#ff6ad0';
    ctx.fillRect(-r - 4, pOff - 1, r * 2 + 8, 2);

    ctx.fillStyle = '#8ef9ff';
    for (const step of [-14, -7, 7, 14]) {
      const w = Math.abs(step) === 7 ? 9 : 5;
      ctx.fillRect(-w, pOff + step, w * 2, 1);
    }
    ctx.restore();

    ctx.strokeStyle = '#48f3ff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#ff6ac8';
    ctx.lineWidth = 1;
    for (const deg of [-45, -30, -15, 0, 15, 30, 45]) {
      const a = -Math.PI / 2 + (deg * Math.PI) / 180;
      const inR = deg === 0 ? r - 4.5 : r - 2.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inR, cy + Math.sin(a) * inR);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }

    ctx.fillStyle = '#ffd6f2';
    ctx.fillRect(cx - 11, cy, 7, 2);
    ctx.fillRect(cx + 4, cy, 7, 2);
    ctx.fillRect(cx - 2, cy - 1, 4, 3);
    ctx.fillStyle = '#4cf2ff';
    ctx.fillRect(cx - 1, cy, 2, 1);
  }

  private drawCompassRose(cx: number, cy: number, r: number, heading: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#4cf2ff';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Pure clean rotating compass rose needle + 8 ticks (NO overlapping letters over numbers!)
    for (let i = 0; i < 8; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 4 - heading;
      const inR = i % 2 === 0 ? r - 4 : r - 2.5;
      ctx.strokeStyle = i === 0 ? '#ff4fb8' : '#7ef9ff';
      ctx.lineWidth = i === 0 ? 1.5 : 0.9;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inR, cy + Math.sin(a) * inR);
      ctx.lineTo(cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1));
      ctx.stroke();
    }

    // Rotating North pointer diamond needle
    const nAng = -Math.PI / 2 - heading;
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(nAng) * (r - 3.5), cy + Math.sin(nAng) * (r - 3.5));
    ctx.stroke();
    ctx.strokeStyle = '#8ef9ff';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - Math.cos(nAng) * (r - 4.5), cy - Math.sin(nAng) * (r - 4.5));
    ctx.stroke();

    // Top fixed lubber notch & center hub
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, cy - r, 2, 2);
    ctx.fillRect(cx - 1, cy - 1, 2, 2);

    // Crisp digital heading readout centered inside dedicated recessed LCD well below!
    const deg = Math.round((((heading * 180) / Math.PI) % 360 + 360) % 360);
    drawPixelText(ctx, String(deg).padStart(3, '0'), cx, 345, PAL.TEXT_PINK, 1, 'center');
  }

  private drawAltimeterGauge(cx: number, cy: number, r: number, altFt: number): void {
    const ctx = this.ctx;
    const clampedAlt = Math.max(0, altFt);
    const hundredsAng = -Math.PI / 2 + ((clampedAlt % 1000) / 1000) * Math.PI * 2;
    const thousandsAng = -Math.PI / 2 + ((clampedAlt % 10000) / 10000) * Math.PI * 2;

    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.strokeStyle = '#8ef9ff';
    ctx.lineWidth = 1;
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 4.4), cy + Math.sin(a) * (r - 4.4));
      ctx.lineTo(cx + Math.cos(a) * (r - 1.2), cy + Math.sin(a) * (r - 1.2));
      ctx.stroke();
    }

    ctx.strokeStyle = '#ff52b8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(thousandsAng) * (r - 7.5), cy + Math.sin(thousandsAng) * (r - 7.5));
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hundredsAng) * (r - 3.4), cy + Math.sin(hundredsAng) * (r - 3.4));
    ctx.stroke();

    ctx.fillStyle = '#4cf2ff';
    ctx.fillRect(cx - 2, cy - 2, 4, 4);

    // Clean digital altitude centered inside recessed LCD well below dial!
    drawPixelText(ctx, `${Math.round(clampedAlt)}F`, cx, 345, PAL.TEXT_CYAN, 1, 'center');
  }

  // Authentic chamfered-corner pixel-art neon arcade HUD frame
  private drawHudBox(x: number, y: number, w: number, h: number, borderCol: string, bgAlpha = 0.84): void {
    const ctx = this.ctx;
    ctx.save();
    chamferRectPath(ctx, x + 2, y + 2, w, h, 4);
    ctx.fillStyle = 'rgba(4, 1, 14, 0.55)';
    ctx.fill();

    chamferRectPath(ctx, x, y, w, h, 4);
    ctx.fillStyle = `rgba(9, 3, 26, ${bgAlpha})`;
    ctx.fill();
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Subtle crisp inner pixel highlight line along top edge
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(Math.round(x + 5), Math.round(y + 2), Math.round(w - 10), 1);
    ctx.restore();
  }

  private renderHUD(game: GameData, heading: number): void {
    const ctx = this.ctx;
    const plane = game.plane;
    const deg = Math.round((((heading * 180) / Math.PI) % 360 + 360) % 360);
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const cardinal = dirs[Math.round(deg / 45) % 8];

    // TOP-LEFT heading & clickable live radio switcher box (R / 1-3 / click while flying — never pauses!)
    const radioFlash = game.radio.bannerTimer > 2.2;
    this.drawHudBox(10, 8, 190, 34, radioFlash ? '#ff4fb8' : '#46f2ff');
    drawPixelText(ctx, `${String(deg).padStart(3, '0')} ${cardinal}`, 18, 14, PAL.TEXT_CYAN, 1);
    for (let i = 0; i < 3; i++) {
      const dx = 158 + i * 11;
      const active = i === game.radio.stationIndex;
      ctx.fillStyle = active ? '#ff52b8' : 'rgba(70, 242, 255, 0.35)';
      ctx.fillRect(dx, active ? 14 : 15, active ? 6 : 4, active ? 6 : 4);
    }
    const radioLabel = game.radio.muted ? `${game.radio.name} [M]` : game.radio.name;
    drawPixelText(
      ctx,
      radioLabel,
      18,
      27,
      game.radio.muted ? PAL.TEXT_PINK : radioFlash ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT,
      1,
    );
    drawPixelText(ctx, '[R]', 192, 27, PAL.TEXT_CYAN, 1, 'right');

    // TOP-RIGHT timer & score box (or Free Explore neutral flight readout — no district labels)
    if (game.isFreeMode) {
      this.drawHudBox(UI_W - 166, 8, 156, 34, '#46f2ff');
      drawPixelText(ctx, 'FREE EXPLORE', UI_W - 158, 14, PAL.TEXT_CYAN, 1);
      drawPixelText(ctx, `KTS ${speedToKnots(plane.speed)}  ALT ${Math.round(plane.z * 3)}`, UI_W - 158, 27, PAL.TEXT_PINK_BRIGHT, 1);
    } else {
      const lowTime = game.timeLeft <= 10;
      const timerFlash = lowTime && Math.sin(game.time * 14) > 0;
      this.drawHudBox(UI_W - 154, 8, 144, 34, '#ff4fb8');
      drawPixelText(ctx, 'TIME', UI_W - 146, 14, PAL.TEXT_PINK, 1);
      drawPixelText(
        ctx,
        `${game.timeLeft.toFixed(1).padStart(4, '0')}S`,
        UI_W - 18,
        14,
        timerFlash ? PAL.TEXT_PINK_BRIGHT : lowTime ? PAL.TEXT_PINK : PAL.TEXT_CYAN,
        1,
        'right',
      );
      drawPixelText(ctx, 'SCORE', UI_W - 146, 27, PAL.TEXT_CYAN, 1);
      drawPixelText(ctx, `${String(game.score).padStart(5, '0')}`, UI_W - 18, 27, PAL.TEXT_PINK, 1, 'right');
    }

    // Top-center subtle pixel compass ticks
    for (let i = -4; i <= 4; i++) {
      const tx = Math.round(UI_W / 2 + i * 18 - ((deg % 15) / 15) * 18);
      if (tx < 210 || tx > UI_W - 178) continue;
      ctx.fillStyle = i === 0 ? '#ff52b8' : 'rgba(70, 242, 255, 0.72)';
      ctx.fillRect(tx, 9, i === 0 ? 2 : 1, i === 0 ? 7 : 4);
    }

    // UPPER-RIGHT ring counter & combo box
    if (!game.isFreeMode) {
      this.drawHudBox(UI_W - 122, 48, 112, 32, '#46f2ff');
      drawPixelText(ctx, `RING ${game.ringsPassed}/${FLIGHT.TOTAL_RINGS}`, UI_W - 114, 54, PAL.TEXT_CYAN, 1);
      drawPixelText(
        ctx,
        game.combo > 1 ? `COMBO X${game.combo}` : `BEST ${game.best.score}`,
        UI_W - 114,
        66,
        game.combo > 1 ? PAL.TEXT_PINK_BRIGHT : PAL.TEXT_PINK,
        1,
      );
    }

    // BOTTOM-LEFT speed & altitude box (clears raised y=304 side console lip!)
    this.drawHudBox(10, 264, 92, 34, '#ff4fb8');
    drawPixelText(ctx, `KTS ${speedToKnots(plane.speed)}`, 18, 271, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `ALT ${Math.round(plane.z * 3)}`, 18, 283, PAL.TEXT_PINK, 1);

    // Next-ring pulsing dot-trail tracker & miss countdown
    const activeRing = game.isFreeMode ? undefined : game.rings[game.currentRingIndex];
    if (activeRing && game.mode === 'PLAYING') {
      const rp = this.project(activeRing.x, activeRing.y, activeRing.z);
      const dx = activeRing.x - plane.x;
      const dy = activeRing.y - plane.y;
      const dist = Math.round(Math.hypot(dx, dy) * 0.25);
      const worldAngle = Math.atan2(dx, -dy);
      let rel = worldAngle - heading;
      while (rel > Math.PI) rel -= Math.PI * 2;
      while (rel < -Math.PI) rel += Math.PI * 2;

      const offScreen = !rp.ok || rp.x < 38 || rp.x > UI_W - 38 || rp.y < 46 || rp.y > 280;
      const ax = UI_W / 2;
      const ay = 30;

      if (game.isOffTrack) {
        this.drawDotTrailIndicator(ax, ay, rel, 15, game.time, true);
        const remain = Math.max(0, FLIGHT.MISS_TELEPORT_TIME - game.missedTimer);
        drawPixelTextOutlined(ctx, `RETURN ${remain.toFixed(1)}S`, ax, 48, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
        const bw = 94;
        ctx.fillStyle = '#0a041c';
        ctx.fillRect(ax - bw / 2, 59, bw, 6);
        ctx.strokeStyle = '#ff4fb8';
        ctx.lineWidth = 1;
        ctx.strokeRect(ax - bw / 2, 59, bw, 6);
        ctx.fillStyle = '#4cf2ff';
        ctx.fillRect(ax - bw / 2 + 1, 60, Math.round(Math.max(0, (bw - 2) * (remain / FLIGHT.MISS_TELEPORT_TIME))), 4);
      } else if (offScreen || Math.abs(rel) > 0.25) {
        this.drawDotTrailIndicator(ax, ay, rel, 12, game.time, false);
        drawPixelTextOutlined(ctx, `${dist}M`, ax, 45, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
      } else {
        drawPixelTextOutlined(ctx, `${dist}M`, ax, 22, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
      }
    }

    // Strictly non-overlapping vertical layout for centered alerts & score popups!
    const isStallNow = game.mode === 'PLAYING' && plane.speed < FLIGHT.STALL_SPEED;
    const isEdgeNow = game.mode === 'PLAYING' && game.isNearEdge;
    let centerCursorY = game.mode === 'TAKEOFF' ? 140 : game.isOffTrack ? 70 : 62;

    if (isStallNow) {
      const flash = Math.sin(game.time * 16) > -0.1;
      const sx = UI_W / 2;
      this.drawHudBox(sx - 64, centerCursorY, 128, 19, flash ? '#ff3ea8' : '#46f2ff');
      drawPixelText(
        ctx,
        'STALL! HOLD W',
        sx,
        centerCursorY + 6,
        flash ? PAL.TEXT_PINK_BRIGHT : PAL.TEXT_CYAN,
        1,
        'center',
      );
      centerCursorY += 23;
    }

    if (isEdgeNow) {
      const flash = Math.sin(game.time * 12) > -0.15;
      const ex = UI_W / 2;
      this.drawHudBox(ex - 68, centerCursorY, 136, 18, flash ? '#46f2ff' : '#ff4fb8');
      drawPixelText(
        ctx,
        game.edgeWarning || 'TURNING BACK',
        ex,
        centerCursorY + 6,
        flash ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT,
        1,
        'center',
      );
      centerCursorY += 22;
    }

    const popupBaseY = centerCursorY + 4;
    for (const pop of game.popups) {
      const a = Math.min(1, (pop.life / pop.maxLife) * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      const pScale = pop.scale >= 2 ? 2 : 1;
      drawPixelTextOutlined(
        ctx,
        pop.text,
        UI_W / 2,
        popupBaseY + pop.yOffset * 1.2,
        pop.color,
        PAL.BLACK,
        pScale,
        'center',
      );
      if (pop.subtext) {
        drawPixelTextOutlined(
          ctx,
          pop.subtext,
          UI_W / 2,
          popupBaseY + pop.yOffset * 1.2 + pScale * 9 + 2,
          pop.subColor ?? PAL.TEXT_CYAN,
          PAL.BLACK,
          1,
          'center',
        );
      }
      ctx.restore();
    }

    // Lower-center radio DJ ticker (kept cleanly clear above center glareshield & beside KTS/ALT box)
    if (game.mode !== 'PAUSED' && game.radio.djTimer > 0 && game.radio.djLine) {
      const a = Math.min(0.94, game.radio.djTimer * 1.4);
      ctx.save();
      ctx.globalAlpha = a;
      const w = Math.min(410, measurePixelText(game.radio.djLine, 1) + 20);
      this.drawHudBox(Math.round(UI_W / 2 - w / 2), 258, w, 19, '#ff4fb8');
      drawPixelText(ctx, game.radio.djLine, UI_W / 2, 264, PAL.TEXT_PINK_BRIGHT, 1, 'center');
      ctx.restore();
    }

    // Crisp Salty speech bubble anchored neatly above his pixel perch (clears head crest & DJ ticker!)
    if (game.mode !== 'PAUSED' && game.salty.timer > 0 && game.salty.line) {
      const text = game.salty.line;
      const tw = Math.min(248, measurePixelText(text, 1) + 18);
      const bx = UI_W - tw - 10;
      const by = 228;
      this.drawHudBox(bx, by, tw, 19, '#46f2ff');
      ctx.fillStyle = '#46f2ff';
      ctx.fillRect(556, by + 19, 2, 8);
      drawPixelText(ctx, text, bx + 9, by + 6, game.salty.color, 1);
    }

    if (game.mode === 'PLAYING' && game.timeLeft <= 7) {
      const pulse = 0.16 + Math.max(0, Math.sin(game.time * 10)) * 0.24;
      ctx.save();
      ctx.globalAlpha = pulse;
      ctx.strokeStyle = '#ff3ea8';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, UI_W - 4, UI_H - 4);
      ctx.restore();
    }

    if (game.mode === 'TAKEOFF') {
      drawPixelTitle(ctx, 'TAKEOFF!', UI_W / 2, 82, 4, 'center');
      drawPixelTextOutlined(ctx, 'MOUSE OR ARROWS TO STEER', UI_W / 2, 122, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
    }
  }

  // Subtle pulsing pixel dot-trail ring tracker (zero arrows/chevrons)
  private drawDotTrailIndicator(
    cx: number,
    cy: number,
    relAngle: number,
    span: number,
    time: number,
    urgent: boolean,
  ): void {
    const ctx = this.ctx;
    const speed = urgent ? 10 : 6;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(relAngle);
    for (let i = 0; i < 5; i++) {
      const t = i / 4;
      const yPos = Math.round(span * 0.65 - t * span * 1.45);
      const pulse = Math.sin(time * speed - i * 0.9) > 0;
      const sz = i === 4 ? (pulse ? 4 : 3) : pulse ? 3 : 2;
      const half = Math.floor(sz * 0.5);
      ctx.globalAlpha = pulse ? 0.9 : 0.4;
      ctx.fillStyle = urgent && i === 4 && pulse ? '#ffffff' : i % 2 === 0 ? '#8ef9ff' : '#ff72c9';
      ctx.fillRect(-half, yPos - half, sz, sz);
    }
    ctx.restore();
  }

  // Crisp pixel-art padlock icon drawn strictly in neon pink & cyan palette
  private drawPixelLockIcon(x: number, y: number, unlocked: boolean): void {
    const ctx = this.ctx;
    const shackleCol = unlocked ? PAL.TEXT_CYAN : PAL.TEXT_PINK_DIM;
    const bodyCol = unlocked ? PAL.TEXT_CYAN : PAL.TEXT_PINK;
    const keyCol = '#090318';
    const ix = Math.round(x);
    const iy = Math.round(y);
    // Shackle arch (open slightly when unlocked)
    ctx.fillStyle = shackleCol;
    if (unlocked) {
      ctx.fillRect(ix + 2, iy, 5, 1);
      ctx.fillRect(ix + 2, iy + 1, 1, 3);
      ctx.fillRect(ix + 6, iy + 1, 1, 1);
    } else {
      ctx.fillRect(ix + 2, iy, 5, 1);
      ctx.fillRect(ix + 2, iy + 1, 1, 3);
      ctx.fillRect(ix + 6, iy + 1, 1, 3);
    }
    // Padlock body
    ctx.fillStyle = bodyCol;
    ctx.fillRect(ix + 1, iy + 4, 7, 6);
    // Keyhole pixel cutout
    ctx.fillStyle = keyCol;
    ctx.fillRect(ix + 4, iy + 6, 1, 2);
  }

  private renderTitleOverlay(game: GameData): void {
    const ctx = this.ctx;
    const pulse = Math.sin(game.time * 4.5) > -0.2;
    const unlocked = game.best.cleared === true;

    // Subtle upper & lower edge scrims so the title & menu pop without obscuring the panoramic skyline
    const topScrim = ctx.createLinearGradient(0, 0, 0, 108);
    topScrim.addColorStop(0.0, 'rgba(6, 2, 18, 0.62)');
    topScrim.addColorStop(1.0, 'rgba(6, 2, 18, 0)');
    ctx.fillStyle = topScrim;
    ctx.fillRect(0, 0, UI_W, 108);

    const botScrim = ctx.createLinearGradient(0, 212, 0, UI_H);
    botScrim.addColorStop(0.0, 'rgba(6, 2, 18, 0)');
    botScrim.addColorStop(0.45, 'rgba(6, 2, 18, 0.52)');
    botScrim.addColorStop(1.0, 'rgba(6, 2, 18, 0.86)');
    ctx.fillStyle = botScrim;
    ctx.fillRect(0, 212, UI_W, UI_H - 212);

    // Top-left interactive radio station & mute preview controls
    const rBtn = UI_BOUNDS.titleRadioBtn;
    const radioActive = game.radio.bannerTimer > 2.2;
    this.drawHudBox(rBtn.x1, rBtn.y1, rBtn.x2 - rBtn.x1, rBtn.y2 - rBtn.y1, radioActive ? '#ff4fb8' : '#46f2ff', 0.84);
    drawPixelText(ctx, game.radio.name, rBtn.x1 + 8, rBtn.y1 + 6, game.radio.muted ? PAL.TEXT_PINK_DIM : PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, '[R] STATION', rBtn.x1 + 8, rBtn.y1 + 17, PAL.TEXT_PINK, 1);
    // Live tiny 3-bar equalizer animating cleanly inside the radio card
    for (let i = 0; i < 3; i++) {
      const h = game.radio.muted ? 2 : 3 + Math.round(Math.abs(Math.sin(game.time * (6 + i * 2.1) + i)) * 9);
      ctx.fillStyle = i === 1 ? '#ff4fb8' : '#58f3ff';
      ctx.fillRect(rBtn.x2 - 22 + i * 5, rBtn.y1 + 21 - h, 3, h);
    }

    const mBtn = UI_BOUNDS.titleMuteBtn;
    this.drawHudBox(mBtn.x1, mBtn.y1, mBtn.x2 - mBtn.x1, mBtn.y2 - mBtn.y1, game.radio.muted ? '#ff4fb8' : '#3eb6c9', 0.82);
    drawPixelText(ctx, game.radio.muted ? '[M] MUTED' : '[M] AUDIO', mBtn.x1 + (mBtn.x2 - mBtn.x1) / 2, mBtn.y1 + 5, game.radio.muted ? PAL.TEXT_PINK_BRIGHT : PAL.TEXT_CYAN, 1, 'center');

    // Top-right crisp Pilot Record card (clear 30px margin from centered scale-5 title)
    this.drawHudBox(UI_W - 142, 10, 132, 42, unlocked ? '#46f2ff' : '#ff4fb8', 0.84);
    drawPixelText(ctx, unlocked ? 'COURSE CLEARED' : 'BEST RECORD', UI_W - 134, 16, unlocked ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT, 1);
    drawPixelText(ctx, `${String(game.best.score).padStart(5, '0')}`, UI_W - 18, 27, PAL.TEXT_CYAN, 1, 'right');
    drawPixelText(ctx, 'PTS', UI_W - 134, 27, PAL.TEXT_PINK, 1);
    drawPixelText(ctx, `RINGS ${game.best.rings}/40`, UI_W - 134, 39, PAL.TEXT_CYAN, 1);
    if (game.best.combo > 0) {
      drawPixelText(ctx, `X${game.best.combo}`, UI_W - 18, 39, PAL.TEXT_PINK_BRIGHT, 1, 'right');
    }

    // Center Hero Title Crest with sleek stepped arcade side rails (scale 5: 295px wide, x=172..468)
    drawPixelTitle(ctx, 'NEON COAST', UI_W / 2, 18, 5, 'center', 1);
    // Left & right stepped neon speed lines flanking the subtitle cleanly
    ctx.fillStyle = '#46f2ff';
    ctx.fillRect(174, 67, 42, 2);
    ctx.fillRect(424, 67, 42, 2);
    ctx.fillStyle = '#ff4fb8';
    ctx.fillRect(184, 71, 32, 1);
    ctx.fillRect(424, 71, 32, 1);
    drawPixelTextOutlined(ctx, '40 RINGS * 45S * COASTAL FLIGHT', UI_W / 2, 65, PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');

    // Subtle twinkling pixel stars near crest corners
    if (Math.sin(game.time * 5.2) > -0.2) {
      ctx.fillStyle = '#e8ffff';
      ctx.fillRect(160, 26, 5, 1);
      ctx.fillRect(162, 24, 1, 5);
      ctx.fillStyle = '#ff8fd3';
      ctx.fillRect(476, 40, 5, 1);
      ctx.fillRect(478, 38, 1, 5);
    }

    // Toast popup on Title screen (e.g. "FREE EXPLORE LOCKED")
    for (const pop of game.popups) {
      const a = Math.min(1, (pop.life / pop.maxLife) * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      const py = 204 + pop.yOffset * 0.45;
      this.drawHudBox(UI_W / 2 - 118, py - 4, 236, 26, '#ff4fb8', 0.92);
      drawPixelTextOutlined(ctx, pop.text, UI_W / 2, py, pop.color, PAL.BLACK, 1, 'center');
      if (pop.subtext) {
        drawPixelText(ctx, pop.subtext, UI_W / 2, py + 11, pop.subColor ?? PAL.TEXT_CYAN, 1, 'center');
      }
      ctx.restore();
    }

    // Primary Interactive Arcade Menu Buttons (leaving center sky/city completely open!)
    const pBtn = UI_BOUNDS.titlePlayBtn;
    const pBorder = pulse ? '#8ef9ff' : '#46f2ff';
    this.drawHudBox(pBtn.x1, pBtn.y1, pBtn.x2 - pBtn.x1, pBtn.y2 - pBtn.y1, pBorder, 0.92);
    // Bright neon inner bottom glow line on primary button
    ctx.fillStyle = pulse ? 'rgba(88, 243, 255, 0.45)' : 'rgba(255, 79, 184, 0.35)';
    ctx.fillRect(pBtn.x1 + 6, pBtn.y2 - 4, pBtn.x2 - pBtn.x1 - 12, 2);
    const pCx = Math.round((pBtn.x1 + pBtn.x2) / 2);
    drawPixelTextOutlined(
      ctx,
      pulse ? '> PLAY 40 RINGS <' : 'PLAY 40 RINGS',
      pCx,
      pBtn.y1 + 9,
      pulse ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT,
      PAL.BLACK,
      1,
      'center',
    );
    drawPixelText(ctx, '[SPACE] OR CLICK', pCx, pBtn.y1 + 22, PAL.TEXT_PINK, 1, 'center');

    // Secondary Button: FREE EXPLORE (clearly shows padlock & locked status until cleared!)
    const fBtn = UI_BOUNDS.titleFreeBtn;
    const fCx = Math.round((fBtn.x1 + fBtn.x2) / 2);
    if (unlocked) {
      this.drawHudBox(fBtn.x1, fBtn.y1, fBtn.x2 - fBtn.x1, fBtn.y2 - fBtn.y1, '#ff4fb8', 0.90);
      ctx.fillStyle = 'rgba(255, 79, 184, 0.38)';
      ctx.fillRect(fBtn.x1 + 6, fBtn.y2 - 4, fBtn.x2 - fBtn.x1 - 12, 2);
      this.drawPixelLockIcon(fBtn.x1 + 16, fBtn.y1 + 12, true);
      drawPixelTextOutlined(ctx, 'FREE EXPLORE', fCx + 6, fBtn.y1 + 9, PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');
      drawPixelText(ctx, '[F] NO CLOCK * ROAM', fCx + 6, fBtn.y1 + 22, PAL.TEXT_CYAN, 1, 'center');
    } else {
      this.drawHudBox(fBtn.x1, fBtn.y1, fBtn.x2 - fBtn.x1, fBtn.y2 - fBtn.y1, '#6a2678', 0.78);
      this.drawPixelLockIcon(fBtn.x1 + 16, fBtn.y1 + 12, false);
      drawPixelText(ctx, 'FREE EXPLORE', fCx + 6, fBtn.y1 + 9, PAL.TEXT_PINK_DIM, 1, 'center');
      drawPixelText(ctx, 'LOCKED * CLEAR 40', fCx + 6, fBtn.y1 + 22, PAL.TEXT_CYAN_DIM, 1, 'center');
    }

    // Airy, crisp controls & radio station strip at bottom edge
    drawPixelTextOutlined(
      ctx,
      'MOUSE / ARROWS STEER  *  W / S SPEED  *  ESC PAUSE',
      UI_W / 2,
      298,
      PAL.TEXT_CYAN,
      PAL.BLACK,
      1,
      'center',
    );
    drawPixelTextOutlined(
      ctx,
      'R / 1-3 RADIO  *  M MUTE',
      UI_W / 2,
      312,
      PAL.TEXT_PINK,
      PAL.BLACK,
      1,
      'center',
    );

    // Highlighted live station ticker strip at very bottom
    const stations = ['1: FLAMINGO 98.6', '2: WAVE 102', '3: NIGHTDRIVE 88.8'];
    const sep = '   *   ';
    const fullW = measurePixelText(stations.join(sep), 1);
    let sx = Math.round(UI_W / 2 - fullW / 2);
    for (let i = 0; i < stations.length; i++) {
      const label = stations[i];
      const active = i === game.radio.stationIndex;
      drawPixelText(ctx, label, sx, 332, active ? PAL.TEXT_CYAN : PAL.TEXT_PINK_DIM, 1);
      sx += measurePixelText(label, 1);
      if (i < stations.length - 1) {
        drawPixelText(ctx, sep, sx, 332, PAL.TEXT_PINK_DIM, 1);
        sx += measurePixelText(sep, 1);
      }
    }
  }

  private renderPauseOverlay(game: GameData): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(8, 3, 24, 0.74)';
    ctx.fillRect(0, 0, UI_W, UI_H);
    this.drawHudBox(146, 56, 348, 252, '#46f2ff', 0.94);
    drawPixelTitle(ctx, 'PAUSED', UI_W / 2, 70, 4, 'center');
    drawPixelText(ctx, `RADIO: ${game.radio.name}`, UI_W / 2, 112, PAL.TEXT_CYAN, 1, 'center');
    drawPixelText(ctx, 'ESC OR CLICK : RESUME', UI_W / 2, 136, PAL.TEXT_CYAN, 1, 'center');
    drawPixelText(ctx, 'R / 1-3 : SWITCH STATION', UI_W / 2, 156, PAL.TEXT_PINK, 1, 'center');
    drawPixelText(ctx, 'M : MUTE / UNMUTE', UI_W / 2, 176, PAL.TEXT_CYAN, 1, 'center');

    // Clickable action buttons aligned 1:1 with UI_BOUNDS
    this.drawHudBox(168, 210, 304, 24, PAL.TEXT_PINK, 0.9);
    drawPixelTextOutlined(ctx, 'ENTER : REPLAY 40 RINGS', UI_W / 2, 218, PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');

    if (game.best.cleared) {
      this.drawHudBox(168, 240, 304, 24, PAL.TEXT_CYAN, 0.9);
      drawPixelTextOutlined(ctx, 'F : FREE EXPLORE', UI_W / 2, 248, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
    } else {
      this.drawHudBox(168, 240, 304, 24, '#6a2678', 0.8);
      drawPixelText(ctx, 'FREE EXPLORE : LOCKED', UI_W / 2, 248, PAL.TEXT_PINK_DIM, 1, 'center');
    }

    this.drawHudBox(168, 270, 304, 24, PAL.TEXT_CYAN, 0.92);
    drawPixelTextOutlined(ctx, 'Q : MAIN MENU', UI_W / 2, 278, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');

    for (const pop of game.popups) {
      const a = Math.min(1, (pop.life / pop.maxLife) * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      const py = 316 + pop.yOffset * 0.25;
      this.drawHudBox(UI_W / 2 - 118, py - 4, 236, 26, '#ff4fb8', 0.94);
      drawPixelTextOutlined(ctx, pop.text, UI_W / 2, py, pop.color, PAL.BLACK, 1, 'center');
      if (pop.subtext) {
        drawPixelText(ctx, pop.subtext, UI_W / 2, py + 11, pop.subColor ?? PAL.TEXT_CYAN, 1, 'center');
      }
      ctx.restore();
    }
  }

  private renderResultOverlay(game: GameData): void {
    const ctx = this.ctx;
    const res = game.lastResult;
    if (!res) return;
    ctx.fillStyle = 'rgba(9, 2, 24, 0.78)';
    ctx.fillRect(0, 0, UI_W, UI_H);
    this.drawHudBox(96, 42, 448, 276, '#ff4fb8', 0.94);

    const title =
      res.crashKind === 'water' ? 'SPLASHED!' :
      res.crashKind === 'ground' ? 'CRASH LANDED' :
      res.crashKind === 'tower' ? 'TOWER HIT' :
      res.crashKind === 'bridge' ? 'BRIDGE HIT' : 'TIME UP';
    drawPixelTitle(ctx, title, UI_W / 2, 58, 4, 'center');
    if (res.newBest) {
      drawPixelTextOutlined(ctx, 'NEW BEST SCORE!', UI_W / 2, 98, PAL.TEXT_CYAN, PAL.BLACK, 1, 'center');
    }

    drawPixelText(ctx, 'SCORE', 148, 126, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.score}`, 492, 126, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'RINGS PASSED', 148, 148, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.ringsPassed} / ${res.totalRings}`, 492, 148, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'BEST COMBO', 148, 170, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `X${res.bestCombo}`, 492, 170, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'FLAMINGOS', 148, 192, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.balloonsHit}`, 492, 192, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'BEST SAVED', 148, 214, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.bestScore}`, 492, 214, PAL.TEXT_CYAN, 1, 'right');

    wrapPixelText(`SALTY: ${res.saltyComment}`, 46).slice(0, 2).forEach((ln, idx) => {
      drawPixelText(ctx, ln, UI_W / 2, 242 + idx * 12, PAL.TEXT_CYAN, 1, 'center');
    });

    const pulse = Math.sin(game.time * 5) > -0.2;
    this.drawHudBox(116, 276, 198, 28, pulse ? PAL.TEXT_CYAN : PAL.TEXT_PINK, 0.9);
    drawPixelTextOutlined(ctx, '[SPACE] REPLAY 40 RINGS', 215, 287, pulse ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');

    if (game.best.cleared) {
      this.drawHudBox(326, 276, 198, 28, PAL.TEXT_PINK, 0.9);
      this.drawPixelLockIcon(338, 284, true);
      drawPixelTextOutlined(ctx, '[F] FREE EXPLORE', 431, 287, PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');
    } else {
      this.drawHudBox(326, 276, 198, 28, '#6a2678', 0.8);
      this.drawPixelLockIcon(338, 284, false);
      drawPixelText(ctx, 'LOCKED * CLEAR 40', 431, 287, PAL.TEXT_PINK_DIM, 1, 'center');
    }

    for (const pop of game.popups) {
      const a = Math.min(1, (pop.life / pop.maxLife) * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      const py = 10 + pop.yOffset * 0.15;
      this.drawHudBox(UI_W / 2 - 118, py - 4, 236, 26, '#ff4fb8', 0.94);
      drawPixelTextOutlined(ctx, pop.text, UI_W / 2, py, pop.color, PAL.BLACK, 1, 'center');
      if (pop.subtext) {
        drawPixelText(ctx, pop.subtext, UI_W / 2, py + 11, pop.subColor ?? PAL.TEXT_CYAN, 1, 'center');
      }
      ctx.restore();
    }
  }

  private renderFireworks(game: GameData): void {
    const ctx = this.ctx;
    const spots: Array<[number, number]> = [
      [48, 62],
      [UI_W - 48, 68],
      [54, 240],
      [UI_W - 54, 232],
    ];
    for (let i = 0; i < spots.length; i++) {
      const cycle = (game.time * 0.72 + i * 0.29) % 1;
      const [fx, fy] = spots[i];
      const r = 6 + cycle * 38;
      ctx.save();
      ctx.globalAlpha = Math.max(0, (1 - cycle) * 0.95);
      for (let p = 0; p < 12; p++) {
        const a = (p * Math.PI) / 6 + i * 0.2;
        ctx.fillStyle = (p + i) % 2 === 0 ? '#5cf5ff' : '#ff56bc';
        ctx.fillRect(Math.round(fx + Math.cos(a) * r), Math.round(fy + Math.sin(a) * r), 2, 2);
      }
      ctx.restore();
    }
  }

  private renderClearOverlay(game: GameData): void {
    const ctx = this.ctx;
    const res = game.lastResult;
    if (!res) return;
    ctx.fillStyle = 'rgba(10, 3, 28, 0.44)';
    ctx.fillRect(0, 0, UI_W, UI_H);
    this.drawHudBox(90, 38, 460, 284, '#46f2ff', 0.92);

    drawPixelTitle(ctx, 'COURSE CLEAR', UI_W / 2, 54, 4, 'center');
    drawPixelTextOutlined(
      ctx,
      res.newBest ? 'NEW RECORD * FREE EXPLORE UNLOCKED' : 'FREE EXPLORE UNLOCKED',
      UI_W / 2,
      96,
      PAL.TEXT_PINK_BRIGHT,
      PAL.BLACK,
      1,
      'center',
    );

    drawPixelText(ctx, 'FINAL SCORE', 142, 122, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.score}`, 498, 122, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'RINGS PASSED', 142, 144, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.ringsPassed} / ${res.totalRings}`, 498, 144, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'BEST COMBO', 142, 166, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `X${res.bestCombo}`, 498, 166, PAL.TEXT_PINK, 1, 'right');
    drawPixelText(ctx, 'TIME LEFT', 142, 188, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.timeLeft.toFixed(1)}S`, 498, 188, PAL.TEXT_CYAN, 1, 'right');
    drawPixelText(ctx, 'COCO BALLOONS', 142, 210, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `${res.balloonsHit}`, 498, 210, PAL.TEXT_PINK, 1, 'right');

    wrapPixelText(`SALTY: ${res.saltyComment}`, 46).slice(0, 2).forEach((ln, idx) => {
      drawPixelText(ctx, ln, UI_W / 2, 240 + idx * 12, PAL.TEXT_CYAN, 1, 'center');
    });

    const pulse = Math.sin(game.time * 5) > -0.2;
    this.drawHudBox(116, 276, 198, 28, pulse ? PAL.TEXT_CYAN : PAL.TEXT_PINK, 0.9);
    drawPixelTextOutlined(ctx, '[SPACE] REPLAY 40 RINGS', 215, 287, pulse ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');

    this.drawHudBox(326, 276, 198, 28, PAL.TEXT_PINK, 0.9);
    drawPixelTextOutlined(ctx, '[F] FREE EXPLORE', 425, 287, PAL.TEXT_PINK_BRIGHT, PAL.BLACK, 1, 'center');
  }
}
