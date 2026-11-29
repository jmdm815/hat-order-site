"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import {
  DEFAULT_GAP_IN, DPI, MAX_LENGTH_IN, MIN_PPI, RECOMMENDED_PPI, SHEET_WIDTH_IN, SHOPIFY_STORE,
  checkSheet, effectiveDpi, findOpenSpot, packItems, ppiLevel, rotatedBox, round3, sizeFor, usedLength,
  type PpiLevel, type Rotation, type SheetAsset, type SheetItem, type SheetSize,
} from "@/lib/gang-sheet";

// ---------------------------------------------------------------------------
// Customer-facing DTF gang sheet builder + uploader.
//   Build: upload designs, set size/qty, auto-arrange or drag on a 24"-wide
//          sheet, quality checks, then add the matching Shopify size to cart.
//   Upload: send an already print-ready sheet; we read its size/dpi.
// ---------------------------------------------------------------------------

// Embedded mode: the business website (standalone/jm-site) opens this page in
// a full-screen frame (?embed=jm). Checkout then goes through Square with the
// website's prices, and the frame asks its parent page to open checkout or
// close the designer.
export type BuilderConfig = {
  embed: boolean;
  site: string; // the website that opened the designer
  shippingPerOrder: number;
  taxRatePercent: number;
  pickupNote: string;
};

// ------------------------------------------------------------ backgrounds
type Bg = { id: string; label: string; css?: string };
const BACKGROUNDS: Bg[] = [
  { id: "checker", label: "Transparent" },
  { id: "white", label: "White", css: "#ffffff" },
  { id: "black", label: "Black", css: "#000000" },
  { id: "navy", label: "Navy", css: "#1d2b4f" },
  { id: "red", label: "Red", css: "#c8202b" },
  { id: "heather", label: "Gray", css: "#9aa1ad" },
];
const isDark = (hex: string) => {
  const m = hex.replace("#", "").match(/.{2}/g);
  if (!m) return false;
  const [r, g, b] = m.map((h) => parseInt(h, 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
};
function bgStyle(bg: string): React.CSSProperties | undefined {
  return bg === "checker" ? undefined : { backgroundColor: bg, backgroundImage: "none" };
}

function BackgroundPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const custom = !BACKGROUNDS.some((b) => (b.css ?? "checker") === value);
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Preview background">
      <span className="mr-1 text-xs font-semibold text-admin-ink/70">Background</span>
      {BACKGROUNDS.map((b) => {
        const v = b.css ?? "checker";
        return (
          <button
            key={b.id}
            type="button"
            onClick={() => onChange(v)}
            title={b.label}
            aria-label={`${b.label} background`}
            aria-pressed={value === v}
            className={`h-7 w-7 rounded-full border ${value === v ? "ring-2 ring-[#d42a32] ring-offset-1" : "border-admin-ink/25"} ${b.css ? "" : "gs-checker"}`}
            style={b.css ? { background: b.css } : undefined}
          />
        );
      })}
      <label className={`relative h-7 w-7 cursor-pointer overflow-hidden rounded-full border ${custom ? "ring-2 ring-[#d42a32] ring-offset-1" : "border-admin-ink/25"}`} title="Pick any color" style={{ background: custom ? value : "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}>
        <input type="color" value={custom ? value : "#2e7d32"} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Custom background color" />
      </label>
    </div>
  );
}

// ------------------------------------------------------------ print quality
const LEVEL_STYLE: Record<PpiLevel, string> = {
  great: "bg-emerald-50 text-emerald-800 border-emerald-200",
  ok: "bg-amber-50 text-amber-900 border-amber-200",
  low: "bg-red-50 text-red-800 border-red-200",
};
const LEVEL_WORD: Record<PpiLevel, string> = { great: "Great", ok: "Good", low: "Too low" };

function PpiBadge({ ppi, compact = false }: { ppi: number; compact?: boolean }) {
  if (!Number.isFinite(ppi)) return <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${LEVEL_STYLE.great}`}>Vector · sharp at any size</span>;
  const lvl = ppiLevel(ppi);
  return (
    <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${LEVEL_STYLE[lvl]}`}>
      {Math.round(ppi)} PPI{compact ? "" : ` · ${LEVEL_WORD[lvl]}`}
    </span>
  );
}

function PpiMeter({ ppi }: { ppi: number }) {
  if (!Number.isFinite(ppi)) return <PpiBadge ppi={ppi} />;
  const lvl = ppiLevel(ppi);
  const pct = Math.min(100, (ppi / 400) * 100);
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-semibold">Print quality</span>
        <span className="tabular-nums font-bold">{Math.round(ppi)} PPI · {LEVEL_WORD[lvl]}</span>
      </div>
      <div className="relative mt-1.5 h-2.5 rounded-full bg-admin-ink/10">
        <div className={`h-full rounded-full ${lvl === "great" ? "bg-emerald-500" : lvl === "ok" ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${pct}%` }} />
        <span className="absolute top-[-3px] h-4 w-px bg-admin-ink/50" style={{ left: `${(MIN_PPI / 400) * 100}%` }} />
        <span className="absolute top-[-3px] h-4 w-px bg-admin-ink/50" style={{ left: `${(RECOMMENDED_PPI / 400) * 100}%` }} />
      </div>
      <div className="relative mt-1 h-4 text-[10px] text-admin-ink/60">
        <span className="absolute -translate-x-1/2" style={{ left: `${(MIN_PPI / 400) * 100}%` }}>{MIN_PPI} min</span>
        <span className="absolute -translate-x-1/2" style={{ left: `${(RECOMMENDED_PPI / 400) * 100}%` }}>{RECOMMENDED_PPI} best</span>
      </div>
    </div>
  );
}

type LocalAsset = SheetAsset & {
  previewUrl: string; // object URL for on-screen preview
  status: "uploading" | "ready" | "error";
  progress: number;
  error?: string;
  addW: string; // "Add to sheet" width input (inches)
  addQty: string;
};

const uid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));
const SNAP = 0.125;
const TIGHT_GAP_IN = 0.125; // closer than this needs a careful look before cutting
const snap = (n: number) => Math.round(n / SNAP) * SNAP;
const money = (n: number) => `$${n.toFixed(2)}`;
const fmtIn = (n: number) => `${round3(n).toFixed(n % 1 ? 2 : 0)}"`;

// -------------------------------------------------- file inspection helpers
async function readPngDpi(file: File): Promise<number | null> {
  if (file.type !== "image/png") return null;
  const buf = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  for (let i = 8; i < buf.length - 21; ) {
    const len = (buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3];
    const type = String.fromCharCode(buf[i + 4], buf[i + 5], buf[i + 6], buf[i + 7]);
    if (type === "pHYs") {
      const ppu = ((buf[i + 8] << 24) | (buf[i + 9] << 16) | (buf[i + 10] << 8) | buf[i + 11]) >>> 0;
      return buf[i + 16] === 1 ? Math.round(ppu * 0.0254) : null;
    }
    if (type === "IDAT" || len < 0) break;
    i += 12 + len;
  }
  return null;
}

