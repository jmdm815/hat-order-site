import { readFile } from "node:fs/promises";
import path from "node:path";
import opentype from "opentype.js";
import sharp from "sharp";
import { artLayout, OUTLINE, WHITE, type Item } from "./sydney-art";
import { SYDNEY, type DesignKey } from "./sydney";

// Server-side mockup for the /sydney confirmation email: the guest's design,
// with every letter turned into shapes (same fonts as the page), on the flat
// Gildan 18000 drawing in their color. Returns a JPEG.

const FONT_FILES: Record<string, string> = {
  pacifico: "pacifico-latin-400-normal.woff",
  cherry: "cherry-bomb-one-latin-400-normal.woff",
  fredoka: "fredoka-latin-700-normal.woff",
  sacramento: "sacramento-latin-400-normal.woff",
  dancing: "dancing-script-latin-700-normal.woff",
  saira: "saira-stencil-one-latin-400-normal.woff",
  shoulders: "big-shoulders-stencil-display-latin-900-normal.woff",
  graduate: "graduate-latin-400-normal.woff",
  alfa: "alfa-slab-one-latin-400-normal.woff",
};

const fonts = new Map<string, opentype.Font>();
async function loadFonts(): Promise<void> {
  if (fonts.size === Object.keys(FONT_FILES).length) return;
  const dir = path.join(process.cwd(), "lib", "sydney-fonts");
  await Promise.all(
    Object.entries(FONT_FILES).map(async ([k, f]) => {
      const buf = await readFile(path.join(dir, f));
      fonts.set(k, opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    }),
  );
}

function glyphRun(f: string, text: string, size: number, tr: number) {
  const font = fonts.get(f)!;
  const scale = size / font.unitsPerEm;
  const glyphs = font.stringToGlyphs(text);
  const adv = glyphs.map((g) => (g.advanceWidth ?? 0) * scale);
  const width = adv.reduce((a, b) => a + b, 0) + tr * Math.max(0, glyphs.length - 1);
  return { glyphs, adv, width };
}

const measure = (f: string, t: string, sz: number, tr = 0) => glyphRun(f, t, sz, tr).width;

function textPath(it: Extract<Item, { k: "t" }>): string {
  const tr = it.tr ?? 0;
  const { glyphs, adv, width } = glyphRun(it.f, it.t, it.sz, tr);
  let x = it.a === "start" ? it.x : it.x - width / 2;
  let d = "";
  glyphs.forEach((g, i) => {
    d += g.getPath(x, it.y, it.sz).toPathData(2) + " ";
    x += adv[i] + tr;
  });
  return d;
}

// Text along the top of a big circle (the Varsity name arch).
function arcPath(it: Extract<Item, { k: "arc" }>): string {
  const { glyphs, adv, width } = glyphRun(it.f, it.t, it.sz, it.tr);
  let pos = -width / 2; // distance along the arc from 12 o'clock
  let d = "";
  glyphs.forEach((g, i) => {
    const mid = (pos + adv[i] / 2) / it.r;
    const ca = Math.cos(mid), sa = Math.sin(mid);
    const px = it.cx + it.r * sa, py = it.cy - it.r * ca;
    const p = g.getPath(-adv[i] / 2, 0, it.sz);
    const tx = (x: number, y: number) => [px + x * ca - y * sa, py + x * sa + y * ca].map((n) => n.toFixed(2)).join(" ");
    for (const c of p.commands) {
      if (c.type === "M") d += `M${tx(c.x, c.y)} `;
      else if (c.type === "L") d += `L${tx(c.x, c.y)} `;
      else if (c.type === "Q") d += `Q${tx(c.x1, c.y1)} ${tx(c.x, c.y)} `;
      else if (c.type === "C") d += `C${tx(c.x1, c.y1)} ${tx(c.x2, c.y2)} ${tx(c.x, c.y)} `;
      else if (c.type === "Z") d += "Z ";
    }
    pos += adv[i] + it.tr;
  });
  return d;
}

function itemSvg(it: Item, outline: boolean): string {
  if (outline && "noOut" in it && it.noOut) return "";
  if (it.k === "p") {
    const sw = it.sw ?? 0;
    if (outline) return `<path d="${it.d}" fill="${it.fill === "none" ? "none" : WHITE}" stroke="${WHITE}" stroke-width="${sw + OUTLINE * 2}" stroke-linejoin="round" stroke-linecap="round"/>`;
    return `<path d="${it.d}" fill="${it.fill}"${it.stroke ? ` stroke="${it.stroke}" stroke-width="${sw}" stroke-linecap="round"` : ""}/>`;
  }
  const d = it.k === "arc" ? arcPath(it) : textPath(it);
  return outline
    ? `<path d="${d}" fill="${WHITE}" stroke="${WHITE}" stroke-width="${OUTLINE * 2}" stroke-linejoin="round"/>`
    : `<path d="${d}" fill="${it.fill}"/>`;
}

export async function renderSydneyMockup(design: DesignKey, role: string, color: string): Promise<Buffer> {
  await loadFonts();
  const { items, vb } = artLayout(design, SYDNEY.kid, role, measure);
  const inner = items.map((i) => itemSvg(i, true)).join("") + items.map((i) => itemSvg(i, false)).join("");
  const photo = await readFile(path.join(process.cwd(), "public", "sydney", `18000_${color.replace(/ /g, "_")}.jpg`));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
    <svg x="241" y="165" width="318" height="380" viewBox="${vb.map((n) => n.toFixed(1)).join(" ")}" preserveAspectRatio="xMidYMin meet">${inner}</svg>
  </svg>`;
  return sharp(photo)
    .resize(800, 800)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 86 })
    .toBuffer();
}
