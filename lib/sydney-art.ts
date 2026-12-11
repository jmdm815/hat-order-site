// Live-preview drawings of the four /sydney crewneck designs (browser only).
// These mirror the print-file generator (vector, text converted to outlines),
// which makes the DTF gang sheet from the sign-up list.

import type { DesignKey } from "./sydney";

const NAVY = "#1f3a5f", PINK = "#f07aae", LILAC = "#a58be0", GOLD = "#f5b83d", SKY = "#7fc3ec",
  BERRY = "#d6457f", BLUE = "#2f7fc4", SLATE = "#34465c", W = "#ffffff", OUT = 14;

export const ART_FONTS: Record<string, [string, number]> = {
  pacifico: ["Pacifico", 400],
  cherry: ["Cherry Bomb One", 400],
  fredoka: ["Fredoka", 700],
  sacramento: ["Sacramento", 400],
  dancing: ["Dancing Script", 700],
  saira: ["Saira Stencil One", 400],
  shoulders: ["Big Shoulders Stencil Display", 900],
  graduate: ["Graduate", 400],
  alfa: ["Alfa Slab One", 400],
};
export const ART_FONT_CSS = [
  "https://fonts.googleapis.com/css2?family=Fredoka:wght@700&family=Dancing+Script:wght@700&family=Pacifico&family=Cherry+Bomb+One&family=Sacramento&family=Saira+Stencil+One&family=Graduate&family=Alfa+Slab+One&display=swap",
  "https://fonts.googleapis.com/css2?family=Big+Shoulders+Stencil+Display:wght@900&display=swap",
];

export type Item =
  | { k: "t"; f: string; t: string; x: number; y: number; sz: number; fill: string; tr?: number; a?: "start" | "middle"; noOut?: boolean }
  | { k: "p"; d: string; fill: string; stroke?: string; sw?: number; noOut?: boolean }
  | { k: "arc"; f: string; t: string; cx: number; cy: number; r: number; sz: number; tr: number; fill: string };

export type Measure = (f: string, t: string, sz: number, tr?: number) => number;

let ctx: CanvasRenderingContext2D | null = null;
const canvasMeasure: Measure = (f, t, sz, tr = 0) => {
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return t.length * sz * 0.6;
  const [fam, wt] = ART_FONTS[f];
  ctx.font = `${wt} ${sz}px "${fam}"`;
  return ctx.measureText(t).width + tr * (t.length - 1);
};
// The browser measures with canvas; the server (emailed mockups) passes its own.
let meas: Measure = canvasMeasure;
const fit = (f: string, t: string, maxw: number, sz: number, tr = 0) => {
  const w = meas(f, t, sz, tr);
  return w <= maxw ? sz : (sz * maxw) / w;
};
function star(cx: number, cy: number, r: number, inner = 0.45): string {
  const p: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * inner : r, a = ((-90 + i * 36) * Math.PI) / 180;
    p.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
  }
  return `M${p.join(" L")} Z`;
}
function spark(cx: number, cy: number, r: number): string {
  const k = r * 0.18;
  return `M${cx},${cy - r} Q${cx + k},${cy - k} ${cx + r},${cy} Q${cx + k},${cy + k} ${cx},${cy + r} Q${cx - k},${cy + k} ${cx - r},${cy} Q${cx - k},${cy - k} ${cx},${cy - r} Z`;
}
const T = (f: string, t: string, x: number, y: number, sz: number, fill: string, o: Partial<Extract<Item, { k: "t" }>> = {}): Item => ({ k: "t", f, t, x, y, sz, fill, ...o });
const P = (d: string, fill: string, o: Partial<Extract<Item, { k: "p" }>> = {}): Item => ({ k: "p", d, fill, ...o });
const possessive = (k: string) => (/s$/i.test(k) ? `${k}'` : `${k}'s`);

/** The design's shapes and text, using the given text measurer (server side). */
export function artLayout(key: DesignKey, kid: string, role: string, measure: Measure): { items: Item[]; vb: number[] } {
  const prev = meas;
  meas = measure;
  try {
    return layout(key, kid, role || "YOUR TEXT");
  } finally {
    meas = prev;
  }
}

