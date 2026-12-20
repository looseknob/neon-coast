import { PAL } from './constants';

// Authentic 100% hand-crafted 5x7 pixel-art bitmap font for NEON COAST.
// Zero system fonts — every single glyph in the game is drawn with crisp integer pixels
// strictly in coastal neon washed cyan and neon pink.
export type TextAlign = 'left' | 'center' | 'right';

const GLYPHS: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#..##', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '#..#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#..##', '#.#.#', '#.#.#', '#.#.#', '##..#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['#...#', '#...#', '#...#', '#####', '....#', '....#', '....#'],
  '5': ['#####', '#....', '#....', '####.', '....#', '....#', '####.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '##...', '##...'],
  ',': ['.....', '.....', '.....', '.....', '..#..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  ';': ['.....', '..#..', '.....', '.....', '..#..', '..#..', '.#...'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '..##.', '..#..', '.....', '..#..'],
  '-': ['.....', '.....', '.....', '.###.', '.....', '.....', '.....'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '\\': ['#....', '#....', '.#...', '..#..', '...#.', '....#', '....#'],
  '*': ['.....', '#.#.#', '.###.', '#####', '.###.', '#.#.#', '.....'],
  '[': ['.###.', '.#...', '.#...', '.#...', '.#...', '.#...', '.###.'],
  ']': ['.###.', '...#.', '...#.', '...#.', '...#.', '...#.', '.###.'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '"': ['.#.#.', '.#.#.', '.....', '.....', '.....', '.....', '.....'],
  '%': ['##..#', '##.#.', '...#.', '..#..', '.#...', '.#.##', '#..##'],
  '_': ['.....', '.....', '.....', '.....', '.....', '.....', '#####'],
  '&': ['.###.', '#..#.', '.##..', '#.#.#', '#..#.', '#..#.', '.##.#'],
  '°': ['.##..', '#..#.', '.##..', '.....', '.....', '.....', '.....'],
  '>': ['#....', '.#...', '..#..', '...#.', '..#..', '.#...', '#....'],
  '<': ['....#', '...#.', '..#..', '.#...', '..#..', '...#.', '....#'],
};

const FALLBACK = ['#####', '#...#', '#.#.#', '#...#', '#.#.#', '#...#', '#####'];

// Snap non-integer callers cleanly onto crisp integer pixel multiples
function snapScale(scale: number): number {
  return Math.max(1, Math.round(scale));
}

function glyphOf(ch: string): string[] {
  return GLYPHS[ch] ?? FALLBACK;
}

function startXFor(width: number, x: number, align: TextAlign): number {
  if (align === 'center') return Math.round(x - width / 2);
  if (align === 'right') return Math.round(x - width);
  return Math.round(x);
}

// Compute width of a string in integer logical pixels
export function measurePixelText(text: string, scale = 1, letterSpacing = 1): number {
  if (!text.length) return 0;
  const s = snapScale(scale);
  const gap = Math.max(1, Math.round(letterSpacing)) * s;
  return text.length * 5 * s + (text.length - 1) * gap;
}

function stampGlyphs(
  ctx: CanvasRenderingContext2D,
  upper: string,
  ox: number,
  oy: number,
  s: number,
  step: number,
): void {
  for (let i = 0; i < upper.length; i++) {
    const g = glyphOf(upper[i]);
    const gx = ox + i * step;
    for (let r = 0; r < 7; r++) {
      const row = g[r];
      // Merge horizontal pixel runs into single fillRect calls for razor-crisp speed
      let c = 0;
      while (c < 5) {
        if (row[c] === '#') {
          let end = c + 1;
          while (end < 5 && row[end] === '#') end++;
          ctx.fillRect(gx + c * s, oy + r * s, (end - c) * s, s);
          c = end;
        } else {
          c++;
        }
      }
    }
  }
}

export function drawPixelText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string = PAL.TEXT_CYAN,
  scale = 1,
  align: TextAlign = 'left',
  shadowColor?: string,
  letterSpacing = 1,
): void {
  if (!text) return;
  const upper = text.toUpperCase();
  const s = snapScale(scale);
  const gap = Math.max(1, Math.round(letterSpacing)) * s;
  const step = 5 * s + gap;
  const totalW = upper.length * 5 * s + Math.max(0, upper.length - 1) * gap;
  const ox = startXFor(totalW, x, align);
  const oy = Math.round(y);

  if (shadowColor) {
    ctx.fillStyle = shadowColor;
    const sh = s >= 2 ? s : 1;
    stampGlyphs(ctx, upper, ox + sh, oy + sh, s, step);
  }
  ctx.fillStyle = color;
  stampGlyphs(ctx, upper, ox, oy, s, step);
}

export function drawPixelTextOutlined(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string = PAL.TEXT_CYAN,
  outlineColor: string = PAL.BLACK,
  scale = 1,
  align: TextAlign = 'left',
  letterSpacing = 1,
): void {
  if (!text) return;
  const upper = text.toUpperCase();
  const s = snapScale(scale);
  const gap = Math.max(1, Math.round(letterSpacing)) * s;
  const step = 5 * s + gap;
  const totalW = upper.length * 5 * s + Math.max(0, upper.length - 1) * gap;
  const ox = startXFor(totalW, x, align);
  const oy = Math.round(y);
  const o = s >= 3 ? Math.max(1, Math.floor(s * 0.45)) : 1;

  ctx.fillStyle = outlineColor;
  stampGlyphs(ctx, upper, ox - o, oy, s, step);
  stampGlyphs(ctx, upper, ox + o, oy, s, step);
  stampGlyphs(ctx, upper, ox, oy - o, s, step);
  stampGlyphs(ctx, upper, ox, oy + o, s, step);
  stampGlyphs(ctx, upper, ox - o, oy - o, s, step);
  stampGlyphs(ctx, upper, ox + o, oy - o, s, step);
  stampGlyphs(ctx, upper, ox - o, oy + o, s, step);
  stampGlyphs(ctx, upper, ox + o, oy + o, s, step);

  ctx.fillStyle = color;
  stampGlyphs(ctx, upper, ox, oy, s, step);
}

// Signature 1980s neon pixel-art arcade title with vertical row-by-row cyan-to-pink sheen,
// chunky 3D neon extrusion drop shadow, and crisp black pixel outline!
const TITLE_ROWS_CYAN_PINK = [
  '#e8ffff', // row 0: bright specular white-cyan crest
  '#9efbff', // row 1: luminous washed cyan
  '#4af0ff', // row 2: electric coastal cyan
  '#26c6f0', // row 3: mid horizon sheen break
  '#ff9ad6', // row 4: pastel pink reflection
  '#ff52b8', // row 5: iconic neon pink
  '#e02496', // row 6: deep magenta base
];

export function drawPixelTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  scale = 5,
  align: TextAlign = 'center',
  letterSpacing = 1,
  extrudeColor: string = '#c81c8a',
  rowPalette: string[] = TITLE_ROWS_CYAN_PINK,
): void {
  if (!text) return;
  const upper = text.toUpperCase();
  const s = snapScale(scale);
  const gap = Math.max(1, Math.round(letterSpacing)) * s;
  const step = 5 * s + gap;
  const totalW = upper.length * 5 * s + Math.max(0, upper.length - 1) * gap;
  const ox = startXFor(totalW, x, align);
  const oy = Math.round(y);
  const ext = Math.max(2, Math.round(s * 0.65));

  // Crisp dark drop shadow behind 3D extrusion
  ctx.fillStyle = PAL.BLACK;
  stampGlyphs(ctx, upper, ox + ext + 1, oy + ext + 1, s, step);
  stampGlyphs(ctx, upper, ox + ext + 1, oy + ext, s, step);
  stampGlyphs(ctx, upper, ox + ext, oy + ext + 1, s, step);

  // Chunky neon pink 3D pixel extrusion
  ctx.fillStyle = extrudeColor;
  stampGlyphs(ctx, upper, ox + ext, oy + ext, s, step);
  if (ext >= 3) {
    stampGlyphs(ctx, upper, ox + Math.floor(ext * 0.5), oy + Math.floor(ext * 0.5), s, step);
  }

  // Sharp pixel outline around face
  const o = s >= 4 ? 2 : 1;
  ctx.fillStyle = PAL.BLACK;
  stampGlyphs(ctx, upper, ox - o, oy, s, step);
  stampGlyphs(ctx, upper, ox + o, oy, s, step);
  stampGlyphs(ctx, upper, ox, oy - o, s, step);
  stampGlyphs(ctx, upper, ox, oy + o, s, step);

  // Subtle horizontal neon glow behind face
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = '#ff4fb8';
  stampGlyphs(ctx, upper, ox, oy + 1, s, step);
  ctx.fillStyle = '#5ef4ff';
  stampGlyphs(ctx, upper, ox, oy - 1, s, step);
  ctx.restore();

  // Row-by-row crisp pixel gradient face (gives every letter that unmistakable 80s arcade shine!)
  for (let r = 0; r < 7; r++) {
    ctx.fillStyle = rowPalette[r] ?? PAL.TEXT_CYAN;
    for (let i = 0; i < upper.length; i++) {
      const g = glyphOf(upper[i]);
      const row = g[r];
      const gx = ox + i * step;
      let c = 0;
      while (c < 5) {
        if (row[c] === '#') {
          let end = c + 1;
          while (end < 5 && row[end] === '#') end++;
          ctx.fillRect(gx + c * s, oy + r * s, (end - c) * s, s);
          c = end;
        } else {
          c++;
        }
      }
    }
  }
}

export function wrapPixelText(text: string, maxChars: number): string[] {
  const words = text.toUpperCase().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}
