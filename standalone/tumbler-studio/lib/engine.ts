import opentype from "opentype.js";

// ---------------------------------------------------------------------------
// Drawing engine for the tumbler studio. Everything here runs in the browser
// and costs nothing: lettering is drawn from the real font outlines (never by
// AI), then wrapped around the cup and shaded from the photo.
// ---------------------------------------------------------------------------

export const FONTS = [
  { id: "clean", label: "Clean", name: "Montserrat SemiBold" },
  { id: "bold", label: "Bold", name: "Montserrat ExtraBold" },
  { id: "script", label: "Cursive", name: "Great Vibes" },
  { id: "hand", label: "Handwritten", name: "Dancing Script Bold" },
  { id: "serif", label: "Serif", name: "Playfair Display Bold" },
  { id: "block", label: "Block", name: "Anton" },
] as const;
export type FontId = (typeof FONTS)[number]["id"];

export const LOOKS = [
  { id: "steel", label: "Bare steel", hint: "Coated or painted cups: the coating burns away to silver.", color: "#c9cdd2" },
  { id: "frost", label: "White frost", hint: "Glass, acrylic and anodized cups.", color: "#f3f5f6" },
  { id: "dark", label: "Dark mark", hint: "Plain stainless steel cups.", color: "#34373b" },
] as const;
export type LookId = (typeof LOOKS)[number]["id"];

export type Art = { canvas: HTMLCanvasElement; svg?: string };
export type Body = { x: number; y: number; w: number; h: number };
export type Place = { cx: number; cy: number; size: number; angle: number; curve: number };

const fontCache = new Map<string, Promise<opentype.Font>>();
export function loadFont(id: FontId): Promise<opentype.Font> {
  let p = fontCache.get(id);
  if (!p) {
    p = fetch(`/fonts/${id}.woff`)
      .then((r) => {
        if (!r.ok) throw new Error("font");
        return r.arrayBuffer();
      })
      .then((b) => opentype.parse(b));
    p.catch(() => fontCache.delete(id));
    fontCache.set(id, p);
  }
  return p;
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Lettering exactly as typed (case kept), as black outlines. */
export function textArt(font: opentype.Font, text: string, spacing: number): (Art & { missing: string[] }) | null {
  const t = text.trim();
  if (!t) return null;
  const size = 260;
  const path = font.getPath(t, 0, 0, size, { kerning: true, letterSpacing: spacing } as opentype.RenderOptions);
  const b = path.getBoundingBox();
  const pad = 6;
  const w = Math.ceil(b.x2 - b.x1) + pad * 2;
  const h = Math.ceil(b.y2 - b.y1) + pad * 2;
  if (!(w > pad * 2 + 1) || !(h > pad * 2 + 1)) return null;
  const canvas = newCanvas(w, h);
  const ctx = canvas.getContext("2d")!;
  ctx.translate(pad - b.x1, pad - b.y1);
  path.fill = "#000";
  path.draw(ctx);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${(b.x1 - pad).toFixed(1)} ${(b.y1 - pad).toFixed(1)} ${w} ${h}" width="${w}" height="${h}">` +
    `<path d="${path.toPathData(2)}" fill="#000"/></svg>`;
  const missing = [...new Set([...t].filter((ch) => ch.trim() && font.charToGlyph(ch).index === 0))];
  return { canvas, svg, missing };
}

/** Any picture -> solid black on clear, by brightness. Black is what gets engraved. */
export function imageArt(img: CanvasImageSource, iw: number, ih: number, threshold: number, invert: boolean): Art | null {
  const k = Math.min(1, 1400 / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * k));
  const h = Math.max(1, Math.round(ih * k));
  const c = newCanvas(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h);
  const px = d.data;
  const t = threshold * 255;
  let x1 = w, y1 = h, x2 = -1, y2 = -1;
  for (let i = 0, n = 0; i < px.length; i += 4, n++) {
    const a = px[i + 3] / 255;
    // Clear areas count as white paper.
    const lum = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * a + 255 * (1 - a);
    const v = invert ? 255 - lum : lum;
    const ink = Math.max(0, Math.min(255, (t - v) * 10 + 128));
    px[i] = px[i + 1] = px[i + 2] = 0;
    px[i + 3] = ink;
    if (ink > 40) {
      const x = n % w, y = (n / w) | 0;
      if (x < x1) x1 = x;
      if (x > x2) x2 = x;
      if (y < y1) y1 = y;
      if (y > y2) y2 = y;
    }
  }
  if (x2 < x1 || y2 < y1) return null;
  ctx.putImageData(d, 0, 0);
  const out = newCanvas(x2 - x1 + 1, y2 - y1 + 1);
  out.getContext("2d")!.drawImage(c, -x1, -y1);
  return { canvas: out };
}

