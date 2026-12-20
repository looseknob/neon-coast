export const BUF_W = 640;
export const BUF_H = 360;
// Crisp retro-HD pixel-art output (960x540 = exact 2x2 integer scale on 1920x1080!)
export const RENDER_SCALE = 1.5;
export const PHYS_W = Math.round(BUF_W * RENDER_SCALE);
export const PHYS_H = Math.round(BUF_H * RENDER_SCALE);

// Full-scale 16384x16384 coastal metropolis (1 unit = 0.25m -> 4.096 km x 4.096 km = 16.8 km^2),
// backed by a crisp 4096x4096 painted ground map (1.0m per texel!).
export const WORLD_SIZE = 16384;
export const DESIGN_SIZE = 2048;
export const TEX_SIZE = 4096;
export const WORLD_TO_TEX = TEX_SIZE / WORLD_SIZE; // 0.25
export const WORLD_TO_DESIGN = DESIGN_SIZE / WORLD_SIZE; // 0.125

export const STORAGE_KEY = 'neon_coast_best_v2';

export const PAL = {
  // ALL text strictly washed cyan and neon pink (1980s retro arcade palette)
  TEXT_CYAN: '#8ef9ff',
  TEXT_CYAN_DIM: '#3eb6c9',
  TEXT_PINK: '#ff4eb8',
  TEXT_PINK_BRIGHT: '#ff96d6',
  TEXT_PINK_DIM: '#b6247d',

  // Sky & twilight
  SKY_TOP: '#07021c',
  SKY_UPPER: '#15063b',
  SKY_MID: '#330b62',
  SKY_LOWER: '#78107a',
  SKY_BAND: '#cf1788',
  SKY_HORIZON: '#ff2896',
  SUN_TOP: '#ffe888',
  SUN_MID: '#ff7fb0',
  SUN_BOT: '#ff2e92',

  // Water & ground (deep indigo-violet bay + sweeping magenta outer ocean + electric cyan shallows)
  OCEAN_DEEP: '#1a1154',
  OCEAN_MID: '#361270',
  OCEAN_GLOW: '#c41684',
  BAY_DEEP: '#1d145c',
  BAY_MID: '#2f1974',
  SHORE_CYAN: '#3cf2ff',
  SHORE_FOAM: '#e6ffff',

  // Neon accents
  CYAN: '#3cf2ff',
  CYAN_BRIGHT: '#b8fdff',
  CYAN_DARK: '#157c9e',
  PINK: '#ff3aa6',
  PINK_BRIGHT: '#ffa6dc',
  PINK_DARK: '#921562',
  MAGENTA: '#d91f9c',
  PURPLE: '#4b167a',
  PURPLE_DARK: '#1c0933',
  INDIGO: '#120729',
  BLACK: '#06020f',
} as const;

export function packABGR(hex: string): number {
  const c = hex.startsWith('#') ? hex.slice(1) : hex;
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

export const FLIGHT = {
  START_TIME: 45,
  RING_TIME_BONUS: 2,
  PERFECT_TIME_BONUS: 1,
  BALLOON_TIME_BONUS: 5,
  RING_POINTS: 100,
  BALLOON_POINTS: 250,
  MISS_TELEPORT_TIME: 6.0,
  TOTAL_RINGS: 40,
  MIN_SPEED: 140,
  STALL_SPEED: 205,
  CRUISE_SPEED: 300,
  MAX_SPEED: 470,
  MIN_ALT: 22,
  MAX_ALT: 920,
  TAKEOFF_ALT: 104,
  WATER_CRASH_ALT: 10,
  EDGE_WARN_MARGIN: 1450,
  EDGE_TURN_MARGIN: 980,
  FOV: 360,
  NEAR_CLIP: 20,
} as const;
