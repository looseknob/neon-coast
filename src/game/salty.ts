import type { SaltyMood } from './types';

export type SaltyEvent =
  | 'takeoff'
  | 'perfect'
  | 'combo'
  | 'balloon'
  | 'nearMiss'
  | 'miss'
  | 'teleport'
  | 'lowTime'
  | 'stall'
  | 'crashWater'
  | 'crashTower'
  | 'crashBridge'
  | 'win'
  | 'radio'
  | 'freeExplore';

const SALTY_LINES: Record<SaltyEvent, string[]> = {
  takeoff: [
    'HOLD ONTO MY FRIES.',
    'MY FEATHERS HATE HUMIDITY.',
    'EYES OPEN, ROOKIE.',
    'DON\'T CLIP THE PALMS.',
    'FASTEN NOTHING. LET\'S GO.',
    'I DIDN\'T SIGN A WAIVER.',
  ],
  perfect: [
    'OK, THAT WAS CLEAN.',
    'WHOA. CENTER PUNCH.',
    'NOT BAD FOR NO WINGS.',
    'DEAD CENTER. RESPECT.',
    'SHOWOFF. DO IT AGAIN.',
    'BULLSEYE. LUCKY WIND.',
  ],
  combo: [
    'COMBO HOT. DON\'T BLINK.',
    'YOU\'RE ON A HEATER.',
    'MY BEAK IS DROPPING.',
    'EVEN THE PELICANS CLAPPED.',
    'PURE NEON PRECISION.',
    'OK FINE, YOU CAN FLY.',
  ],
  balloon: [
    'COCO DOWN. +5 SEC!',
    'PINK PLASTIC DOWN!',
    'FLAMINGO TAX COLLECTED.',
    'I HATE THOSE THINGS.',
    'BIG POP. BIG TIME.',
    'ONE LESS LAWN BIRD.',
  ],
  nearMiss: [
    'I JUST LOST A FEATHER.',
    'GLASS WAS TOO CLOSE!',
    'HEY! PAINT COSTS EXTRA.',
    'MY HEART JUST STALLED.',
    'WINDOW CLEANER MOVE!',
    'WE SHAVED A BALCONY.',
  ],
  miss: [
    'WRONG WAY, CAPTAIN.',
    'FOLLOW THE CYAN ARROW.',
    'TOURIST TURN. GO BACK.',
    'MISSED IT. TURN AROUND.',
  ],
  teleport: [
    'WARPED YOU BACK. YW.',
    'I FIXED YOUR GPS.',
    'NEXT TIME USE EYES.',
  ],
  lowTime: [
    'CLOCK\'S COOKING! MOVE!',
    'FLOOR IT, PAL!',
    'TEN SECONDS. GO GO GO!',
    'WE\'RE ALMOST OUTTA TIME!',
  ],
  stall: [
    'STALLING! HIT W!',
    'TOO SLOW! WE\'RE DROPPING!',
    'GRAVITY JUST WOKE UP.',
    'MY WINGS WORK. YOURS?',
  ],
  crashWater: [
    'GREAT. I\'M A DUCK NOW.',
    'BAY WATER TASTES SALTY.',
    'NEED A TOW. AND A FISH.',
    'HOPE YOU PACKED FLOATIES.',
    '10/10 BELLY FLOP.',
  ],
  crashTower: [
    'NICE VIEW OF LOBBY 12.',
    'KNOCK KNOCK. IT\'S US.',
    'CHECK-IN IS ON GROUND.',
    'GLASS: 1. PLANE: 0.',
    'VALET SAID NO PLANES.',
  ],
  crashBridge: [
    'TOLL PAID IN METAL.',
    'THAT\'S NOT A RUNWAY.',
    'BRIDGE WON BY KO.',
    'FREE PARKING, I GUESS.',
    'TRAFFIC STOPPED FOR US.',
  ],
  win: [
    '40 FOR 40. LEGENDARY.',
    'BUY ME SHRIMP. NOW.',
    'WE OWN THIS SKYLINE.',
    'I ALWAYS BELIEVED. LIE.',
    'FRAME MY PILOT PHOTO.',
  ],
  radio: [
    'NICE STATION. FINALLY.',
    'TURN IT UP, DJ.',
    'BETTER THAN ENGINE HUM.',
  ],
  freeExplore: [
    'NO CLOCK. PURE SUNSET.',
    'CHECK THE HARBOR CRANES.',
    'BUZZ THE LIGHTHOUSE!',
    'AIRPORT TOWER OFF WEST.',
    'I CLAIMED THE GOLF POND.',
  ],
};