export type ComposeOpts = {
  photo: CanvasImageSource;
  width: number;
  height: number;
  art: HTMLCanvasElement | null;
  place: Place;
  look: LookId;
  strength: number;
  body: Body | null;
  tiltDeg: number;
};

/** Photo + engraving, wrapped around the cup. */
export function compose(out: HTMLCanvasElement, o: ComposeOpts): void {
  const { width: pw, height: ph, art, place: p } = o;
  out.width = pw;
  out.height = ph;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(o.photo, 0, 0, pw, ph);
  if (!art) return;

  // 1. Size and turn the artwork (flat, as if the cup were unrolled).
  const aw = Math.max(2, p.size * ph);
  const ah = Math.max(2, (art.height / art.width) * aw);
  const rad = (p.angle * Math.PI) / 180;
  const flatW = Math.abs(aw * Math.cos(rad)) + Math.abs(ah * Math.sin(rad));
  const flatH = Math.abs(aw * Math.sin(rad)) + Math.abs(ah * Math.cos(rad));
  const flat = newCanvas(flatW, flatH);
  const fctx = flat.getContext("2d")!;
  fctx.imageSmoothingQuality = "high";
  fctx.translate(flat.width / 2, flat.height / 2);
  fctx.rotate(rad);
  fctx.drawImage(art, -aw / 2, -ah / 2, aw, ah);

  // 2. Wrap it around the cylinder: columns squeeze toward the cup's edges.
  let layer = flat;
  let left = p.cx * pw - flat.width / 2;
  const top = p.cy * ph - flat.height / 2;
  if (p.curve > 0.02) {
    const R = ((o.body ? o.body.w * pw : pw * 0.44) / 2) / p.curve;
    const axis = o.body ? (o.body.x + o.body.w / 2) * pw : p.cx * pw;
    const lim = Math.PI / 2 - 0.12;
    const th0 = Math.asin(Math.max(-0.97, Math.min(0.97, (p.cx * pw - axis) / R)));
    const thA = Math.max(-lim, th0 - flat.width / 2 / R);
    const thB = Math.min(lim, th0 + flat.width / 2 / R);
    const x0 = Math.floor(axis + R * Math.sin(thA));
    const x1 = Math.ceil(axis + R * Math.sin(thB));
    if (x1 > x0) {
      const warped = newCanvas(x1 - x0, flat.height);
      const wctx = warped.getContext("2d")!;
      for (let i = 0; i < warped.width; i++) {
        const s = Math.max(-0.999, Math.min(0.999, (x0 + i + 0.5 - axis) / R));
        const th = Math.asin(s);
        const sw = 1 / Math.cos(th);
        const sx = R * (th - th0) + flat.width / 2 - sw / 2;
        if (sx + sw < 0 || sx > flat.width) continue;
        wctx.drawImage(flat, sx, 0, sw, flat.height, i, 0, 1, flat.height);
      }
      layer = warped;
      left = x0;
    }
  }

  // 3. Engraved tone, shaded by the photo underneath so highlights carry through.
  const tone = newCanvas(layer.width, layer.height);
  const tctx = tone.getContext("2d")!;
  tctx.drawImage(layer, 0, 0);
  tctx.globalCompositeOperation = "source-in";
  tctx.fillStyle = (LOOKS.find((l) => l.id === o.look) ?? LOOKS[0]).color;
  tctx.fillRect(0, 0, tone.width, tone.height);
  const shade = newCanvas(layer.width, layer.height);
  const sctx = shade.getContext("2d")!;
  if ("filter" in sctx) sctx.filter = "grayscale(1) contrast(1.15)";
  sctx.drawImage(o.photo, -left, -top, pw, ph);
  sctx.filter = "none";
  sctx.globalCompositeOperation = "destination-in";
  sctx.drawImage(layer, 0, 0);
  tctx.globalCompositeOperation = "soft-light";
  tctx.globalAlpha = 0.7;
  tctx.drawImage(shade, 0, 0);

  ctx.save();
  ctx.globalAlpha = o.strength;
  if (o.tiltDeg) {
    ctx.translate(p.cx * pw, p.cy * ph);
    ctx.rotate((o.tiltDeg * Math.PI) / 180);
    ctx.translate(-p.cx * pw, -p.cy * ph);
  }
  ctx.drawImage(tone, left, top);
  ctx.restore();
}

