import { BUF_H, BUF_W, FLIGHT, PAL, TEX_SIZE, WORLD_TO_TEX, packABGR } from './constants';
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
  pauseReplayBtn: { x1: 150, y1: 226, x2: 490, y2: 248 },
  pauseFreeBtn: { x1: 150, y1: 248, x2: 490, y2: 272 },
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

  // Fixed world azimuth for the synthwave sunset sun (WNW behind downtown skyline)
  private readonly sunBearing = -0.95;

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
    this.canvas.width = BUF_W;
    this.canvas.height = BUF_H;
    const ctx = this.canvas.getContext('2d', { alpha: false })!;
    ctx.imageSmoothingEnabled = false;
    this.ctx = ctx;

    // Dedicated pixel-buffer layer for silky Bayer-dithered sky + bilinear Mode-7 ground!
    this.frameCanvas = document.createElement('canvas');
    this.frameCanvas.width = BUF_W;
    this.frameCanvas.height = BUF_H;
    this.frameCtx = this.frameCanvas.getContext('2d')!;
    this.frameImg = this.frameCtx.createImageData(BUF_W, BUF_H);
    this.frameU32 = new Uint32Array(this.frameImg.data.buffer);

    this.farOceanABGR = packABGR('#180a48');
    this.horizonBandABGR = packABGR('#5c1668');

    for (let i = 0; i < 512; i++) {
      this.sinLut[i] = Math.sin((i / 512) * Math.PI * 2);
    }

    const rawStops: Array<[number, string]> = [
      [0.0, '#07021c'],
      [0.24, '#130638'],
      [0.48, '#2b0b5e'],
      [0.68, '#550d70'],
      [0.83, '#9a1282'],
      [0.93, '#e01b8d'],
      [1.0, '#ff2c9a'],
    ];
    for (const [t, hex] of rawStops) {
      const [r, g, b] = parseHexRGB(hex);
      this.skyStops.push({ t, r, g, b });
    }

    // World-anchored twilight stars
    for (let i = 0; i < 165; i++) {
      const s = Math.sin(i * 12.9898) * 43758.5453;
      const frac = s - Math.floor(s);
      const s2 = Math.sin(i * 78.233) * 19234.12;
      const frac2 = s2 - Math.floor(s2);
      this.stars.push({
        bearing: (frac * 2 - 1) * Math.PI,
        elev: 0.08 + frac2 * 0.44,
        big: i % 15 === 0,
        phase: frac * Math.PI * 2,
        pink: i % 3 === 0,
      });
    }

    // Layered sunset pixel-art clouds anchored around the horizon
    const cloudDefs: Array<[number, number, number, number, number, number, number]> = [
      [-0.98, 0.145, 148, 22, 0.004, 6, 1.0],
      [-0.64, 0.115, 122, 18, 0.005, 5, 0.9],
      [-1.32, 0.125, 132, 20, 0.0035, 5, 0.92],
      [-0.22, 0.165, 112, 16, 0.0048, 5, 0.72],
      [0.32, 0.14, 126, 18, 0.0038, 6, 0.65],
      [0.95, 0.17, 116, 16, 0.0042, 5, 0.6],
      [1.65, 0.13, 136, 20, 0.0032, 6, 0.64],
      [2.32, 0.155, 112, 18, 0.0052, 5, 0.7],
      [-2.18, 0.135, 132, 20, 0.004, 6, 0.82],
      [-1.72, 0.21, 96, 14, 0.006, 4, 0.78],
    ];
    for (let i = 0; i < cloudDefs.length; i++) {
      const [bearing, elev, width, height, speed, puffs, warmth] = cloudDefs[i];
      this.clouds.push({ bearing, elev, width, height, speed, puffs, warmth, seed: i * 17.3 + 1.1 });
    }

    for (let i = 0; i < 6; i++) {
      this.gulls.push({
        bearing: -1.18 + i * 0.21,
        elev: 0.075 + (i % 3) * 0.042,
        speed: 0.011 + (i % 4) * 0.0035,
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

    // 1. Silky Bayer-dithered pixel-art sky + bilinear Mode-7 coastal map + live animated water shader
    this.renderSkyAndGroundBuffer(world, heading, sxOff, game.time);
    ctx.drawImage(this.frameCanvas, 0, 0);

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
        plane.crashKind === 'water' ? 'SPLASH DOWN!' : 'MAYDAY!',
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
    const hY = this.horizonY;
    const fov = FLIGHT.FOV;
    const stops = this.skyStops;
    const skySpan = Math.max(120, 210);

    const fogStart = 4200;
    const fogSpan = 13800;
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
    const sunXNorm = Math.abs(sunDiff) < 1.3 ? 0.5 + (Math.tan(sunDiff) * fov) / BUF_W : sunDiff > 0 ? 1.35 : -0.35;

    for (let sy = 0; sy < BUF_H; sy++) {
      const rowOff = sy * BUF_W;
      const dyScreen = sy - hY;
      const startDx = -BUF_W * 0.5 - sxOff;
      let u = startDx * cosR + dyScreen * sinR;
      let v = -startDx * sinR + dyScreen * cosR;
      const bRow = (sy & 3) * 4;

      for (let sx = 0; sx < BUF_W; sx++) {
        if (v <= 0.4) {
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

            // Smoothly dissolve all 4 square map edges into seamless open ocean & horizon mist
            const eDist = Math.min(tfx, tSize - 1 - tfx, tfy, tSize - 1 - tfy);
            const edgeMargin = 340;
            let edgeSeaMix = 0;
            if (eDist <= 0) {
              edgeSeaMix = 1;
            } else if (eDist < edgeMargin) {
              const et = 1 - eDist / edgeMargin;
              edgeSeaMix = et * et * (3 - 2 * et);
            }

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
              const sxNorm = sx * (1 / BUF_W);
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
                } else {
                  // Smoothly dissolve extreme map-border land into infinite ocean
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

    // Crisp pixel-art twilight stars with twinkling 4-point pixel sparkle crosses
    for (const st of this.stars) {
      let diff = st.bearing - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.05) continue;
      const sx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      if (sx < -BUF_W * 0.65 || sx > BUF_W * 0.65) continue;
      const sy = Math.round(-Math.tan(st.elev) * FLIGHT.FOV);
      if (sy < -215 || sy > -14) continue;
      const twinkle = 0.42 + Math.sin(time * 2.1 + st.phase) * 0.46;
      ctx.globalAlpha = twinkle;
      ctx.fillStyle = st.pink ? '#ffa6dc' : '#d2fdff';
      ctx.fillRect(sx, sy, 1, 1);
      if (st.big && twinkle > 0.62) {
        ctx.fillRect(sx - 1, sy, 3, 1);
        ctx.fillRect(sx, sy - 1, 1, 3);
        ctx.globalAlpha = twinkle * 0.45;
        ctx.fillStyle = st.pink ? '#ff52b8' : '#5ef4ff';
        ctx.fillRect(sx - 2, sy, 1, 1);
        ctx.fillRect(sx + 2, sy, 1, 1);
        ctx.fillRect(sx, sy - 2, 1, 1);
        ctx.fillRect(sx, sy + 2, 1, 1);
      }
    }
    ctx.globalAlpha = 1;

    // Iconic striped pixel-art sunset sun fixed in WNW sky behind downtown skyline
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    if (Math.abs(sunDiff) < 1.18) {
      const sunX = Math.round(Math.tan(sunDiff) * FLIGHT.FOV);
      if (Math.abs(sunX) < BUF_W * 0.85) {
        const sunR = 49;
        const sunY = -14;

        // Soft glowing sunset aura
        const haloOuter = ctx.createRadialGradient(sunX, sunY, sunR * 0.45, sunX, sunY, sunR * 3.4);
        haloOuter.addColorStop(0.0, 'rgba(255, 222, 170, 0.48)');
        haloOuter.addColorStop(0.28, 'rgba(255, 118, 172, 0.30)');
        haloOuter.addColorStop(0.58, 'rgba(222, 48, 162, 0.14)');
        haloOuter.addColorStop(1.0, 'rgba(120, 18, 110, 0)');
        ctx.fillStyle = haloOuter;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR * 3.4, 0, Math.PI * 2);
        ctx.fill();

        // Crisp retro sliced pixel-art sunset disc
        const sliceBands: Array<[number, number, string]> = [
          [0, 11, '#fff8bf'],
          [11, 22, '#ffd68a'],
          [22, 34, '#ffa29e'],
          [34, 48, '#ff6ea4'],
          [48, 62, '#ff3f9e'],
          [62, 98, '#d91e8c'],
        ];
        const cutRows = new Set<number>();
        for (const [cy, ch] of [[10, 1], [18, 2], [27, 2], [36, 3], [46, 4]] as Array<[number, number]>) {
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

    // Layered pixel-art cotton-candy sunset clouds
    for (const cl of this.clouds) {
      const bearing = cl.bearing + time * cl.speed;
      let diff = bearing - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.25) continue;
      const cx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      if (cx < -BUF_W * 0.85 || cx > BUF_W * 0.85) continue;
      const cy = Math.round(-Math.tan(cl.elev) * FLIGHT.FOV);
      if (cy < -175 || cy > -10) continue;

      const w = cl.width;
      const h = cl.height;

      // Soft warm rose glow beneath cloud bank
      const halo = ctx.createRadialGradient(cx, cy + h * 0.15, 2, cx, cy + h * 0.15, w * 0.54);
      halo.addColorStop(0.0, `rgba(255, 146, 198, ${(0.2 + cl.warmth * 0.14).toFixed(3)})`);
      halo.addColorStop(1.0, 'rgba(180, 50, 148, 0)');
      ctx.save();
      ctx.translate(cx, cy + h * 0.15);
      ctx.scale(1, 0.36);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, w * 0.54, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Thin sleek neon-pink & warm peach horizon cloud bands matching the coastal twilight mood
      const bandH = Math.max(2, Math.round(h * 0.20));
      ctx.fillStyle = 'rgba(255, 78, 178, 0.36)';
      ctx.fillRect(Math.round(cx - w * 0.58), cy + 1, Math.round(w * 1.16), bandH);
      ctx.fillStyle = 'rgba(255, 198, 192, 0.42)';
      ctx.fillRect(Math.round(cx - w * 0.42), cy + bandH, Math.round(w * 0.84), 1);

      // Deep velvet indigo-violet cloud body silhouette with warm backlit top edge
      for (let p = 0; p < cl.puffs; p++) {
        const pt = p / Math.max(1, cl.puffs - 1);
        const px = Math.round(cx + (pt - 0.5) * w * 0.72);
        const py = Math.round(cy + Math.sin(pt * Math.PI * 1.7 + cl.seed) * h * 0.08 - 1);
        const rx = Math.round(w * (0.14 + Math.sin(pt * Math.PI) * 0.09));
        const ry = Math.max(2, Math.round(h * 0.18));
        ctx.fillStyle = 'rgba(54, 15, 96, 0.68)';
        ctx.fillRect(px - rx, py - ry + 1, rx * 2, ry);
        ctx.fillRect(px - Math.round(rx * 0.66), py - ry - 1, Math.round(rx * 1.32), 2);
        ctx.fillStyle = 'rgba(255, 146, 206, 0.22)';
        ctx.fillRect(px - Math.round(rx * 0.62), py + 1, Math.round(rx * 1.24), 1);
      }
    }

    // Distant soaring pixel seagulls
    ctx.fillStyle = 'rgba(26, 6, 46, 0.8)';
    for (const g of this.gulls) {
      const gb = g.bearing + Math.sin(time * g.speed + g.phase) * 0.18;
      let diff = gb - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 1.05) continue;
      const gx = Math.round(Math.tan(diff) * FLIGHT.FOV);
      const gy = Math.round(-Math.tan(g.elev + Math.sin(time * 0.6 + g.phase) * 0.008) * FLIGHT.FOV);
      const flap = Math.round(Math.sin(time * 3.4 + g.phase) * 1.5);
      const s = g.span;
      ctx.fillRect(gx - s, gy - flap, Math.max(2, s - 1), 1);
      ctx.fillRect(gx - 1, gy, 3, 1);
      ctx.fillRect(gx + 2, gy - flap, Math.max(2, s - 1), 1);
    }

    ctx.restore();
  }

  private renderSkylineAura(world: WorldMap, time: number): void {
    const p = this.project(world.spireBuilding.x, world.spireBuilding.y, 180);
    if (!p.ok || p.x < -260 || p.x > BUF_W + 260) return;
    const ctx = this.ctx;
    const pulse = 1 + Math.sin(time * 1.4) * 0.06;
    const r = Math.max(88, Math.min(250, p.scale * 2250 * pulse));

    ctx.save();
    // Primary hot-magenta city light dome rising behind downtown towers
    const aura = ctx.createRadialGradient(p.x, Math.min(this.horizonY + 6, p.y + 18), r * 0.06, p.x, this.horizonY, r);
    aura.addColorStop(0.0, 'rgba(255, 86, 188, 0.38)');
    aura.addColorStop(0.32, 'rgba(220, 48, 178, 0.22)');
    aura.addColorStop(0.62, 'rgba(72, 232, 255, 0.12)');
    aura.addColorStop(1.0, 'rgba(120, 22, 128, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(p.x, this.horizonY, r, 0, Math.PI * 2);
    ctx.fill();

    // Subtle secondary electric-cyan rim glow offsetting the skyline core
    const cyanR = r * 0.62;
    const cAura = ctx.createRadialGradient(p.x + r * 0.22, this.horizonY - 8, 4, p.x + r * 0.22, this.horizonY, cyanR);
    cAura.addColorStop(0.0, 'rgba(84, 244, 255, 0.18)');
    cAura.addColorStop(1.0, 'rgba(84, 244, 255, 0)');
    ctx.fillStyle = cAura;
    ctx.beginPath();
    ctx.arc(p.x + r * 0.22, this.horizonY, cyanR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private renderHorizonAndSunGlint(heading: number, time: number, sxOff: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(BUF_W / 2 + sxOff, this.horizonY);
    ctx.rotate(-this.visualRoll);

    // Crisp blazing neon hot-pink horizon band kissing the deep violet ocean
    const hGlow = ctx.createLinearGradient(0, -16, 0, 26);
    hGlow.addColorStop(0.0, 'rgba(255, 42, 152, 0)');
    hGlow.addColorStop(0.32, 'rgba(255, 38, 148, 0.56)');
    hGlow.addColorStop(0.46, 'rgba(255, 92, 186, 0.72)');
    hGlow.addColorStop(0.56, 'rgba(220, 24, 138, 0.44)');
    hGlow.addColorStop(1.0, 'rgba(72, 14, 108, 0)');
    ctx.fillStyle = hGlow;
    ctx.fillRect(-BUF_W, -16, BUF_W * 2, 42);

    // Silky glowing sunset reflection shimmer bands on the water surface (wide tapered magenta/pink path)
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    if (Math.abs(sunDiff) < 1.24) {
      const sunX = Math.round(Math.tan(sunDiff) * FLIGHT.FOV);
      if (Math.abs(sunX) < BUF_W * 0.88) {
        const reflGrad = ctx.createLinearGradient(0, 2, 0, 124);
        reflGrad.addColorStop(0.0, 'rgba(255, 210, 224, 0.36)');
        reflGrad.addColorStop(0.24, 'rgba(255, 86, 186, 0.24)');
        reflGrad.addColorStop(0.65, 'rgba(218, 28, 146, 0.14)');
        reflGrad.addColorStop(1.0, 'rgba(130, 32, 168, 0)');
        ctx.fillStyle = reflGrad;
        for (let dy = 3; dy <= 116; dy += 4) {
          const t = dy / 116;
          const hw = Math.round((86 * (1 - t * 0.56)) + Math.sin(time * 2.1 + dy * 0.38) * (10 - t * 5));
          const sway = Math.round(Math.sin(time * 1.45 + dy * 0.22) * 5);
          ctx.globalAlpha = Math.max(0.18, 1 - t * 0.72);
          ctx.fillRect(sunX + sway - hw, dy, hw * 2, 2);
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

    ctx.restore();
  }

  private renderWaterSparkles(world: WorldMap, heading: number, time: number): void {
    const ctx = this.ctx;
    let sunDiff = this.sunBearing - heading;
    while (sunDiff > Math.PI) sunDiff -= Math.PI * 2;
    while (sunDiff < -Math.PI) sunDiff += Math.PI * 2;
    const sunXScreen = Math.abs(sunDiff) < 1.3 ? BUF_W * 0.5 + Math.tan(sunDiff) * FLIGHT.FOV : -999;

    ctx.save();
    for (let i = 0; i < 48; i++) {
      const s1 = Math.sin(i * 41.7 + 3.1) * 43758.5453;
      const fx = s1 - Math.floor(s1);
      const s2 = Math.sin(i * 93.2 + 7.4) * 24634.6345;
      const fy = s2 - Math.floor(s2);
      const inOuterOcean = i < 34;
      const wx = inOuterOcean ? 10400 + fx * 5400 : 5800 + fx * 4300;
      const wy = 1400 + fy * 13800;
      const tx = (wx * WORLD_TO_TEX) | 0;
      const ty = (wy * WORLD_TO_TEX) | 0;
      if (tx < 0 || ty < 0 || tx >= TEX_SIZE || ty >= TEX_SIZE) continue;
      if (world.waterMask[ty * TEX_SIZE + tx] !== 1) continue;

      const phase = Math.sin(time * (1.8 + (i % 4) * 0.28) + i * 1.65);
      if (phase < 0.22) continue;
      const p = this.project(wx, wy, 1);
      if (!p.ok || p.y < this.horizonY + 4 || p.y > BUF_H - 18 || p.d > 9000) continue;

      const nearSun = sunXScreen > -200 ? Math.max(0, 1 - Math.abs(p.x - sunXScreen) / 210) : 0;
      const distFade = Math.max(0.18, 1 - p.d / 9200);
      ctx.globalAlpha = (phase - 0.22) * (inOuterOcean ? 0.56 : 0.34) * distFade * (0.75 + nearSun * 0.55);
      ctx.fillStyle = nearSun > 0.45
        ? '#ffd9ef'
        : inOuterOcean
        ? i % 3 === 0
          ? '#ff7ad0'
          : i % 3 === 1
          ? '#ff4fb8'
          : '#84f6ff'
        : '#9ee8ff';

      // Sleek elongated horizontal shimmer ribbons instead of square confetti speckles
      const rw = Math.max(6, Math.min(28, Math.round(p.scale * (inOuterOcean ? 110 : 72))));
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
      if (dSq < 5600 * 5600 && dx * this.fwdX + dy * this.fwdY > 24) {
        items.push({ distSq: dSq, draw: () => this.drawCarLight(car) });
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
        } else if (!b.isHotel && !b.stepTier && dist < 3800) {
          // Mechanical penthouse or sleek neon rooftop sign bar
          const mw = hw * 0.36;
          const md = hd * 0.36;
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
          if (this.camZ > topZ + mh) this.drawClippedQuad(mt0, mt1, mt2, mt3, roofCol, trimAlt, 0.9);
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

    // Clean structural spire mast only (zero scattered blinking roof beacons!)
    if (b.hasSpire) {
      const spBaseZ = topZ + (doSetback ? (b.isHotel ? 16 : crownStyle === 0 ? 36 : 26) : 0);
      const spH = b.spireHeight ?? 42;
      const base = this.toCam(b.x, b.y, spBaseZ);
      const tip = this.toCam(b.x, b.y, spBaseZ + spH);
      this.drawClippedLine(base, tip, trimCol, 1.2);
    }
  }

  // Detailed coastal cable-stayed causeway deck: box girders, twin piers, foam collars,
  // lane markings, concrete parapets with neon under-lighting & dual streetlamp poles.
  private drawBridgeSegment(br: Bridge, x1: number, x2: number, dist: number): void {
    const hw = br.width * 0.5;
    const z = br.deckHeight;
    const fog = dist > 3800 ? Math.min(0.62, ((dist - 3800) / 10200) * 0.68) : 0;
    const deckCol = blendFog('#1c143c', fog);
    const girderCol = blendFog('#2d1b58', fog);
    const girderShade = blendFog('#1a0e38', fog);
    const trimCol = blendFog(br.trimColor, fog * 0.4);
    const altCol = blendFog(br.id === 0 ? '#ff52b8' : '#4cf2ff', fog * 0.42);
    const pierCol = blendFog('#362064', fog);
    const pierLit = blendFog('#5c3c94', fog);

    const p1 = this.toCam(x1, br.y - hw, z);
    const p2 = this.toCam(x2, br.y - hw, z);
    const p3 = this.toCam(x2, br.y + hw, z);
    const p4 = this.toCam(x1, br.y + hw, z);
    const g1 = this.toCam(x1, br.y - hw, z - 12);
    const g2 = this.toCam(x2, br.y - hw, z - 12);
    const g3 = this.toCam(x2, br.y + hw, z - 12);
    const g4 = this.toCam(x1, br.y + hw, z - 12);

    // Concrete support piers with cross-cap beam & crisp water-line foam collar
    const pierX = x1;
    const pTopL = this.toCam(pierX, br.y - hw * 0.86, z - 10);
    const pBotL = this.toCam(pierX, br.y - hw * 0.86, 0);
    const pTopR = this.toCam(pierX, br.y + hw * 0.86, z - 10);
    const pBotR = this.toCam(pierX, br.y + hw * 0.86, 0);
    this.drawClippedLine(pBotL, pTopL, pierCol, 4.2);
    this.drawClippedLine(pBotL, pTopL, pierLit, 1.5);
    this.drawClippedLine(pBotR, pTopR, pierCol, 4.2);
    this.drawClippedLine(pBotR, pTopR, pierLit, 1.5);
    this.drawClippedLine(pTopL, pTopR, girderCol, 3.0);
    if (dist < 5600) {
      this.drawClippedQuad(
        this.toCam(pierX - 18, br.y - hw - 10, 1),
        this.toCam(pierX + 18, br.y - hw - 10, 1),
        this.toCam(pierX + 18, br.y - hw + 10, 1),
        this.toCam(pierX - 18, br.y - hw + 10, 1),
        'rgba(140, 248, 255, 0.25)',
      );
      this.drawClippedQuad(
        this.toCam(pierX - 18, br.y + hw - 10, 1),
        this.toCam(pierX + 18, br.y + hw - 10, 1),
        this.toCam(pierX + 18, br.y + hw + 10, 1),
        this.toCam(pierX - 18, br.y + hw + 10, 1),
        'rgba(140, 248, 255, 0.25)',
      );
    }

    // Steel box-girder fascia sides + asphalt deck
    if (this.camY < br.y - hw) {
      this.drawClippedQuad(g1, g2, p2, p1, girderShade);
      this.drawClippedLine(g1, g2, trimCol, 1.2);
    }
    if (this.camY > br.y + hw) {
      this.drawClippedQuad(g4, g3, p3, p4, girderCol);
      this.drawClippedLine(g4, g3, trimCol, 1.2);
    }
    this.drawClippedQuad(p1, p2, p3, p4, deckCol);

    // Center median strip & crisp glowing outer parapet barriers
    const m1 = this.toCam(x1, br.y, z + 1);
    const m2 = this.toCam(x2, br.y, z + 1);
    this.drawClippedLine(m1, m2, altCol, 1.1);
    this.drawClippedLine(p1, p2, trimCol, 1.8);
    this.drawClippedLine(p4, p3, trimCol, 1.8);

    // Dual glowing streetlamp poles rising cleanly along both sides of the bridge deck
    if (dist < 6400) {
      const lx = (x1 + x2) * 0.5;
      for (const side of [-1, 1]) {
        const ly = br.y + side * hw;
        const lBase = this.toCam(lx, ly, z);
        const lTop = this.toCam(lx, ly, z + 16);
        this.drawClippedLine(lBase, lTop, girderCol, 1.2);
        const lampHead = this.project(lx, ly, z + 17);
        if (lampHead.ok && lampHead.scale > 0.03) {
          this.ctx.fillStyle = side < 0 ? '#b5fcff' : '#ffd2ef';
          this.ctx.fillRect(Math.round(lampHead.x - 1), Math.round(lampHead.y - 1), 2, 2);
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
    const mainCol = blendFog(br.trimColor, fog * 0.45);
    const stayCol = br.id === 0 ? 'rgba(130, 248, 255, 0.52)' : 'rgba(255, 130, 212, 0.52)';
    const suspCol = br.id === 0 ? 'rgba(130, 248, 255, 0.34)' : 'rgba(255, 130, 212, 0.34)';
    const topZ = br.pylonHeight - 10;
    const lowZ = br.deckHeight + 18;

    const steps = 12;
    for (const sideSign of [-1, 1]) {
      const yPos = br.y + sideSign * hw;
      // Main parabolic suspension cable + vertical deck suspenders
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        const x0 = pLeft + span * t0;
        const x1 = pLeft + span * t1;
        const z0 = lowZ + (topZ - lowZ) * Math.pow(t0 * 2 - 1, 2);
        const z1 = lowZ + (topZ - lowZ) * Math.pow(t1 * 2 - 1, 2);
        this.drawClippedLine(this.toCam(x0, yPos, z0), this.toCam(x1, yPos, z1), mainCol, 1.5);
        if (i > 0) {
          this.drawClippedLine(this.toCam(x0, yPos, z0), this.toCam(x0, yPos, br.deckHeight), suspCol, 0.9);
        }
      }
      // Diagonal fan cable-stays radiating from each pylon top to main & outer approach decks
      for (let k = 1; k <= 4; k++) {
        const reach = k * 95;
        this.drawClippedLine(this.toCam(pLeft, yPos, topZ - k * 6), this.toCam(pLeft + reach, yPos, br.deckHeight), stayCol, 1.0);
        this.drawClippedLine(this.toCam(pLeft, yPos, topZ - k * 6), this.toCam(pLeft - reach, yPos, br.deckHeight), stayCol, 1.0);
        this.drawClippedLine(this.toCam(pRight, yPos, topZ - k * 6), this.toCam(pRight - reach, yPos, br.deckHeight), stayCol, 1.0);
        this.drawClippedLine(this.toCam(pRight, yPos, topZ - k * 6), this.toCam(pRight + reach, yPos, br.deckHeight), stayCol, 1.0);
      }
      // Back-span anchor cables down to bridge abutments
      this.drawClippedLine(this.toCam(pLeft, yPos, topZ), this.toCam(br.x1 + 70, yPos, br.deckHeight), mainCol, 1.3);
      this.drawClippedLine(this.toCam(pRight, yPos, topZ), this.toCam(br.x2 - 70, yPos, br.deckHeight), mainCol, 1.3);
    }
  }

  // Sculpted 3D twin-column H-frame suspension tower with shaded legs, plinths, cross-beams & X-bracing
  private drawBridgePylon(br: Bridge, px: number, time: number, dist: number): void {
    const hw = br.width * 0.50 + 6;
    const pW = 14;
    const fog = dist > 3800 ? Math.min(0.6, ((dist - 3800) / 10200) * 0.65) : 0;
    const faceLit = blendFog('#6442a8', fog);
    const faceShade = blendFog('#321a62', fog);
    const trimCol = blendFog(br.trimColor, fog * 0.35);
    const crownGlow = blendFog(br.id === 0 ? '#b5fcff' : '#ffa6dc', fog * 0.4);

    // Wide concrete plinth resting in the bay with subtle foam collar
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
      // Tapered 3D column quads (bottom -> top)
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
      this.drawClippedLine(c0, ct0, crownGlow, 1.1);
      this.drawClippedLine(c2, ct2, trimCol, 1.1);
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

    this.drawClippedLine(botL, lowR, faceLit, 1.5);
    this.drawClippedLine(botR, lowL, faceLit, 1.5);
    this.drawClippedLine(midL, midR, faceLit, 5.2);
    this.drawClippedLine(midL, midR, trimCol, 1.8);
    this.drawClippedLine(topL, topR, faceLit, 6.2);
    this.drawClippedLine(topL, topR, crownGlow, 2.2);

    // Subtle aviation beacon tips atop the two pylon crowns
    if (Math.sin(time * 3.8 + px) > 0.1) {
      for (const tip of [
        this.toCam(px, br.y - hw, br.pylonHeight + 4),
        this.toCam(px, br.y + hw, br.pylonHeight + 4),
      ]) {
        if (tip.fwd >= FLIGHT.NEAR_CLIP) {
          const s = this.camToScreen(tip);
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

  private drawCarLight(car: CarLight): void {
    const dir = car.speed >= 0 ? 1 : -1;
    const trailLen = 36 + Math.min(28, Math.abs(car.speed) * 0.08);
    const tailX = car.axis === 'x' ? car.x - dir * trailLen : car.x;
    const tailY = car.axis === 'y' ? car.y - dir * trailLen : car.y;
    const head = this.project(car.x, car.y, car.z);
    if (!head.ok || head.x < -12 || head.x > BUF_W + 12) return;
    const tail = this.toCam(tailX, tailY, car.z);
    const headV = this.toCam(car.x, car.y, car.z);
    const lw = Math.max(1, Math.min(2.4, head.scale * 5.2));
    // Sleek neon headlight/taillight streak trail
    this.drawClippedLine(tail, headV, car.color, lw);
    const sz = Math.max(1, Math.min(2, Math.round(head.scale * 6.5)));
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(Math.round(head.x - sz * 0.5), Math.round(head.y - sz * 0.5), sz, sz);
  }

  private drawBoat(boat: Boat, time: number): void {
    const dir = boat.vy >= 0 ? 1 : -1;
    const hw = boat.len * 0.2;
    const bow = this.toCam(boat.x, boat.y + dir * boat.len * 0.62, 3);
    const stL = this.toCam(boat.x - hw, boat.y - dir * boat.len * 0.45, 3);
    const stR = this.toCam(boat.x + hw, boat.y - dir * boat.len * 0.45, 3);
    const shL = this.toCam(boat.x - hw * 0.85, boat.y + dir * boat.len * 0.2, 3);
    const shR = this.toCam(boat.x + hw * 0.85, boat.y + dir * boat.len * 0.2, 3);
    const wakeLen = boat.len * 3.6 + Math.sin(time * 4 + boat.wakePhase) * 18;
    const wL = this.toCam(boat.x - hw * 2.5, boat.y - dir * wakeLen, 0.5);
    const wR = this.toCam(boat.x + hw * 2.5, boat.y - dir * wakeLen, 0.5);
    const wInnerL = this.toCam(boat.x - hw * 1.15, boat.y - dir * wakeLen * 0.72, 0.5);
    const wInnerR = this.toCam(boat.x + hw * 1.15, boat.y - dir * wakeLen * 0.72, 0.5);
    this.drawClippedLine(stL, wL, 'rgba(92, 244, 255, 0.68)', 1.5);
    this.drawClippedLine(stR, wR, 'rgba(92, 244, 255, 0.68)', 1.5);
    this.drawClippedLine(stL, wInnerL, 'rgba(220, 255, 255, 0.55)', 1);
    this.drawClippedLine(stR, wInnerR, 'rgba(220, 255, 255, 0.55)', 1);
    this.drawClippedQuad(stL, stR, shR, shL, '#f2fbff', boat.color, 1);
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
    const aspectX = Math.max(0.46, 0.36 + dot * 0.64);
    const ctx = this.ctx;
    const primary = ring.passedPerfect ? '#9cfcff' : ring.kind === 'pink' ? '#ff52b8' : '#32f4ff';
    const secondary = ring.passedPerfect ? '#ff52b8' : '#ffffff';

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-this.visualRoll);

    // 1. Crisp initial white radial snap ring
    if (t < 0.24) {
      const fAlpha = 1 - t / 0.24;
      ctx.globalAlpha = fAlpha * 0.85;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, 10 * fAlpha);
      ctx.beginPath();
      ctx.ellipse(0, 0, outerR * 0.72 * aspectX, outerR * 0.72, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 2. Primary expanding shockwave ring
    ctx.globalAlpha = (1 - t) * 0.9;
    ctx.strokeStyle = primary;
    ctx.lineWidth = Math.max(1.2, (1 - t) * 5.8);
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * aspectX, outerR, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 3. Soft trailing inner wave
    ctx.globalAlpha = (1 - t) * 0.62;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = Math.max(1, (1 - t) * 2.4);
    ctx.beginPath();
    ctx.ellipse(0, 0, outerR * 0.82 * aspectX, outerR * 0.82, 0, 0, Math.PI * 2);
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

  // Clean, luminous neon-tube pixel gates with true close-range perspective scaling,
  // hollow inner PERFECT ring, smooth travelling dashes, cardinal lights & grand final spire gate.
  private drawRing(ring: Ring, isActive: boolean, ahead: number, time: number): void {
    const center = this.project(ring.x, ring.y, ring.z);
    if (!center.ok) return;
    if (center.x < -300 || center.x > BUF_W + 300 || center.y < -300 || center.y > BUF_H + 300) return;

    const ctx = this.ctx;
    const isMissed = Boolean(ring.missed && isActive);
    const missFlash = isMissed && Math.sin(time * 16) > 0;

    if (ring.isFinal) {
      const rimTop = this.project(ring.x, ring.y, ring.z + ring.radius * 1.05);
      const topSky = this.project(ring.x, ring.y, ring.z + ring.radius + 420);
      if (rimTop.ok && topSky.ok) {
        ctx.save();
        ctx.globalAlpha = 0.32 + Math.sin(time * 3.5) * 0.1;
        ctx.strokeStyle = '#ff6ec7';
        ctx.lineWidth = Math.max(3, Math.min(10, ring.radius * center.scale * 0.14));
        ctx.beginPath();
        ctx.moveTo(rimTop.x, rimTop.y);
        ctx.lineTo(topSky.x, topSky.y);
        ctx.stroke();
        ctx.strokeStyle = '#e0ffff';
        ctx.lineWidth = Math.max(1.2, Math.min(3, ring.radius * center.scale * 0.04));
        ctx.stroke();
        ctx.restore();
      }
    }

    // Allow rings to expand naturally past the cockpit frame when flying through them
    const outerR = Math.max(6, Math.min(275, ring.radius * center.scale));
    const innerR = Math.max(3, Math.min(116, ring.innerRadius * center.scale));
    const toCamX = this.camX - ring.x;
    const toCamY = this.camY - ring.y;
    const dist2 = Math.hypot(toCamX, toCamY) || 1;
    const normX = Math.sin(ring.heading);
    const normY = -Math.cos(ring.heading);
    const dot = Math.abs((toCamX * normX + toCamY * normY) / dist2);
    const aspectX = Math.max(0.46, 0.36 + dot * 0.64);

    // Calm, steady breathing pulse (no jittery strobe when close)
    const pulse = isActive
      ? 1 + Math.sin(time * 4.5) * 0.025
      : ahead === 1
      ? 1 + Math.sin(time * 3.8) * 0.032
      : 1;

    const rx = outerR * aspectX * pulse;
    const ry = outerR * pulse;
    const alpha = isMissed
      ? missFlash ? 0.85 : 0.32
      : isActive
      ? 1
      : ring.isFinal
      ? 0.72 + Math.sin(time * 4) * 0.14
      : ahead === 1
      ? 0.58 + Math.sin(time * 3.8) * 0.08
      : 0.3;

    const cyan = isMissed ? '#3a7a88' : '#32f4ff';
    const cyanBody = '#0b4e68';
    const cyanHot = '#f0ffff';
    const pink = isMissed ? '#82285c' : '#ff3ca8';
    const pinkBody = '#661046';
    const pinkHot = '#ffeef8';

    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-this.visualRoll);

    const strokeBand = (rX: number, rY: number, lw: number, c1: string, c2: string, swap = false, isDashed = false) => {
      const aCol = swap ? c2 : c1;
      const bCol = swap ? c1 : c2;
      ctx.lineWidth = Math.max(1, lw);
      if (ring.kind === 'cyan') {
        ctx.lineCap = isDashed ? 'butt' : 'round';
        ctx.strokeStyle = aCol;
        ctx.beginPath();
        ctx.ellipse(0, 0, rX, rY, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ring.kind === 'pink') {
        ctx.lineCap = isDashed ? 'butt' : 'round';
        ctx.strokeStyle = bCol;
        ctx.beginPath();
        ctx.ellipse(0, 0, rX, rY, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Use butt caps on split half-ellipses so the cyan/pink seam stays razor-clean
        const startOffset = -Math.PI * 0.3;
        ctx.lineCap = 'butt';
        ctx.strokeStyle = aCol;
        ctx.beginPath();
        ctx.ellipse(0, 0, rX, rY, 0, startOffset, startOffset + Math.PI);
        ctx.stroke();
        ctx.strokeStyle = bCol;
        ctx.beginPath();
        ctx.ellipse(0, 0, rX, rY, 0, startOffset + Math.PI, startOffset + Math.PI * 2);
        ctx.stroke();
      }
    };

    // Crisp neon-tube gate profile: soft outer glow -> dark body -> bright tube -> hot white core
    const lwMain = isActive ? Math.max(2.4, Math.min(8.5, outerR * 0.088)) : Math.max(1.6, Math.min(4.8, outerR * 0.075));
    const lwInner = Math.max(1.3, lwMain * 0.58);

    ctx.globalAlpha = alpha * (isActive ? 0.18 : 0.08);
    strokeBand(rx, ry, lwMain * 3.1, cyan, pink);
    ctx.globalAlpha = alpha * (isActive ? 0.34 : 0.16);
    strokeBand(rx, ry, lwMain * 1.9, cyan, pink);
    ctx.globalAlpha = alpha * 0.96;
    strokeBand(rx, ry, lwMain * 1.15, cyanBody, pinkBody);
    ctx.globalAlpha = alpha;
    strokeBand(rx, ry, lwMain * 0.8, cyan, pink);
    strokeBand(rx, ry, Math.max(1, lwMain * 0.28), cyanHot, pinkHot);

    // Smooth travelling dashes around the active / next / final ring
    if (rx > 10 && (isActive || ahead === 1 || ring.isFinal)) {
      ctx.save();
      ctx.globalAlpha = alpha * 0.85;
      ctx.setLineDash([Math.max(3, lwMain * 1.4), Math.max(6, lwMain * 2.5)]);
      ctx.lineDashOffset = -time * (isActive ? 26 : 14);
      strokeBand(rx, ry, Math.max(1, lwMain * 0.34), '#ffffff', '#ffe6f6', false, true);
      ctx.restore();
    }

    // Crisp hollow inner PERFECT core target ring (unobstructed center sightline)
    const iPulse = isActive ? 1 + Math.sin(time * 5.2) * 0.035 : 1;
    const irx = innerR * aspectX * iPulse;
    const iry = innerR * iPulse;
    if (iry > 3) {
      ctx.globalAlpha = alpha * (isActive ? 0.22 : 0.09);
      strokeBand(irx, iry, lwInner * 2.6, cyan, pink, true);
      ctx.globalAlpha = alpha * (isActive ? 0.96 : 0.72);
      strokeBand(irx, iry, lwInner, cyan, pink, true);
      strokeBand(irx, iry, Math.max(0.9, lwInner * 0.32), cyanHot, pinkHot, true);
    }

    // Four cardinal neon marker lights around the ring rim
    if (rx > 9) {
      const mSize = isActive ? Math.max(2, Math.min(5, Math.round(lwMain * 0.68))) : 2;
      const halfM = Math.floor(mSize * 0.5);
      ctx.globalAlpha = alpha;
      const cardinals: Array<[number, number, string]> = [
        [0, -ry, cyanHot],
        [rx, 0, pinkHot],
        [0, ry, cyanHot],
        [-rx, 0, pinkHot],
      ];
      for (const [mx, my, mCol] of cardinals) {
        ctx.fillStyle = mCol;
        ctx.fillRect(Math.round(mx) - halfM, Math.round(my) - halfM, mSize, mSize);
      }
    }

    // Grand finale orbiting crown lights
    if (ring.isFinal && rx > 12) {
      ctx.globalAlpha = 0.98;
      for (let i = 0; i < 8; i++) {
        const a = time * 1.5 + (i * Math.PI) / 4;
        const dx = Math.round(Math.cos(a) * (rx + lwMain * 1.7));
        const dy = Math.round(Math.sin(a) * (ry + lwMain * 1.7));
        ctx.fillStyle = i % 2 === 0 ? cyanHot : pinkHot;
        ctx.fillRect(dx - 2, dy - 2, 4, 4);
      }
    }
    ctx.restore();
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
    const haloR = Math.max(5, Math.round(16 * s));
    const halo = ctx.createRadialGradient(0, -2 * s, 1, 0, -2 * s, haloR);
    halo.addColorStop(0.0, `rgba(255, 78, 184, ${(0.36 * pulse).toFixed(3)})`);
    halo.addColorStop(0.6, `rgba(255, 130, 214, ${(0.16 * pulse).toFixed(3)})`);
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
    const tipY = 304 + wingTilt;
    const rootY = 328;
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
  // full 5-gauge panel (KTS, VSI, gyro Artificial Horizon, rotating HDG compass, ALT), throttle quadrant,
  // annunciator LEDs, 1980s radio deck w/ live equalizer, and swaying control stick grip!
  private renderCockpitDashboard(game: GameData, heading: number): void {
    const ctx = this.ctx;
    const plane = game.plane;
    const pitchPx = Math.max(-4, Math.min(4, Math.round(plane.pitch * 12)));
    const bankShift = Math.max(-4, Math.min(4, Math.round(this.visualRoll * 10)));

    ctx.save();

    // 1. Sleek curved canopy frame struts with rivets & warm/neon glass reflections
    const pillarGradL = ctx.createLinearGradient(0, 260, 18, 326);
    pillarGradL.addColorStop(0.0, 'rgba(34, 10, 56, 0.94)');
    pillarGradL.addColorStop(1.0, 'rgba(10, 3, 24, 0.98)');
    ctx.fillStyle = pillarGradL;
    ctx.beginPath();
    ctx.moveTo(0, 252);
    ctx.lineTo(11, 252);
    ctx.lineTo(22, 322);
    ctx.lineTo(0, 336);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(UI_W, 252);
    ctx.lineTo(UI_W - 11, 252);
    ctx.lineTo(UI_W - 22, 322);
    ctx.lineTo(UI_W, 336);
    ctx.closePath();
    ctx.fill();

    // Canopy neon rim reflections catching the sunset horizon & cyan city glow
    ctx.strokeStyle = 'rgba(255, 86, 186, 0.42)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(11, 252);
    ctx.lineTo(22, 322);
    ctx.moveTo(UI_W - 11, 252);
    ctx.lineTo(UI_W - 22, 322);
    ctx.stroke();

    // Rivets along canopy pillars
    ctx.fillStyle = 'rgba(142, 249, 255, 0.62)';
    for (let r = 0; r < 3; r++) {
      ctx.fillRect(4 + r * 3, 266 + r * 18, 2, 2);
      ctx.fillRect(UI_W - 6 - r * 3, 266 + r * 18, 2, 2);
    }

    // Curved plexiglass glare reflections sweeping softly across outer windscreen glass
    ctx.save();
    ctx.strokeStyle = 'rgba(164, 252, 255, 0.11)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(24, 262);
    ctx.quadraticCurveTo(44, 294, 62, 318);
    ctx.moveTo(UI_W - 24, 262);
    ctx.quadraticCurveTo(UI_W - 44, 294, UI_W - 62, 318);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 168, 224, 0.08)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(34, 268);
    ctx.quadraticCurveTo(56, 296, 78, 318);
    ctx.stroke();
    ctx.restore();

    // 2. Sculpted rounded painted nose cowling peeking over center glareshield + whisper-light prop blur
    const cowlCx = 320 - bankShift;
    const cowlTop = 290 + Math.round(pitchPx * 0.45);
    ctx.save();
    // Translucent spinning propeller blur arc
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

    // Painted cowling dome
    const cowlGrad = ctx.createLinearGradient(0, cowlTop, 0, 308);
    cowlGrad.addColorStop(0.0, '#3a1a74');
    cowlGrad.addColorStop(0.45, '#210e4a');
    cowlGrad.addColorStop(1.0, '#12062a');
    ctx.fillStyle = cowlGrad;
    ctx.beginPath();
    ctx.moveTo(cowlCx - 54, 306);
    ctx.quadraticCurveTo(cowlCx - 38, cowlTop, cowlCx, cowlTop - 1);
    ctx.quadraticCurveTo(cowlCx + 38, cowlTop, cowlCx + 54, 306);
    ctx.closePath();
    ctx.fill();

    // Racing center stripe & twin air-intake louvers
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
    ctx.moveTo(cowlCx - 48, 304);
    ctx.quadraticCurveTo(cowlCx - 34, cowlTop, cowlCx, cowlTop - 1);
    ctx.quadraticCurveTo(cowlCx + 34, cowlTop, cowlCx + 48, 304);
    ctx.stroke();
    ctx.restore();

    // 3. Contoured anti-glare glareshield & brushed dark cockpit bulkhead
    const dashGrad = ctx.createLinearGradient(0, 294, 0, UI_H);
    dashGrad.addColorStop(0.0, '#2a1258');
    dashGrad.addColorStop(0.28, '#170a36');
    dashGrad.addColorStop(1.0, '#090318');
    ctx.fillStyle = dashGrad;
    ctx.beginPath();
    ctx.moveTo(0, 321);
    ctx.lineTo(156, 321);
    ctx.lineTo(176, 304);
    ctx.lineTo(246, 298);
    ctx.lineTo(286, 294);
    ctx.lineTo(354, 294);
    ctx.lineTo(394, 298);
    ctx.lineTo(464, 304);
    ctx.lineTo(484, 321);
    ctx.lineTo(UI_W, 321);
    ctx.lineTo(UI_W, UI_H);
    ctx.lineTo(0, UI_H);
    ctx.closePath();
    ctx.fill();

    // Recessed matte dark anodized instrument bay + warm amber & neon cyan under-glareshield backlighting
    ctx.fillStyle = '#080216';
    ctx.beginPath();
    ctx.moveTo(166, 324);
    ctx.lineTo(182, 307);
    ctx.lineTo(286, 298);
    ctx.lineTo(354, 298);
    ctx.lineTo(458, 307);
    ctx.lineTo(474, 324);
    ctx.lineTo(474, UI_H);
    ctx.lineTo(166, UI_H);
    ctx.closePath();
    ctx.fill();

    const bayGlow = ctx.createLinearGradient(0, 299, 0, 358);
    bayGlow.addColorStop(0.0, 'rgba(255, 134, 198, 0.16)');
    bayGlow.addColorStop(0.28, 'rgba(255, 178, 128, 0.08)');
    bayGlow.addColorStop(0.65, 'rgba(72, 236, 255, 0.05)');
    bayGlow.addColorStop(1.0, 'rgba(8, 2, 22, 0)');
    ctx.fillStyle = bayGlow;
    ctx.fillRect(168, 300, 304, 58);

    // Outer magenta brow neon trim + crisp electric cyan inner pinstripe
    ctx.strokeStyle = '#ff3ea8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 321);
    ctx.lineTo(156, 321);
    ctx.lineTo(176, 304);
    ctx.lineTo(246, 298);
    ctx.lineTo(286, 294);
    ctx.lineTo(354, 294);
    ctx.lineTo(394, 298);
    ctx.lineTo(464, 304);
    ctx.lineTo(484, 321);
    ctx.lineTo(UI_W, 321);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(88, 243, 255, 0.85)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(184, 308);
    ctx.lineTo(286, 299);
    ctx.lineTo(354, 299);
    ctx.lineTo(456, 308);
    ctx.stroke();

    // Brushed panel hex rivets
    const rivets: Array<[number, number]> = [
      [172, 314], [172, 353], [278, 304], [362, 304], [468, 314], [468, 353],
      [12, 326], [156, 326], [484, 326], [628, 326],
    ];
    ctx.fillStyle = '#7deeff';
    for (const [rx, ry] of rivets) ctx.fillRect(rx, ry, 2, 2);

    // 4. Full 5-gauge single-seater flight suite!
    this.drawAirspeedGauge(198, 330, 21, plane.speed);
    const vsiNorm = Math.max(-1, Math.min(1, (plane.vz || Math.sin(plane.pitch) * plane.speed) / 95));
    this.drawVsiGauge(247, 335, 15, vsiNorm);
    this.drawArtificialHorizon(320, 325, 25, plane.pitch, this.visualRoll);
    this.drawCompassRose(393, 335, 15, heading);
    this.drawAltimeterGauge(442, 330, 21, plane.z * 3);

    // Crisp subtle curved glass glare highlight arcs across all 5 dials
    ctx.strokeStyle = 'rgba(220, 252, 255, 0.16)';
    ctx.lineWidth = 1.4;
    for (const [gx, gy, gr] of [
      [198, 330, 18],
      [247, 335, 12],
      [320, 325, 21],
      [393, 335, 12],
      [442, 330, 18],
    ] as Array<[number, number, number]>) {
      ctx.beginPath();
      ctx.arc(gx, gy, gr, Math.PI * 1.12, Math.PI * 1.56);
      ctx.stroke();
    }

    // 5. Flanking annunciator warning & status LEDs
    const isStall = plane.speed < FLIGHT.STALL_SPEED + 14;
    const isLow = plane.z < 52 && game.mode === 'PLAYING';
    const isClimbing = vsiNorm > 0.22;
    this.drawAnnunciator(271, 313, 'STL', isStall, '#ff3ea8');
    this.drawAnnunciator(271, 326, 'LOW', isLow, '#ff52b8');
    this.drawAnnunciator(271, 339, 'RNG', !game.isFreeMode && game.timeLeft < 10, '#4cf2ff');

    this.drawAnnunciator(351, 313, 'CLM', isClimbing, '#4cf2ff');
    this.drawAnnunciator(351, 326, game.isFreeMode ? 'FRE' : 'CRS', true, game.isFreeMode ? '#4cf2ff' : '#ff68c4');
    this.drawAnnunciator(351, 339, 'EDG', game.isNearEdge, '#ff3ea8');

    // 6. Left Console: Physical slotted throttle quadrant + micro RPM gauge
    ctx.fillStyle = '#0c0420';
    ctx.fillRect(14, 328, 114, 26);
    ctx.strokeStyle = 'rgba(76, 242, 255, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(14.5, 328.5, 113, 25);

    // Glowing notched throttle rail
    ctx.fillStyle = '#1b0b3e';
    ctx.fillRect(22, 341, 76, 4);
    const thrX = Math.round(22 + Math.max(0, Math.min(1, plane.throttle)) * 70);
    for (let i = 0; i < 8; i++) {
      const tx = 22 + i * 10;
      ctx.fillStyle = tx <= thrX ? (i >= 6 ? '#ff4fb8' : '#4cf2ff') : '#2c1654';
      ctx.fillRect(tx, 334, 6, 3);
      ctx.fillRect(tx, 349, 6, 3);
    }
    // Sliding chunky throttle T-handle knob
    ctx.fillStyle = '#ff4fb8';
    ctx.fillRect(thrX - 3, 332, 9, 19);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(thrX - 1, 334, 5, 2);
    ctx.fillStyle = '#58f3ff';
    ctx.fillRect(thrX - 1, 341, 5, 3);

    drawPixelText(ctx, `${Math.round(plane.throttle * 100)}%`, 122, 338, PAL.TEXT_CYAN, 1, 'right');

    // Compact RPM micro-gauge
    const rpmNorm = Math.min(1, Math.max(0, 0.25 + plane.throttle * 0.72 + (plane.speed - 140) * 0.0005));
    this.drawMiniDial(148, 338, 12, rpmNorm, 'RPM', '#4cf2ff');

    // 7. Right Console: Integrated 1980s cockpit radio deck w/ live 5-bar equalizer & progress LEDs
    ctx.fillStyle = '#0c0420';
    ctx.fillRect(486, 327, 138, 28);
    ctx.strokeStyle = 'rgba(255, 79, 184, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(486.5, 327.5, 137, 27);

    // Preset [1][2][3] LEDs
    for (let i = 0; i < 3; i++) {
      const on = i === game.radio.stationIndex;
      ctx.fillStyle = on ? '#ff4fb8' : '#2a124e';
      ctx.fillRect(492 + i * 9, 332, 6, 4);
    }
    const deckTag = game.radio.muted ? 'MUTED' : game.radio.name.slice(0, 10);
    drawPixelText(ctx, deckTag, 521, 331, game.radio.muted ? PAL.TEXT_PINK : PAL.TEXT_CYAN, 1);

    // Live 5-bar pixel equalizer
    for (let i = 0; i < 5; i++) {
      const h = game.radio.muted
        ? 1
        : Math.max(2, Math.min(8, Math.round(4 + Math.sin(game.time * (9 + i * 2.1) + i * 1.4) * 3.5)));
      ctx.fillStyle = i % 2 === 0 ? '#4cf2ff' : '#ff52b8';
      ctx.fillRect(598 + i * 4, 340 - h, 3, h);
    }

    // Course progress / Free Explore micro LED strip
    if (game.isFreeMode) {
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = i % 2 === 0 ? '#4cf2ff' : '#ff52b8';
        ctx.fillRect(492 + i * 7, 346, 5, 4);
      }
      drawPixelText(ctx, 'FREE', 618, 345, PAL.TEXT_CYAN, 1, 'right');
    } else {
      const prog = Math.round((game.ringsPassed / FLIGHT.TOTAL_RINGS) * 12);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = i < prog ? '#4cf2ff' : '#261046';
        ctx.fillRect(492 + i * 7, 346, 5, 4);
      }
      drawPixelText(ctx, `${game.ringsPassed}/${FLIGHT.TOTAL_RINGS}`, 618, 345, PAL.TEXT_PINK, 1, 'right');
    }

    // 8. Swaying single-seat center control stick grip peeking cleanly at bottom edge
    const stickX = Math.round(320 + this.visualRoll * 16);
    const stickY = Math.round(355 - plane.pitch * 9);
    ctx.fillStyle = '#0f0524';
    ctx.beginPath();
    ctx.moveTo(stickX - 7, UI_H);
    ctx.lineTo(stickX - 5, stickY);
    ctx.lineTo(stickX + 5, stickY);
    ctx.lineTo(stickX + 7, UI_H);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1;
    ctx.strokeRect(stickX - 4, stickY - 3, 8, 5);
    ctx.fillStyle = '#4cf2ff';
    ctx.fillRect(stickX - 1, stickY - 2, 2, 2);

    ctx.restore();
  }

  private drawAnnunciator(x: number, y: number, label: string, active: boolean, col: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = active ? '#1c0836' : '#0a031a';
    ctx.fillRect(x, y, 18, 10);
    ctx.strokeStyle = active ? col : 'rgba(92, 66, 138, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, 17, 9);
    drawPixelText(ctx, label, x + 9, y + 3, active ? col : '#4a356e', 1, 'center');
  }

  private drawMiniDial(cx: number, cy: number, r: number, normVal: number, label: string, col: string): void {
    const ctx = this.ctx;
    const v = Math.max(0, Math.min(1, normVal));
    ctx.fillStyle = '#0b0320';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    const ang = Math.PI * 0.8 + v * Math.PI * 1.4;
    ctx.strokeStyle = '#ff52b8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 3), cy + Math.sin(ang) * (r - 3));
    ctx.stroke();
    ctx.fillStyle = '#e0ffff';
    ctx.fillRect(cx - 1, cy - 1, 2, 2);
    drawPixelText(ctx, label, cx, cy + 4, PAL.TEXT_CYAN, 1, 'center');
  }

  private drawAirspeedGauge(cx: number, cy: number, r: number, speed: number): void {
    const ctx = this.ctx;
    const v = Math.max(0, Math.min(1, (speed - 90) / 310));
    const stallEnd = Math.max(0.05, Math.min(1, (FLIGHT.STALL_SPEED - 90) / 310));

    ctx.fillStyle = '#0a031e';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Stall danger arc & safe cyan cruise arc
    ctx.strokeStyle = 'rgba(255, 56, 152, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, Math.PI * 0.78, Math.PI * 0.78 + stallEnd * Math.PI * 1.44);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(76, 242, 255, 0.68)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, Math.PI * 0.78 + stallEnd * Math.PI * 1.44, Math.PI * 2.22);
    ctx.stroke();

    // Fine ticks
    ctx.strokeStyle = '#8ef9ff';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.78 + (i / 10) * Math.PI * 1.44;
      const inR = i % 2 === 0 ? r - 6 : r - 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inR, cy + Math.sin(a) * inR);
      ctx.lineTo(cx + Math.cos(a) * (r - 1.5), cy + Math.sin(a) * (r - 1.5));
      ctx.stroke();
    }

    const ang = Math.PI * 0.78 + v * Math.PI * 1.44;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 5), cy + Math.sin(ang) * (r - 5));
    ctx.stroke();
    ctx.fillStyle = '#ff52b8';
    ctx.fillRect(cx - 2, cy - 2, 4, 4);

    drawPixelText(ctx, 'KTS', cx, cy - 11, PAL.TEXT_PINK, 1, 'center');
    drawPixelText(ctx, String(Math.round(speed)), cx, cy + 7, PAL.TEXT_CYAN, 1, 'center');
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

    // Vertical speed ticks (zero at left 9-o'clock, up = climb, down = dive)
    ctx.strokeStyle = '#ff7ad0';
    ctx.lineWidth = 1;
    for (let i = -3; i <= 3; i++) {
      const a = Math.PI + i * 0.42;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
      ctx.lineTo(cx + Math.cos(a) * (r - 1.5), cy + Math.sin(a) * (r - 1.5));
      ctx.stroke();
    }
    const ang = Math.PI - normClimb * 1.26;
    ctx.strokeStyle = normClimb >= 0 ? '#58f3ff' : '#ff52b8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 4), cy + Math.sin(ang) * (r - 4));
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, cy - 1, 2, 2);
    drawPixelText(ctx, 'VSI', cx, cy + 5, PAL.TEXT_CYAN, 1, 'center');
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
    const pOff = Math.round(pitch * 26);

    // Upper dusk indigo sky & lower velvet magenta ground hemisphere
    ctx.fillStyle = '#241468';
    ctx.fillRect(-r - 4, -r - 4, r * 2 + 8, r + 4 + pOff);
    ctx.fillStyle = '#5e145e';
    ctx.fillRect(-r - 4, pOff, r * 2 + 8, r + 12);

    // Crisp neon horizon bar
    ctx.fillStyle = '#ff6ad0';
    ctx.fillRect(-r - 4, pOff - 1, r * 2 + 8, 2);

    // Pitch ladder rungs
    ctx.fillStyle = '#8ef9ff';
    for (const step of [-16, -8, 8, 16]) {
      const w = Math.abs(step) === 8 ? 10 : 6;
      ctx.fillRect(-w, pOff + step, w * 2, 1);
    }
    ctx.restore();

    // Outer instrument bezel + top bank scale ticks
    ctx.strokeStyle = '#48f3ff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#ff6ac8';
    ctx.lineWidth = 1;
    for (const deg of [-45, -30, -15, 0, 15, 30, 45]) {
      const a = -Math.PI / 2 + (deg * Math.PI) / 180;
      const inR = deg === 0 ? r - 5 : r - 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inR, cy + Math.sin(a) * inR);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }

    // Fixed miniature aircraft wing reticle
    ctx.fillStyle = '#ffd6f2';
    ctx.fillRect(cx - 12, cy, 8, 2);
    ctx.fillRect(cx + 4, cy, 8, 2);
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

    // Rotating cardinal needle ticks
    const labels: Array<[string, number, string]> = [
      ['N', 0, '#ff4fb8'],
      ['E', Math.PI * 0.5, '#8ef9ff'],
      ['S', Math.PI, '#8ef9ff'],
      ['W', -Math.PI * 0.5, '#8ef9ff'],
    ];
    for (const [ch, angOff, col] of labels) {
      const a = -Math.PI / 2 + angOff - heading;
      const px = Math.round(cx + Math.cos(a) * (r - 5));
      const py = Math.round(cy + Math.sin(a) * (r - 5));
      drawPixelText(ctx, ch, px, py - 3, col, 1, 'center');
    }

    // Top fixed lubber marker triangle
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 1, cy - r, 2, 3);

    const deg = Math.round((((heading * 180) / Math.PI) % 360 + 360) % 360);
    drawPixelText(ctx, String(deg).padStart(3, '0'), cx, cy - 2, PAL.TEXT_PINK, 1, 'center');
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
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.strokeStyle = '#8ef9ff';
    ctx.lineWidth = 1;
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 5), cy + Math.sin(a) * (r - 5));
      ctx.lineTo(cx + Math.cos(a) * (r - 1.5), cy + Math.sin(a) * (r - 1.5));
      ctx.stroke();
    }

    // Short thick 1000s pointer
    ctx.strokeStyle = '#ff52b8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(thousandsAng) * (r - 10), cy + Math.sin(thousandsAng) * (r - 10));
    ctx.stroke();

    // Long fine 100s pointer
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hundredsAng) * (r - 4), cy + Math.sin(hundredsAng) * (r - 4));
    ctx.stroke();

    ctx.fillStyle = '#4cf2ff';
    ctx.fillRect(cx - 2, cy - 2, 4, 4);
    drawPixelText(ctx, 'ALT', cx, cy - 11, PAL.TEXT_PINK, 1, 'center');
    drawPixelText(ctx, String(Math.round(clampedAlt)), cx, cy + 7, PAL.TEXT_CYAN, 1, 'center');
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
      drawPixelText(ctx, `SPD ${Math.round(plane.speed)}  ALT ${Math.round(plane.z * 3)}`, UI_W - 158, 27, PAL.TEXT_PINK_BRIGHT, 1);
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

    // BOTTOM-LEFT speed & altitude box
    this.drawHudBox(10, 282, 92, 34, '#ff4fb8');
    drawPixelText(ctx, `SPD ${Math.round(plane.speed)}`, 18, 289, PAL.TEXT_CYAN, 1);
    drawPixelText(ctx, `ALT ${Math.round(plane.z * 3)}`, 18, 301, PAL.TEXT_PINK, 1);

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

    const popupBaseY = game.isOffTrack ? 86 : 74;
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

    // Lower-center radio DJ ticker
    if (game.mode !== 'PAUSED' && game.radio.djTimer > 0 && game.radio.djLine) {
      const a = Math.min(0.94, game.radio.djTimer * 1.4);
      ctx.save();
      ctx.globalAlpha = a;
      const w = Math.min(420, measurePixelText(game.radio.djLine, 1) + 20);
      this.drawHudBox(Math.round(UI_W / 2 - w / 2), 268, w, 19, '#ff4fb8');
      drawPixelText(ctx, game.radio.djLine, UI_W / 2, 274, PAL.TEXT_PINK_BRIGHT, 1, 'center');
      ctx.restore();
    }

    // Crisp Salty speech bubble anchored neatly above his pixel perch
    if (game.mode !== 'PAUSED' && game.salty.timer > 0 && game.salty.line) {
      const text = game.salty.line;
      const tw = Math.min(248, measurePixelText(text, 1) + 18);
      const bx = UI_W - tw - 10;
      const by = 248;
      this.drawHudBox(bx, by, tw, 19, '#46f2ff');
      ctx.fillStyle = '#46f2ff';
      ctx.fillRect(556, by + 19, 2, 6);
      drawPixelText(ctx, text, bx + 9, by + 6, game.salty.color, 1);
    }

    if (game.mode === 'PLAYING' && game.isNearEdge) {
      const flash = Math.sin(game.time * 12) > -0.15;
      const ex = UI_W / 2;
      const ey = game.isOffTrack ? 96 : 84;
      this.drawHudBox(ex - 68, ey, 136, 18, flash ? '#46f2ff' : '#ff4fb8');
      drawPixelText(
        ctx,
        game.edgeWarning || 'TURNING BACK',
        ex,
        ey + 6,
        flash ? PAL.TEXT_CYAN : PAL.TEXT_PINK_BRIGHT,
        1,
        'center',
      );
    }

    if (game.mode === 'PLAYING' && plane.speed < FLIGHT.STALL_SPEED) {
      const flash = Math.sin(game.time * 16) > -0.1;
      const sx = UI_W / 2;
      const sy = game.isOffTrack ? 76 : 62;
      this.drawHudBox(sx - 64, sy, 128, 19, flash ? '#ff3ea8' : '#46f2ff');
      drawPixelText(
        ctx,
        'STALL! HOLD W',
        sx,
        sy + 6,
        flash ? PAL.TEXT_PINK_BRIGHT : PAL.TEXT_CYAN,
        1,
        'center',
      );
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
    this.drawHudBox(150, 78, 340, 200, '#46f2ff', 0.94);
    drawPixelTitle(ctx, 'PAUSED', UI_W / 2, 92, 4, 'center');
    drawPixelText(ctx, `RADIO: ${game.radio.name}`, UI_W / 2, 136, PAL.TEXT_CYAN, 1, 'center');
    drawPixelText(ctx, 'ESC OR CLICK : RESUME', UI_W / 2, 162, PAL.TEXT_CYAN, 1, 'center');
    drawPixelText(ctx, 'R / 1-3 : SWITCH STATION', UI_W / 2, 184, PAL.TEXT_PINK, 1, 'center');
    drawPixelText(ctx, 'M : MUTE / UNMUTE', UI_W / 2, 206, PAL.TEXT_CYAN, 1, 'center');
    drawPixelText(ctx, 'ENTER : REPLAY 40 RINGS', UI_W / 2, 231, PAL.TEXT_PINK, 1, 'center');
    if (game.best.cleared) {
      drawPixelText(ctx, 'F : FREE EXPLORE', UI_W / 2, 254, PAL.TEXT_CYAN, 1, 'center');
    } else {
      drawPixelText(ctx, 'FREE EXPLORE : LOCKED', UI_W / 2, 254, PAL.TEXT_PINK_DIM, 1, 'center');
    }
    for (const pop of game.popups) {
      const a = Math.min(1, (pop.life / pop.maxLife) * 2.2);
      ctx.save();
      ctx.globalAlpha = a;
      const py = 286 + pop.yOffset * 0.35;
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
      const py = 246 + pop.yOffset * 0.35;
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