async function inspectImage(file: File, url: string) {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  let pxW = img.naturalWidth, pxH = img.naturalHeight;
  const isVector = file.type === "image/svg+xml";
  if (isVector && (!pxW || !pxH)) { pxW = 1000; pxH = 1000; }
  let hasTransparency = file.type !== "image/jpeg";
  if (hasTransparency && !isVector) {
    try {
      const s = Math.min(1, 400 / Math.max(pxW, pxH));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(pxW * s)); c.height = Math.max(1, Math.round(pxH * s));
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      hasTransparency = false;
      for (let i = 3; i < d.length; i += 4) if (d[i] < 250) { hasTransparency = true; break; }
    } catch { /* keep default */ }
  }
  return { pxW, pxH, isVector, hasTransparency };
}

// PDFs (vector art, e.g. saved from Illustrator): read page 1's artboard size
// and draw a transparent PNG preview in the browser with pdf.js. The print
// file is rendered from the PDF itself on the server at full resolution.
const PDF_WORKER = "/pdfjs/pdf.worker-6.5.438.min.mjs";
const isPdfFile = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
async function inspectPdf(file: File) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const wIn = base.width / 72, hIn = base.height / 72;
    const scale = Math.min(4, 1600 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    await page.render({ canvas, canvasContext: ctx, viewport: vp, background: "rgba(0,0,0,0)" }).promise;
    let hasTransparency = false;
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < d.length; i += 16) if (d[i] < 250) { hasTransparency = true; break; }
    const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("preview failed"))), "image/png"));
    return {
      pxW: Math.round(wIn * DPI),
      pxH: Math.round(hIn * DPI),
      isVector: true,
      hasTransparency,
      previewUrl: URL.createObjectURL(blob),
      wIn,
      hIn,
    };
  } finally {
    await task.destroy();
  }
}

async function uploadToBlob(file: File, onProgress: (p: number) => void) {
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || "art.png";
  const res = await upload(`gang-sheets/uploads/${safe}`, file, {
    access: "private",
    handleUploadUrl: "/api/gang-sheet/upload",
    contentType: isPdfFile(file) ? "application/pdf" : file.type || "image/png",
    multipart: file.size > 20 * 1024 * 1024,
    onUploadProgress: (e) => onProgress(e.percentage),
  });
  return res.url;
}

// Posts the chosen size to the Shopify cart (cross-site form POST to /cart/add).
function addToShopifyCart(variantId: number, quantity: number, props: Record<string, string>) {
  const f = document.createElement("form");
  f.method = "POST";
  f.action = `${SHOPIFY_STORE}/cart/add`;
  const add = (name: string, value: string) => {
    const i = document.createElement("input");
    i.type = "hidden"; i.name = name; i.value = value; f.appendChild(i);
  };
  add("id", String(variantId));
  add("quantity", String(quantity));
  for (const [k, v] of Object.entries(props)) add(`properties[${k}]`, v);
  add("return_to", "/cart");
  document.body.appendChild(f);
  f.submit();
}

// ===========================================================================
export default function GangSheetBuilder({ embed = false, initialMode = "build", site = "" }: { embed?: boolean; initialMode?: "build" | "upload"; site?: string }) {
  const [mode, setMode] = useState<"build" | "upload">(initialMode);
  const [sizes, setSizes] = useState<SheetSize[]>([]);
  const [sizesLive, setSizesLive] = useState(true);
  const [config, setConfig] = useState<BuilderConfig>({ embed, site, shippingPerOrder: 0, taxRatePercent: 0, pickupNote: "" });
  useEffect(() => {
    fetch(`/api/gang-sheet/sizes${embed ? "?source=jm" : ""}`)
      .then((r) => r.json())
      .then((d) => {
        setSizes(d.sizes);
        setSizesLive(d.live);
        if (embed) setConfig((c) => ({ ...c, shippingPerOrder: d.shippingPerOrder ?? 0, taxRatePercent: d.taxRatePercent ?? 0, pickupNote: d.pickupNote ?? "" }));
      })
      .catch(() => {});
  }, [embed]);
  const close = () => window.parent.postMessage({ type: "jm-gs-close" }, site || "*");
  const home = embed ? site || "/" : SHOPIFY_STORE;

  return (
    <div className="min-h-screen bg-[#eceef2] text-admin-ink">
      <header className="bg-[#1d2b4f] text-white">
        <div className="mx-auto max-w-[1400px] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <a href={home} target={embed ? "_top" : undefined} className="text-xs font-semibold tracking-wide text-white/65 hover:text-white">JM Digital Media</a>
            <h1 className="text-xl sm:text-2xl font-extrabold leading-tight">DTF Gang Sheet Designer</h1>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-white/10 p-1 text-sm font-semibold">
              {(["build", "upload"] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={`px-3 sm:px-4 py-2 rounded-lg transition ${mode === m ? "bg-white text-[#1d2b4f]" : "text-white/80 hover:text-white"}`}>
                  {m === "build" ? "Build a sheet" : "Upload a finished sheet"}
                </button>
              ))}
            </div>
            {embed && (
              <button onClick={close} className="grid h-10 w-10 place-items-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white" aria-label="Close designer">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            )}
          </div>
        </div>
      </header>
      {!sizesLive && (
        <p className="mx-auto max-w-[1400px] px-4 sm:px-6 pt-3 text-sm text-amber-800">
          We couldn&apos;t reach the store to load live prices. You can still build your sheet; adding to cart may not work until it reconnects.
        </p>
      )}
      {sizes.length === 0 ? (
        <p className="p-10 text-center text-admin-ink/60">Loading sheet sizes…</p>
      ) : mode === "build" ? (
        <BuildMode sizes={sizes} config={config} />
      ) : (
        <UploadMode sizes={sizes} config={config} />
      )}
    </div>
  );
}