const pickIndex = new Map<string, number>();

export function getSaltyLine(event: SaltyEvent): string {
  const list = SALTY_LINES[event];
  const prev = pickIndex.get(event) ?? -1;
  let idx = Math.floor(Math.random() * list.length);
  if (list.length > 1 && idx === prev) idx = (idx + 1) % list.length;
  pickIndex.set(event, idx);
  return list[idx];
}

export function getSaltyMoodForEvent(event: SaltyEvent): SaltyMood {
  switch (event) {
    case 'takeoff': return 'grumpy';
    case 'perfect': return 'smug';
    case 'combo': return 'cool';
    case 'balloon': return 'talk';
    case 'nearMiss': return 'panic';
    case 'miss': return 'grumpy';
    case 'teleport': return 'grumpy';
    case 'lowTime': return 'panic';
    case 'stall': return 'panic';
    case 'crashWater':
    case 'crashTower':
    case 'crashBridge':
      return 'dizzy';
    case 'win': return 'cool';
    case 'radio': return 'smug';
    case 'freeExplore': return 'cool';
  }
}

// Hand-crafted crisp pixel-art Salty sprite perched on the wing leading edge.
// Every pixel lands strictly on the integer 640x360 pixel grid (scale = 2px chunky sprite pixels)
// matching the authentic 1980s neon pink & cyan coastal pixel-art aesthetic!
export function drawSaltyOnWing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  time: number,
  bank: number,
  speedRatio: number,
  mood: SaltyMood,
  isTalking: boolean,
): void {
  const p = 2; // 2x2 pixel-art sprite blocks on the 640x360 canvas
  const wind = Math.sin(time * (12 + speedRatio * 9));
  const bob = Math.round(Math.sin(time * 5.0) * (mood === 'panic' ? 2 : 1));
  const headShiftY = mood === 'panic' ? -1 : 0;
  const headShiftX = bank > 0.18 ? 1 : bank < -0.18 ? -1 : 0;
  const scarfWave = Math.round(wind * 1.4);
  const beakOpen = isTalking && Math.sin(time * 22) > 0;
  const blink = Math.sin(time * 0.9) > 0.96 && mood !== 'panic' && mood !== 'dizzy';

  const ox = Math.round(x);
  const oy = Math.round(y) + bob;

  const px = (gx: number, gy: number, gw: number, gh: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(ox + gx * p, oy + gy * p, gw * p, gh * p);
  };

  // Grounded pixel contact shadow on wing edge
  ctx.fillStyle = 'rgba(8, 2, 22, 0.55)';
  ctx.fillRect(ox - 8 * p, oy + 12 * p, 16 * p, 2 * p);

  // Orange webbed feet gripping leading edge
  px(-4, 9, 2, 3, '#ff7a2b');
  px(-5, 12, 4, 1, '#ffa04d');
  px(2, 9, 2, 3, '#ff7a2b');
  px(1, 12, 4, 1, '#ffa04d');

  // Fluttering tail feathers
  const tw = Math.round(wind * 0.8);
  px(-10, 4 + tw, 5, 3, '#100729');
  px(-9, 5 + tw, 4, 2, '#788ab8');
  px(-9, 4 + tw, 4, 1, '#eef5ff');

  // Plump seagull body outline + shaded plumage + sunset pink/cyan rim highlights
  px(-6, -1, 12, 11, '#0d0420');
  px(-5, 0, 10, 9, '#c6d8f5');
  px(-4, 0, 9, 8, '#f5fbff');
  px(-5, 1, 1, 6, '#ff6ec7'); // rear sunset pink rim
  px(4, 1, 1, 6, '#7af7ff');  // front cyan neon rim
  px(-3, 8, 7, 1, '#b0c5e8'); // belly shade

  // Folded slate-blue wing with crisp dark feather tip
  px(-8, 2, 6, 6, '#120729');
  px(-7, 2, 5, 5, '#596e9c');
  px(-6, 3, 4, 3, '#829ad0');
  px(-7, 6, 4, 1, '#261d4f');

  // Flowing aviator neon cyan & pink scarf
  px(-3, -1, 9, 3, '#0b031d');
  px(-2, -1, 7, 2, '#3ef2ff');
  px(-2, 0, 7, 1, '#ff52b8');
  // Scarf tails whipping behind in the wind
  px(-7, -1 + Math.round(scarfWave * 0.5), 5, 2, '#3ef2ff');
  px(-11, 0 + scarfWave, 5, 2, '#3ef2ff');
  px(-10, 1 + scarfWave, 4, 1, '#ff52b8');
  px(-14, 1 - Math.round(scarfWave * 0.5), 3, 2, '#ff52b8');

  // Head offset
  const hx = headShiftX;
  const hy = headShiftY;

  // Fluttering crest tufts
  px(-2 + hx, -10 + hy, 2, 2, '#ffffff');
  px(0 + hx, -11 + hy, 2, 2, '#ff8fd3');

  // Rounded pixel head silhouette
  px(-5 + hx, -9 + hy, 10, 9, '#0d0420');
  px(-4 + hx, -8 + hy, 8, 7, '#d4e2fa');
  px(-3 + hx, -8 + hy, 7, 6, '#ffffff');
  px(-4 + hx, -7 + hy, 1, 4, '#ff85d0'); // sunset rim on back of head
  px(3 + hx, -7 + hy, 1, 4, '#8ef9ff');  // cyan rim on brow

  // Pixel gull beak (opens when squawking!)
  if (beakOpen || mood === 'panic') {
    px(4 + hx, -6 + hy, 6, 2, '#0d0420');
    px(4 + hx, -5 + hy, 5, 1, '#ff9d3b');
    px(4 + hx, -4 + hy, 4, 2, '#ff3aa6');
    px(4 + hx, -2 + hy, 5, 1, '#ffb84d');
  } else {
    px(4 + hx, -5 + hy, 6, 3, '#0d0420');
    px(4 + hx, -5 + hy, 5, 2, '#ffa038');
    px(4 + hx, -5 + hy, 4, 1, '#ffd46b');
    px(8 + hx, -4 + hy, 1, 1, '#e03152'); // classic gull red beak spot
  }

  // Expressive eyes / 80s neon pixel sunglasses / dizzy stars
  if (mood === 'cool') {
    px(-3 + hx, -6 + hy, 8, 3, '#090318');
    px(-2 + hx, -5 + hy, 3, 1, '#ff4fb8');
    px(2 + hx, -5 + hy, 2, 1, '#6cf7ff');
    if (Math.sin(time * 7) > 0.35) {
      px(-1 + hx, -5 + hy, 1, 1, '#ffffff');
      px(3 + hx, -5 + hy, 1, 1, '#ffffff');
    }
  } else if (mood === 'dizzy') {
    px(-2 + hx, -6 + hy, 1, 1, '#ff4fb8');
    px(-1 + hx, -5 + hy, 1, 1, '#ff4fb8');
    px(0 + hx, -6 + hy, 1, 1, '#ff4fb8');
    px(2 + hx, -6 + hy, 1, 1, '#ff4fb8');
    px(3 + hx, -5 + hy, 1, 1, '#ff4fb8');
    // Orbiting pixel stars
    for (let i = 0; i < 3; i++) {
      const a = time * 6 + i * 2.09;
      const sx = Math.round(Math.cos(a) * 6);
      const sy = -12 + Math.round(Math.sin(a) * 2);
      px(sx + hx, sy + hy, 1, 1, i % 2 === 0 ? '#7cf7ff' : '#ff64c1');
    }
  } else if (blink) {
    px(-2 + hx, -5 + hy, 2, 1, '#120729');
    px(2 + hx, -5 + hy, 2, 1, '#120729');
  } else if (mood === 'panic') {
    px(-2 + hx, -6 + hy, 2, 2, '#090318');
    px(-2 + hx, -6 + hy, 1, 1, '#ffffff');
    px(2 + hx, -6 + hy, 2, 2, '#090318');
    px(2 + hx, -6 + hy, 1, 1, '#ffffff');
  } else {
    // Classic grumpy seagull glare with pixel brow!
    px(-1 + hx, -5 + hy, 1, 2, '#120729');
    px(2 + hx, -5 + hy, 1, 2, '#120729');
    px(-2 + hx, -7 + hy, 2, 1, '#26144a');
    px(-1 + hx, -6 + hy, 2, 1, '#26144a');
    px(1 + hx, -6 + hy, 2, 1, '#26144a');
    px(2 + hx, -7 + hy, 2, 1, '#26144a');
  }
}
