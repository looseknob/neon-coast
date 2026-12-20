import { DESIGN_SIZE, TEX_SIZE, WORLD_SIZE, WORLD_TO_DESIGN, WORLD_TO_TEX } from './constants';
import type {
  AtcTower,
  Boat,
  Bridge,
  Building,
  CargoCrane,
  CarLight,
  LifeguardTower,
  Lighthouse,
  PalmTree,
} from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorldMap {
  size: number;
  texSize: number;
  worldToTex: number;
  groundCanvas: HTMLCanvasElement;
  groundPixels: Uint32Array;
  waterMask: Uint8Array;
  buildings: Building[];
  bridges: Bridge[];
  palms: PalmTree[];
  lighthouses: Lighthouse[];
  lifeguardTowers: LifeguardTower[];
  cranes: CargoCrane[];
  atcTower: AtcTower;
  initialBoats: Boat[];
  initialCars: CarLight[];
  runway: {
    cx: number;
    yStart: number;
    yEnd: number;
    width: number;
  };
  spireBuilding: Building;
  hotelsWithBalconies: Building[];
  beachWestX: (wy: number) => number;
  beachEastX: (wy: number) => number;
  mainlandWestX: (wy: number) => number;
  mainlandEastX: (wy: number) => number;
  isWaterAt: (wx: number, wy: number) => boolean;
}

const MAINLAND_Y_TOP = 185;
const MAINLAND_Y_BOT = 1885;

// Smooth coastline curves defined in 2048 design space, scaled x8 to 16384 world space (1 unit = 0.25m)
function texMainlandWestX(ty: number): number {
  const wave = Math.sin(ty * 0.0052 + 0.9) * 26 + Math.cos(ty * 0.011) * 14;
  // Smooth westward peninsula for the NW airport tarmac
  const apCenter = 370;
  const apDist = (ty - apCenter) / 165;
  const apBulge = Math.exp(-apDist * apDist * 1.9) * 96;
  // Taper softly near north and south capes so mainland forms a natural island surrounded by outer ocean
  const northTaper = ty < 300 ? Math.pow((300 - ty) / 115, 2) * 130 : 0;
  const southTaper = ty > 1750 ? Math.pow((ty - 1750) / 135, 2) * 180 : 0;
  return 184 + wave - apBulge + northTaper + southTaper;
}

function texMainlandEastX(ty: number): number {
  const n = Math.sin(ty * 0.0042) * 30 + Math.cos(ty * 0.0095) * 14;
  const southRecede = ty > 1520 ? (ty - 1520) * 0.16 : 0;
  const northAdvance = ty < 480 ? (480 - ty) * 0.18 : 0;
  const northTip = ty < 260 ? (260 - ty) * 1.0 : 0;
  const southTip = ty > 1800 ? (ty - 1800) * 0.95 : 0;
  return 735 + n - southRecede + northAdvance - northTip - southTip;
}

function texBeachWestX(ty: number): number {
  const arc = -Math.pow((ty - 1150) / 980, 2) * 58;
  const wave = Math.sin(ty * 0.0055 + 0.6) * 22 + Math.cos(ty * 0.011) * 9;
  return 1255 + arc + wave;
}

function texBeachEastX(ty: number): number {
  const wave = Math.sin(ty * 0.004) * 20;
  const t = Math.max(0, Math.min(1, (ty - 1380) / 260));
  const smooth = t * t * (3 - 2 * t);
  const widthBase = 236 + wave * (1 - smooth) + 20 * smooth;
  const tipTaper =
    ty < 250 ? Math.max(24, widthBase - (250 - ty) * 0.92)
    : ty > 1880 ? Math.max(24, widthBase - (ty - 1880) * 1.15)
    : widthBase;
  return texBeachWestX(ty) + tipTaper;
}

export function mainlandWestX(wy: number): number {
  return texMainlandWestX(wy * WORLD_TO_DESIGN) / WORLD_TO_DESIGN;
}
export function mainlandEastX(wy: number): number {
  return texMainlandEastX(wy * WORLD_TO_DESIGN) / WORLD_TO_DESIGN;
}
export function beachWestX(wy: number): number {
  return texBeachWestX(wy * WORLD_TO_DESIGN) / WORLD_TO_DESIGN;
}
export function beachEastX(wy: number): number {
  return texBeachEastX(wy * WORLD_TO_DESIGN) / WORLD_TO_DESIGN;
}

interface Island {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  name: string;
}

const TEX_ISLANDS: Island[] = [
  { cx: 1005, cy: 1135, rx: 122, ry: 48, name: 'PALM KEY' },
  { cx: 1040, cy: 765, rx: 116, ry: 45, name: 'STAR KEY' },
  { cx: 970, cy: 1555, rx: 82, ry: 34, name: 'CORAL KEY' },
  { cx: 1070, cy: 525, rx: 92, ry: 38, name: 'SOLARIS KEY' },
];

// Small scenic outer keys softening the ocean perimeter so the city fades into sea & mist
const OUTER_KEYS: Island[] = [
  { cx: 105, cy: 1080, rx: 46, ry: 74, name: 'WEST KEY' },
  { cx: 118, cy: 1545, rx: 42, ry: 56, name: 'LAGOON KEY' },
  { cx: 880, cy: 108, rx: 64, ry: 30, name: 'NORTH SHOAL' },
  { cx: 980, cy: 1968, rx: 56, ry: 28, name: 'SOUTH REEF' },
  { cx: 1695, cy: 1340, rx: 40, ry: 54, name: 'CRESCENT ISLE' },
];

function isPointInTexIsland(tx: number, ty: number, pad = 0): boolean {
  for (const isl of TEX_ISLANDS) {
    const dx = (tx - isl.cx) / (isl.rx + pad);
    const dy = (ty - isl.cy) / (isl.ry + pad);
    if (dx * dx + dy * dy <= 1) return true;
  }
  for (const key of OUTER_KEYS) {
    const dx = (tx - key.cx) / (key.rx + pad);
    const dy = (ty - key.cy) / (key.ry + pad);
    if (dx * dx + dy * dy <= 1) return true;
  }
  return false;
}

