import sharp from "sharp";

// Measures the cup's coated wall straight from the photo's pixels: starting on the cup, it follows the wall color out to
// the left and right edge on every row, and up and down to the rim and the base. The engravable outline is then set a
// fixed margin inside those measured edges, so it leans and tapers exactly like the cup in the picture.

type Pt = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
export type WallTrace = {
  /** Corners of the coated wall itself (fractions of the photo). */
  wall: { tl: Pt; tr: Pt; br: Pt; bl: Pt };
  /** Engravable area: the wall, inset from every edge. */
  outline: { tl: Pt; tr: Pt; br: Pt; bl: Pt };
  /** Degrees the cup leans clockwise from upright. */
  tiltDeg: number;
};

function lab(r: number, g: number, b: number): [number, number, number] {
  const f = (v: number) => {
    v /= 255;
    return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
  };
  const R = f(r), G = f(g), B = f(b);
  const g3 = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const X = g3((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const Y = g3(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const Z = g3((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** Fit x = m*y + c, throwing out rows that hit something else (a logo, glare, a hand). */
function fitLine(pts: { y: number; x: number }[], tol: number): { m: number; c: number; kept: number } | null {
  let use = pts;
  let m = 0, c = 0;
  for (let pass = 0; pass < 4; pass++) {
    if (use.length < 6) return null;
    const my = use.reduce((s, p) => s + p.y, 0) / use.length, mx = use.reduce((s, p) => s + p.x, 0) / use.length;
    let num = 0, den = 0;
    for (const p of use) {
      num += (p.y - my) * (p.x - mx);
      den += (p.y - my) * (p.y - my);
    }
    m = den ? num / den : 0;
    c = mx - m * my;
    const res = use.map((p) => Math.abs(p.x - (m * p.y + c)));
    const cut = Math.max(tol, median(res) * 2.5);
    use = use.filter((_, i) => res[i] <= cut);
  }
  return { m, c, kept: use.length };
}

/**
 * @param jpg the photo
 * @param seed a point known to be on the cup's wall (fractions)
 * @param limit the engravable rectangle from the vision pass: the outline never goes above or below it, which keeps it
 *   clear of grooves and bands that are the same color as the wall.
 */
export async function traceWall(jpg: Buffer, seed: Pt, limit?: Box): Promise<WallTrace | null> {
  const { data, info } = await sharp(jpg).rotate().resize(520, 520, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  const px = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const [L, a, b] = lab(data[i * ch], data[i * ch + 1], data[i * ch + 2]);
    px[i * 3] = L;
    px[i * 3 + 1] = a;
    px[i * 3 + 2] = b;
  }
  const sx = Math.round(Math.min(0.98, Math.max(0.02, seed.x)) * W), sy = Math.round(Math.min(0.98, Math.max(0.02, seed.y)) * H);

  // The wall's color: the middle of a patch around the starting point.
  const Ls: number[] = [], As: number[] = [], Bs: number[] = [];
  const pr = Math.max(3, Math.round(W * 0.035));
  for (let y = Math.max(0, sy - pr); y <= Math.min(H - 1, sy + pr); y++)
    for (let x = Math.max(0, sx - pr); x <= Math.min(W - 1, sx + pr); x++) {
      const i = (y * W + x) * 3;
      Ls.push(px[i]);
      As.push(px[i + 1]);
      Bs.push(px[i + 2]);
    }
  const rL = median(Ls), rA = median(As), rB = median(Bs);
  const colored = Math.hypot(rA, rB) > 10;
  // A colored cup is recognised by its hue, so shading across the curve doesn't matter; a black, white or bare-steel cup only by brightness.
  const wL = colored ? 0.12 : 1, T = colored ? 17 : 14;
  const on = (x: number, y: number) => {
    const i = (y * W + x) * 3;
    const dL = px[i] - rL, da = px[i + 1] - rA, db = px[i + 2] - rB;
    return Math.sqrt(wL * dL * dL + da * da + db * db) < T;
  };

  // One row: from a point on the wall, the furthest wall pixel each way, stepping over small gaps (lettering, glare).
  const gapX = Math.max(4, Math.round(W * 0.05));
  const span = (mid: number, y: number): [number, number] | null => {
    if (!on(mid, y)) {
      let found = -1;
      for (let d = 1; d <= gapX && found < 0; d++) {
        if (mid - d >= 0 && on(mid - d, y)) found = mid - d;
        else if (mid + d < W && on(mid + d, y)) found = mid + d;
      }
      if (found < 0) return null;
      mid = found;
    }
    let l = mid, r = mid;
    for (let x = mid, miss = 0; x >= 0 && miss <= gapX; x--) {
      if (on(x, y)) {
        l = x;
        miss = 0;
      } else miss++;
    }
    for (let x = mid, miss = 0; x < W && miss <= gapX; x++) {
      if (on(x, y)) {
        r = x;
        miss = 0;
      } else miss++;
    }
    return r - l >= W * 0.05 ? [l, r] : null;
  };

  const rows: { y: number; l: number; r: number }[] = [];
  const gapY = Math.max(3, Math.round(H * 0.025));
  const walk = (dir: 1 | -1) => {
    let mid = sx;
    for (let y = dir > 0 ? sy : sy - 1, miss = 0; y >= 0 && y < H && miss <= gapY; y += dir) {
      const s = span(mid, y);
      if (s) {
        rows.push({ y, l: s[0], r: s[1] });
        mid = Math.round((s[0] + s[1]) / 2);
        miss = 0;
      } else miss++;
    }
  };
  walk(1);
  walk(-1);
  if (rows.length < H * 0.12) return null;
  rows.sort((a, b) => a.y - b.y);

  // The rim and the base show up as a sudden change in width; keep the steady stretch.
  const tol = Math.max(2, W * 0.012);
  const left = fitLine(rows.map((r) => ({ y: r.y, x: r.l })), tol);
  const right = fitLine(rows.map((r) => ({ y: r.y, x: r.r })), tol);
  if (!left || !right || left.kept < rows.length * 0.5 || right.kept < rows.length * 0.5) return null;
  const good = rows.filter((r) => Math.abs(r.l - (left.m * r.y + left.c)) <= tol * 2.5 && Math.abs(r.r - (right.m * r.y + right.c)) <= tol * 2.5);
  if (good.length < rows.length * 0.4) return null;
  const y0 = good[0].y, y1 = good[good.length - 1].y;
  const xl = (y: number) => left.m * y + left.c, xr = (y: number) => right.m * y + right.c;
  const hWall = y1 - y0;
  if (hWall < H * 0.12 || xr(y0) - xl(y0) < W * 0.06 || xr(y1) - xl(y1) < W * 0.06) return null;

  // Engravable area: in from the sides (they curve away) and from the rim and base.
  let ty = y0 + hWall * 0.06, by = y1 - hWall * 0.06;
  if (limit && limit.h > 0.05) {
    const lt = limit.y * H, lb = (limit.y + limit.h) * H;
    const t2 = Math.max(ty, Math.min(lt, y0 + hWall * 0.3)), b2 = Math.min(by, Math.max(lb, y1 - hWall * 0.3));
    if (b2 - t2 > hWall * 0.4) {
      ty = t2;
      by = b2;
    }
  }
  const side = 0.14;
  const at = (y: number, f: number): Pt => ({ x: (xl(y) + (xr(y) - xl(y)) * f) / W, y: y / H });
  const cl = (p: Pt): Pt => ({ x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) });
  const midSlope = (left.m + right.m) / 2; // sideways drift of the cup's centre line per row
  return {
    wall: { tl: cl(at(y0, 0)), tr: cl(at(y0, 1)), br: cl(at(y1, 1)), bl: cl(at(y1, 0)) },
    outline: { tl: cl(at(ty, side)), tr: cl(at(ty, 1 - side)), br: cl(at(by, 1 - side)), bl: cl(at(by, side)) },
    tiltDeg: Math.round((Math.atan(-midSlope) * 180) / Math.PI * 10) / 10,
  };
}
