import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";

// ---------------------------------------------------------------------------
// PDF → transparent PNG for DTF print files (vector art saved as PDF, e.g.
// from Illustrator). Uses pdf.js with @napi-rs/canvas, both loaded from
// node_modules at runtime (serverExternalPackages in next.config.ts). Pages
// render with a transparent background; only what's drawn in the PDF prints.
// Large pages render in horizontal bands so memory stays bounded.
// ---------------------------------------------------------------------------

type PdfPage = {
  getViewport: (o: { scale: number }) => { width: number; height: number };
  render: (o: Record<string, unknown>) => { promise: Promise<void> };
  cleanup: () => void;
};
type PdfDoc = { getPage: (n: number) => Promise<PdfPage>; close: () => Promise<void> };

const pdfjsDir = () => path.join(process.cwd(), "node_modules", "pdfjs-dist");

async function openPdf(buf: Buffer): Promise<PdfDoc> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const dir = pdfjsDir();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    standardFontDataUrl: path.join(dir, "standard_fonts") + path.sep,
    cMapUrl: path.join(dir, "cmaps") + path.sep,
    cMapPacked: true,
    disableFontFace: true,
  });
  const doc = (await task.promise) as unknown as { getPage: PdfDoc["getPage"] };
  return { getPage: (n) => doc.getPage(n), close: () => task.destroy() };
}

/** Page 1's size in inches. */
export async function pdfPageSizeIn(buf: Buffer): Promise<{ wIn: number; hIn: number }> {
  const doc = await openPdf(buf);
  try {
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    return { wIn: vp.width / 72, hIn: vp.height / 72 };
  } finally {
    await doc.close();
  }
}

async function renderBand(page: PdfPage, scale: number, widthPx: number, y0: number, h: number): Promise<Buffer> {
  const canvas = createCanvas(widthPx, h);
  const ctx = canvas.getContext("2d");
  const viewport = page.getViewport({ scale });
  await page.render({
    canvasContext: ctx,
    canvas,
    viewport,
    transform: [1, 0, 0, 1, 0, -y0],
    background: "rgba(0,0,0,0)",
  }).promise;
  return canvas.encode("png");
}

/**
 * Renders page 1 of a PDF to a transparent PNG exactly widthPx × heightPx
 * (the page is stretched to that box, so pass the page's own aspect ratio).
 */
export async function renderPdfToPng(buf: Buffer, widthPx: number, heightPx: number): Promise<Buffer> {
  const doc = await openPdf(buf);
  try {
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const sx = widthPx / vp.width;
    const sy = heightPx / vp.height;
    const scale = Math.min(sx, sy);
    const renderW = Math.round(vp.width * scale);
    const renderH = Math.round(vp.height * scale);
    const BAND = 3600; // 12" at 300 dpi
    // Every band is a full BAND tall (sharp's join pads uneven tiles), then
    // the joined image is cropped back to the page height.
    const bandH = Math.min(BAND, renderH);
    const bands: Buffer[] = [];
    for (let y0 = 0; y0 < renderH; y0 += bandH) bands.push(await renderBand(page, scale, renderW, y0, bandH));
    page.cleanup();
    let img = (bands.length === 1 ? sharp(bands[0]) : sharp(bands, { join: { across: 1 }, limitInputPixels: false })).extract({
      left: 0,
      top: 0,
      width: renderW,
      height: renderH,
    });
    if (renderW !== widthPx || renderH !== heightPx) {
      img = sharp(await img.png().toBuffer(), { limitInputPixels: false }).resize(widthPx, heightPx, { fit: "fill", kernel: "lanczos3" });
    }
    return img.ensureAlpha().png({ compressionLevel: 1 }).toBuffer();
  } finally {
    await doc.close();
  }
}