function roundRectTex(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function createWorldData(renderCanvas = true): WorldMap {
  const rng = mulberry32(19860420);
  const ts = TEX_SIZE;
  const ds = DESIGN_SIZE;
  const ws = WORLD_SIZE;
  const S = ws / ds; // 8.0 world units per design texel (2.0m), 4.0 per rendered texel (1.0m)

  // Graceful triple suspension causeways crossing the crystal bay
  const texBridges = [
    { id: 0, name: 'SOUTH CAUSEWAY', ty: 1360, tx1: texMainlandEastX(1360) - 10, tx2: texBeachWestX(1360) + 12, tw: 34, dh: 34, px: [912, 1096], ph: 210, trim: '#53f3ff', deck: '#24124d' },
    { id: 1, name: 'MIDTOWN CAUSEWAY', ty: 920, tx1: texMainlandEastX(920) - 10, tx2: texBeachWestX(920) + 12, tw: 32, dh: 30, px: [932, 1076], ph: 185, trim: '#ff4fb8', deck: '#2b1250' },
    { id: 2, name: 'HARBOR CAUSEWAY', ty: 560, tx1: texMainlandEastX(560) - 10, tx2: texBeachWestX(560) + 12, tw: 28, dh: 28, px: [940, 1088], ph: 168, trim: '#98e6ff', deck: '#261452' },
  ];

  const bridges: Bridge[] = texBridges.map((tb) => ({
    id: tb.id,
    name: tb.name,
    y: tb.ty * S,
    x1: tb.tx1 * S,
    x2: tb.tx2 * S,
    width: tb.tw * S,
    deckHeight: tb.dh,
    pylonXs: tb.px.map((x) => x * S),
    pylonHeight: tb.ph,
    trimColor: tb.trim,
    deckColor: tb.deck,
  }));

  const texRunway = {
    cx: Math.round(texBeachWestX(1720) + 108),
    yStart: 1895,
    yEnd: 1555,
    width: 48,
  };

  const buildings: Building[] = [];
  const hotelsWithBalconies: Building[] = [];
  let nextId = 1;

  // Helper to check non-overlap before placing filler buildings
  const canPlace = (x: number, y: number, w: number, d: number, pad = 22): boolean => {
    for (const b of buildings) {
      if (Math.abs(x - b.x) < (w + b.w) * 0.5 + pad && Math.abs(y - b.y) < (d + b.d) * 0.5 + pad) {
        return false;
      }
    }
    return true;
  };

  // Hero Centerpiece Spire Tower (Ring 40 floats directly above this spire!)
  const spireBuilding: Building = {
    id: nextId++,
    x: 562 * S,
    y: 865 * S,
    w: 230,
    d: 230,
    h: 495,
    kind: 'spire',
    wallColor: '#4c2685',
    sideColor: '#1d1247',
    roofColor: '#ff52b8',
    trimColor: '#78f9ff',
    windowColor: '#b5fcff',
    windowAltColor: '#ff8fd3',
    hasBeacon: false,
    hasSpire: true,
    spireHeight: 118,
    stepTier: true,
    rows: 34,
    cols: 6,
  };
  buildings.push(spireBuilding);

  // Rich, varied Downtown Skyline — sunset-magenta lit & electric-cyan glass themes
  const downtownSpecs: Array<[number, number, number, number, number, Building['kind'], number]> = [
    [495, 815, 68, 62, 192, 'stepped', 0],
    [625, 825, 62, 58, 178, 'glass', 1],
    [515, 950, 72, 62, 184, 'tower', 2],
    [635, 955, 64, 58, 168, 'twin', 0],
    [440, 880, 58, 56, 158, 'stepped', 1],
    [435, 760, 62, 54, 148, 'tower', 0],
    [560, 745, 74, 58, 182, 'glass', 2],
    [635, 710, 60, 54, 156, 'tower', 1],
    [495, 675, 66, 56, 146, 'stepped', 3],
    [580, 640, 64, 58, 164, 'glass', 0],
    [420, 650, 56, 52, 130, 'tower', 2],
    [665, 600, 56, 52, 138, 'condo', 1],
    [540, 560, 68, 56, 144, 'tower', 0],
    [455, 565, 58, 52, 122, 'condo', 3],
    [365, 725, 60, 56, 134, 'tower', 1],
    [360, 825, 56, 52, 124, 'condo', 0],
    [375, 940, 62, 56, 138, 'stepped', 2],
    [450, 1025, 66, 58, 166, 'glass', 0],
    [575, 1030, 70, 60, 174, 'stepped', 1],
    [655, 1050, 60, 54, 152, 'tower', 2],
    [515, 1110, 64, 56, 158, 'tower', 3],
    [605, 1130, 66, 56, 146, 'glass', 0],
    [425, 1135, 58, 52, 128, 'condo', 1],
    [670, 1165, 54, 50, 118, 'condo', 2],
    [585, 1245, 68, 58, 162, 'glass', 0],
    [645, 1275, 58, 52, 142, 'tower', 1],
    [505, 1265, 60, 54, 134, 'condo', 3],
    [555, 1440, 64, 56, 154, 'stepped', 0],
    [630, 1460, 58, 52, 136, 'tower', 1],
    [480, 1460, 56, 52, 122, 'condo', 2],
    [590, 1555, 60, 54, 128, 'condo', 1],
    [650, 1570, 54, 50, 110, 'condo', 0],
    [350, 610, 54, 50, 104, 'condo', 2],
    [335, 1055, 56, 52, 112, 'condo', 1],
    [390, 1225, 54, 50, 102, 'condo', 0],
    [490, 480, 58, 50, 112, 'condo', 3],
    [600, 485, 60, 50, 124, 'tower', 0],
    [665, 475, 52, 48, 104, 'condo', 1],
    [290, 740, 52, 48, 96, 'condo', 2],
    [285, 860, 54, 48, 108, 'tower', 1],
    [295, 975, 50, 48, 92, 'condo', 0],
    [415, 1385, 54, 48, 108, 'tower', 2],
    [535, 1365, 58, 50, 120, 'glass', 0],
    [615, 1365, 52, 48, 106, 'condo', 3],
    [680, 770, 48, 46, 128, 'glass', 0],
    [682, 895, 50, 46, 134, 'tower', 1],
    [520, 415, 52, 48, 96, 'condo', 1],
    [625, 410, 50, 46, 102, 'condo', 2],
    [435, 1555, 52, 48, 98, 'condo', 3],
    [520, 1635, 52, 46, 90, 'condo', 0],
    [470, 725, 44, 42, 138, 'glass', 2],
    [600, 880, 46, 44, 154, 'stepped', 3],
    [545, 995, 44, 44, 146, 'tower', 0],
    [465, 935, 44, 44, 128, 'condo', 1],
    [325, 510, 52, 46, 86, 'condo', 1],
    [390, 495, 50, 46, 92, 'tower', 2],
    [245, 680, 48, 44, 74, 'condo', 3],
    [235, 810, 48, 44, 82, 'condo', 0],
    [240, 940, 48, 44, 78, 'condo', 1],
    [260, 1090, 48, 44, 84, 'condo', 2],
    [340, 1170, 48, 46, 88, 'condo', 3],
    [350, 1310, 50, 46, 82, 'condo', 0],
    [445, 1475, 48, 44, 86, 'condo', 1],
    [395, 1640, 50, 44, 76, 'condo', 2],
    [595, 1665, 50, 44, 82, 'condo', 3],
    [455, 360, 48, 44, 76, 'condo', 0],
    [560, 355, 52, 44, 84, 'tower', 1],
    [665, 350, 46, 42, 74, 'condo', 2],
    [300, 1440, 46, 42, 72, 'condo', 1],
    [310, 620, 44, 42, 76, 'condo', 0],
    [225, 1210, 44, 40, 64, 'condo', 3],
    [205, 760, 44, 40, 66, 'condo', 2],
    [215, 900, 44, 40, 70, 'condo', 1],
    [675, 655, 42, 40, 108, 'glass', 0],
    [678, 1000, 42, 40, 112, 'tower', 3],
    [672, 1225, 42, 40, 96, 'condo', 1],
    // Extra heroic waterfront & financial-core skyline towers for a dense iconic silhouette
    [700, 820, 46, 44, 152, 'glass', 1],
    [698, 950, 44, 42, 146, 'stepped', 0],
    [694, 710, 46, 42, 134, 'tower', 2],
    [694, 1090, 46, 44, 140, 'glass', 1],
    [690, 1185, 44, 40, 122, 'twin', 0],
    [535, 795, 50, 48, 206, 'stepped', 1],
    [590, 795, 52, 46, 198, 'glass', 0],
    [560, 920, 56, 50, 214, 'twin', 2],
    [485, 890, 50, 46, 186, 'glass', 3],
    [630, 885, 52, 46, 192, 'stepped', 1],
    [565, 690, 58, 50, 178, 'glass', 0],
    [520, 1050, 54, 48, 176, 'stepped', 1],
    [615, 1080, 50, 46, 166, 'tower', 2],
  ];

  const towerThemes = [
    { wall: '#2886c4', side: '#141548', roof: '#7cf7ff', trim: '#78f9ff', win: '#c8ffff', alt: '#ff64c4' },
    { wall: '#b8328e', side: '#2d104f', roof: '#ff96d6', trim: '#ff4eb8', win: '#ffd6ef', alt: '#78f9ff' },
    { wall: '#323a98', side: '#130e3d', roof: '#64f2ff', trim: '#6cf7ff', win: '#b0fdff', alt: '#ff6bc8' },
    { wall: '#8f30a0', side: '#270f4a', roof: '#ff70c8', trim: '#8ef9ff', win: '#ccffff', alt: '#ffa6dc' },
  ];

  for (const [tx, ty, w0, d0, h0, kind, themeIdx] of downtownSpecs) {
    const th = towerThemes[themeIdx % towerThemes.length];
    const w = Math.round(w0 * 3.15);
    const d = Math.round(d0 * 3.15);
    const h = Math.round(h0 * 2.24);
    const isStepped = kind === 'stepped' || kind === 'twin';
    buildings.push({
      id: nextId++,
      x: tx * S,
      y: ty * S,
      w,
      d,
      h,
      kind,
      wallColor: th.wall,
      sideColor: th.side,
      roofColor: th.roof,
      trimColor: th.trim,
      windowColor: th.win,
      windowAltColor: th.alt,
      hasBeacon: false,
      stepTier: isStepped,
      hasSpire: h >= 245,
      spireHeight: 42 + Math.floor(rng() * 34),
      rows: Math.max(8, Math.floor(h / 16)),
      cols: Math.max(3, Math.floor(w / 30)),
    });
  }

  // Lush Pastel Art Deco Hotel Strip along the Neon Coast Beach (Neon Strip & Palm Ave)
  const hotelPalettes = [
    { wall: '#f28ac8', side: '#8c3d82', roof: '#ffcce9', trim: '#66f7ff', win: '#d4ffff', alt: '#fff5fb' },
    { wall: '#7cdbf2', side: '#336b9e', roof: '#cef9ff', trim: '#ff52b8', win: '#ffffff', alt: '#ff96d3' },
    { wall: '#cb94f5', side: '#693c9c', roof: '#edd4ff', trim: '#5df5ff', win: '#b8fcff', alt: '#ff96d3' },
    { wall: '#f7a5d0', side: '#944380', roof: '#ffd9ee', trim: '#66f7ff', win: '#fff2fa', alt: '#8ef9ff' },
    { wall: '#94b8f8', side: '#3f56a6', roof: '#d4e6ff', trim: '#ff52b8', win: '#f5fbff', alt: '#ffa6dc' },
  ];

  let hotelIdx = 0;
  for (let ty = 290; ty <= 1500; ty += 56) {
    if (Math.abs(ty - 560) < 44 || Math.abs(ty - 920) < 46 || Math.abs(ty - 1360) < 46) continue;
    const ex = texBeachEastX(ty);
    const wx = texBeachWestX(ty);
    const pal = hotelPalettes[hotelIdx % hotelPalettes.length];
    const hHeight = Math.round((48 + Math.floor(rng() * 44)) * 1.92);
    const hotelW = Math.round((56 + Math.floor(rng() * 14)) * 3.0);
    const hotelD = Math.round((62 + Math.floor(rng() * 14)) * 3.0);
    const hx = (ex - 96) * S;
    const hy = ty * S;
    if (canPlace(hx, hy, hotelW, hotelD, 28)) {
      const hotel: Building = {
        id: nextId++,
        x: hx,
        y: hy,
        w: hotelW,
        d: hotelD,
        h: hHeight,
        kind: 'hotel',
        wallColor: pal.wall,
        sideColor: pal.side,
        roofColor: pal.roof,
        trimColor: pal.trim,
        windowColor: pal.win,
        windowAltColor: pal.alt,
        hasBalcony: true,
        isHotel: true,
        stepTier: hotelIdx % 2 === 0,
        rows: Math.max(4, Math.floor(hHeight / 15)),
        cols: 4,
      };
      buildings.push(hotel);
      if (hotelIdx % 2 === 0 || hotelsWithBalconies.length < 18) {
        hotelsWithBalconies.push(hotel);
      }
    }

    if (hotelIdx % 2 === 1) {
      const pal2 = hotelPalettes[(hotelIdx + 2) % hotelPalettes.length];
      const h2 = Math.round((62 + Math.floor(rng() * 58)) * 2.02);
      const cx = (wx + 28) * S;
      const cy = (ty + 6) * S;
      if (canPlace(cx, cy, 148, 158, 28)) {
        buildings.push({
          id: nextId++,
          x: cx,
          y: cy,
          w: 148,
          d: 158,
          h: h2,
          kind: 'condo',
          wallColor: pal2.wall,
          sideColor: pal2.side,
          roofColor: pal2.roof,
          trimColor: pal2.trim,
          windowColor: pal2.win,
          windowAltColor: pal2.alt,
          hasBeacon: false,
          isHotel: true,
          rows: Math.max(4, Math.floor(h2 / 15)),
          cols: 4,
        });
      }
    }
    hotelIdx++;
  }

  // Pastel luxury coastal villas on all 4 bay islands
  for (const isl of TEX_ISLANDS) {
    for (let i = 0; i < 6; i++) {
      const ang = i * ((Math.PI * 2) / 6) + 0.3;
      const vx = (isl.cx + Math.cos(ang) * (isl.rx * 0.48)) * S;
      const vy = (isl.cy + Math.sin(ang) * (isl.ry * 0.36)) * S;
      const pal = hotelPalettes[(i + Math.floor(isl.cx)) % hotelPalettes.length];
      if (canPlace(vx, vy, 108, 96, 18)) {
        buildings.push({
          id: nextId++,
          x: vx,
          y: vy,
          w: 108,
          d: 96,
          h: Math.round((24 + Math.floor(rng() * 16)) * 1.6),
          kind: 'hotel',
          wallColor: pal.wall,
          sideColor: pal.side,
          roofColor: pal.roof,
          trimColor: pal.trim,
          windowColor: '#d4ffff',
          windowAltColor: '#ff96d3',
          isHotel: true,
          rows: 3,
          cols: 3,
        });
      }
    }
  }

  // Airport hangars & terminal concourses (NW International Airport district)
  const airportBuildings: Array<[number, number, number, number, number]> = [
    [225, 295, 280, 120, 62],
    [155, 395, 190, 110, 48],
    [255, 445, 240, 96, 44],
    [355, 345, 180, 110, 56],
  ];
  for (const [ax, ay, aw, ad, ah] of airportBuildings) {
    buildings.push({
      id: nextId++,
      x: ax * S,
      y: ay * S,
      w: aw,
      d: ad,
      h: ah,
      kind: 'hangar',
      wallColor: '#363b7a',
      sideColor: '#1a1545',
      roofColor: '#98ecff',
      trimColor: '#ff69c4',
      windowColor: '#c8ffff',
      windowAltColor: '#ffd6ef',
      rows: 2,
      cols: 5,
    });
  }

  // Palm Links Golf Resort Clubhouse (Mid-North Mainland)
  buildings.push({
    id: nextId++,
    x: 335 * S,
    y: 675 * S,
    w: 196,
    d: 144,
    h: 54,
    kind: 'clubhouse',
    wallColor: '#f5a8d4',
    sideColor: '#823b84',
    roofColor: '#d6ffff',
    trimColor: '#48f2ff',
    windowColor: '#ffecc4',
    windowAltColor: '#b8fcff',
    isHotel: true,
    stepTier: true,
    rows: 3,
    cols: 4,
  });

  // Westside Arts District & North Shore mid-rises stretching toward the western lagoon
  for (let ty = 320; ty <= 1790; ty += 110) {
    const westEdge = texMainlandWestX(ty);
    for (let tx = 140; tx <= 220; tx += 62) {
      if (tx < westEdge + 26) continue; // Keep clear of curved western seawall
      if (tx < 420 && ty > 220 && ty < 530) continue; // Keep airport runways clear
      if (tx > 210 && ty > 560 && ty < 810) continue; // Keep golf fairways clear
      if (tx > 180 && ty > 660 && ty < 1260) continue;
      const x = (tx + (rng() - 0.5) * 18) * S;
      const y = (ty + (rng() - 0.5) * 20) * S;
      if (!canPlace(x, y, 108, 108, 44)) continue;
      const th = towerThemes[(Math.floor(tx + ty)) % towerThemes.length];
      buildings.push({
        id: nextId++,
        x,
        y,
        w: 108,
        d: 108,
        h: Math.round((34 + Math.floor(rng() * 34)) * 1.52),
        kind: 'condo',
        wallColor: th.wall,
        sideColor: th.side,
        roofColor: th.roof,
        trimColor: th.trim,
        windowColor: th.win,
        windowAltColor: th.alt,
        rows: 4,
        cols: 3,
      });
    }
  }

  // Iconic Fake 3D Landmarks: North Shore Lighthouse, 3 Harbor Cargo Cranes & International ATC Tower!
  const lighthouses: Lighthouse[] = [
    {
      x: (texBeachEastX(175) - 28) * S,
      y: 175 * S,
      h: 225,
      r: 36,
      beamColor: '#ffe9a8',
    },
  ];

  const cranes: CargoCrane[] = [
    { x: 642 * S, y: 1655 * S, h: 175, boomLen: 260, color: '#ff5ebc' },
    { x: 636 * S, y: 1735 * S, h: 185, boomLen: 270, color: '#56f2ff' },
    { x: 628 * S, y: 1815 * S, h: 170, boomLen: 250, color: '#ff90cf' },
  ];

  const atcTower: AtcTower = {
    x: 295 * S,
    y: 355 * S,
    h: 235,
    cabR: 46,
  };

  // Lush dense palm rows lining ocean beach, runway, harbor park, golf links & islands
  const palms: PalmTree[] = [];
  for (let ty = 200; ty <= 1525; ty += 22) {
    if (Math.abs(ty - 560) < 30 || Math.abs(ty - 920) < 30 || Math.abs(ty - 1360) < 30) continue;
    const ex = texBeachEastX(ty);
    palms.push({
      x: (ex - 58 + (rng() - 0.5) * 8) * S,
      y: ty * S,
      h: (28 + rng() * 12) * 2.25,
      lean: (rng() - 0.5) * 0.5,
      variant: Math.floor(rng() * 3),
    });
    if (ty % 44 === 0) {
      palms.push({
        x: (ex - 72 + (rng() - 0.5) * 8) * S,
        y: (ty + 10) * S,
        h: (24 + rng() * 10) * 2.25,
        lean: (rng() - 0.5) * 0.45,
        variant: Math.floor(rng() * 3),
      });
    }
  }
  for (let ty = 1560; ty <= 1900; ty += 36) {
    palms.push({ x: (texRunway.cx - 48) * S, y: ty * S, h: (26 + rng() * 10) * 2.15, lean: -0.35, variant: Math.floor(rng() * 3) });
    palms.push({ x: (texRunway.cx + 48) * S, y: ty * S, h: (26 + rng() * 10) * 2.15, lean: 0.35, variant: Math.floor(rng() * 3) });
  }
  for (let ty = 460; ty <= 1560; ty += 28) {
    if (Math.abs(ty - 560) < 32 || Math.abs(ty - 920) < 32 || Math.abs(ty - 1360) < 32) continue;
    palms.push({ x: (texMainlandEastX(ty) - 22) * S, y: ty * S, h: (26 + rng() * 11) * 2.15, lean: (rng() - 0.5) * 0.45, variant: Math.floor(rng() * 3) });
  }
  for (const isl of TEX_ISLANDS) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      palms.push({
        x: (isl.cx + Math.cos(a) * (isl.rx - 13)) * S,
        y: (isl.cy + Math.sin(a) * (isl.ry - 9)) * S,
        h: (23 + rng() * 9) * 2.1,
        lean: Math.cos(a) * 0.4,
        variant: Math.floor(rng() * 3),
      });
    }
  }
  // Golf links palm clusters
  for (let i = 0; i < 24; i++) {
    palms.push({
      x: (240 + rng() * 185) * S,
      y: (595 + rng() * 180) * S,
      h: (26 + rng() * 10) * 2.1,
      lean: (rng() - 0.5) * 0.4,
      variant: i % 3,
    });
  }

  // Lifeguard towers perched along the glowing pale beach sand strip
  const lifeguardTowers: LifeguardTower[] = [];
  const lgPalettes = [
    { color: '#ff8fd3', trim: '#5df5ff', roof: '#ffe4f6' },
    { color: '#78e8ff', trim: '#ff4fb8', roof: '#d8ffff' },
    { color: '#d09eff', trim: '#66f7ff', roof: '#f0e2ff' },
    { color: '#ff9ec4', trim: '#7ef9ff', roof: '#fff0f7' },
  ];
  let lgIdx = 0;
  for (let ty = 310; ty <= 1510; ty += 128) {
    if (Math.abs(ty - 560) < 42 || Math.abs(ty - 920) < 46 || Math.abs(ty - 1360) < 46) continue;
    const lp = lgPalettes[lgIdx % lgPalettes.length];
    lifeguardTowers.push({
      x: (texBeachEastX(ty) - 34) * S,
      y: ty * S,
      h: 46,
      color: lp.color,
      trim: lp.trim,
      roof: lp.roof,
    });
    lgIdx++;
  }

  // Outer keys palms so perimeter islets stay scenic and lived-in
  for (const key of OUTER_KEYS) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
      palms.push({
        x: (key.cx + Math.cos(a) * (key.rx * 0.55)) * S,
        y: (key.cy + Math.sin(a) * (key.ry * 0.55)) * S,
        h: (21 + rng() * 9) * 2.0,
        lean: Math.cos(a) * 0.45,
        variant: Math.floor(rng() * 3),
      });
    }
  }

  // Boats & sleek yachts cruising the bay + outer ocean
  const initialBoats: Boat[] = [
    { x: 860 * S, y: 1210 * S, vx: 0, vy: -80, len: 108, color: '#6cf5ff', wakePhase: 0.2, minY: 960 * S, maxY: 1310 * S },
    { x: 1165 * S, y: 1050 * S, vx: 0, vy: 86, len: 118, color: '#ff5ebc', wakePhase: 1.4, minY: 955 * S, maxY: 1315 * S },
    { x: 845 * S, y: 740 * S, vx: 0, vy: 76, len: 98, color: '#ff8fd3', wakePhase: 2.3, minY: 600 * S, maxY: 870 * S },
    { x: 1175 * S, y: 690 * S, vx: 0, vy: -84, len: 126, color: '#7cf7ff', wakePhase: 3.1, minY: 600 * S, maxY: 880 * S },
    { x: 890 * S, y: 1500 * S, vx: 0, vy: -72, len: 102, color: '#6cf5ff', wakePhase: 0.8, minY: 1410 * S, maxY: 1760 * S },
    { x: 1160 * S, y: 1590 * S, vx: 0, vy: 76, len: 96, color: '#ff5ebc', wakePhase: 2.9, minY: 1405 * S, maxY: 1820 * S },
    { x: 860 * S, y: 400 * S, vx: 0, vy: 74, len: 112, color: '#7cf7ff', wakePhase: 1.6, minY: 200 * S, maxY: 520 * S },
    { x: 1180 * S, y: 340 * S, vx: 0, vy: -78, len: 106, color: '#ff6ec7', wakePhase: 0.5, minY: 180 * S, maxY: 510 * S },
    { x: 1640 * S, y: 1280 * S, vx: 0, vy: -92, len: 134, color: '#ff8fd3', wakePhase: 1.1, minY: 620 * S, maxY: 1750 * S },
    { x: 1745 * S, y: 920 * S, vx: 0, vy: 88, len: 122, color: '#7cf7ff', wakePhase: 0.6, minY: 520 * S, maxY: 1680 * S },
    { x: 1690 * S, y: 460 * S, vx: 0, vy: -82, len: 116, color: '#ff5ebc', wakePhase: 2.1, minY: 220 * S, maxY: 1080 * S },
  ];

  // Rich traffic network: 240 active vehicles in both directions across causeways,
  // major mainland avenues/boulevards, and curved barrier-island coastal roads!
  const initialCars: CarLight[] = [];
  const sedanCols = ['#d8e6ff', '#8ee6ff', '#ff92cf', '#b9a6ff', '#62c8ff', '#ffd09c', '#a2ffd6'];
  const sportsCols = ['#ff428e', '#2eeeff', '#ff5cc2', '#ffe04d', '#ff7048'];
  const vanCols = ['#e6efff', '#c8d6f5', '#b8f0ff', '#f0d8ff'];
  const busCols = ['#4ef0ff', '#ff64bc', '#f0f7ff'];

  const pickVehicle = (seed: number, allowBus: boolean) => {
    const r = ((seed * 2654435761) >>> 0) % 100;
    if (allowBus && r < 9) {
      return { kind: 'bus' as const, bodyColor: busCols[seed % busCols.length], length: 42, width: 12.5, speedMul: 0.72 };
    }
    if (r < 24) {
      return { kind: 'taxi' as const, bodyColor: '#ffd43b', length: 24, width: 10.5, speedMul: 1.04 };
    }
    if (r < 42) {
      return { kind: 'sports' as const, bodyColor: sportsCols[seed % sportsCols.length], length: 23, width: 10.5, speedMul: 1.24 };
    }
    if (r < 58) {
      return { kind: 'van' as const, bodyColor: vanCols[seed % vanCols.length], length: 28, width: 11.5, speedMul: 0.88 };
    }
    return { kind: 'sedan' as const, bodyColor: sedanCols[seed % sedanCols.length], length: 23, width: 10.2, speedMul: 1.0 };
  };

  let vSeed = 11;
  const addCar = (
    axis: 'x' | 'y',
    xDesign: number,
    yDesign: number,
    z: number,
    dir: 1 | -1,
    baseMag: number,
    minDesign: number,
    maxDesign: number,
    allowBus: boolean,
    followBeach?: 'east' | 'west',
    laneOffset?: number,
  ) => {
    const v = pickVehicle(vSeed++, allowBus);
    const mag = baseMag * v.speedMul * (0.92 + ((vSeed * 17) % 17) * 0.01);
    const headlight = v.kind === 'sports' ? '#e8ffff' : '#fff3c4';
    const taillight = '#ff2f6d';
    const accent = dir > 0 ? (axis === 'x' ? '#b5fcff' : '#ff5ea8') : (axis === 'x' ? '#ff5ea8' : '#b5fcff');
    initialCars.push({
      axis,
      x: xDesign * S,
      y: yDesign * S,
      z,
      speed: dir * mag,
      baseSpeed: dir * mag,
      curSpeed: dir * mag,
      min: minDesign * S,
      max: maxDesign * S,
      color: v.kind === 'sports' ? v.bodyColor : accent,
      kind: v.kind,
      bodyColor: v.bodyColor,
      headlight,
      taillight,
      followBeach,
      laneOffset,
      braking: false,
      length: v.length,
      width: v.width,
    });
  };

  // 1. Causeway bridges (elevated z = 30..36, buses allowed!) — 72 cars
  const causeways = [
    { y: 1360, z: 36, min: 720, max: 1270, off: 6.0, count: 14, spd: 260 },
    { y: 920, z: 32, min: 730, max: 1255, off: 5.8, count: 12, spd: 245 },
    { y: 560, z: 30, min: 730, max: 1255, off: 5.6, count: 10, spd: 235 },
  ];
  for (const cw of causeways) {
    const span = cw.max - cw.min;
    for (let i = 0; i < cw.count; i++) {
      const f0 = cw.min + (i / cw.count) * span;
      const f1 = cw.min + ((i + 0.48) / cw.count) * span;
      addCar('x', f0, cw.y + cw.off, cw.z, 1, cw.spd, cw.min, cw.max, true);
      addCar('x', f1, cw.y - cw.off, cw.z, -1, cw.spd * 0.96, cw.min, cw.max, true);
    }
  }

  // 2. Verified unobstructed mainland E-W avenues (strictly ±3.2 lanes, 0 building/water hits!) — 80 cars
  const ewRoads = [
    { y: 1520, min: 198, max: 700, count: 6, spd: 198 },
    { y: 1392, min: 432, max: 700, count: 4, spd: 192 },
    { y: 1360, min: 206, max: 516, count: 4, spd: 205 },
    { y: 1200, min: 240, max: 700, count: 6, spd: 200 },
    { y: 1072, min: 206, max: 598, count: 5, spd: 190 },
    { y: 1008, min: 192, max: 660, count: 6, spd: 200 },
    { y: 920, min: 192, max: 540, count: 5, spd: 208 },
    { y: 1264, min: 218, max: 486, count: 4, spd: 192 },
  ];
  for (const r of ewRoads) {
    const span = r.max - r.min;
    for (let i = 0; i < r.count; i++) {
      const fx0 = r.min + ((i + 0.2) / r.count) * span;
      const fx1 = r.min + ((i + 0.7) / r.count) * span;
      addCar('x', fx0, r.y + 3.2, 6, 1, r.spd, r.min, r.max, r.y === 920 || r.y === 1360 || r.y === 1200);
      addCar('x', fx1, r.y - 3.2, 6, -1, r.spd * 0.96, r.min, r.max, r.y === 920 || r.y === 1360 || r.y === 1200);
    }
  }

  // 3. Verified unobstructed mainland N-S boulevards (avoiding buildings, Golf, Airport & Port!) — 52 cars
  const nsRoads = [
    { x: 288, min: 990, max: 1424, count: 5, spd: 190, allowBus: false },
    { x: 288, min: 1456, max: 1730, count: 3, spd: 185, allowBus: false },
    { x: 432, min: 1152, max: 1458, count: 4, spd: 196, allowBus: false },
    { x: 504, min: 1284, max: 1720, count: 5, spd: 192, allowBus: false },
    { x: 576, min: 1262, max: 1538, count: 3, spd: 204, allowBus: true },
    { x: 648, min: 726, max: 938, count: 3, spd: 212, allowBus: true },
    { x: 648, min: 1292, max: 1550, count: 3, spd: 212, allowBus: true },
  ];
  for (const r of nsRoads) {
    const span = r.max - r.min;
    for (let i = 0; i < r.count; i++) {
      const fy0 = r.min + ((i + 0.15) / r.count) * span;
      const fy1 = r.min + ((i + 0.65) / r.count) * span;
      // Southbound (+Y) takes right-hand west lane (-3.2); Northbound (-Y) takes east lane (+3.2)
      addCar('y', r.x - 3.2, fy0, 6, 1, r.spd, r.min, r.max, r.allowBus);
      addCar('y', r.x + 3.2, fy1, 6, -1, r.spd * 0.97, r.min, r.max, r.allowBus);
    }
  }

  // 4. Curved barrier-island boulevards (verified 100% on asphalt, ZERO grass or runway crossings!) — 36 cars
  const eastCount = 10;
  for (let i = 0; i < eastCount; i++) {
    const fy0 = 215 + (i / eastCount) * 1265;
    const fy1 = 215 + ((i + 0.5) / eastCount) * 1265;
    addCar('y', texBeachEastX(fy0) - 128.0, fy0, 6, 1, 192, 210, 1492, true, 'east', -128.0 * S);
    addCar('y', texBeachEastX(fy1) - 120.0, fy1, 6, -1, 196, 210, 1492, true, 'east', -120.0 * S);
  }
  const westCount = 8;
  for (let i = 0; i < westCount; i++) {
    const fy0 = 230 + (i / westCount) * 1590;
    const fy1 = 230 + ((i + 0.45) / westCount) * 1590;
    addCar('y', texBeachWestX(fy0) + 44.0, fy0, 6, 1, 178, 210, 1840, false, 'west', 44.0 * S);
    addCar('y', texBeachWestX(fy1) + 52.0, fy1, 6, -1, 182, 210, 1840, false, 'west', 52.0 * S);
  }

  // Build 4096x4096 water mask quickly from the 2048 design grid (2x2 blocks)
  const waterMask = new Uint8Array(ts * ts);
  for (let dy = 0; dy < ds; dy++) {
    const insideMainY = dy >= MAINLAND_Y_TOP && dy <= MAINLAND_Y_BOT;
    const mwx = texMainlandWestX(dy);
    const mex = texMainlandEastX(dy);
    const bx1 = texBeachWestX(dy);
    const bx2 = texBeachEastX(dy);
    const r0 = (dy * 2) * ts;
    const r1 = r0 + ts;
    for (let dx = 0; dx < ds; dx++) {
      const inMainland = insideMainY && dx >= mwx && dx <= mex;
      const inBeach = dy >= 82 && dy <= 1988 && dx >= bx1 && dx <= bx2;
      const water = inMainland || inBeach || isPointInTexIsland(dx, dy, -4) ? 0 : 1;
      const ox = dx * 2;
      waterMask[r0 + ox] = water;
      waterMask[r0 + ox + 1] = water;
      waterMask[r1 + ox] = water;
      waterMask[r1 + ox + 1] = water;
    }
  }

  // Paint the silky rich 4096x4096 coastal ground canvas (1.0m per texel!)
  let canvas: HTMLCanvasElement;
  let groundPixels: Uint32Array;
  if (renderCanvas) {
    canvas = document.createElement('canvas');
    canvas.width = ts;
    canvas.height = ts;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.save();
    ctx.scale(ts / ds, ts / ds);

    // Rich twilight coastal sea: smooth royal indigo bay sweeping into deep violet-magenta outer ocean
    const oceanGrad = ctx.createLinearGradient(0, 0, ds, 0);
    oceanGrad.addColorStop(0.0, '#100c3b');
    oceanGrad.addColorStop(0.18, '#16114e');
    oceanGrad.addColorStop(0.38, '#1d145b');
    oceanGrad.addColorStop(0.52, '#27176c');
    oceanGrad.addColorStop(0.65, '#221462');
    oceanGrad.addColorStop(0.75, '#2d136b');
    oceanGrad.addColorStop(0.84, '#5e1478');
    oceanGrad.addColorStop(0.92, '#a31b84');
    oceanGrad.addColorStop(1.0, '#db248e');
    ctx.fillStyle = oceanGrad;
    ctx.fillRect(0, 0, ds, ds);

    // Subtle smooth ocean swell bands (no blotchy circles!)
    for (let y = 0; y < ds; y += 6) {
      const swell = Math.sin(y * 0.012) * 32 + Math.cos(y * 0.005) * 18;
      // Outer ocean crisp shimmer dashes
      const outerCount = 10 + ((rng() * 5) | 0);
      for (let k = 0; k < outerCount; k++) {
        const bx = 1465 + rng() * 580 + swell * 0.25;
        const bxNorm = Math.max(0, Math.min(1, (bx - 1465) / 560));
        const dw = 14 + rng() * (28 + bxNorm * 22);
        const r = rng();
        if (r < 0.26) ctx.fillStyle = 'rgba(20, 12, 72, 0.34)';
        else if (r < 0.62) ctx.fillStyle = `rgba(224, 42, 152, ${(0.14 + bxNorm * 0.24).toFixed(2)})`;
        else if (r < 0.84) ctx.fillStyle = `rgba(255, 96, 192, ${(0.14 + bxNorm * 0.26).toFixed(2)})`;
        else if (r < 0.94) ctx.fillStyle = `rgba(82, 238, 255, ${(0.12 + (1 - bxNorm) * 0.20).toFixed(2)})`;
        else ctx.fillStyle = `rgba(255, 212, 240, ${(0.18 + bxNorm * 0.24).toFixed(2)})`;
        ctx.fillRect(Math.floor(bx), y + ((rng() * 3) | 0), Math.floor(dw), 1.5);
      }

      // Calm bay subtle horizontal depth streaks
      if (y % 12 === 0) {
        for (let k = 0; k < 4; k++) {
          const rx = 740 + rng() * 510;
          const rw = 24 + rng() * 58;
          ctx.fillStyle = rng() < 0.55 ? 'rgba(18, 12, 68, 0.28)' : 'rgba(104, 186, 255, 0.12)';
          ctx.fillRect(Math.floor(rx), y + ((rng() * 4) | 0), Math.floor(rw), 1.5);
        }
        for (let k = 0; k < 2; k++) {
          const lx = rng() * 185;
          ctx.fillStyle = rng() < 0.6 ? 'rgba(72, 54, 178, 0.16)' : 'rgba(255, 92, 192, 0.10)';
          ctx.fillRect(Math.floor(lx), y + ((rng() * 4) | 0), 20 + ((rng() * 32) | 0), 1.5);
        }
      }
    }

    // Smooth island-style mainland coastline path (organic west, north, east, south borders!)
    const traceMainland = (inset = 0) => {
      const yTop = MAINLAND_Y_TOP + inset * 0.45;
      const yBot = MAINLAND_Y_BOT - inset * 0.45;
      ctx.beginPath();
      for (let y = yTop; y <= yBot; y += 8) {
        const x = texMainlandEastX(y) - inset;
        if (y === yTop) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      const seX = texMainlandEastX(yBot) - inset;
      const swX = texMainlandWestX(yBot) + inset;
      ctx.quadraticCurveTo((seX + swX) * 0.5, yBot + 48 - inset * 0.5, swX, yBot);
      for (let y = yBot; y >= yTop; y -= 8) {
        ctx.lineTo(texMainlandWestX(y) + inset, y);
      }
      const nwX = texMainlandWestX(yTop) + inset;
      const neX = texMainlandEastX(yTop) - inset;
      ctx.quadraticCurveTo((nwX + neX) * 0.5, yTop - 48 + inset * 0.5, neX, yTop);
      ctx.closePath();
    };

    // Crisp layered electric turquoise bay shallows framing the mainland seawall
    for (const [exp, col] of [
      [-62, 'rgba(28, 92, 218, 0.12)'],
      [-38, 'rgba(22, 146, 238, 0.22)'],
      [-20, 'rgba(28, 200, 255, 0.36)'],
      [-9, 'rgba(72, 238, 255, 0.52)'],
      [-4, 'rgba(190, 252, 255, 0.72)'],
    ] as Array<[number, string]>) {
      traceMainland(exp);
      ctx.fillStyle = col;
      ctx.fill();
    }

    // Lush deep twilight coastal turf base for the mainland (never pitch black mud!)
    traceMainland(0);
    const landGrad = ctx.createLinearGradient(150, 200, 740, 1800);
    landGrad.addColorStop(0.0, '#12364a');
    landGrad.addColorStop(0.35, '#153f52');
    landGrad.addColorStop(0.7, '#193658');
    landGrad.addColorStop(1.0, '#17294a');
    ctx.fillStyle = landGrad;
    ctx.fill();

    // Clip all mainland urban details cleanly inside the seawall
    ctx.save();
    traceMainland(2);
    ctx.clip();

    // Soft layered coastal meadow contours across outer plains (smooth organic transitions)
    for (let i = 0; i < 64; i++) {
      const gx = 150 + rng() * 540;
      const gy = 230 + rng() * 1600;
      const rx = 24 + rng() * 62;
      const ry = 18 + rng() * 52;
      const ang = rng() * Math.PI;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(28, 108, 114, 0.30)' : i % 3 === 1 ? 'rgba(12, 64, 82, 0.34)' : 'rgba(22, 86, 104, 0.28)';
      ctx.beginPath();
      ctx.ellipse(gx, gy, rx, ry, ang, 0, Math.PI * 2);
      ctx.fill();
      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(46, 146, 142, 0.14)';
        ctx.beginPath();
        ctx.ellipse(gx - rx * 0.18, gy - ry * 0.16, rx * 0.56, ry * 0.52, ang, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Scenic curved residential lagoons / retention ponds with banked stone rims & reeds
    for (const [lx, ly, lrX, lrY] of [
      [255, 1140, 28, 16],
      [265, 1340, 34, 18],
      [345, 1520, 26, 15],
      [245, 1595, 22, 13],
      [435, 455, 24, 12],
    ]) {
      ctx.fillStyle = 'rgba(64, 120, 132, 0.42)';
      ctx.beginPath();
      ctx.ellipse(lx, ly, lrX + 6.5, lrY + 5, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0c445c';
      ctx.beginPath();
      ctx.ellipse(lx, ly, lrX + 3.2, lrY + 2.4, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#209cc8';
      ctx.beginPath();
      ctx.ellipse(lx, ly, lrX, lrY, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(92, 238, 255, 0.34)';
      ctx.beginPath();
      ctx.ellipse(lx - lrX * 0.18, ly - lrY * 0.16, lrX * 0.62, lrY * 0.52, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(210, 252, 255, 0.42)';
      ctx.beginPath();
      ctx.ellipse(lx - lrX * 0.28, ly - lrY * 0.26, lrX * 0.28, lrY * 0.22, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Refined dark-slate Downtown Financial District apron with subtle granite joint grid
    ctx.fillStyle = '#221a4b';
    roundRectTex(ctx, 325, 495, 392, 1020, 28);
    ctx.fill();
    ctx.fillStyle = '#281e56';
    roundRectTex(ctx, 395, 610, 315, 760, 22);
    ctx.fill();
    ctx.fillStyle = 'rgba(96, 86, 156, 0.12)';
    for (let gy = 512; gy < 1500; gy += 16) ctx.fillRect(334, gy, 374, 0.6);
    for (let gx = 336; gx < 710; gx += 18) ctx.fillRect(gx, 505, 0.6, 1000);

    // Organic dark tree canopy clusters & fading suburban edges along west, north & south borders
    for (let i = 0; i < 190; i++) {
      const side = i % 3;
      const gy = side === 0 ? 195 + rng() * 145 : side === 1 ? 1715 + rng() * 155 : 260 + rng() * 1540;
      const mwx = texMainlandWestX(gy);
      const gx = side === 2 ? mwx + 8 + rng() * 78 : mwx + 24 + rng() * (texMainlandEastX(gy) - mwx - 64);
      const tr = 4.5 + rng() * 9.5;
      ctx.fillStyle = 'rgba(6, 12, 28, 0.40)';
      ctx.beginPath();
      ctx.arc(gx + 2.0, gy + 2.2, tr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = i % 3 === 0 ? 'rgba(13, 56, 64, 0.86)' : i % 3 === 1 ? 'rgba(18, 72, 76, 0.84)' : 'rgba(15, 48, 62, 0.84)';
      ctx.beginPath();
      ctx.arc(gx, gy, tr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(54, 146, 148, 0.34)';
      ctx.beginPath();
      ctx.arc(gx - tr * 0.24, gy - tr * 0.24, tr * 0.46, 0, Math.PI * 2);
      ctx.fill();
    }

    // Fine organic turf micro-grain across mainland plain (no blocky patches!)
    for (let i = 0; i < 2200; i++) {
      const sx = 120 + rng() * 640;
      const sy = 195 + rng() * 1680;
      const r = i % 3;
      ctx.fillStyle = r === 0 ? 'rgba(48, 142, 152, 0.11)' : r === 1 ? 'rgba(8, 26, 44, 0.15)' : 'rgba(102, 188, 184, 0.07)';
      ctx.fillRect(sx, sy, 2 + rng() * 4.5, 1.5 + rng() * 3.0);
    }

    // Rich city blocks: concrete sidewalks, curbs, alleys, loading zones, storefront neon spill,
    // park lawns w/ lit fountains, tennis courts, bus stops, parked cars & tiny pedestrian crowds!
    const parkedCols = ['#d8e8ff', '#ff98d4', '#ffd85e', '#48f2ff', '#ff6478', '#c8b4ff', '#8ef9c4'];
    const crowdCols = ['#ff8ed8', '#8ef9ff', '#ffe29e', '#d6f5ff', '#ff6ab0'];
    const drawParkedCar = (px: number, py: number, horiz: boolean, col: string, isVan = false) => {
      const w = horiz ? (isVan ? 7 : 5.5) : 3.4;
      const h = horiz ? 3.4 : (isVan ? 7 : 5.5);
      ctx.fillStyle = 'rgba(6, 3, 18, 0.55)';
      ctx.fillRect(px + 0.8, py + 0.8, w, h);
      ctx.fillStyle = col;
      ctx.fillRect(px, py, w, h);
      ctx.fillStyle = 'rgba(20, 28, 56, 0.65)';
      if (horiz) ctx.fillRect(px + w * 0.25, py + 0.6, w * 0.48, h - 1.2);
      else ctx.fillRect(px + 0.6, py + h * 0.25, w - 1.2, h * 0.48);
    };

    for (let y = 240; y < 1800; y += 64) {
      for (let x = 144; x < 720; x += 72) {
        const inCore = x >= 340 && x <= 700 && y >= 510 && y <= 1520;
        const inAirport = x < 416 && y > 220 && y < 520;
        const inGolf = x >= 200 && x <= 445 && y >= 565 && y <= 795;
        const inPort = x >= 545 && x <= 715 && y >= 1595 && y <= 1865;
        if (inAirport || inGolf || inPort) continue;

        const hash = ((x * 7 + y * 13) >>> 0) % 9;
        if (inCore) {
          // Outer curb rim & bright slate concrete sidewalk apron
          ctx.fillStyle = '#473c7a';
          roundRectTex(ctx, x + 5, y + 5, 62, 54, 4);
          ctx.fill();
          ctx.fillStyle = (x + y) % 128 === 0 ? '#312664' : '#2a2059';
          roundRectTex(ctx, x + 6.5, y + 6.5, 59, 51, 3.5);
          ctx.fill();

          // Subtle concrete slab joint lines
          ctx.fillStyle = 'rgba(18, 12, 42, 0.35)';
          ctx.fillRect(x + 6.5, y + 10.5, 59, 0.5);
          ctx.fillRect(x + 6.5, y + 52.5, 59, 0.5);

          // Inner block yard/plaza
          ctx.fillStyle = '#1e1742';
          roundRectTex(ctx, x + 10, y + 10, 52, 44, 3);
          ctx.fill();

          // Storefront neon spill bleeding onto perimeter sidewalks
          for (let s = 0; s < 4; s++) {
            const spCol = (hash + s) % 3 === 0 ? 'rgba(66, 242, 255, 0.24)' : (hash + s) % 3 === 1 ? 'rgba(255, 78, 184, 0.24)' : 'rgba(255, 198, 124, 0.20)';
            ctx.fillStyle = spCol;
            if (s === 0) ctx.fillRect(x + 12 + rng() * 24, y + 6, 12 + rng() * 8, 5);
            else if (s === 1) ctx.fillRect(x + 12 + rng() * 24, y + 53, 12 + rng() * 8, 5);
            else if (s === 2) ctx.fillRect(x + 6, y + 14 + rng() * 20, 5, 10 + rng() * 7);
            else ctx.fillRect(x + 61, y + 14 + rng() * 20, 5, 10 + rng() * 7);
            // Tiny glowing storefront awning sign strip
            ctx.fillStyle = (hash + s) % 2 === 0 ? '#5cf5ff' : '#ff5cc2';
            if (s === 0) ctx.fillRect(x + 16 + (s * 7), y + 9.2, 10, 1.2);
            else if (s === 1) ctx.fillRect(x + 28, y + 53.6, 10, 1.2);
          }

          if (hash === 0 || hash === 3) {
            // Landscaped emerald park lawn with crossed walkways & lit fountain
            ctx.fillStyle = '#144c5c';
            roundRectTex(ctx, x + 12, y + 12, 48, 40, 4);
            ctx.fill();
            // Textured grass patches
            ctx.fillStyle = 'rgba(42, 140, 134, 0.26)';
            ctx.fillRect(x + 14, y + 14, 18, 14);
            ctx.fillRect(x + 38, y + 32, 18, 16);
            // Paved park paths
            ctx.fillStyle = '#483e78';
            ctx.fillRect(x + 34, y + 12, 4, 40);
            ctx.fillRect(x + 12, y + 30, 48, 4);
            // Circular lit fountain w/ cyan water & glowing halo
            ctx.fillStyle = 'rgba(66, 240, 255, 0.25)';
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 9.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#25b8e0';
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 6.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#d4ffff';
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 2.5, 0, Math.PI * 2);
            ctx.fill();
            // Tiny park trees with soft shadows
            for (const [tx, ty] of [[19, 19], [53, 19], [19, 44], [53, 44]]) {
              ctx.fillStyle = 'rgba(6, 8, 22, 0.45)';
              ctx.beginPath();
              ctx.arc(x + tx + 1, y + ty + 1, 3.8, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#1d7578';
              ctx.beginPath();
              ctx.arc(x + tx, y + ty, 3.6, 0, Math.PI * 2);
              ctx.fill();
            }
          } else if (hash === 1 || hash === 4 || hash === 7) {
            // Detailed asphalt parking lot with painted stalls, drive aisle arrows & parked cars
            ctx.fillStyle = '#181236';
            ctx.fillRect(x + 11, y + 12, 50, 40);
            // Subtle asphalt wear & patches
            ctx.fillStyle = 'rgba(54, 46, 98, 0.35)';
            ctx.fillRect(x + 14, y + 26, 44, 12);
            ctx.fillStyle = 'rgba(204, 228, 255, 0.28)';
            for (let sx = x + 15; sx < x + 57; sx += 7) {
              ctx.fillRect(sx, y + 14, 0.8, 9);
              ctx.fillRect(sx, y + 41, 0.8, 9);
              if (rng() < 0.62) {
                drawParkedCar(sx + 1.6, y + 15.5, false, parkedCols[((sx + y) | 0) % parkedCols.length], rng() < 0.16);
              }
              if (rng() < 0.56) {
                drawParkedCar(sx + 1.6, y + 42.5, false, parkedCols[((sx * 3 + y) | 0) % parkedCols.length], rng() < 0.14);
              }
            }
          } else if (hash === 2) {
            // Lit tennis courts tucked between towers
            ctx.fillStyle = '#18445c';
            ctx.fillRect(x + 12, y + 13, 48, 38);
            for (const cx of [x + 14, x + 38]) {
              ctx.fillStyle = '#1f6a7e';
              ctx.fillRect(cx, y + 15, 20, 34);
              ctx.strokeStyle = 'rgba(220, 252, 255, 0.68)';
              ctx.lineWidth = 0.8;
              ctx.strokeRect(cx + 1.5, y + 16.5, 17, 31);
              ctx.beginPath();
              ctx.moveTo(cx + 1.5, y + 32);
              ctx.lineTo(cx + 18.5, y + 32);
              ctx.stroke();
            }
          } else if (hash === 5) {
            // Paved commercial service drive, striped loading bay & landscaped planter islands (no flat roof boxes!)
            ctx.fillStyle = '#181236';
            ctx.fillRect(x + 11, y + 12, 50, 40);
            ctx.fillStyle = '#2d255a';
            roundRectTex(ctx, x + 13, y + 13.5, 46, 12, 2.5);
            ctx.fill();
            roundRectTex(ctx, x + 13, y + 38.5, 46, 12, 2.5);
            // Striped loading bay in the service drive
            for (let lx = x + 16; lx < x + 35; lx += 4) {
              ctx.fillStyle = 'rgba(255, 214, 96, 0.50)';
              ctx.fillRect(lx, y + 29, 2, 6);
            }
            ctx.fillStyle = 'rgba(218, 244, 255, 0.30)';
            ctx.fillRect(x + 13, y + 31.8, 46, 0.6);
            drawParkedCar(x + 43, y + 30.2, true, '#e8efff', true);
            // Recessed teal planter beds with subtle corner bollards
            for (const [px, py] of [[16, 16], [39, 16], [16, 41], [39, 41]]) {
              ctx.fillStyle = '#145864';
              roundRectTex(ctx, x + px, y + py, 16, 7, 2);
              ctx.fill();
              ctx.fillStyle = 'rgba(56, 162, 152, 0.36)';
              ctx.fillRect(x + px + 2, y + py + 1.5, 5, 4);
              ctx.fillStyle = '#1c7c7e';
              ctx.beginPath();
              ctx.arc(x + px + 11.5, y + py + 3.5, 2.6, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.fillStyle = '#7ef9ff';
            ctx.fillRect(x + 14, y + 26.5, 1.2, 1.2);
            ctx.fillRect(x + 56.5, y + 36.2, 1.2, 1.2);
          } else {
            // Courtyard plaza with geometric pavers, seating & tiny light bollards
            ctx.fillStyle = '#271e52';
            ctx.fillRect(x + 11, y + 12, 50, 40);
            ctx.fillStyle = 'rgba(130, 110, 210, 0.16)';
            for (let py = y + 14; py < y + 50; py += 6) {
              ctx.fillRect(x + 12, py, 48, 0.8);
            }
            ctx.fillStyle = '#334e84';
            ctx.fillRect(x + 26, y + 24, 20, 16);
            ctx.fillStyle = '#3ceeff';
            ctx.fillRect(x + 28, y + 26, 16, 12);
          }

          // Tiny pedestrian crowds on core sidewalks
          const pedCount = 6 + (hash % 5);
          for (let p = 0; p < pedCount; p++) {
            const onHoriz = p % 2 === 0;
            const px = onHoriz ? x + 8 + rng() * 56 : p % 4 === 1 ? x + 7.2 : x + 64.2;
            const py = onHoriz ? (p % 4 === 0 ? y + 7.2 : y + 56.2) : y + 8 + rng() * 48;
            ctx.fillStyle = crowdCols[(p + hash) % crowdCols.length];
            ctx.fillRect(px, py, 1.3, 1.3);
          }

          // Tiny bus stop shelter on major corridor corners
          if ((x === 432 || x === 576 || x === 648) && hash % 2 === 0) {
            ctx.fillStyle = '#52f0ff';
            ctx.fillRect(x + 5.5, y + 14, 2.2, 6);
            ctx.fillStyle = 'rgba(82, 240, 255, 0.25)';
            ctx.fillRect(x + 4, y + 12.5, 5, 9);
          }
        } else {
          // Outer plain blocks: pure landscaped coastal parks, winding paths, gardens, ponds & groves (ZERO flat printed houses!)
          ctx.fillStyle = ((x + y) % 128 === 0) ? '#144c5b' : '#103e4e';
          roundRectTex(ctx, x + 5, y + 5, 62, 54, 5);
          ctx.fill();
          // Soft mowed grass sheen stripes inside each park block
          ctx.fillStyle = 'rgba(46, 148, 142, 0.14)';
          for (let ms = 11; ms < 54; ms += 10) {
            ctx.fillRect(x + 7, y + ms, 58, 4.5);
          }
          // Crisp sidewalk border around block perimeter
          ctx.strokeStyle = 'rgba(84, 98, 148, 0.48)';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x + 5.5, y + 5.5, 61, 53);

          const pStyle = ((x * 5 + y * 11) >>> 0) % 5;
          if (pStyle === 0 || pStyle === 3) {
            // Winding botanical garden paths + glowing circular fountain plaza + garden beds
            ctx.strokeStyle = '#453b74';
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(x + 8, y + 32);
            ctx.quadraticCurveTo(x + 36, y + 20, x + 64, y + 32);
            ctx.moveTo(x + 36, y + 8);
            ctx.quadraticCurveTo(x + 42, y + 32, x + 36, y + 56);
            ctx.stroke();
            ctx.fillStyle = 'rgba(72, 238, 255, 0.22)';
            ctx.beginPath();
            ctx.arc(x + 36, y + 30, 8.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#24b4dc';
            ctx.beginPath();
            ctx.arc(x + 36, y + 30, 5.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#d4ffff';
            ctx.beginPath();
            ctx.arc(x + 36, y + 30, 2.0, 0, Math.PI * 2);
            ctx.fill();
          } else if (pStyle === 1) {
            // Tranquil coastal pond / garden basin with stone edge & glowing reflection
            ctx.fillStyle = 'rgba(74, 128, 144, 0.42)';
            ctx.beginPath();
            ctx.ellipse(x + 36, y + 31, 18.5, 11.5, 0.14, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#1b8db8';
            ctx.beginPath();
            ctx.ellipse(x + 36, y + 31, 15.8, 9.2, 0.14, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(148, 248, 255, 0.40)';
            ctx.beginPath();
            ctx.ellipse(x + 31, y + 28, 7.2, 3.8, 0.14, 0, Math.PI * 2);
            ctx.fill();
            // Subtle curved gravel path hugging the shore
            ctx.strokeStyle = 'rgba(128, 120, 178, 0.44)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x + 12, y + 48);
            ctx.quadraticCurveTo(x + 36, y + 46, x + 60, y + 42);
            ctx.stroke();
          } else if (pStyle === 2) {
            // Community outdoor tennis / sports court nestled in lush lawn
            ctx.fillStyle = '#1c5e74';
            roundRectTex(ctx, x + 15, y + 15, 42, 34, 2.5);
            ctx.fill();
            ctx.strokeStyle = 'rgba(220, 252, 255, 0.65)';
            ctx.lineWidth = 0.9;
            ctx.strokeRect(x + 18, y + 18, 36, 28);
            ctx.beginPath();
            ctx.moveTo(x + 36, y + 18);
            ctx.lineTo(x + 36, y + 46);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 4.2, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            // Open landscaped meadow plaza with diagonal stone promenade & warm garden lamps
            ctx.strokeStyle = '#3f366c';
            ctx.lineWidth = 3.0;
            ctx.beginPath();
            ctx.moveTo(x + 9, y + 9);
            ctx.lineTo(x + 63, y + 55);
            ctx.moveTo(x + 63, y + 9);
            ctx.lineTo(x + 9, y + 55);
            ctx.stroke();
            ctx.fillStyle = '#2d2458';
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 6.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(255, 96, 194, 0.28)';
            ctx.beginPath();
            ctx.arc(x + 36, y + 32, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#a8fcff';
            ctx.fillRect(x + 35, y + 31, 2, 2);
          }

          // Lush multi-tone park shade trees with soft drop shadows (framing open plain cleanly)
          const treeSpots = [
            [13, 14], [58, 15], [14, 49], [57, 48],
            [24 + (hash % 8), 13], [46 - (hash % 6), 50],
          ];
          for (let t = 0; t < treeSpots.length; t++) {
            const tx = x + treeSpots[t][0] + (rng() - 0.5) * 4;
            const ty = y + treeSpots[t][1] + (rng() - 0.5) * 4;
            const tr = 2.6 + rng() * 2.2;
            ctx.fillStyle = 'rgba(6, 20, 32, 0.55)';
            ctx.beginPath();
            ctx.arc(tx + 1.0, ty + 1.2, tr, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = t % 2 === 0 ? '#18686d' : '#1f7a7a';
            ctx.beginPath();
            ctx.arc(tx, ty, tr, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = 'rgba(78, 184, 174, 0.36)';
            ctx.beginPath();
            ctx.arc(tx - tr * 0.28, ty - tr * 0.28, tr * 0.45, 0, Math.PI * 2);
            ctx.fill();
          }
          // Subtle pathway bollard light dots on outer sidewalks
          ctx.fillStyle = hash % 2 === 0 ? 'rgba(92, 244, 255, 0.24)' : 'rgba(255, 114, 202, 0.22)';
          ctx.beginPath();
          ctx.arc(x + 8, y + 32, 3.2, 0, Math.PI * 2);
          ctx.arc(x + 64, y + 32, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Detailed dark slate-indigo asphalt street grid with curbs, tone variation, hairline cracks,
    // manhole covers, lane dividers, turning lanes, double centerlines & lit street lamp glow pools!
    const drawMainlandEwRoad = (y: number, major: boolean, rw: number) => {
      // Concrete curbs
      ctx.fillStyle = major ? '#4b4080' : '#352c64';
      ctx.fillRect(0, y - rw * 0.5 - 1.5, 820, rw + 3);
      // Asphalt roadbed
      ctx.fillStyle = major ? '#1d163c' : '#181233';
      ctx.fillRect(0, y - rw * 0.5, 820, rw);
      // Subtle wheel-track asphalt sheen / tone shifts
      if (major) {
        ctx.fillStyle = 'rgba(60, 48, 108, 0.34)';
        ctx.fillRect(0, y - rw * 0.36, 820, 2.2);
        ctx.fillRect(0, y + rw * 0.36 - 2.2, 820, 2.2);
      }
      // Subtle hairline cracks & manhole covers
      for (let x = 36; x < 790; x += major ? 42 : 58) {
        if ((x + y) % 3 === 0) {
          ctx.fillStyle = 'rgba(8, 6, 20, 0.45)';
          ctx.fillRect(x, y - 1, 1.5, 1.5);
        } else if (major) {
          ctx.fillStyle = 'rgba(130, 118, 184, 0.22)';
          ctx.fillRect(x, y + 1.5, 5, 0.6);
        }
      }
      if (major) {
        // Curb neon accent strips (wet asphalt reflection sheen)
        ctx.fillStyle = y === 920 || y === 1360 ? 'rgba(255, 96, 194, 0.62)' : 'rgba(92, 238, 255, 0.60)';
        ctx.fillRect(0, y - rw * 0.5, 820, 1.2);
        ctx.fillRect(0, y + rw * 0.5 - 1.2, 820, 1.2);
        // Rain-slick interior sheen band reflecting city glow
        ctx.fillStyle = y === 920 || y === 1360 ? 'rgba(255, 88, 192, 0.08)' : 'rgba(84, 240, 255, 0.08)';
        ctx.fillRect(0, y - rw * 0.25, 820, rw * 0.5);
        // Double center divider line
        ctx.fillStyle = 'rgba(255, 118, 206, 0.68)';
        ctx.fillRect(0, y - 0.9, 820, 0.65);
        ctx.fillRect(0, y + 0.25, 820, 0.65);
        // Outer dashed lane dividers
        ctx.fillStyle = 'rgba(218, 248, 255, 0.54)';
        for (let x = 8; x < 810; x += 16) {
          ctx.fillRect(x, y - 3.6, 6, 0.75);
          ctx.fillRect(x, y + 2.85, 6, 0.75);
        }
        // Crisp stop-bars at boulevard intersections
        ctx.fillStyle = 'rgba(232, 252, 255, 0.42)';
        for (const ix of [288, 432, 504, 576, 648]) {
          ctx.fillRect(ix - 9.5, y - rw * 0.45, 1.2, rw * 0.9);
          ctx.fillRect(ix + 8.3, y - rw * 0.45, 1.2, rw * 0.9);
        }
        // Luminous layered street-lamp wet-asphalt glow pools along both sides
        for (let lx = 24; lx < 800; lx += 36) {
          const isPink = ((lx / 36 + y) | 0) % 2 === 0;
          const outerPool = isPink ? 'rgba(255, 78, 186, 0.14)' : 'rgba(64, 240, 255, 0.14)';
          const innerPool = isPink ? 'rgba(255, 152, 218, 0.20)' : 'rgba(176, 252, 255, 0.20)';
          ctx.fillStyle = outerPool;
          ctx.beginPath();
          ctx.arc(lx, y - rw * 0.5 + 1.5, 6.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(lx + 18, y + rw * 0.5 - 1.5, 6.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = innerPool;
          ctx.beginPath();
          ctx.arc(lx, y - rw * 0.5 + 1.5, 3.0, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(lx + 18, y + rw * 0.5 - 1.5, 3.0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = isPink ? '#ffd4ee' : '#eaffff';
          ctx.fillRect(lx - 0.7, y - rw * 0.5 - 1.2, 1.5, 1.5);
          ctx.fillRect(lx + 17.3, y + rw * 0.5 - 0.3, 1.5, 1.5);
        }
      } else {
        ctx.fillStyle = 'rgba(182, 204, 244, 0.28)';
        for (let x = 10; x < 810; x += 18) ctx.fillRect(x, y - 0.4, 6, 0.8);
        for (let lx = 48; lx < 790; lx += 72) {
          ctx.fillStyle = 'rgba(92, 240, 255, 0.11)';
          ctx.beginPath();
          ctx.arc(lx, y, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };
    const traffickedEw = new Set([1008, 1072, 1200, 1264, 1392, 1520]);
    for (let y = 240; y < 1850; y += 64) {
      const major = y === 560 || y === 752 || y === 1136 || traffickedEw.has(y);
      drawMainlandEwRoad(y, major, y === 560 || y === 752 || y === 1136 ? 13 : major ? 11 : 6);
    }
    // Paint the two Causeway continuation avenues (y=920 & y=1360) so cars stay 100% on asphalt!
    drawMainlandEwRoad(920, true, 13);
    drawMainlandEwRoad(1360, true, 13);
    for (let x = 144; x < 760; x += 72) {
      const blvd = x === 648 || x === 576 || x === 504 || x === 432 || x === 288;
      const rw = blvd ? 13 : 6;
      ctx.fillStyle = blvd ? '#4b4080' : '#352c64';
      ctx.fillRect(x - rw * 0.5 - 1.5, 180, rw + 3, 1720);
      ctx.fillStyle = blvd ? '#1d163c' : '#181233';
      ctx.fillRect(x - rw * 0.5, 180, rw, 1720);
      if (blvd) {
        ctx.fillStyle = 'rgba(60, 48, 108, 0.36)';
        ctx.fillRect(x - rw * 0.36, 180, 2.2, 1720);
        ctx.fillRect(x + rw * 0.36 - 2.2, 180, 2.2, 1720);
        // Rain-slick interior sheen band reflecting neon skyline
        ctx.fillStyle = x === 648 ? 'rgba(82, 242, 255, 0.08)' : 'rgba(255, 92, 192, 0.07)';
        ctx.fillRect(x - rw * 0.25, 180, rw * 0.5, 1720);
        // Crisp neon curb edge lines
        ctx.fillStyle = x === 648 ? 'rgba(92, 244, 255, 0.64)' : 'rgba(255, 102, 198, 0.56)';
        ctx.fillRect(x - rw * 0.5, 180, 1.2, 1720);
        ctx.fillRect(x + rw * 0.5 - 1.2, 180, 1.2, 1720);
        // Double centerline
        ctx.fillStyle = 'rgba(255, 196, 108, 0.66)';
        ctx.fillRect(x - 0.85, 180, 0.6, 1720);
        ctx.fillRect(x + 0.25, 180, 0.6, 1720);
        // Dashed lane markings
        ctx.fillStyle = x === 648 ? 'rgba(196, 252, 255, 0.60)' : 'rgba(255, 206, 236, 0.52)';
        for (let y = 190; y < 1880; y += 16) {
          ctx.fillRect(x - 3.6, y, 0.75, 6);
          ctx.fillRect(x + 2.85, y, 0.75, 6);
        }
        // Subtle manhole covers & asphalt wear accents
        ctx.fillStyle = 'rgba(128, 118, 184, 0.20)';
        for (let my = 224; my < 1850; my += 52) {
          ctx.fillRect(x - 1.6, my, 1.6, 2.2);
        }
        // Layered two-radius wet-asphalt streetlamp glow pools along both boulevard curbs
        for (let ly = 210; ly < 1860; ly += 36) {
          const isCyan = ((ly / 36 + x) | 0) % 2 === 0;
          ctx.fillStyle = isCyan ? 'rgba(72, 240, 255, 0.14)' : 'rgba(255, 90, 190, 0.14)';
          ctx.beginPath();
          ctx.arc(x - rw * 0.5 + 1.5, ly, 6.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(x + rw * 0.5 - 1.5, ly + 18, 6.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = isCyan ? 'rgba(176, 252, 255, 0.22)' : 'rgba(255, 160, 222, 0.22)';
          ctx.beginPath();
          ctx.arc(x - rw * 0.5 + 1.5, ly, 2.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(x + rw * 0.5 - 1.5, ly + 18, 2.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = isCyan ? '#eaffff' : '#ffd8f0';
          ctx.fillRect(x - rw * 0.5 - 1.0, ly - 0.7, 1.4, 1.4);
          ctx.fillRect(x + rw * 0.5 - 0.4, ly + 17.3, 1.4, 1.4);
        }
      } else {
        ctx.fillStyle = 'rgba(182, 204, 244, 0.28)';
        for (let y = 192; y < 1880; y += 18) ctx.fillRect(x - 0.4, y, 0.8, 6);
        for (let ly = 228; ly < 1840; ly += 72) {
          ctx.fillStyle = 'rgba(92, 240, 255, 0.10)';
          ctx.beginPath();
          ctx.arc(x, ly, 4.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Crisp intersection boxes, stop bars, turning-lane chevrons, zebra crosswalks & signal reflections
    for (const iy of [560, 752, 920, 1136, 1360]) {
      for (const ix of [288, 432, 576, 648]) {
        ctx.fillStyle = '#241b4a';
        ctx.fillRect(ix - 6.5, iy - 6.5, 13, 13);
        ctx.strokeStyle = 'rgba(255, 224, 148, 0.24)';
        ctx.lineWidth = 0.7;
        ctx.strokeRect(ix - 6, iy - 6, 12, 12);
        // Subtle painted X intersection box guide lines
        ctx.strokeStyle = 'rgba(255, 224, 148, 0.12)';
        ctx.beginPath();
        ctx.moveTo(ix - 5.2, iy - 5.2);
        ctx.lineTo(ix + 5.2, iy + 5.2);
        ctx.moveTo(ix + 5.2, iy - 5.2);
        ctx.lineTo(ix - 5.2, iy + 5.2);
        ctx.stroke();
        // Crisp zebra crosswalk stripes
        ctx.fillStyle = 'rgba(232, 250, 255, 0.70)';
        for (let k = -4.5; k <= 4.5; k += 2.2) {
          ctx.fillRect(ix + k, iy - 9.8, 1.25, 3);
          ctx.fillRect(ix + k, iy + 6.8, 1.25, 3);
          ctx.fillRect(ix - 9.8, iy + k, 3, 1.25);
          ctx.fillRect(ix + 6.8, iy + k, 3, 1.25);
        }
        // Double-clear stop bars & turn-lane arrow ticks
        ctx.fillStyle = 'rgba(255, 245, 255, 0.68)';
        ctx.fillRect(ix - 11.4, iy + 0.8, 1.2, 5.4);
        ctx.fillRect(ix + 10.2, iy - 6.2, 1.2, 5.4);
        ctx.fillRect(ix - 6.2, iy - 11.4, 5.4, 1.2);
        ctx.fillRect(ix + 0.8, iy + 10.2, 5.4, 1.2);
        ctx.fillStyle = 'rgba(220, 250, 255, 0.45)';
        ctx.fillRect(ix - 15.5, iy + 2.8, 2.6, 1.0);
        ctx.fillRect(ix + 12.9, iy - 3.8, 2.6, 1.0);
        ctx.fillRect(ix - 3.8, iy - 15.5, 1.0, 2.6);
        ctx.fillRect(ix + 2.8, iy + 12.9, 1.0, 2.6);
        // Layered wet-asphalt traffic-signal corner glow pools
        ctx.fillStyle = 'rgba(255, 72, 152, 0.16)';
        ctx.beginPath();
        ctx.arc(ix - 7.8, iy - 7.8, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(68, 246, 255, 0.16)';
        ctx.beginPath();
        ctx.arc(ix + 7.8, iy + 7.8, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 128, 192, 0.72)';
        ctx.fillRect(ix - 8.5, iy - 8.5, 1.8, 1.8);
        ctx.fillStyle = 'rgba(136, 252, 255, 0.72)';
        ctx.fillRect(ix + 6.8, iy + 6.8, 1.8, 1.8);
      }
    }

    // Palm Links Golf Resort — lush mowed stripes, emerald greens, sand bunkers & water hazard!
    ctx.save();
    ctx.fillStyle = '#0e4c56';
    roundRectTex(ctx, 212, 572, 230, 222, 34);
    ctx.fill();
    // Subtle clipped diagonal mowed fairway sheen inside golf links
    ctx.save();
    roundRectTex(ctx, 212, 572, 230, 222, 34);
    ctx.clip();
    ctx.fillStyle = 'rgba(42, 138, 128, 0.16)';
    for (let sx = 140; sx < 520; sx += 16) {
      ctx.beginPath();
      ctx.moveTo(sx, 560);
      ctx.lineTo(sx + 8, 560);
      ctx.lineTo(sx - 62, 810);
      ctx.lineTo(sx - 70, 810);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // Brighter sculpted fairways
    ctx.fillStyle = '#18756a';
    for (const [fx, fy, rx, ry, rot] of [
      [278, 622, 48, 19, -0.28],
      [356, 646, 52, 21, 0.24],
      [288, 728, 56, 21, 0.16],
      [386, 738, 40, 17, -0.32],
    ]) {
      ctx.beginPath();
      ctx.ellipse(fx, fy, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
    }
    // Putting greens & tiny white flag pins
    ctx.fillStyle = '#28a48c';
    for (const [gx, gy] of [[318, 610], [404, 662], [336, 736], [248, 712]]) {
      ctx.beginPath();
      ctx.ellipse(gx, gy, 11, 8, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff5fb';
      ctx.fillRect(gx, gy - 5, 1, 6);
      ctx.fillStyle = '#ff5ebc';
      ctx.fillRect(gx + 1, gy - 5, 4, 2.5);
      ctx.fillStyle = '#28a48c';
    }
    // Sculpted creamy-sand bunkers with inner shadow rim
    for (const [bx, by, br] of [[252, 640, 7], [372, 672, 8], [326, 708, 6], [408, 724, 7]]) {
      ctx.fillStyle = '#c89cb6';
      ctx.beginPath();
      ctx.ellipse(bx, by, br * 1.45, br * 1.05, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8dce9';
      ctx.beginPath();
      ctx.ellipse(bx + 0.8, by + 0.8, br * 1.25, br * 0.85, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }
    // Scenic turquoise golf water hazard pond
    ctx.fillStyle = '#26b6d8';
    ctx.beginPath();
    ctx.ellipse(308, 676, 20, 12, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(196, 252, 255, 0.45)';
    ctx.beginPath();
    ctx.ellipse(304, 673, 10, 5, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // International Airport tarmac, dual lit runways, touchdown skid marks & gate apron
    ctx.save();
    ctx.fillStyle = '#1b1640';
    roundRectTex(ctx, 104, 234, 308, 272, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(104, 238, 255, 0.36)';
    ctx.lineWidth = 2;
    ctx.strokeRect(104, 234, 308, 272);
    // Main E-W runway
    ctx.fillStyle = '#2b2254';
    ctx.fillRect(118, 258, 280, 28);
    // Tire skid marks near thresholds
    ctx.fillStyle = 'rgba(14, 10, 30, 0.42)';
    ctx.fillRect(138, 265, 38, 4);
    ctx.fillRect(138, 275, 38, 4);
    ctx.fillRect(340, 265, 38, 4);
    ctx.fillRect(340, 275, 38, 4);
    ctx.fillStyle = '#7cf7ff';
    ctx.fillRect(118, 258, 280, 1.8);
    ctx.fillRect(118, 284.2, 280, 1.8);
    ctx.fillStyle = '#e8fbff';
    for (let x = 136; x < 382; x += 18) ctx.fillRect(x, 271, 9, 2);
    // Threshold piano keys
    for (let k = -2; k <= 2; k++) {
      ctx.fillStyle = '#ff72c9';
      ctx.fillRect(122, 272 + k * 4.2 - 1, 8, 2.2);
      ctx.fillStyle = '#7cf7ff';
      ctx.fillRect(386, 272 + k * 4.2 - 1, 8, 2.2);
    }
    // Crosswind N-S runway
    ctx.fillStyle = '#2b2254';
    ctx.fillRect(128, 308, 28, 184);
    ctx.fillStyle = '#7cf7ff';
    ctx.fillRect(128, 308, 1.8, 184);
    ctx.fillRect(154.2, 308, 1.8, 184);
    ctx.fillStyle = '#e8fbff';
    for (let y = 326; y < 480; y += 18) ctx.fillRect(141, y, 2, 9);
    // Terminal apron, taxiways & parked pastel aircraft
    ctx.fillStyle = '#241c4a';
    ctx.fillRect(202, 318, 182, 114);
    ctx.strokeStyle = 'rgba(255, 206, 128, 0.56)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(156, 374);
    ctx.lineTo(372, 374);
    for (const gx of [222, 268, 314, 360]) {
      ctx.moveTo(gx, 322);
      ctx.lineTo(gx, 424);
    }
    ctx.stroke();
    for (const gx of [222, 268, 314, 360]) {
      ctx.fillStyle = 'rgba(104, 240, 255, 0.16)';
      ctx.fillRect(gx - 15, 336, 30, 24);
      ctx.fillStyle = '#f2fbff';
      ctx.fillRect(gx - 1.5, 340, 3, 15);
      ctx.fillRect(gx - 10, 346, 20, 2.5);
      ctx.fillRect(gx - 4.5, 353, 9, 2);
      ctx.fillStyle = gx % 2 === 0 ? '#6ef7ff' : '#ff6ec7';
      ctx.fillRect(gx - 1.5, 340, 3, 3);
    }
    ctx.restore();

    // Harbor Port Container Yard, gantry crane rails & docked freighters
    ctx.save();
    ctx.fillStyle = '#231e4c';
    ctx.fillRect(548, 1600, 155, 262);
    ctx.strokeStyle = 'rgba(118, 242, 255, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(548, 1600, 155, 262);
    // Container rows with subtle dark drop shadows
    const contCols = ['#ff5ebc', '#46e8ff', '#ff9e7c', '#b86cff', '#66f7d6'];
    for (let cy = 1618; cy <= 1838; cy += 18) {
      for (let cx = 562; cx <= 618; cx += 18) {
        ctx.fillStyle = 'rgba(8, 6, 24, 0.42)';
        ctx.fillRect(cx + 2, cy + 2, 13, 10);
        ctx.fillStyle = contCols[(cx + cy) % contCols.length];
        ctx.fillRect(cx, cy, 13, 10);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(cx, cy, 13, 2);
      }
    }
    // Crane gantry tracks
    ctx.fillStyle = '#78f7ff';
    ctx.fillRect(646, 1608, 2.5, 246);
    ctx.fillRect(662, 1608, 2.5, 246);
    // Berth slip apron & docked container ship silhouettes
    for (const shipY of [1655, 1765]) {
      ctx.fillStyle = '#18365c';
      ctx.fillRect(674, shipY, 26, 54);
      ctx.fillStyle = '#3b2458';
      ctx.fillRect(678, shipY + 4, 18, 46);
      ctx.fillStyle = '#ff6bc8';
      ctx.fillRect(680, shipY + 8, 6, 14);
      ctx.fillStyle = '#56f2ff';
      ctx.fillRect(688, shipY + 8, 6, 14);
      ctx.fillStyle = '#e8fbff';
      ctx.fillRect(681, shipY + 38, 12, 8);
    }
    ctx.restore();

    // Lush emerald-teal Harbor Park curving smoothly along the entire eastern waterfront
    ctx.beginPath();
    for (let y = 370; y <= 1625; y += 8) {
      const ex = texMainlandEastX(y);
      if (y === 370) ctx.moveTo(ex, y);
      else ctx.lineTo(ex, y);
    }
    for (let y = 1625; y >= 370; y -= 8) {
      const ex = texMainlandEastX(y);
      const t = Math.min((y - 370) / 140, (1625 - y) / 140, 1);
      const parkW = 10 + 44 * (t * t * (3 - 2 * t));
      ctx.lineTo(ex - parkW, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#12505e';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(84, 232, 214, 0.48)';
    ctx.stroke();

    // Curved waterfront promenade path, joggers, pedestrians, benches & soft neon glow pools
    ctx.beginPath();
    for (let y = 410; y <= 1590; y += 10) {
      const px = texMainlandEastX(y) - 14;
      if (y === 410) ctx.moveTo(px, y);
      else ctx.lineTo(px, y);
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(220, 240, 255, 0.38)';
    ctx.stroke();
    for (let y = 420; y < 1580; y += 22) {
      const ex = texMainlandEastX(y);
      ctx.fillStyle = y % 44 === 0 ? 'rgba(124, 248, 255, 0.20)' : 'rgba(255, 130, 210, 0.18)';
      ctx.beginPath();
      ctx.arc(ex - 15, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = y % 44 === 0 ? '#a8fcff' : '#ff9ad6';
      ctx.fillRect(ex - 15.5, y - 0.5, 1.8, 1.8);
      // Tiny joggers / strollers on the promenade
      if (y % 3 === 0) {
        ctx.fillStyle = crowdCols[(y * 5) % crowdCols.length];
        ctx.fillRect(ex - 13.5 + ((y * 7) % 3) - 1, y + 6, 1.4, 1.4);
      }
    }
    ctx.restore();

    // Clean crisp architectural seawall border framing Mainland city
    traceMainland(0);
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#3ef2ff';
    ctx.stroke();
    traceMainland(3.5);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#d8ffff';
    ctx.stroke();

    // Bayside Marina slips with docked white yachts near downtown waterfront
    for (let s = 0; s < 5; s++) {
      const sy = 1020 + s * 28;
      const sx = texMainlandEastX(sy);
      ctx.fillStyle = '#342466';
      ctx.fillRect(sx - 2, sy - 2, 28, 4);
      ctx.fillStyle = '#6cf7ff';
      ctx.fillRect(sx + 22, sy - 2, 4, 4);
      ctx.fillStyle = '#f2fbff';
      ctx.fillRect(sx + 8, sy + 7, 14, 5);
      ctx.fillStyle = s % 2 === 0 ? '#46f2ff' : '#ff5ebc';
      ctx.fillRect(sx + 10, sy + 8, 6, 3);
    }

    // Starlight Bay Islands with crystal feathered turquoise lagoons, lawns & private docks
    for (const isl of TEX_ISLANDS) {
      ctx.save();
      for (const [ox, oy, col] of [
        [52, 40, 'rgba(32, 92, 224, 0.14)'],
        [34, 26, 'rgba(18, 152, 244, 0.24)'],
        [18, 15, 'rgba(32, 212, 255, 0.40)'],
        [8, 7, 'rgba(192, 254, 255, 0.68)'],
      ] as Array<[number, number, string]>) {
        ctx.beginPath();
        ctx.ellipse(isl.cx, isl.cy, isl.rx + ox, isl.ry + oy, 0, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }

      // Outer stone seawall & ring road
      ctx.beginPath();
      ctx.ellipse(isl.cx, isl.cy, isl.rx, isl.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#2d245c';
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#58f4ff';
      ctx.stroke();

      // Rich emerald-teal island gardens
      ctx.beginPath();
      ctx.ellipse(isl.cx, isl.cy, isl.rx - 10, isl.ry - 8, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#155464';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = 'rgba(255, 134, 206, 0.52)';
      ctx.stroke();

      // Inner courtyard plaza & turquoise pool
      ctx.beginPath();
      ctx.ellipse(isl.cx, isl.cy, isl.rx * 0.40, isl.ry * 0.32, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#291d56';
      ctx.fill();
      ctx.fillStyle = '#3deeff';
      ctx.fillRect(isl.cx - 10, isl.cy - 5, 20, 10);
      ctx.fillStyle = '#e0ffff';
      ctx.fillRect(isl.cx - 7, isl.cy - 3, 14, 6);

      // Private yacht docks along south edge with moored boats & dock glow
      for (let d = -2; d <= 2; d++) {
        const px = isl.cx + d * 28;
        ctx.fillStyle = '#342264';
        ctx.fillRect(px - 2, isl.cy + isl.ry - 2, 4, 16);
        ctx.fillStyle = d % 2 === 0 ? '#7ef9ff' : '#ff69c4';
        ctx.fillRect(px - 1, isl.cy + isl.ry + 11, 2, 3);
        if (d === -1 || d === 2) {
          ctx.fillStyle = 'rgba(110, 246, 255, 0.25)';
          ctx.fillRect(px + 3, isl.cy + isl.ry + 2, 9, 13);
          ctx.fillStyle = d === -1 ? '#f2fbff' : '#ffe4f6';
          ctx.fillRect(px + 4, isl.cy + isl.ry + 3, 6, 10);
          ctx.fillStyle = d === -1 ? '#4cf2ff' : '#ff58be';
          ctx.fillRect(px + 5, isl.cy + isl.ry + 5, 4, 3);
        }
      }
      // Winding garden footpaths & tiny warm lawn lamps
      ctx.fillStyle = '#4c3e78';
      ctx.fillRect(isl.cx - isl.rx * 0.65, isl.cy - 1.5, isl.rx * 1.3, 3);
      ctx.fillRect(isl.cx - 1.5, isl.cy - isl.ry * 0.62, 3, isl.ry * 1.24);
      ctx.fillStyle = 'rgba(255, 224, 150, 0.32)';
      for (const [lx, ly] of [[-24, -10], [24, -10], [-24, 10], [24, 10]]) {
        ctx.beginPath();
        ctx.arc(isl.cx + lx, isl.cy + ly, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Small outer ocean keys fading the coast naturally into sea & mist
    for (const key of OUTER_KEYS) {
      ctx.save();
      for (const [ox, oy, col] of [
        [34, 30, 'rgba(32, 96, 224, 0.14)'],
        [18, 16, 'rgba(32, 212, 255, 0.34)'],
        [8, 7, 'rgba(196, 255, 255, 0.56)'],
      ] as Array<[number, number, string]>) {
        ctx.beginPath();
        ctx.ellipse(key.cx, key.cy, key.rx + ox, key.ry + oy, 0, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.ellipse(key.cx, key.cy, key.rx, key.ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#f2c4de';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(key.cx, key.cy, key.rx * 0.72, key.ry * 0.72, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#165466';
      ctx.fill();
      // Subtle foliage clusters & tiny wooden landing dock with beacon
      ctx.fillStyle = 'rgba(42, 138, 126, 0.48)';
      ctx.beginPath();
      ctx.ellipse(key.cx - key.rx * 0.22, key.cy - key.ry * 0.12, key.rx * 0.28, key.ry * 0.24, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3f2c64';
      ctx.fillRect(key.cx - key.rx - 10, key.cy - 2, 14, 4);
      ctx.fillStyle = '#ff6bc8';
      ctx.fillRect(key.cx - key.rx - 10, key.cy - 1, 2, 2);
      ctx.beginPath();
      ctx.ellipse(key.cx, key.cy, key.rx, key.ry, 0, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#62f6ff';
      ctx.stroke();
      ctx.restore();
    }

    // Smooth rounded Barrier Island beach path (organic north & south capes)
    const traceBeach = (expand = 0) => {
      const yTop = 100 - expand * 0.4;
      const yBot = 1970 + expand * 0.4;
      ctx.beginPath();
      for (let y = yTop; y <= yBot; y += 6) {
        const x = texBeachWestX(y) - expand;
        if (y === yTop) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      const sx1 = texBeachWestX(yBot) - expand;
      const sx2 = texBeachEastX(yBot) + expand;
      ctx.quadraticCurveTo((sx1 + sx2) * 0.5, yBot + 42 + expand * 0.6, sx2, yBot);
      for (let y = yBot; y >= yTop; y -= 6) {
        ctx.lineTo(texBeachEastX(y) + expand, y);
      }
      const nx1 = texBeachWestX(yTop) - expand;
      const nx2 = texBeachEastX(yTop) + expand;
      ctx.quadraticCurveTo((nx1 + nx2) * 0.5, yTop - 42 - expand * 0.6, nx1, yTop);
      ctx.closePath();
    };

    // Helper to trace smooth continuous curved ribbon offset from the eastern beach shore!
    const strokeEastOffset = (
      offset: number,
      width: number,
      color: string,
      dash?: number[],
      yStart = 120,
      yEnd = 1950,
    ) => {
      ctx.save();
      ctx.beginPath();
      for (let y = yStart; y <= yEnd; y += 6) {
        const x = texBeachEastX(y) - offset;
        if (y === yStart) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      if (dash) ctx.setLineDash(dash);
      ctx.stroke();
      ctx.restore();
    };

    const strokeWestOffset = (
      offset: number,
      width: number,
      color: string,
      dash?: number[],
      yStart = 160,
      yEnd = 1900,
    ) => {
      ctx.save();
      ctx.beginPath();
      for (let y = yStart; y <= yEnd; y += 6) {
        const x = texBeachWestX(y) + offset;
        if (y === yStart) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      if (dash) ctx.setLineDash(dash);
      ctx.stroke();
      ctx.restore();
    };

    // Vivid multi-layer electric turquoise & cobalt ocean shallows tracing the curved barrier island
    for (const [exp, col] of [
      [112, 'rgba(38, 62, 188, 0.20)'],
      [76, 'rgba(20, 122, 232, 0.30)'],
      [46, 'rgba(22, 188, 248, 0.44)'],
      [24, 'rgba(54, 234, 255, 0.66)'],
      [10, 'rgba(224, 255, 255, 0.88)'],
    ] as Array<[number, string]>) {
      traceBeach(exp);
      ctx.fillStyle = col;
      ctx.fill();
    }

    // Lush deep coastal teal-emerald turf filling the barrier island interior (never flat black!)
    traceBeach(0);
    ctx.fillStyle = '#154e5e';
    ctx.fill();

    ctx.save();
    traceBeach(0);
    ctx.clip();

    // Lush barrier-island blocks: hotel courtyards, tennis/volleyball courts, parked cars & cross-streets
    for (let y = 220; y <= 1540; y += 56) {
      if (Math.abs(y - 560) < 38 || Math.abs(y - 920) < 40 || Math.abs(y - 1360) < 40) continue;
      const wx = texBeachWestX(y);
      const ex = texBeachEastX(y);
      ctx.fillStyle = y % 112 === 0 ? '#1b5d6c' : '#134756';
      ctx.fillRect(wx + 24, y + 6, ex - wx - 118, 44);
      // Sidewalk strips + parked cars & courtyard textures between hotels
      ctx.fillStyle = '#2d2554';
      ctx.fillRect(wx + 56, y + 10, 44, 34);
      for (let ps = 0; ps < 4; ps++) {
        ctx.fillStyle = 'rgba(210, 240, 255, 0.24)';
        ctx.fillRect(wx + 60 + ps * 9, y + 13, 0.8, 8);
        if (rng() < 0.6) drawParkedCar(wx + 62 + ps * 9, y + 14, false, parkedCols[(y + ps) % parkedCols.length]);
      }
      // Subtle courtyard plaza/tennis court on alternating blocks
      if ((y / 56) % 3 === 0) {
        ctx.fillStyle = '#1d6c80';
        ctx.fillRect(wx + 62, y + 26, 30, 14);
        ctx.strokeStyle = 'rgba(232, 255, 255, 0.62)';
        ctx.lineWidth = 0.7;
        ctx.strokeRect(wx + 64, y + 27.5, 26, 11);
        ctx.beginPath();
        ctx.moveTo(wx + 77, y + 27.5);
        ctx.lineTo(wx + 77, y + 38.5);
        ctx.stroke();
      }
      // Clean connecting cross-street asphalt with curb sheen, stop-bars & crosswalk glow
      ctx.fillStyle = '#3b316c';
      ctx.fillRect(wx + 6, y - 4.8, ex - wx - 92, 11.6);
      ctx.fillStyle = '#1d163c';
      ctx.fillRect(wx + 6, y - 3.0, ex - wx - 92, 8.0);
      ctx.fillStyle = 'rgba(84, 240, 255, 0.08)';
      ctx.fillRect(wx + 6, y - 1.4, ex - wx - 92, 3.8);
      ctx.fillStyle = 'rgba(228, 248, 255, 0.56)';
      for (let sx = wx + 22; sx < ex - 102; sx += 16) {
        ctx.fillRect(sx, y + 0.5, 6, 1.0);
      }
      // Corner curb zebra tick at Oceanfront Drive & West Bayside intersection
      ctx.fillStyle = 'rgba(232, 252, 255, 0.58)';
      for (let k = -2.5; k <= 2.5; k += 1.6) {
        ctx.fillRect(ex - 114.5, y + k, 2.2, 0.9);
        ctx.fillRect(wx + 57.5, y + k, 2.2, 0.9);
      }
      // Storefront neon spill along coastal cross-street corners
      ctx.fillStyle = y % 112 === 0 ? 'rgba(255, 86, 190, 0.24)' : 'rgba(72, 244, 255, 0.24)';
      ctx.beginPath();
      ctx.arc(ex - 102, y, 8.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Smooth curved coastal park dune ribbon (ZERO stair-stepping!)
    strokeEastOffset(78, 28, '#165a64');
    strokeEastOffset(76, 14, '#1e6e72');
    // Beach boardwalk path along the dune line + tiny joggers
    strokeEastOffset(71, 6.5, '#523468', undefined, 160, 1920);
    strokeEastOffset(71, 4.2, '#734a86', [2, 3], 160, 1920);

    // Smooth curved sunset beach sand ribbons (soft rose-peach inland -> cream-pink -> wet swash -> bright surf!)
    strokeEastOffset(56, 34, '#cc76ba');
    strokeEastOffset(40, 32, '#eba4d4');
    strokeEastOffset(26, 26, '#ffd8ec');
    strokeEastOffset(14, 18, '#f5fcff');
    strokeEastOffset(5, 11, '#7cf7ff');
    // Subtle wind-swept sand ripple texture so beach never reads as flat color
    for (let y = 175; y <= 1920; y += 7) {
      const ex = texBeachEastX(y);
      ctx.fillStyle = y % 14 === 0 ? 'rgba(182, 92, 164, 0.16)' : 'rgba(255, 248, 255, 0.22)';
      ctx.fillRect(ex - 58 + ((y * 13) % 28), y, 10 + (y % 7), 1);
    }

    // Smooth curved coastal boulevards:
    // Oceanfront Drive painted strictly UNDER actual traffic lanes (-124, asphalt -133..-115!)
    // ending cleanly at y=1508 in a neon-lit South Beach roundabout north of the runway!
    strokeEastOffset(124, 22, '#3a2f6e', undefined, 196, 1510);
    strokeEastOffset(124, 18, '#1d163c', undefined, 196, 1510);
    strokeEastOffset(124, 8.5, 'rgba(72, 232, 255, 0.08)', undefined, 196, 1510);
    strokeEastOffset(128.0, 2.2, 'rgba(54, 42, 98, 0.34)', undefined, 196, 1510);
    strokeEastOffset(120.0, 2.2, 'rgba(54, 42, 98, 0.34)', undefined, 196, 1510);
    strokeEastOffset(132.5, 1.5, 'rgba(255, 96, 194, 0.78)', undefined, 196, 1510);
    strokeEastOffset(115.5, 1.5, 'rgba(82, 244, 255, 0.76)', undefined, 196, 1510);
    strokeEastOffset(124, 1.4, 'rgba(255, 152, 222, 0.76)', [8, 10], 204, 1498);

    // Subtle hotel portico/service sidewalk strip right along the hotel line (non-traffic)
    strokeEastOffset(96, 10, '#2c2254', undefined, 200, 1510);
    strokeEastOffset(96, 1.2, 'rgba(92, 244, 255, 0.34)', undefined, 200, 1510);

    // South Beach Roundabout Plaza terminating Oceanfront Drive north of the starting runway!
    const rbY = 1508;
    const rbX = texBeachEastX(rbY) - 124;
    ctx.fillStyle = '#3a2f6e';
    ctx.beginPath();
    ctx.arc(rbX, rbY, 17.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1d163c';
    ctx.beginPath();
    ctx.arc(rbX, rbY, 14.8, 0, Math.PI * 2);
    ctx.fill();
    // Circular lane guide ring inside roundabout
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 248, 255, 0.45)';
    ctx.lineWidth = 0.9;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(rbX, rbY, 10.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(88, 244, 255, 0.76)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(rbX, rbY, 14.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#16606a';
    ctx.beginPath();
    ctx.arc(rbX, rbY, 6.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 114, 198, 0.72)';
    ctx.lineWidth = 1.0;
    ctx.stroke();
    ctx.fillStyle = '#3ef2ff';
    ctx.beginPath();
    ctx.arc(rbX, rbY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ff6bc8';
    ctx.beginPath();
    ctx.arc(rbX, rbY, 1.6, 0, Math.PI * 2);
    ctx.fill();

    // Curved West Bayside Boulevard (+48, asphalt +40..+56) matching west lane offsets (+44/+52)
    strokeWestOffset(48, 20, '#3a2f6e', undefined, 180, 1900);
    strokeWestOffset(48, 16, '#1d163c', undefined, 180, 1900);
    strokeWestOffset(48, 7.5, 'rgba(255, 92, 192, 0.07)', undefined, 180, 1900);
    strokeWestOffset(44.0, 2.0, 'rgba(54, 42, 98, 0.34)', undefined, 180, 1900);
    strokeWestOffset(52.0, 2.0, 'rgba(54, 42, 98, 0.34)', undefined, 180, 1900);
    strokeWestOffset(40, 1.6, 'rgba(92, 244, 255, 0.74)', undefined, 180, 1900);
    strokeWestOffset(56, 1.6, 'rgba(255, 96, 194, 0.64)', undefined, 180, 1900);
    strokeWestOffset(48, 1.6, 'rgba(176, 250, 255, 0.80)', [8, 10], 180, 1900);

    // Boulevard street lamp glow pools & sidewalk crowds along oceanfront & bayside strips
    for (let y = 210; y <= 1860; y += 32) {
      const ex = texBeachEastX(y);
      const wx = texBeachWestX(y);
      if (y <= 1510) {
        ctx.fillStyle = y % 64 === 0 ? 'rgba(255, 92, 192, 0.22)' : 'rgba(82, 244, 255, 0.20)';
        ctx.beginPath();
        ctx.arc(ex - 114, y, 5.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = y % 64 === 0 ? 'rgba(82, 244, 255, 0.18)' : 'rgba(255, 92, 192, 0.16)';
      ctx.beginPath();
      ctx.arc(wx + 56, y, 4.8, 0, Math.PI * 2);
      ctx.fill();
      // Joggers on boardwalk & walkers on hotel sidewalk
      if (y < 1560) {
        for (let k = 0; k < 2; k++) {
          ctx.fillStyle = crowdCols[(y + k * 3) % crowdCols.length];
          ctx.fillRect(ex - 72 + ((y * 3 + k * 7) % 4) - 1, y + k * 9, 1.4, 1.4);
          ctx.fillRect(ex - 112 + (k * 2), y + 4 + k * 11, 1.3, 1.3);
        }
      }
    }

    // Resort swimming pool terraces tucked cleanly right beside every beach hotel!
    for (const h of hotelsWithBalconies) {
      const htx = h.x * WORLD_TO_DESIGN;
      const hty = h.y * WORLD_TO_DESIGN;
      const deckX = htx + h.w * WORLD_TO_DESIGN * 0.5 + 3;
      ctx.fillStyle = '#e8d4ec';
      ctx.fillRect(deckX, hty - 10, 16, 20);
      ctx.fillStyle = '#2ad8f5';
      ctx.fillRect(deckX + 2.5, hty - 7.5, 11, 15);
      ctx.fillStyle = '#d4ffff';
      ctx.fillRect(deckX + 4.5, hty - 5.5, 7, 11);
      // Tiny lounge chairs around pool deck
      ctx.fillStyle = '#ff6bc8';
      ctx.fillRect(deckX + 0.8, hty - 8, 1.5, 3);
      ctx.fillRect(deckX + 0.8, hty - 3, 1.5, 3);
      ctx.fillRect(deckX + 0.8, hty + 2, 1.5, 3);
    }

    // Beach volleyball courts, towels, umbrellas w/ shadows & tiny beachgoers along the sand!
    for (let y = 260; y <= 1560; y += 28) {
      if (Math.abs(y - 560) < 36 || Math.abs(y - 920) < 36 || Math.abs(y - 1360) < 36) continue;
      const ex = texBeachEastX(y);
      if (y % 140 === 0) {
        // Sand volleyball court
        const vx = ex - 56;
        ctx.fillStyle = 'rgba(202, 128, 182, 0.42)';
        ctx.fillRect(vx, y - 9, 14, 22);
        ctx.strokeStyle = 'rgba(255, 252, 255, 0.72)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(vx, y - 9, 14, 22);
        ctx.fillStyle = '#48f2ff';
        ctx.fillRect(vx - 1, y + 1.5, 16, 1.2);
      }
      for (let k = 0; k < 2; k++) {
        const ux = ex - 20 - k * 14 - ((y * 3 + k * 7) % 6);
        const uy = y + k * 8;
        // Colorful beach towel beside umbrella
        ctx.fillStyle = (y + k) % 3 === 0 ? '#5cf5ff' : (y + k) % 3 === 1 ? '#ff96d8' : '#ffe07a';
        ctx.fillRect(ux + 5, uy + 1, 4.5, 2.5);
        // Angled drop shadow & umbrella canopy
        ctx.fillStyle = 'rgba(28, 10, 48, 0.34)';
        ctx.fillRect(ux + 1.5, uy + 1.8, 5, 4);
        ctx.fillStyle = (y + k) % 2 === 0 ? '#ff52b8' : '#3eeeff';
        ctx.fillRect(ux, uy, 5, 5);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(ux + 1.5, uy + 1.5, 2, 2);
        // Tiny beachgoers on sand
        ctx.fillStyle = crowdCols[(y + k) % crowdCols.length];
        ctx.fillRect(ux + 6.5, uy + 2, 1.2, 1.2);
      }
    }
    ctx.restore();

    // Crisp glowing white-cyan shoreline edge around the entire barrier island
    traceBeach(0);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#62f6ff';
    ctx.stroke();
    traceBeach(2);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#e8ffff';
    ctx.stroke();

    // Iconic South Cape Pier jutting cleanly out into the outer ocean (planks, lanterns, pavilion, strollers & moored boat)
    const pierY = 1910;
    const pierStartX = texBeachEastX(pierY) - 6;
    ctx.fillStyle = 'rgba(64, 240, 255, 0.28)';
    ctx.fillRect(pierStartX, pierY - 14, 102, 28);
    ctx.fillStyle = '#33205f';
    ctx.fillRect(pierStartX, pierY - 5.5, 92, 11);
    // Individual wooden boardwalk planks
    for (let px = pierStartX + 2; px < pierStartX + 90; px += 3.5) {
      ctx.fillStyle = ((px | 0) % 2 === 0) ? '#4b3175' : '#3d2666';
      ctx.fillRect(px, pierY - 4.5, 2.5, 9);
    }
    ctx.fillStyle = '#6cf7ff';
    ctx.fillRect(pierStartX, pierY - 5.5, 92, 1.8);
    ctx.fillRect(pierStartX, pierY + 3.7, 92, 1.8);
    // Pier railing lantern glow pools & tiny evening strollers
    for (let px = pierStartX + 12; px < pierStartX + 82; px += 14) {
      ctx.fillStyle = 'rgba(255, 210, 128, 0.28)';
      ctx.beginPath();
      ctx.arc(px, pierY - 5, 5.5, 0, Math.PI * 2);
      ctx.arc(px, pierY + 5, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffe59c';
      ctx.fillRect(px - 0.8, pierY - 6, 1.6, 1.6);
      ctx.fillRect(px - 0.8, pierY + 4.4, 1.6, 1.6);
      ctx.fillStyle = crowdCols[(px | 0) % crowdCols.length];
      ctx.fillRect(px + 4, pierY - 1.5 + (((px | 0) % 3) - 1), 1.4, 1.4);
    }
    // End observation pavilion with glowing neon pink roof trim
    ctx.fillStyle = '#221444';
    ctx.fillRect(pierStartX + 84, pierY - 11, 16, 22);
    ctx.fillStyle = '#ff52b8';
    ctx.fillRect(pierStartX + 85, pierY - 10, 14, 20);
    ctx.fillStyle = '#40266c';
    ctx.fillRect(pierStartX + 87, pierY - 8, 10, 16);
    ctx.fillStyle = '#7cf7ff';
    ctx.fillRect(pierStartX + 90, pierY - 2, 4, 4);
    // Small yacht moored at the pier T-head
    ctx.fillStyle = 'rgba(92, 244, 255, 0.26)';
    ctx.fillRect(pierStartX + 70, pierY + 12, 20, 10);
    ctx.fillStyle = '#f2fcff';
    ctx.fillRect(pierStartX + 72, pierY + 14, 16, 6);
    ctx.fillStyle = '#48f2ff';
    ctx.fillRect(pierStartX + 75, pierY + 15.5, 7, 3);

    // Smooth continuous cresting surf wave ribbons (white foam + electric aqua + cobalt + magenta edge)
    const drawSurfCurve = (offset: number, amp: number, freq: number, phase: number, color: string, width: number) => {
      ctx.beginPath();
      for (let y = 105; y <= 1968; y += 4) {
        const x = texBeachEastX(y) + offset + Math.sin(y * freq + phase) * amp;
        if (y === 105) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    drawSurfCurve(9, 3.6, 0.036, 0.0, 'rgba(235, 255, 255, 0.88)', 5.5);
    drawSurfCurve(22, 4.6, 0.028, 1.3, 'rgba(90, 244, 255, 0.64)', 6.0);
    drawSurfCurve(38, 5.8, 0.022, 2.5, 'rgba(32, 180, 255, 0.42)', 5.5);
    drawSurfCurve(58, 6.8, 0.018, 3.4, 'rgba(255, 76, 182, 0.24)', 4.5);

    // Layered bridge water shadows, neon reflections & concrete shoreline approach abutments
    for (const tb of texBridges) {
      const bw = tb.tx2 - tb.tx1;
      const isCyan = tb.id !== 1;
      const glowOuter = isCyan ? 'rgba(64, 242, 255, 0.14)' : 'rgba(255, 76, 186, 0.14)';
      const glowInner = isCyan ? 'rgba(104, 248, 255, 0.24)' : 'rgba(255, 118, 204, 0.24)';
      // Wide diffused water neon reflection pool
      ctx.fillStyle = glowOuter;
      ctx.fillRect(tb.tx1, tb.ty - tb.tw * 0.5 - 30, bw, tb.tw + 60);
      ctx.fillStyle = glowInner;
      ctx.fillRect(tb.tx1, tb.ty - tb.tw * 0.5 - 12, bw, tb.tw + 24);
      // Dark bridge shadow on bay water
      ctx.fillStyle = 'rgba(12, 6, 36, 0.72)';
      ctx.fillRect(tb.tx1, tb.ty - tb.tw * 0.5 + 3, bw, tb.tw + 4);
      // Submerged causeway reflection deck & edge shimmer ribbons
      ctx.fillStyle = '#180a38';
      ctx.fillRect(tb.tx1, tb.ty - tb.tw * 0.5, bw, tb.tw);
      ctx.fillStyle = tb.trim;
      ctx.fillRect(tb.tx1, tb.ty - tb.tw * 0.5, bw, 1.8);
      ctx.fillRect(tb.tx1, tb.ty + tb.tw * 0.5 - 1.8, bw, 1.8);
      // Shoreline concrete abutment aprons & zebra transition strips connecting roads seamlessly to causeways
      for (const ax of [tb.tx1 - 16, tb.tx2 - 2]) {
        ctx.fillStyle = '#362a68';
        ctx.fillRect(ax, tb.ty - tb.tw * 0.5 - 3, 18, tb.tw + 6);
        ctx.fillStyle = '#1d163c';
        ctx.fillRect(ax, tb.ty - tb.tw * 0.5 + 1.5, 18, tb.tw - 3);
        ctx.fillStyle = tb.trim;
        ctx.fillRect(ax, tb.ty - tb.tw * 0.5 - 2, 18, 1.4);
        ctx.fillRect(ax, tb.ty + tb.tw * 0.5 + 0.6, 18, 1.4);
        // Painted approach lane divider & expansion-joint line
        ctx.fillStyle = 'rgba(228, 250, 255, 0.55)';
        ctx.fillRect(ax + 8, tb.ty - tb.tw * 0.5 + 2, 1.0, tb.tw - 4);
        ctx.fillStyle = 'rgba(255, 152, 222, 0.68)';
        ctx.fillRect(ax + 2, tb.ty - 0.7, 14, 1.4);
      }
      // Subtle bay ripple highlights under each bridge pylon pier footprint
      for (const px of tb.px) {
        ctx.fillStyle = 'rgba(196, 252, 255, 0.28)';
        ctx.beginPath();
        ctx.ellipse(px, tb.ty - tb.tw * 0.45, 7.5, 4.0, 0, 0, Math.PI * 2);
        ctx.ellipse(px, tb.ty + tb.tw * 0.45, 7.5, 4.0, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Crisp grounded plaza pads & directional contact shadows under every building
    for (const b of buildings) {
      const tx = b.x * WORLD_TO_DESIGN;
      const ty = b.y * WORLD_TO_DESIGN;
      const tw = b.w * WORLD_TO_DESIGN;
      const td = b.d * WORLD_TO_DESIGN;
      ctx.fillStyle = b.isHotel ? 'rgba(232, 212, 236, 0.34)' : 'rgba(60, 48, 108, 0.42)';
      ctx.fillRect(Math.round(tx - tw / 2 - 4), Math.round(ty - td / 2 - 4), Math.round(tw + 8), Math.round(td + 8));
      ctx.fillStyle = 'rgba(8, 3, 24, 0.56)';
      ctx.fillRect(Math.round(tx - tw / 2 - 1), Math.round(ty - td / 2 - 1), Math.round(tw + 5), Math.round(td + 5));
    }

    // Lush, handcrafted South Cape Seaplane Strip & Runway 36 Starting Vista!
    const rcx = texRunway.cx;
    const ry0 = texRunway.yEnd;
    const ry1 = texRunway.yStart;
    const rW = texRunway.width;

    // 1. Alternating manicured mowed coastal turf bands framing the entire runway park
    ctx.save();
    ctx.fillStyle = '#124e58';
    roundRectTex(ctx, rcx - 48, ry0 - 44, 96, ry1 - ry0 + 80, 14);
    ctx.fill();
    ctx.save();
    roundRectTex(ctx, rcx - 48, ry0 - 44, 96, ry1 - ry0 + 80, 14);
    ctx.clip();
    ctx.fillStyle = 'rgba(46, 152, 158, 0.16)';
    for (let sy = ry0 - 48; sy < ry1 + 42; sy += 16) {
      ctx.fillRect(rcx - 52, sy, 104, 8);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(84, 240, 255, 0.24)';
    ctx.lineWidth = 1.2;
    roundRectTex(ctx, rcx - 48, ry0 - 44, 96, ry1 - ry0 + 80, 14);
    ctx.stroke();
    ctx.restore();

    // 2. Concrete Taxiway Connector & Seaplane Apron nestled strictly between West Blvd & Runway 36
    const apronX = rcx - 49; // 1290..1315 (flush to runway west edge 1315, clear of West Blvd asphalt!)
    const apronY = 1720;
    ctx.fillStyle = '#2d2356';
    ctx.fillRect(rcx - 34, 1750, 14, 12); // North taxiway spur connecting runway to apron
    ctx.fillRect(rcx - 34, 1802, 14, 12); // South departure taxiway spur
    ctx.fillRect(apronX - 20, 1791, 21, 9); // Feeder drive connecting apron cleanly to West Blvd
    ctx.fillStyle = '#241a4a';
    roundRectTex(ctx, apronX, apronY, 25, 96, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(92, 244, 255, 0.56)';
    ctx.lineWidth = 1;
    roundRectTex(ctx, apronX, apronY, 25, 96, 5);
    ctx.stroke();
    // Painted parking T-guides & subtle apron lights
    for (const py of [1740, 1766, 1792]) {
      ctx.fillStyle = 'rgba(255, 114, 198, 0.58)';
      ctx.fillRect(apronX + 5, py, 14, 1);
      ctx.fillRect(apronX + 11.5, py - 7, 1, 14);
    }
    // Two parked pastel pixel-art seaplanes resting neatly on the lit terminal apron!
    const drawParkedPlane = (px: number, py: number, bodyCol: string, wingCol: string) => {
      ctx.fillStyle = 'rgba(6, 2, 18, 0.5)';
      ctx.fillRect(px - 6, py + 1.5, 13, 3.2);
      ctx.fillRect(px - 1.5, py - 4, 4, 12);
      ctx.fillStyle = wingCol;
      ctx.fillRect(px - 6, py - 1, 12, 3);
      ctx.fillStyle = bodyCol;
      ctx.fillRect(px - 1.5, py - 5, 3, 11);
      ctx.fillRect(px - 3, py + 4, 6, 1.8);
      ctx.fillStyle = '#5cf5ff';
      ctx.fillRect(px - 1, py - 2.5, 2, 2);
    };
    drawParkedPlane(apronX + 12, 1740, '#fff2fa', '#ff64c4');
    drawParkedPlane(apronX + 12, 1792, '#e8ffff', '#48f2ff');

    // Sleek Art-Deco Seaplane Terminal Pavilion beside apron (clear of West Blvd asphalt & feeder drive!)
    ctx.fillStyle = '#1b113d';
    ctx.fillRect(apronX - 8, 1762, 9, 22);
    ctx.fillStyle = '#ff4fb8';
    ctx.fillRect(apronX - 7, 1763, 7, 20);
    ctx.fillStyle = '#332262';
    ctx.fillRect(apronX - 6, 1764.5, 5, 17);
    ctx.fillStyle = '#6cf7ff';
    ctx.fillRect(apronX - 5, 1771, 3, 4);

    // 3. Coastal Neon Helipad perched neatly east of the runway threshold (clear of dunes & runway!)
    const hpX = rcx + 42;
    const hpY = 1796;
    ctx.fillStyle = '#1e1542';
    ctx.beginPath();
    ctx.arc(hpX, hpY, 11.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ff4fb8';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(hpX, hpY, 9.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#5cf5ff';
    ctx.fillRect(hpX - 3.5, hpY - 4.5, 1.6, 9);
    ctx.fillRect(hpX + 1.9, hpY - 4.5, 1.6, 9);
    ctx.fillRect(hpX - 3.5, hpY - 0.8, 7, 1.6);

    // Eastside landscaped promenade walkway & glowing bollards along runway edge
    ctx.fillStyle = '#3c2e6b';
    ctx.fillRect(rcx + 29, ry0 + 24, 5, ry1 - ry0 - 60);
    for (let by = ry0 + 36; by < ry1 - 44; by += 28) {
      ctx.fillStyle = by % 56 === 0 ? 'rgba(255, 86, 190, 0.28)' : 'rgba(72, 244, 255, 0.28)';
      ctx.beginPath();
      ctx.arc(rcx + 31.5, by, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = by % 56 === 0 ? '#ff9ee0' : '#d8ffff';
      ctx.fillRect(rcx + 30.8, by - 0.7, 1.4, 1.4);
    }

    // 4. Main Lit Beach Runway with crisp concrete blast pads, glowing edge halos, 36 & lead-in chevrons
    ctx.fillStyle = '#150830';
    ctx.fillRect(rcx - 32, ry0 - 24, 64, ry1 - ry0 + 48);
    ctx.fillStyle = '#25144c';
    ctx.fillRect(rcx - rW / 2, ry0, rW, ry1 - ry0);
    // Subtle dark rubber tire-mark touchdown strip down centerline
    ctx.fillStyle = '#1a0c36';
    ctx.fillRect(rcx - 10, ry0 + 26, 20, ry1 - ry0 - 52);
    // Crisp glowing cyan/pink outer runway rails
    ctx.fillStyle = '#5cf5ff';
    ctx.fillRect(rcx - rW / 2, ry0, 2, ry1 - ry0);
    ctx.fillRect(rcx + rW / 2 - 2, ry0, 2, ry1 - ry0);
    // Runway edge lights with soft glowing neon night pools!
    for (let y = ry0 + 8; y < ry1 - 8; y += 20) {
      const isThresh = y > ry1 - 54;
      ctx.fillStyle = isThresh ? 'rgba(255, 82, 184, 0.30)' : 'rgba(92, 244, 255, 0.24)';
      ctx.beginPath();
      ctx.arc(rcx - rW / 2, y + 2, 5.5, 0, Math.PI * 2);
      ctx.arc(rcx + rW / 2, y + 2, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isThresh ? '#ff69c4' : '#d8ffff';
      ctx.fillRect(rcx - rW / 2 - 2, y, 4, 4);
      ctx.fillRect(rcx + rW / 2 - 2, y, 4, 4);
    }
    // Piano-key threshold markings
    for (let i = -3; i <= 3; i++) {
      ctx.fillStyle = '#ff4fb8';
      ctx.fillRect(rcx + i * 6 - 1, ry1 - 22, 3, 14);
      ctx.fillStyle = '#6cf7ff';
      ctx.fillRect(rcx + i * 6 - 1, ry0 + 8, 3, 14);
    }
    // Luminous centerline dashes
    for (let y = ry0 + 36; y < ry1 - 52; y += 24) {
      ctx.fillStyle = '#ff72cb';
      ctx.fillRect(rcx - 2, y, 4, 14);
    }
    // Painted runway designation "36"
    ctx.fillStyle = '#b5fcff';
    ctx.fillRect(rcx - 11, ry1 - 46, 8, 2);
    ctx.fillRect(rcx - 5, ry1 - 46, 2, 16);
    ctx.fillRect(rcx - 9, ry1 - 39, 6, 2);
    ctx.fillRect(rcx - 11, ry1 - 32, 8, 2);
    ctx.fillRect(rcx + 3, ry1 - 46, 8, 2);
    ctx.fillRect(rcx + 3, ry1 - 46, 2, 16);
    ctx.fillRect(rcx + 3, ry1 - 39, 8, 2);
    ctx.fillRect(rcx + 9, ry1 - 39, 2, 9);
    ctx.fillRect(rcx + 3, ry1 - 32, 8, 2);
    // Departure lead-in rabbit chevrons guiding straight out toward Ring #1!
    for (let c = 0; c < 4; c++) {
      const cy = ry0 - 18 - c * 18;
      ctx.fillStyle = c % 2 === 0 ? 'rgba(92, 244, 255, 0.28)' : 'rgba(255, 86, 190, 0.28)';
      ctx.beginPath();
      ctx.arc(rcx, cy + 2, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = c % 2 === 0 ? '#7cf7ff' : '#ff5ebc';
      ctx.fillRect(rcx - 10, cy + 4, 6, 3);
      ctx.fillRect(rcx - 5, cy + 1, 4, 3);
      ctx.fillRect(rcx - 2, cy - 2, 4, 3);
      ctx.fillRect(rcx + 1, cy + 1, 4, 3);
      ctx.fillRect(rcx + 4, cy + 4, 6, 3);
    }

    ctx.restore();
    const imgData = ctx.getImageData(0, 0, ts, ts);
    groundPixels = new Uint32Array(imgData.data.buffer);
    // Free 64MB backing canvas bitmap now that groundPixels holds the exact image buffer
    canvas.width = 1;
    canvas.height = 1;
  } else {
    canvas = null as unknown as HTMLCanvasElement;
    groundPixels = new Uint32Array(0);
  }

  return {
    size: ws,
    texSize: ts,
    worldToTex: WORLD_TO_TEX,
    groundCanvas: canvas,
    groundPixels,
    waterMask,
    buildings,
    bridges,
    palms,
    lighthouses,
    lifeguardTowers,
    cranes,
    atcTower,
    initialBoats,
    initialCars,
    runway: {
      cx: texRunway.cx * S,
      yStart: texRunway.yStart * S,
      yEnd: texRunway.yEnd * S,
      width: texRunway.width * S,
    },
    spireBuilding,
    hotelsWithBalconies,
    beachWestX,
    beachEastX,
    mainlandWestX,
    mainlandEastX,
    isWaterAt(wx: number, wy: number): boolean {
      const ix = Math.floor(wx * WORLD_TO_TEX);
      const iy = Math.floor(wy * WORLD_TO_TEX);
      if (ix < 0 || iy < 0 || ix >= ts || iy >= ts) return true;
      return waterMask[iy * ts + ix] === 1;
    },
  };
}

export function createWorldMap(): WorldMap {
  return createWorldData(true);
}
