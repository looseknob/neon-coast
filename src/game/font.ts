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

// Default 1980s neon Miami title palette (half hot neon pink -> smooth luminous pink/aqua sheen -> half electric neon cyan).
// Used when a caller passes a custom discrete rowPalette; default renders as a silky vertical gradient clipped to crisp pixels.
const TITLE_ROWS_CYAN_PINK = [
  '#ff3ea8',
  '#ff5cb8',
  '#ff8cd0',
  '#c6fbff',
  '#6df6ff',
  '#38efff',
  '#00d4f2',
];

export function drawPixelTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  scale = 5,
  align: TextAlign = 'center',
  letterSpacing = 1,
  extrudeColor?: string,
  rowPalette?: string[],
): void {
  if (!text) return;
  const upper = text.toUpperCase();
  const s = snapScale(scale);
  const gap = Math.max(1, Math.round(letterSpacing)) * s;
  const step = 5 * s + gap;
  const totalW = upper.length * 5 * s + Math.max(0, upper.length - 1) * gap;
  const ox = startXFor(totalW, x, align);
  const oy = Math.round(y);
  const textH = 7 * s;
  const ext = Math.max(2, Math.round(s * 0.65));

  // Crisp dark drop shadow behind 3D extrusion
  ctx.fillStyle = PAL.BLACK;
  stampGlyphs(ctx, upper, ox + ext + 1, oy + ext + 1, s, step);
  stampGlyphs(ctx, upper, ox + ext + 1, oy + ext, s, step);
  stampGlyphs(ctx, upper, ox + ext, oy + ext + 1, s, step);

  // Cohesive 3D pixel extrusion fading smoothly from deep neon pink (top) to deep neon cyan (bottom)
  if (extrudeColor) {
    ctx.fillStyle = extrudeColor;
  } else {
    const extGrad = ctx.createLinearGradient(0, oy, 0, oy + textH + ext);
    extGrad.addColorStop(0.0, '#960e5c');
    extGrad.addColorStop(0.46, '#7a0d4e');
    extGrad.addColorStop(0.58, '#0c5c74');
    extGrad.addColorStop(1.0, '#06445c');
    ctx.fillStyle = extGrad;
  }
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

  // Subtle matching vertical neon edge glow (pink above, cyan below)
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = '#ff4fb8';
  stampGlyphs(ctx, upper, ox, oy - 1, s, step);
  ctx.fillStyle = '#3cf2ff';
  stampGlyphs(ctx, upper, ox, oy + 1, s, step);
  ctx.restore();

  if (rowPalette) {
    // Explicit discrete row palette path for custom callers
    for (let r = 0; r < 7; r++) {
      ctx.fillStyle = rowPalette[r] ?? TITLE_ROWS_CYAN_PINK[r] ?? PAL.TEXT_CYAN;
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
    return;
  }

  // Smooth continuous vertical neon pink -> soft pastel sheen -> electric neon cyan gradient
  // clipped razor-sharply to the exact crisp pixel-art glyph shapes (NO hard cut, NO violet mud!)
  const faceGrad = ctx.createLinearGradient(0, oy, 0, oy + textH);
  faceGrad.addColorStop(0.0, '#ff3aa6');
  faceGrad.addColorStop(0.28, '#ff5ab8');
  faceGrad.addColorStop(0.46, '#ffb6df');
  faceGrad.addColorStop(0.54, '#c4fbff');
  faceGrad.addColorStop(0.72, '#42f2ff');
  faceGrad.addColorStop(1.0, '#00d2f0');
  ctx.fillStyle = faceGrad;
  stampGlyphs(ctx, upper, ox, oy, s, step);

  // Delicate 1px top pink & bottom cyan edge glint for crisp arcade legibility
  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.fillStyle = '#ffd4ee';
  for (let i = 0; i < upper.length; i++) {
    const row = glyphOf(upper[i])[0];
    const gx = ox + i * step;
    let c = 0;
    while (c < 5) {
      if (row[c] === '#') {
        let end = c + 1;
        while (end < 5 && row[end] === '#') end++;
        ctx.fillRect(gx + c * s, oy, (end - c) * s, 1);
        c = end;
      } else {
        c++;
      }
    }
  }
  ctx.fillStyle = '#e0ffff';
  for (let i = 0; i < upper.length; i++) {
    const row = glyphOf(upper[i])[6];
    const gx = ox + i * step;
    let c = 0;
    while (c < 5) {
      if (row[c] === '#') {
        let end = c + 1;
        while (end < 5 && row[end] === '#') end++;
        ctx.fillRect(gx + c * s, oy + textH - 1, (end - c) * s, 1);
        c = end;
      } else {
        c++;
      }
    }
  }
  ctx.restore();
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