export const toBlob = (c: HTMLCanvasElement, type = "image/png", q?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("export failed"))), type, q));

/** Artwork on white, for sending to the render service. */
export function artOnWhite(art: HTMLCanvasElement): HTMLCanvasElement {
  const k = Math.min(1, 1024 / Math.max(art.width, art.height));
  const c = newCanvas(art.width * k + 40, art.height * k + 40);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(art, 20, 20, art.width * k, art.height * k);
  return c;
}

/** One-page proof for the customer to sign off on. */
export function approvalSheet(mockup: CanvasImageSource, mw: number, mh: number, lines: [string, string][], title: string): HTMLCanvasElement {
  const c = newCanvas(1700, 1100);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  const box = 960;
  const k = Math.min(box / mw, box / mh);
  const dw = mw * k, dh = mh * k;
  ctx.drawImage(mockup, 70 + (box - dw) / 2, 70 + (box - dh) / 2, dw, dh);
  ctx.strokeStyle = "#cbd2da";
  ctx.strokeRect(70.5, 70.5, box, box);
  const x = 1090;
  const sans = '"Archivo Variable", Arial, sans-serif';
  ctx.fillStyle = "#171b21";
  ctx.font = `700 46px ${sans}`;
  ctx.fillText("Engraving proof", x, 120);
  ctx.font = `400 24px ${sans}`;
  ctx.fillStyle = "#586270";
  ctx.fillText(title, x, 160);
  let y = 240;
  for (const [k2, v] of lines) {
    ctx.fillStyle = "#586270";
    ctx.font = `400 20px ${sans}`;
    ctx.fillText(k2, x, y);
    ctx.fillStyle = "#171b21";
    ctx.font = `600 28px ${sans}`;
    let line = v;
    while (ctx.measureText(line).width > 540 && line.length > 4) line = line.slice(0, -2);
    ctx.fillText(line === v ? v : `${line}…`, x, y + 36);
    y += 92;
  }
  ctx.fillStyle = "#586270";
  ctx.font = `400 20px ${sans}`;
  const notes = [
    "Check spelling, capital letters and placement.",
    "The engraving is one tone; this picture is a preview,",
    "the finished piece can look slightly different.",
  ];
  notes.forEach((n, i) => ctx.fillText(n, x, 800 + i * 28));
  ctx.strokeStyle = "#171b21";
  ctx.beginPath();
  ctx.moveTo(x, 980);
  ctx.lineTo(x + 540, 980);
  ctx.stroke();
  ctx.fillText("Approved by / date", x, 1010);
  return c;
}
