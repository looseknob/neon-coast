export type GameMode =
  | 'TITLE'
  | 'TAKEOFF'
  | 'PLAYING'
  | 'PAUSED'
  | 'CRASHING'
  | 'RESULT'
  | 'CLEAR';

export type RingKind = 'cyan' | 'pink' | 'mixed';

export type BuildingKind =
  | 'hotel'
  | 'tower'
  | 'stepped'
  | 'twin'
  | 'spire'
  | 'condo'
  | 'glass'
  | 'hangar'
  | 'clubhouse';

export interface Lighthouse {
  x: number;
  y: number;
  h: number;
  r: number;
  beamColor: string;
}

export interface CargoCrane {
  x: number;
  y: number;
  h: number;
  boomLen: number;
  color: string;
}

export interface AtcTower {
  x: number;
  y: number;
  h: number;
  cabR: number;
}

export interface LifeguardTower {
  x: number;
  y: number;
  h: number;
  color: string;
  trim: string;
  roof: string;
}

export interface Building {
  id: number;
  x: number;
  y: number;
  w: number;
  d: number;
  h: number;
  kind: BuildingKind;
  wallColor: string;
  sideColor: string;
  roofColor: string;
  trimColor: string;
  windowColor: string;
  windowAltColor: string;
  hasBeacon?: boolean;
  hasBalcony?: boolean;
  isHotel?: boolean;
  hasSpire?: boolean;
  spireHeight?: number;
  stepTier?: boolean;
  rows: number;
  cols: number;
}

export interface Bridge {
  id: number;
  name: string;
  y: number; // world Y position (spans horizontally across Starlight Bay)
  x1: number;
  x2: number;
  width: number;
  deckHeight: number;
  pylonXs: number[];
  pylonHeight: number;
  trimColor: string;
  deckColor: string;
}

export interface PalmTree {
  x: number;
  y: number;
  h: number;
  lean: number;
  variant: number;
}

export interface Boat {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  color: string;
  wakePhase: number;
  minY: number;
  maxY: number;
}

export type VehicleKind = 'sedan' | 'van' | 'taxi' | 'sports' | 'bus';

export interface CarLight {
  axis: 'x' | 'y';
  x: number;
  y: number;
  z: number;
  speed: number;
  min: number;
  max: number;
  color: string;
  kind?: VehicleKind;
  bodyColor?: string;
  headlight?: string;
  taillight?: string;
  baseSpeed?: number;
  curSpeed?: number;
  laneOffset?: number;
  followBeach?: 'east' | 'west';
  braking?: boolean;
  length?: number;
  width?: number;
}

export interface Ring {
  index: number; // 0..39
  x: number;
  y: number;
  z: number; // altitude
  radius: number;
  innerRadius: number;
  heading: number; // radians, direction of travel (+angle = turn right, 0 = north/-Y)
  kind: RingKind;
  isFinal?: boolean;
  passed?: boolean;
  passedAt?: number;
  passedPerfect?: boolean;
  missed?: boolean;
  zone?: string;
}

export interface FlamingoBalloon {
  id: number;
  hotelId: number;
  x: number;
  y: number;
  baseZ: number;
  targetZ: number;
  z: number;
  radius: number;
  phase: number;
  riseDelay: number;
  riseSpeed: number;
  active: boolean;
  collected: boolean;
}

export interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  screenSpace?: boolean;
  kind?: 'spark' | 'smoke' | 'splash' | 'ring' | 'confetti' | 'flash';
}

export interface FloatingPopup {
  text: string;
  subtext?: string;
  color: string;
  subColor?: string;
  life: number;
  maxLife: number;
  yOffset: number;
  scale: number;
}

export type SaltyMood =
  | 'idle'
  | 'grumpy'
  | 'talk'
  | 'smug'
  | 'panic'
  | 'dizzy'
  | 'cool';

export interface SaltyState {
  line: string;
  mood: SaltyMood;
  timer: number;
  duration: number;
  color: string;
  lastTrigger: number;
}

export interface RadioState {
  stationIndex: number;
  name: string;
  dj: string;
  djLine: string;
  djTimer: number;
  muted: boolean;
  bannerTimer: number;
  staticTimer: number;
}

export interface BestData {
  score: number;
  rings: number;
  combo: number;
  cleared: boolean;
}

export interface PlaneState {
  x: number;
  y: number;
  z: number;
  heading: number; // 0 = North (-Y), PI/2 = East (+X), PI = South (+Y), -PI/2 = West (-X)
  pitch: number; // radians (+ up, - down)
  roll: number; // radians (+ right bank, - left bank)
  speed: number;
  throttle: number; // 0..1
  vx: number;
  vy: number;
  vz: number;
  spinRate: number;
  crashKind: 'none' | 'water' | 'ground' | 'tower' | 'bridge';
  nearMissCooldown: number;
}

export interface SnapshotStats {
  score: number;
  ringsPassed: number;
  totalRings: number;
  combo: number;
  bestCombo: number;
  balloonsHit: number;
  timeLeft: number;
  crashKind: 'none' | 'water' | 'ground' | 'tower' | 'bridge';
  newBest: boolean;
  bestScore: number;
  saltyComment: string;
  isFreeMode?: boolean;
}

export interface GameData {
  mode: GameMode;
  isFreeMode: boolean;
  time: number;
  timeLeft: number;
  score: number;
  ringsPassed: number;
  currentRingIndex: number;
  combo: number;
  bestCombo: number;
  balloonsHit: number;
  missedTimer: number; // counts up to 6.0s when missed / off track
  isOffTrack: boolean;
  offTrackReason: string;
  plane: PlaneState;
  takeoffTimer: number;
  crashTimer: number;
  shakeTimer: number;
  shakeMag: number;
  flashAlpha: number;
  flashColor: string;
  lowTimeWarnTimer: number;
  lastNearMissTime: number;
  best: BestData;
  newBest: boolean;
  salty: SaltyState;
  radio: RadioState;
  popups: FloatingPopup[];
  particles: Particle[];
  rings: Ring[];
  balloons: FlamingoBalloon[];
  boats: Boat[];
  cars: CarLight[];
  lastResult: SnapshotStats | null;
  pausedFrom: 'TAKEOFF' | 'PLAYING';
  teleportCooldown: number;
  warpFlash: number;
  isNearEdge: boolean;
  edgeWarning: string;
}