// ===========================================================================
// Build mode
function BuildMode({ sizes, config }: { sizes: SheetSize[]; config: BuilderConfig }) {
  const [bg, setBg] = useState("checker");
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [items, setItems] = useState<SheetItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [autoSize, setAutoSize] = useState(true);
  const [manualLen, setManualLen] = useState(sizes[0].lengthIn);
  const [gap, setGap] = useState(DEFAULT_GAP_IN);
  const [zoom, setZoom] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // ---------- undo / redo (snapshots of the placed items)
  const [past, setPast] = useState<SheetItem[][]>([]);
  const [future, setFuture] = useState<SheetItem[][]>([]);
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  const snapshot = useCallback(() => {
    const cur = itemsRef.current;
    setPast((p) => (p.length && p[p.length - 1] === cur ? p : [...p.slice(-59), cur]));
    setFuture([]);
  }, []);
  const commit = useCallback((next: SheetItem[]) => { snapshot(); setItems(next); }, [snapshot]);
  const undo = useCallback(() => {
    if (!past.length) return;
    setFuture((f) => [itemsRef.current, ...f]);
    setItems(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setSelected(null);
  }, [past]);
  const redo = useCallback(() => {
    if (!future.length) return;
    setPast((p) => [...p, itemsRef.current]);
    setItems(future[0]);
    setFuture(future.slice(1));
    setSelected(null);
  }, [future]);

  // ---------- "scale all" slider: live while dragging, one undo step per drag
  const scaleBase = useRef<SheetItem[] | null>(null);
  const [scalePct, setScalePct] = useState(100);

  const used = usedLength(items);
  const autoFit = sizeFor(sizes, Math.max(used, 0.01));
  const size: SheetSize = autoSize ? autoFit ?? sizes[sizes.length - 1] : sizes.find((s) => s.lengthIn === manualLen) ?? sizes[0];
  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const issues = useMemo(() => {
    const list = checkSheet(items, assets, size.lengthIn);
    if (used > MAX_LENGTH_IN + 0.01) list.unshift({ level: "error", message: `Your designs need ${fmtIn(used)} of sheet — the longest sheet is ${MAX_LENGTH_IN}". Remove some or make them smaller.` });
    else if (!autoSize && used > size.lengthIn + 0.01) list.unshift({ level: "error", message: `Designs run ${fmtIn(used)} long — past the ${size.lengthIn}" sheet. Pick a longer sheet or turn on auto size.` });
    if (items.length > 1 && gap < TIGHT_GAP_IN) list.push({ level: "warn", message: `Spacing is ${gap}". Check that every design has room to be cut apart; ${TIGHT_GAP_IN}" or more is safest.` });
    return list;
  }, [items, assets, size.lengthIn, used, autoSize, gap]);
  const blocking = issues.filter((i) => i.level === "error");
  const itemIssue = (id: string) => issues.find((i) => i.itemId === id && i.level === "error") ?? issues.find((i) => i.itemId === id);

  // ---------- assets
  const onFiles = useCallback(async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const pdf = isPdfFile(file);
      if (!pdf && !/^image\/(png|jpeg|webp|svg\+xml|tiff)$/.test(file.type)) { setMessage(`${file.name}: use PNG, PDF, SVG, JPG or WEBP.`); continue; }
      const id = uid();
      let info, previewUrl: string, defW: number;
      try {
        if (pdf) {
          const p = await inspectPdf(file);
          previewUrl = p.previewUrl;
          info = { pxW: p.pxW, pxH: p.pxH, isVector: true, hasTransparency: p.hasTransparency };
          defW = Math.min(SHEET_WIDTH_IN - 0.5, p.wIn); // PDFs start at their artboard size
        } else {
          previewUrl = URL.createObjectURL(file);
          info = await inspectImage(file, previewUrl);
          defW = info.isVector ? 4 : Math.min(SHEET_WIDTH_IN - 0.5, Math.max(0.5, info.pxW / DPI));
        }
      } catch { setMessage(`Couldn't open ${file.name}.`); continue; }
      const asset: LocalAsset = {
        id, name: file.name, url: "", contentType: pdf ? "application/pdf" : file.type, ...info, previewUrl,
        status: "uploading", progress: 0, addW: String(round3(Math.min(defW, 11.5))), addQty: "1",
      };
      setAssets((a) => [...a, asset]);
      uploadToBlob(file, (p) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, progress: p } : x))))
        .then((url) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, url, status: "ready", progress: 100 } : x))))
        .catch((e) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, status: "error", error: e instanceof Error ? e.message : "Upload failed" } : x))));
    }
  }, []);

  const removeAsset = (id: string) => {
    setAssets((a) => a.filter((x) => x.id !== id));
    if (items.some((x) => x.assetId === id)) commit(items.filter((x) => x.assetId !== id));
  };

  // ---------- placing
  const repack = (all: SheetItem[], g = gap) =>
    packItems(all.map((it) => {
      const art = rotatedBox(it.w, it.h, it.rot); // un-rotate to art size
      return { assetId: it.assetId, w: it.rot % 180 ? art.w : it.w, h: it.rot % 180 ? art.h : it.h, rot: 0 as Rotation };
    }), g, uid);

  // One more copy of a design, same size and turn as its other copies (or the
  // width typed in its card), dropped into the first open spot.
  function plusOne(a: LocalAsset) {
    const like = [...items].reverse().find((i) => i.assetId === a.id);
    let w: number, h: number, rot: Rotation = 0;
    if (like) { w = like.w; h = like.h; rot = like.rot; }
    else {
      w = Number(a.addW);
      if (!(w > 0)) { setMessage("Enter a width first."); return; }
      h = round3((w * a.pxH) / a.pxW);
      if (w > SHEET_WIDTH_IN) { [w, h] = [h, w]; rot = 90; }
      if (w > SHEET_WIDTH_IN) { setMessage(`That's wider than the 24" sheet.`); return; }
    }
    const spot = findOpenSpot(items, w, h, gap);
    commit([...items, { id: uid(), assetId: a.id, x: spot.x, y: spot.y, w, h, rot }]);
    setMessage(null);
  }
  // One less copy: removes the copy furthest down the sheet.
  function minusOne(a: LocalAsset) {
    const mine = items.filter((i) => i.assetId === a.id);
    if (!mine.length) return;
    const last = mine.reduce((m, i) => (i.y > m.y || (i.y === m.y && i.x > m.x) ? i : m));
    commit(items.filter((i) => i.id !== last.id));
    if (selected === last.id) setSelected(null);
  }

  function addCopies(a: LocalAsset) {
    const w = Number(a.addW), qty = Math.floor(Number(a.addQty));
    if (!(w > 0) || !(qty > 0)) { setMessage("Enter a width and quantity."); return; }
    const h = round3((w * a.pxH) / a.pxW);
    if (Math.min(w, h) > SHEET_WIDTH_IN) { setMessage(`That's wider than the 24" sheet.`); return; }
    if (qty > 500) { setMessage("Max 500 copies at a time."); return; }
    const reqs = [
      ...items.map((it) => ({ assetId: it.assetId, w: it.rot % 180 ? it.h : it.w, h: it.rot % 180 ? it.w : it.h, rot: 0 as Rotation })),
      ...Array.from({ length: qty }, () => ({ assetId: a.id, w, h, rot: 0 as Rotation })),
    ];
    commit(packItems(reqs, gap, uid));
    setMessage(null);
  }

  const update = (id: string, patch: Partial<SheetItem>) => setItems((all) => all.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const sel = items.find((i) => i.id === selected) ?? null;
  const selAsset = sel ? assetsById.get(sel.assetId) : undefined;

  function rotateSel() {
    if (!sel) return;
    const rot = ((sel.rot + 90) % 360) as Rotation;
    snapshot();
    update(sel.id, { rot, w: sel.h, h: sel.w, x: Math.min(sel.x, Math.max(0, SHEET_WIDTH_IN - sel.h)) });
  }
  function duplicateSel() {
    if (!sel) return;
    const copy = { ...sel, id: uid() };
    const placed = packItems([...items, copy].map((it) => ({ assetId: it.assetId, w: it.rot % 180 ? it.h : it.w, h: it.rot % 180 ? it.w : it.h, rot: 0 as Rotation })), gap, uid);
    commit(placed);
    setSelected(null);
  }
  function resizeSel(newW: number) {
    if (!sel || !selAsset || !(newW > 0)) return;
    const ratio = sel.h / sel.w;
    const w = Math.min(SHEET_WIDTH_IN, round3(newW));
    snapshot();
    update(sel.id, { w, h: round3(w * ratio), x: Math.min(sel.x, Math.max(0, SHEET_WIDTH_IN - w)) });
  }

  function scaleAll(pct: number) {
    if (!scaleBase.current) {
      if (!items.length) return;
      scaleBase.current = items;
      snapshot();
    }
    setScalePct(pct);
    const f = pct / 100;
    const reqs = scaleBase.current.map((it) => {
      const sideways = it.rot % 180 !== 0;
      let w = (sideways ? it.h : it.w) * f;
      let h = (sideways ? it.w : it.h) * f;
      const over = Math.min(w, h) / SHEET_WIDTH_IN; // must fit across the 24" sheet one way or the other
      if (over > 1) { w /= over; h /= over; }
      return { assetId: it.assetId, w: round3(w), h: round3(h), rot: 0 as Rotation };
    });
    setItems(packItems(reqs, gap, uid));
    setSelected(null);
  }
  function endScale() {
    scaleBase.current = null;
    setScalePct(100);
  }
  const arrange = (g = gap) => { if (items.length) { commit(repack(items, g)); setSelected(null); } };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input,textarea,select");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (!selected || typing) return;
      const it = items.find((i) => i.id === selected);
      if (!it) return;
      const step = e.shiftKey ? 1 : SNAP;
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Delete", "Backspace"].includes(e.key)) snapshot();
      if (e.key === "Delete" || e.key === "Backspace") { setItems((all) => all.filter((i) => i.id !== selected)); setSelected(null); e.preventDefault(); }
      else if (e.key === "ArrowLeft") { update(it.id, { x: Math.max(0, it.x - step) }); e.preventDefault(); }
      else if (e.key === "ArrowRight") { update(it.id, { x: Math.min(SHEET_WIDTH_IN - it.w, it.x + step) }); e.preventDefault(); }
      else if (e.key === "ArrowUp") { update(it.id, { y: Math.max(0, it.y - step) }); e.preventDefault(); }
      else if (e.key === "ArrowDown") { update(it.id, { y: it.y + step }); e.preventDefault(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, items, undo, redo, snapshot]);

  const uploading = assets.some((a) => a.status === "uploading");
  const failedUpload = assets.some((a) => a.status === "error" && items.some((i) => i.assetId === a.id));

  return (
    <main className="mx-auto max-w-[1400px] px-4 sm:px-6 py-5 grid gap-5 lg:grid-cols-[380px_minmax(0,1fr)]">
      {/* ------------------------------------------------ left panel */}
      <section className="space-y-4 min-w-0">
        <Card title="1. Upload your designs">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
            onClick={() => fileRef.current?.click()}
            className="cursor-pointer rounded-xl border-2 border-dashed border-admin-ink/20 bg-admin-bg/60 px-4 py-6 text-center hover:border-admin-accent"
          >
            <p className="font-semibold">Drop files or click to upload</p>
            <p className="mt-1 text-xs text-admin-ink/60">PNG with a transparent background or vector PDF work best. SVG, JPG and WEBP also work.</p>
            <input ref={fileRef} type="file" multiple accept="image/png,application/pdf,.pdf,image/svg+xml,image/jpeg,image/webp" className="hidden" onChange={(e) => { if (e.target.files) onFiles(e.target.files); e.target.value = ""; }} />
          </div>
          {assets.length > 0 && (
            <ul className="mt-3 space-y-3">
              {assets.map((a) => {
                const count = items.filter((i) => i.assetId === a.id).length;
                const maxSharp = a.isVector ? null : a.pxW / DPI;
                return (
                  <li key={a.id} className="rounded-xl border border-admin-ink/10 p-3">
                    <div className="flex gap-3">
                      <div className="h-16 w-16 flex-none rounded-lg gs-checker grid place-items-center overflow-hidden">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={a.previewUrl} alt="" className="max-h-full max-w-full object-contain" />
                      </div>
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-semibold truncate">{a.name}</p>
                        <p className="text-xs text-admin-ink/60">
                          {a.isVector ? "Vector: sharp at any size" : `${a.pxW}×${a.pxH}px · up to ${maxSharp!.toFixed(1)}" wide at ${RECOMMENDED_PPI} PPI (${(a.pxW / MIN_PPI).toFixed(1)}" max at ${MIN_PPI})`}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1 text-[11px] font-semibold">
                          {!a.hasTransparency && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">No transparent background</span>}
                          {a.status === "uploading" && <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">Uploading {Math.round(a.progress)}%</span>}
                          {a.status === "error" && <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700">Upload failed</span>}
                        </div>
                      </div>
                      <button onClick={() => removeAsset(a.id)} className="self-start text-admin-ink/40 hover:text-red-600 text-lg leading-none" aria-label={`Remove ${a.name}`}>×</button>
                    </div>
                    <div className="mt-3 grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                      <label className="text-xs text-admin-ink/70">Width (in)
                        <input inputMode="decimal" className="gs-input" value={a.addW} onChange={(e) => setAssets((all) => all.map((x) => (x.id === a.id ? { ...x, addW: e.target.value } : x)))} />
                      </label>
                      <label className="text-xs text-admin-ink/70">Quantity
                        <input inputMode="numeric" className="gs-input" value={a.addQty} onChange={(e) => setAssets((all) => all.map((x) => (x.id === a.id ? { ...x, addQty: e.target.value } : x)))} />
                      </label>
                      <button onClick={() => addCopies(a)} className="gs-btn-primary h-[38px]">Add</button>
                    </div>
                    <div className="mt-3 flex items-center justify-between rounded-lg bg-admin-bg/70 px-2.5 py-1.5">
                      <span className="text-xs font-semibold text-admin-ink/70">Copies on sheet</span>
                      <div className="flex items-center gap-1" role="group" aria-label={`Copies of ${a.name} on the sheet`}>
                        <button type="button" onClick={() => minusOne(a)} disabled={count === 0} className="gs-btn h-8 w-8 !px-0 text-lg leading-none" aria-label={`One less ${a.name}`}>−</button>
                        <span className="w-9 text-center font-bold tabular-nums" aria-live="polite">{count}</span>
                        <button type="button" onClick={() => plusOne(a)} className="gs-btn h-8 w-8 !px-0 text-lg leading-none" aria-label={`One more ${a.name}`}>+</button>
                      </div>
                    </div>
                    {Number(a.addW) > 0 && (
                      <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-admin-ink/60">
                        {Number(a.addW)}&quot; × {round3((Number(a.addW) * a.pxH) / a.pxW)}&quot; each
                        <PpiBadge ppi={a.isVector ? Infinity : a.pxW / Number(a.addW)} />
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>


        {sel && selAsset && (
          <Card title="Selected design">
            <p className="text-sm font-semibold truncate">{selAsset.name}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-xs text-admin-ink/70">Width (in)
                <input key={`w-${sel.id}-${sel.w}`} defaultValue={sel.w} inputMode="decimal" className="gs-input" onBlur={(e) => resizeSel(Number(e.target.value))} onKeyDown={(e) => e.key === "Enter" && resizeSel(Number((e.target as HTMLInputElement).value))} />
              </label>
              <label className="text-xs text-admin-ink/70">Height (in)
                <input key={`h-${sel.id}-${sel.h}`} defaultValue={sel.h} inputMode="decimal" className="gs-input" onBlur={(e) => resizeSel((Number(e.target.value) * sel.w) / sel.h)} onKeyDown={(e) => e.key === "Enter" && resizeSel((Number((e.target as HTMLInputElement).value) * sel.w) / sel.h)} />
              </label>
            </div>
            <p className="mt-1 text-xs text-admin-ink/60">Position {fmtIn(sel.x)} from left, {fmtIn(sel.y)} from top</p>
            <div className="mt-3"><PpiMeter ppi={effectiveDpi(selAsset, sel)} /></div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button onClick={rotateSel} className="gs-btn">Rotate 90°</button>
              <button onClick={duplicateSel} className="gs-btn">Duplicate</button>
              <button onClick={() => { commit(items.filter((i) => i.id !== sel.id)); setSelected(null); }} className="gs-btn text-red-700">Delete</button>
            </div>
            <p className="mt-2 text-[11px] text-admin-ink/50">Drag to move, drag the corner to resize. Arrow keys nudge ⅛&quot; (Shift = 1&quot;). Ctrl/⌘+Z undoes.</p>
          </Card>
        )}

        <Checkout
          step={2}
          config={config}
          size={size}
          issues={issues}
          disabled={!items.length || blocking.length > 0 || uploading || failedUpload || used > MAX_LENGTH_IN}
          disabledReason={!items.length ? "Add a design to the sheet." : uploading ? "Waiting for uploads to finish…" : failedUpload ? "A design failed to upload. Remove it and upload again." : blocking[0]?.message}
          message={message}
          submit={async (quantity, customer) => {
            const used = new Set(items.map((i) => i.assetId));
            const res = await fetch("/api/gang-sheet/submit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                mode: "build", source: config.embed ? "jm" : "shopify", lengthIn: size.lengthIn, quantity, customer, items,
                assets: assets.filter((a) => used.has(a.id)).map(({ id, name, url, contentType, pxW, pxH, isVector, hasTransparency }) => ({ id, name, url, contentType, pxW, pxH, isVector, hasTransparency })),
              }),
            });
            return res;
          }}
        />
      </section>

      {/* ------------------------------------------------ sheet canvas */}
      <section className="min-w-0">
        <div className="sticky top-0 z-20 mb-2 space-y-3 rounded-xl border border-admin-ink/10 bg-white p-3 shadow-sm text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex items-center gap-2 font-semibold">
              <span className="sr-only">Sheet size</span>
              <select
                value={autoSize ? "auto" : String(size.lengthIn)}
                onChange={(e) => { if (e.target.value === "auto") setAutoSize(true); else { setAutoSize(false); setManualLen(Number(e.target.value)); } }}
                className="gs-input !mt-0 !w-auto font-semibold"
              >
                <option value="auto">Auto size: {size.label} · {money(size.price)}</option>
                {sizes.map((s) => <option key={s.lengthIn} value={s.lengthIn}>{s.label} · {money(s.price)}</option>)}
              </select>
            </label>
            <span className="text-admin-ink/60">{items.length} design{items.length === 1 ? "" : "s"} · {fmtIn(used)} of {size.lengthIn}&quot; used</span>
            <div className="ml-auto flex items-center gap-1">
              <button className="gs-btn px-2.5" onClick={undo} disabled={!past.length} aria-label="Undo" title="Undo (Ctrl/⌘+Z)">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
              </button>
              <button className="gs-btn px-2.5" onClick={redo} disabled={!future.length} aria-label="Redo" title="Redo (Shift+Ctrl/⌘+Z)">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>
              </button>
              <span className="mx-1 h-6 w-px bg-admin-ink/15" aria-hidden="true" />
              <button className="gs-btn px-2.5" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out">−</button>
              <span className="w-11 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
              <button className="gs-btn px-2.5" onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label="Zoom in">+</button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button onClick={() => arrange()} disabled={!items.length} className="gs-btn-primary" title="Re-pack every design with the spacing below">Auto-arrange</button>
            <label className="flex min-w-[220px] flex-1 items-center gap-2">
              <span className="whitespace-nowrap font-semibold">Scale all</span>
              <input
                type="range" min={25} max={300} step={1} value={scalePct} disabled={!items.length}
                onChange={(e) => scaleAll(Number(e.target.value))}
                onPointerUp={endScale} onKeyUp={endScale} onBlur={endScale} onTouchEnd={endScale}
                className="flex-1 accent-[#d42a32]"
                aria-label="Scale all designs"
              />
              <span className="w-12 text-right tabular-nums text-admin-ink/70">{scalePct}%</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="font-semibold">Spacing</span>
              <input
                type="number" inputMode="decimal" min={0} step={0.0625} value={gap}
                onChange={(e) => { const g = Math.max(0, Number(e.target.value) || 0); setGap(g); if (items.length) arrange(g); }}
                className="gs-input !mt-0 !w-20 py-1"
                aria-label="Spacing between designs, in inches"
              />
              <span className="text-admin-ink/60">in</span>
            </label>
            <button onClick={() => { commit([]); setSelected(null); }} disabled={!items.length} className="gs-btn text-red-700">Clear</button>
          </div>
          {gap < TIGHT_GAP_IN && items.length > 1 && (
            <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">Spacing under {TIGHT_GAP_IN}&quot; is tight. Check that designs don&apos;t touch and have room to be cut apart.</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-admin-ink/10 pt-2">
            <BackgroundPicker value={bg} onChange={setBg} />
            <span className="text-xs text-admin-ink/60">Moved something? Press Auto-arrange to tidy the sheet.</span>
          </div>
        </div>
        <SheetCanvas
          lengthIn={autoSize ? Math.max(size.lengthIn, used) : size.lengthIn}
          sheetLen={size.lengthIn}
          zoom={zoom}
          items={items}
          assetsById={assetsById}
          selected={selected}
          onSelect={setSelected}
          onChange={update}
          onBegin={snapshot}
          issueFor={itemIssue}
          bg={bg}
        />
        <p className="mt-2 text-xs text-admin-ink/60">Switch the background to black or a shirt color to catch stray white edges or boxes before you print.</p>
      </section>
    </main>
  );
}

// ---------------------------------------------------------------------------
function SheetCanvas(props: {
  lengthIn: number; sheetLen: number; zoom: number; items: SheetItem[]; assetsById: Map<string, LocalAsset>;
  selected: string | null; onSelect: (id: string | null) => void; onChange: (id: string, p: Partial<SheetItem>) => void; onBegin: () => void;
  issueFor: (id: string) => { level: "error" | "warn" } | undefined;
  bg: string;
}) {
  const { lengthIn, sheetLen, zoom, items, assetsById, selected, onSelect, onChange, onBegin, issueFor, bg } = props;
  const dark = bg !== "checker" && isDark(bg);
  const line = dark ? "255,255,255" : "23,32,56";
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapW, setWrapW] = useState(800);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWrapW(el.clientWidth));
    ro.observe(el);
    setWrapW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const ppi = Math.max(8, ((wrapW - 2) / SHEET_WIDTH_IN) * zoom); // screen px per inch
  const drag = useRef<{ id: string; kind: "move" | "resize"; sx: number; sy: number; ox: number; oy: number; ow: number; oh: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent, it: SheetItem, kind: "move" | "resize") => {
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    onSelect(it.id);
    onBegin();
    drag.current = { id: it.id, kind, sx: e.clientX, sy: e.clientY, ox: it.x, oy: it.y, ow: it.w, oh: it.h };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / ppi, dy = (e.clientY - d.sy) / ppi;
    if (d.kind === "move") {
      onChange(d.id, { x: round3(Math.min(Math.max(0, snap(d.ox + dx)), SHEET_WIDTH_IN - d.ow)), y: round3(Math.max(0, snap(d.oy + dy))) });
    } else {
      const w = Math.min(SHEET_WIDTH_IN - d.ox, Math.max(0.25, snap(d.ow + dx)));
      onChange(d.id, { w: round3(w), h: round3((w * d.oh) / d.ow) });
    }
  };
  const end = () => { drag.current = null; };

  const height = lengthIn * ppi;
  return (
    <div ref={wrapRef} className="max-h-[calc(100vh-150px)] overflow-auto rounded-xl border border-admin-ink/15 bg-white">
      <div
        className={`relative ${bg === "checker" ? "gs-checker" : ""}`}
        style={{ width: SHEET_WIDTH_IN * ppi, height, ...bgStyle(bg) }}
        onPointerDown={() => onSelect(null)}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
      >
        {/* inch grid every 1" and a bolder line every 12" */}
        <div className="pointer-events-none absolute inset-0" style={{
          backgroundImage: `linear-gradient(to right, rgba(${line},.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(${line},.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(${line},.2) 1px, transparent 1px)`,
          backgroundSize: `${ppi}px ${ppi}px, ${ppi}px ${ppi}px, 100% ${ppi * 12}px`,
        }} />
        {Array.from({ length: Math.floor(lengthIn / 12) }, (_, i) => (
          <span key={i} className={`pointer-events-none absolute right-1 text-[10px] font-semibold ${dark ? "text-white/50" : "text-admin-ink/40"}`} style={{ top: (i + 1) * 12 * ppi - 14 }}>{(i + 1) * 12}&quot;</span>
        ))}
        {lengthIn > sheetLen && (
          <div className="pointer-events-none absolute left-0 right-0 border-t-2 border-dashed border-red-500" style={{ top: sheetLen * ppi }}>
            <span className="absolute right-1 -top-5 rounded bg-red-500 px-1.5 text-[10px] font-semibold text-white">End of {sheetLen}&quot; sheet</span>
          </div>
        )}
        {items.map((it) => {
          const a = assetsById.get(it.assetId);
          if (!a) return null;
          const iss = issueFor(it.id);
          const sideways = it.rot % 180 !== 0;
          const artW = (sideways ? it.h : it.w) * ppi, artH = (sideways ? it.w : it.h) * ppi;
          const isSel = selected === it.id;
          return (
            <div
              key={it.id}
              onPointerDown={(e) => onPointerDown(e, it, "move")}
              className={`absolute touch-none select-none cursor-move ${isSel ? "outline outline-2 outline-[#2d6cdf]" : iss?.level === "error" ? "outline outline-2 outline-red-500" : iss ? "outline outline-1 outline-amber-500" : "hover:outline hover:outline-1 hover:outline-[#2d6cdf]/60"}`}
              style={{ left: it.x * ppi, top: it.y * ppi, width: it.w * ppi, height: it.h * ppi }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={a.previewUrl} alt={a.name} draggable={false} className="pointer-events-none absolute left-1/2 top-1/2 max-w-none" style={{ width: artW, height: artH, transform: `translate(-50%,-50%) rotate(${it.rot}deg)` }} />
              {!a.isVector && it.w * ppi > 46 && it.h * ppi > 18 && (
                <span className={`pointer-events-none absolute left-0.5 top-0.5 rounded px-1 text-[9px] font-bold leading-4 tabular-nums ${ppiLevel(effectiveDpi(a, it)) === "great" ? "bg-emerald-600/85 text-white" : ppiLevel(effectiveDpi(a, it)) === "ok" ? "bg-amber-500/90 text-black" : "bg-red-600/90 text-white"}`}>
                  {Math.round(effectiveDpi(a, it))}
                </span>
              )}
              {isSel && (
                <span onPointerDown={(e) => onPointerDown(e, it, "resize")} className="absolute -right-1.5 -bottom-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border-2 border-white bg-[#2d6cdf]" />
              )}
            </div>
          );
        })}
        {items.length === 0 && (
          <div className={`pointer-events-none absolute inset-x-0 top-12 text-center ${dark ? "text-white/60" : "text-admin-ink/50"}`}>
            <p className="text-lg font-semibold">Your 24&quot;-wide sheet</p>
            <p className="text-sm">Upload designs, set a width and quantity, then press Add.</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// Upload mode
function UploadMode({ sizes, config }: { sizes: SheetSize[]; config: BuilderConfig }) {
  const [bg, setBg] = useState("checker");
  const [file, setFile] = useState<null | { asset: SheetAsset & { previewUrl: string }; dpiMeta: number | null; status: "uploading" | "ready" | "error"; progress: number; error?: string }>(null);
  const [manualLen, setManualLen] = useState<number | null>(null);
  const [scaleUp, setScaleUp] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  async function onFile(f: File) {
    const pdf = isPdfFile(f);
    if (!pdf && !/^image\/(png|jpeg|tiff|webp)$/.test(f.type)) { alert("Upload a PNG or PDF (recommended), JPG, TIFF or WEBP."); return; }
    let info, previewUrl: string, dpiMeta: number | null;
    try {
      if (pdf) {
        const p = await inspectPdf(f);
        previewUrl = p.previewUrl;
        info = { pxW: p.pxW, pxH: p.pxH, isVector: true, hasTransparency: p.hasTransparency };
        dpiMeta = DPI; // pxW is the artboard width at 300 PPI, so actual size = artboard size
      } else {
        previewUrl = URL.createObjectURL(f);
        info = await inspectImage(f, previewUrl);
        dpiMeta = await readPngDpi(f);
      }
    } catch { alert(`Couldn't open ${f.name}.`); return; }
    const asset = { id: uid(), name: f.name, url: "", contentType: pdf ? "application/pdf" : f.type, ...info, previewUrl };
    setFile({ asset, dpiMeta, status: "uploading", progress: 0 });
    setManualLen(null);
    setScaleUp(false);
    uploadToBlob(f, (p) => setFile((s) => (s ? { ...s, progress: p } : s)))
      .then((url) => setFile((s) => (s ? { ...s, status: "ready", asset: { ...s.asset, url } } : s)))
      .catch((e) => setFile((s) => (s ? { ...s, status: "error", error: e instanceof Error ? e.message : "Upload failed" } : s)));
  }

  const a = file?.asset;
  // Actual size comes from the file's PPI setting (300 assumed when missing).
  // Default: print at actual size; never scale up unless the customer asks.
  const fileDpi = file?.dpiMeta && file.dpiMeta >= 30 ? file.dpiMeta : DPI;
  const naturalW = a ? a.pxW / fileDpi : 0;
  const tooWide = naturalW > SHEET_WIDTH_IN + 0.01;
  const canScaleUp = !!a && naturalW < SHEET_WIDTH_IN - 0.05;
  const widthIn = !a ? SHEET_WIDTH_IN : tooWide || (scaleUp && canScaleUp) ? SHEET_WIDTH_IN : naturalW;
  const lenIn = a ? (a.pxH / a.pxW) * widthIn : 0;
  const effDpi = a ? (a.isVector ? Infinity : a.pxW / widthIn) : 0;
  const fit = a ? sizeFor(sizes, lenIn - 0.5) : null;
  const size = sizes.find((s) => s.lengthIn === manualLen) ?? fit ?? sizes[0];
  const issues: { level: "error" | "warn"; message: string }[] = [];
  if (a) {
    if (lenIn > MAX_LENGTH_IN + 0.5) issues.push({ level: "error", message: `Your sheet is about ${lenIn.toFixed(1)}" long. The longest sheet is ${MAX_LENGTH_IN}" — split it into two files.` });
    else if (lenIn > size.lengthIn + 0.5) issues.push({ level: "error", message: `Your file is about ${lenIn.toFixed(1)}" long — pick at least the ${fit?.lengthIn}" sheet.` });
    const lvl = ppiLevel(effDpi);
    const at = `At ${round3(widthIn).toFixed(1)}" wide`;
    if (lvl === "low") issues.push({ level: "error", message: `${at} your file is only ${Math.round(effDpi)} PPI, under the ${MIN_PPI} PPI minimum.${scaleUp ? " Turn off scaling or upload a larger file." : " Upload a larger file."}` });
    else if (lvl === "ok") issues.push({ level: "warn", message: `${at} your file is ${Math.round(effDpi)} PPI. It will print, but ${RECOMMENDED_PPI} PPI is sharpest.` });
    if (tooWide) issues.push({ level: "warn", message: `Your file is ${naturalW.toFixed(1)}" wide at ${fileDpi} PPI, wider than our 24" sheet, so we'll shrink it to 24" wide.` });
    if (!a.hasTransparency) issues.push({ level: "warn", message: "No transparent background found, so the whole background will print. Save as PNG with transparency unless that's intended." });

  }
  const blocking = issues.filter((i) => i.level === "error");

  return (
    <main className="mx-auto max-w-[1100px] px-4 sm:px-6 py-5 grid gap-5 lg:grid-cols-[380px_minmax(0,1fr)]">
      <section className="space-y-4 min-w-0">
        <Card title="1. Upload your print-ready sheet">
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); }} onClick={() => ref.current?.click()}
            className="cursor-pointer rounded-xl border-2 border-dashed border-admin-ink/20 bg-admin-bg/60 px-4 py-6 text-center hover:border-admin-accent">
            <p className="font-semibold">{a ? "Replace file" : "Drop your sheet or click to upload"}</p>
            <p className="mt-1 text-xs text-admin-ink/60">PDF (vector) or PNG at {RECOMMENDED_PPI} PPI with a transparent background, up to 24&quot; wide and {MAX_LENGTH_IN}&quot; long. It prints at its actual size.</p>
            <input ref={ref} type="file" accept="image/png,application/pdf,.pdf,image/jpeg,image/tiff,image/webp" className="hidden" onChange={(e) => { if (e.target.files?.[0]) onFile(e.target.files[0]); e.target.value = ""; }} />
          </div>
          {a && (
            <div className="mt-3 text-sm space-y-1">
              <p className="font-semibold truncate">{a.name}</p>
              <p className="text-admin-ink/70">
                {a.isVector ? `Vector PDF, ${naturalW.toFixed(1)}" × ${((a.pxH / a.pxW) * naturalW).toFixed(1)}" artboard` : `${a.pxW}×${a.pxH}px${file?.dpiMeta ? ` at ${file.dpiMeta} PPI` : ""}`} → prints {round3(widthIn).toFixed(1)}&quot; × {lenIn.toFixed(1)}&quot;
              </p>
              {canScaleUp && (
                <label className="mt-2 flex items-start gap-2 rounded-lg border border-admin-ink/10 bg-admin-bg/60 px-2.5 py-2">
                  <input type="checkbox" className="mt-0.5" checked={scaleUp} onChange={(e) => { setScaleUp(e.target.checked); setManualLen(null); }} />
                  <span>
                    <span className="block font-semibold">Scale up to fill the full 24&quot; width</span>
                    <span className="block text-xs text-admin-ink/60">
                      Off: prints at actual size, {naturalW.toFixed(1)}&quot; wide. On: {a.isVector ? "stays sharp (vector)" : `${(a.pxW / SHEET_WIDTH_IN).toFixed(0)} PPI`} at 24&quot; wide.
                    </span>
                  </span>
                </label>
              )}
              <div className="pt-2"><PpiMeter ppi={effDpi} /></div>
              {file!.status === "uploading" && <p className="text-blue-700">Uploading {Math.round(file!.progress)}%</p>}
              {file!.status === "error" && <p className="text-red-700">Upload failed: {file!.error}</p>}
            </div>
          )}
        </Card>
        {a && (
          <Card title="2. Sheet size">
            <select value={size.lengthIn} onChange={(e) => setManualLen(Number(e.target.value))} className="gs-input">
              {sizes.map((s) => <option key={s.lengthIn} value={s.lengthIn} disabled={s.lengthIn + 0.5 < lenIn}>{s.label} · {money(s.price)}</option>)}
            </select>
            <p className="mt-2 text-xs text-admin-ink/60">We picked the smallest sheet your file fits on.</p>
          </Card>
        )}
        <Checkout
          step={3}
          config={config}
          size={size}
          issues={issues}
          disabled={!a || file!.status !== "ready" || blocking.length > 0}
          disabledReason={!a ? "Upload your sheet first." : file!.status === "uploading" ? "Waiting for the upload to finish…" : file!.status === "error" ? "The upload failed — try again." : blocking[0]?.message}
          message={null}
          submit={(quantity, customer) => {
            const { previewUrl: _p, ...uploadedSheet } = a!; void _p;
            return fetch("/api/gang-sheet/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "upload", source: config.embed ? "jm" : "shopify", lengthIn: size.lengthIn, quantity, customer, uploadedSheet, uploadWidthIn: round3(widthIn) }) });
          }}
        />
      </section>
      <section className="min-w-0">
        <div className="mb-2 flex justify-end"><BackgroundPicker value={bg} onChange={setBg} /></div>
        <div className="rounded-xl border border-admin-ink/15 bg-white p-3">
          {a ? (
            <div className="mx-auto border border-dashed border-admin-ink/25" style={{ maxWidth: 520 }} title="24 in sheet width">
              <div className={bg === "checker" ? "gs-checker" : ""} style={{ width: `${(widthIn / SHEET_WIDTH_IN) * 100}%`, ...bgStyle(bg) }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.previewUrl} alt="Your sheet" className="block w-full" />
              </div>
            </div>
          ) : (
            <p className="py-16 text-center text-admin-ink/50">Your sheet preview shows here.</p>
          )}
        </div>
        {a && <p className="mt-2 text-xs text-admin-ink/60">Switch the background to black or a shirt color to catch stray white edges or boxes before you print.</p>}
      </section>
    </main>
  );
}

// ===========================================================================
function Checkout(props: {
  step: number;
  config: BuilderConfig;
  size: SheetSize;
  issues: { level: "error" | "warn"; message: string }[];
  disabled: boolean;
  disabledReason?: string;
  message: string | null;
  submit: (quantity: number, customer: { name: string; email: string; notes: string }) => Promise<Response>;
}) {
  const { step, config, size, issues, disabled, disabledReason, message, submit } = props;
  const [qty, setQty] = useState("1");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [fulfillment, setFulfillment] = useState<"ship" | "pickup">("ship");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = Math.max(1, Math.min(50, Math.floor(Number(qty) || 1)));
  const sub = size.price * q;
  const ship = config.embed && fulfillment === "ship" ? config.shippingPerOrder : 0;
  const tax = config.embed ? Math.round(sub * config.taxRatePercent) / 100 : 0;
  const total = sub + ship + tax;

  async function go() {
    setBusy(true); setError(null);
    try {
      const res = await submit(q, { name, email, notes });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      if (config.embed) {
        const co = await fetch(`/api/gang-sheet/${data.id}/checkout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fulfillment, site: config.site }),
        });
        const cd = await co.json().catch(() => ({}));
        if (!co.ok || !cd.url) throw new Error(cd.error || "Checkout isn't available right now.");
        if (window.parent !== window) window.parent.postMessage({ type: "jm-gs-checkout", url: cd.url }, config.site || "*");
        else window.location.href = cd.url;
        return;
      }
      if (!data.variantId) throw new Error("We couldn't connect to the store to add this to your cart. Please try again in a minute.");
      const link = `${window.location.origin}/gang-sheet/${data.id}`;
      addToShopifyCart(data.variantId, q, { "Gang sheet": data.number, "Size": `24 x ${data.lengthIn} in`, "Print file": link, "_gang_sheet_id": data.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <Card title={`${step}. ${config.embed ? "Check out" : "Add to cart"}`}>
      {issues.length > 0 && (
        <ul className="mb-3 space-y-1.5 text-sm">
          {issues.slice(0, 6).map((i, k) => (
            <li key={k} className={`rounded-lg px-2.5 py-1.5 ${i.level === "error" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>{i.message}</li>
          ))}
          {issues.length > 6 && <li className="text-xs text-admin-ink/60">+{issues.length - 6} more</li>}
        </ul>
      )}
      {message && <p className="mb-3 rounded-lg bg-amber-50 px-2.5 py-1.5 text-sm text-amber-900">{message}</p>}
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-admin-ink/70">Your name<input className="gs-input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
        <label className="text-xs text-admin-ink/70">Email<input className="gs-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
      </div>
      <label className="mt-2 block text-xs text-admin-ink/70">Notes for us (optional)<textarea className="gs-input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      <label className="mt-3 block text-xs text-admin-ink/70">Copies of this sheet
        <input inputMode="numeric" className="gs-input !w-24" value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>

      {config.embed && (
        <fieldset className="mt-3 grid gap-2">
          <legend className="mb-1 text-xs font-semibold text-admin-ink/70">How do you want it?</legend>
          {(["ship", "pickup"] as const).map((f) => (
            <label key={f} className={`flex cursor-pointer items-start gap-2 rounded-xl border-2 px-3 py-2 text-sm ${fulfillment === f ? "border-[#1d2b4f] bg-[#1d2b4f]/[0.04]" : "border-admin-ink/10"}`}>
              <input type="radio" name="gs-fulfil" checked={fulfillment === f} onChange={() => setFulfillment(f)} className="mt-1 accent-[#1d2b4f]" />
              <span className="flex-1">
                <span className="block font-semibold">{f === "ship" ? "Ship it" : "Pickup in Rosenberg, TX"}</span>
                <span className="block text-xs text-admin-ink/60">{f === "ship" ? "Ships in 3 to 5 business days." : config.pickupNote}</span>
              </span>
              <span className="font-semibold tabular-nums">{money(f === "ship" ? config.shippingPerOrder : 0)}</span>
            </label>
          ))}
        </fieldset>
      )}

      <dl className="mt-3 space-y-1 border-t border-admin-ink/10 pt-3 text-sm">
        <div className="flex justify-between"><dt className="text-admin-ink/60">{size.label} × {q}</dt><dd className="tabular-nums">{money(sub)}</dd></div>
        {config.embed && (
          <>
            <div className="flex justify-between"><dt className="text-admin-ink/60">{fulfillment === "ship" ? "Shipping" : "Pickup"}</dt><dd className="tabular-nums">{money(ship)}</dd></div>
            <div className="flex justify-between"><dt className="text-admin-ink/60">Sales tax ({config.taxRatePercent}%)</dt><dd className="tabular-nums">{money(tax)}</dd></div>
          </>
        )}
        <div className="flex justify-between pt-1 text-lg font-extrabold"><dt>Total</dt><dd className="tabular-nums">{money(config.embed ? total : sub)}</dd></div>
      </dl>
      <button onClick={go} disabled={disabled || busy} className="gs-btn-primary mt-3 w-full py-3 text-base disabled:cursor-not-allowed disabled:opacity-50">
        {busy ? (config.embed ? "Opening secure checkout…" : "Saving your sheet…") : config.embed ? "Check out" : "Add to cart"}
      </button>
      {disabled && disabledReason && <p className="mt-2 text-xs text-admin-ink/60">{disabledReason}</p>}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
      <p className="mt-2 text-[11px] text-admin-ink/50">
        {config.embed
          ? `You'll pay on Square's secure checkout page${fulfillment === "ship" ? " and enter your shipping address there" : ""}. Your print file is saved with your order.`
          : "You'll finish checkout on buyjmmedia.com. Your print file is saved with your order."}
      </p>
    </Card>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-admin-ink/10 bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-admin-ink/70">{title}</h2>
      {children}
    </div>
  );
}