function layout(key: DesignKey, kid: string, role: string): { items: Item[]; vb: number[] } {
  const K = possessive(kid);
  const items: Item[] = [];
  if (key === "A") {
    items.push(T("pacifico", K, 450, 210, fit("pacifico", K, 520, 120), PINK));
    const w1 = meas("cherry", "ONE", 170), w2 = meas("pacifico", "derland", 120), tot = w1 + w2 + 12, k = tot > 760 ? 760 / tot : 1, x0 = 450 - (tot * k) / 2;
    items.push(P("M170 432 C 320 455, 560 452, 740 420", "none", { stroke: GOLD, sw: 10 }));
    items.push(T("cherry", "ONE", x0, 385, 170 * k, GOLD, { a: "start" }), T("pacifico", "derland", x0 + (w1 + 12) * k, 380, 120 * k, LILAC, { a: "start" }));
    const rs = fit("fredoka", role, 660, 200, 8);
    items.push(T("fredoka", role, 450, 470 + rs * 0.72, rs, BERRY, { tr: 8 }));
    ([[130, 120, 34, GOLD], [780, 110, 26, SKY], [815, 230, 18, PINK], [90, 300, 20, LILAC], [830, 470, 22, GOLD], [70, 470, 16, SKY]] as const).forEach(([x, y, r, c]) => items.push(P(star(x, y, r), c)));
    items.push(P(spark(720, 165, 24), GOLD));
    return { items, vb: [20, 50, 860, 470 + rs * 0.72] };
  }
  if (key === "C") {
    items.push(P("M120 60 a70 70 0 1 0 70 110 a56 56 0 1 1 -70 -110 Z", GOLD));
    items.push(T("dancing", K, 450, 150, fit("dancing", K, 460, 100), LILAC));
    const rs = fit("cherry", role, 760, 260, 4), ry = 190 + rs * 0.8;
    items.push(T("cherry", role, 450, ry, rs, PINK, { tr: 4 }), T("sacramento", "Onederland", 450, ry + 150, 150, GOLD));
    ([[770, 80, 34, GOLD], [830, 170, 18, PINK], [700, 40, 14, SKY], [110, 230, 16, PINK]] as const).forEach(([x, y, r, c]) => items.push(P(star(x, y, r), c)));
    items.push(P(spark(205, 60, 20), SKY), P(spark(790, ry + 110, 22), GOLD));
    return { items, vb: [20, 0, 860, ry + 200] };
  }
  if (key === "D") {
    const top = K.toUpperCase();
    items.push(T("saira", top, 450, 130, fit("saira", top, 520, 70, 10), SLATE, { tr: 10 }));
    items.push(T("shoulders", "ONEDERLAND", 450, 250, fit("shoulders", "ONEDERLAND", 560, 130, 6), GOLD, { tr: 6 }));
    items.push(P(`${star(130, 205, 40)} ${star(770, 205, 40)}`, GOLD));
    const rs = fit("saira", role, 760, 230, 6), ry = 290 + rs * 0.72, by = ry + 80, cw = meas("shoulders", "BIRTHDAY CREW", 64, 12);
    items.push(T("saira", role, 450, ry, rs, BLUE, { tr: 6 }));
    items.push(T("shoulders", "BIRTHDAY CREW", 450, by, 64, SLATE, { tr: 12 }), P(`${star(450 - cw / 2 - 50, by - 24, 22)} ${star(450 + cw / 2 + 50, by - 24, 22)}`, GOLD));
    return { items, vb: [40, 40, 820, by - 20] };
  }
  const top = K.toUpperCase();
  items.push({ k: "arc", f: "graduate", t: top, cx: 450, cy: 970, r: 800, sz: fit("graduate", top, 560, 96, 8), tr: 8, fill: BLUE });
  items.push(T("graduate", "ONEDERLAND", 450, 262, fit("graduate", "ONEDERLAND", 600, 70, 10), GOLD, { tr: 10 }));
  const rs = fit("alfa", role, 760, 220, 4), ry = 300 + rs * 0.74, by = ry + 78, cw = meas("graduate", "1ST BIRTHDAY", 54, 10);
  items.push(T("alfa", role, 459, ry + 9, rs, GOLD, { tr: 4 }), T("alfa", role, 450, ry, rs, NAVY, { tr: 4 }));
  items.push(T("graduate", "1ST BIRTHDAY", 450, by, 54, NAVY, { tr: 10 }), P(`${star(450 - cw / 2 - 44, by - 20, 22)} ${star(450 + cw / 2 + 44, by - 20, 22)}`, GOLD));
  return { items, vb: [40, 60, 820, by - 30] };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function render(it: Item, pass: 0 | 1, uid: string): string {
  const outline = pass === 0;
  if (outline && "noOut" in it && it.noOut) return "";
  const fill = outline ? W : it.fill;
  const sw = it.k === "p" ? it.sw ?? 0 : 0;
  const st = outline
    ? ` stroke="${W}" stroke-width="${sw + OUT * 2}" stroke-linejoin="round" stroke-linecap="round"`
    : it.k === "p" && it.stroke
      ? ` stroke="${it.stroke}" stroke-width="${sw}" stroke-linecap="round"`
      : "";
  if (it.k === "p") return `<path d="${it.d}" fill="${it.fill === "none" ? "none" : fill}"${st}/>`;
  const [fam, wt] = ART_FONTS[it.f];
  if (it.k === "arc") {
    const id = `${uid}-arc${pass}`;
    return `<defs><path id="${id}" d="M${it.cx - it.r},${it.cy} a${it.r},${it.r} 0 0,1 ${2 * it.r},0"/></defs><text font-family="${fam}" font-weight="${wt}" font-size="${it.sz.toFixed(1)}" letter-spacing="${it.tr}" fill="${fill}"${st}><textPath href="#${id}" startOffset="50%" text-anchor="middle">${esc(it.t)}</textPath></text>`;
  }
  return `<text x="${it.x}" y="${it.y}" text-anchor="${it.a ?? "middle"}" font-family="${fam}" font-weight="${wt}" font-size="${it.sz.toFixed(1)}"${it.tr ? ` letter-spacing="${it.tr}"` : ""} fill="${fill}"${st}>${esc(it.t)}</text>`;
}

/** The design as SVG markup (inner content) plus its viewBox. */
export const OUTLINE = OUT;
export const WHITE = W;

export function designSvg(key: DesignKey, kid: string, role: string, uid = "art"): { viewBox: string; inner: string } {
  const { items, vb } = layout(key, kid, role || "YOUR TEXT");
  return {
    viewBox: vb.map((n) => n.toFixed(1)).join(" "),
    inner: items.map((i) => render(i, 0, uid)).join("") + items.map((i) => render(i, 1, uid)).join(""),
  };
}
