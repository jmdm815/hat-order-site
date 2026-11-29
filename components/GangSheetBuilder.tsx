"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import {
  DEFAULT_GAP_IN, DPI, MAX_LENGTH_IN, MIN_PPI, RECOMMENDED_PPI, SHEET_WIDTH_IN, SHOPIFY_STORE,
  boundsOf, checkSheet, effectiveDpi, findOpenSpot, packWithGroups, ppiLevel, round3, sizeFor, usedLength,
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
    <div className={`min-h-screen bg-[#eceef2] text-admin-ink ${mode === "build" ? "flex flex-col lg:h-screen lg:min-h-0 lg:overflow-hidden" : ""}`}>
      <header className="bg-[#1d2b4f] text-white">
        <div className={`${mode === "build" ? "" : "mx-auto max-w-[1400px]"} px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3`}>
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
function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button className="gs-btn h-9 w-9 !px-0 grid place-items-center" onClick={onClick} disabled={disabled} aria-label={label} title={label}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" aria-hidden="true">{children}</svg>
    </button>
  );
}

type Unit = { key: string; ids: string[] }; // a group, or one ungrouped copy
const unitKey = (it: SheetItem) => it.groupId ?? it.id;
const ADV_KEY = "jm-gs-advanced";

function BuildMode({ sizes, config }: { sizes: SheetSize[]; config: BuilderConfig }) {
  const [bg, setBg] = useState("checker");
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [items, setItems] = useState<SheetItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [autoSize, setAutoSize] = useState(true);
  const [manualLen, setManualLen] = useState(sizes[0].lengthIn);
  const [gap, setGap] = useState(DEFAULT_GAP_IN);
  const [zoom, setZoom] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const [advanced, setAdvancedState] = useState(false);
  const [drawer, setDrawer] = useState<"designs" | "layers">("designs");
  const [sheetQty, setSheetQty] = useState(1);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartAdded, setCartAdded] = useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [openAssets, setOpenAssets] = useState<Set<string>>(new Set()); // design cards pinned open (tap on touch screens)
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the saved preference after mount (no SSR mismatch)
    try { if (localStorage.getItem(ADV_KEY) === "1") setAdvancedState(true); } catch { /* storage blocked */ }
  }, []);
  const setAdvanced = (v: boolean) => {
    setAdvancedState(v);
    try { localStorage.setItem(ADV_KEY, v ? "1" : "0"); } catch { /* storage blocked */ }
  };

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
    setSelectedIds([]);
  }, [past]);
  const redo = useCallback(() => {
    if (!future.length) return;
    setPast((p) => [...p, itemsRef.current]);
    setItems(future[0]);
    setFuture(future.slice(1));
    setSelectedIds([]);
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

  // ---------- selection helpers (a selected group always selects all its copies)
  const selSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selItems = useMemo(() => items.filter((i) => selSet.has(i.id)), [items, selSet]);
  const unitsOf = useCallback((list: SheetItem[]): Unit[] => {
    const m = new Map<string, string[]>();
    for (const it of list) m.set(unitKey(it), [...(m.get(unitKey(it)) ?? []), it.id]);
    return [...m].map(([key, ids]) => ({ key, ids }));
  }, []);
  const expand = useCallback((ids: string[], all = itemsRef.current) => {
    const keys = new Set(all.filter((i) => ids.includes(i.id)).map(unitKey));
    return all.filter((i) => keys.has(unitKey(i))).map((i) => i.id);
  }, []);
  const selUnits = unitsOf(selItems);
  const selGrouped = selItems.length > 0 && selItems.some((i) => i.groupId);
  const sel = selItems.length === 1 ? selItems[0] : null;
  const selAsset = sel ? assetsById.get(sel.assetId) : undefined;

  // Called by the canvas when a copy is pressed; returns the selection to drag.
  const pressItem = (it: SheetItem, additive: boolean): string[] => {
    const unit = expand([it.id]);
    let next: string[];
    if (additive) next = selSet.has(it.id) ? selectedIds.filter((id) => !unit.includes(id)) : [...selectedIds, ...unit];
    else next = selSet.has(it.id) ? selectedIds : unit;
    setSelectedIds(next);
    return next;
  };
  const marqueeSelect = (ids: string[], additive: boolean) => {
    const full = expand(ids);
    const next = additive ? [...new Set([...selectedIds, ...full])] : full;
    setSelectedIds(next);
  };
  const patch = (map: Map<string, Partial<SheetItem>>) => setItems((all) => all.map((it) => (map.has(it.id) ? { ...it, ...map.get(it.id) } : it)));

  // ---------- assets
  const placeFirstCopy = useCallback((assetId: string, w: number, h: number) => {
    let rot: Rotation = 0;
    if (w > SHEET_WIDTH_IN) { [w, h] = [h, w]; rot = 90; }
    if (w > SHEET_WIDTH_IN) return;
    snapshot();
    setItems((cur) => {
      const spot = findOpenSpot(cur, w, h, gap);
      return [...cur, { id: uid(), assetId, x: spot.x, y: spot.y, w: round3(w), h: round3(h), rot }];
    });
  }, [gap, snapshot]);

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
      const w = round3(Math.min(defW, 11.5));
      const asset: LocalAsset = {
        id, name: file.name, url: "", contentType: pdf ? "application/pdf" : file.type, ...info, previewUrl,
        status: "uploading", progress: 0, addW: String(w), addQty: "1",
      };
      setAssets((a) => [...a, asset]);
      placeFirstCopy(id, w, round3((w * info.pxH) / info.pxW)); // every new design starts with one copy
      uploadToBlob(file, (p) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, progress: p } : x))))
        .then((url) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, url, status: "ready", progress: 100 } : x))))
        .catch((e) => setAssets((a) => a.map((x) => (x.id === id ? { ...x, status: "error", error: e instanceof Error ? e.message : "Upload failed" } : x))));
    }
  }, [placeFirstCopy]);

  const removeAsset = (id: string) => {
    setAssets((a) => a.filter((x) => x.id !== id));
    if (items.some((x) => x.assetId === id)) commit(items.filter((x) => x.assetId !== id));
  };

  // ---------- copies: one control per design (− count +, or type a number)
  function copySize(a: LocalAsset): { w: number; h: number; rot: Rotation } | null {
    const like = [...items].reverse().find((i) => i.assetId === a.id);
    if (like) return { w: like.w, h: like.h, rot: like.rot };
    let w = Number(a.addW);
    if (!(w > 0)) { setMessage("Enter a width first."); return null; }
    let h = round3((w * a.pxH) / a.pxW), rot: Rotation = 0;
    if (w > SHEET_WIDTH_IN) { [w, h] = [h, w]; rot = 90; }
    if (w > SHEET_WIDTH_IN) { setMessage(`That's wider than the 24" sheet.`); return null; }
    return { w, h, rot };
  }
  function setCopies(a: LocalAsset, target: number) {
    const n = Math.max(0, Math.min(500, Math.floor(target)));
    const mine = items.filter((i) => i.assetId === a.id);
    if (n === mine.length) return;
    let next = items;
    if (n > mine.length) {
      const s = copySize(a);
      if (!s) return;
      for (let k = mine.length; k < n; k++) {
        const spot = findOpenSpot(next, s.w, s.h, gap);
        next = [...next, { id: uid(), assetId: a.id, x: spot.x, y: spot.y, w: s.w, h: s.h, rot: s.rot }];
      }
    } else {
      // remove the copies furthest down the sheet
      const drop = new Set([...mine].sort((p, q) => q.y - p.y || q.x - p.x).slice(0, mine.length - n).map((i) => i.id));
      next = items.filter((i) => !drop.has(i.id));
      setSelectedIds((ids) => ids.filter((id) => !drop.has(id)));
    }
    commit(next);
    setMessage(null);
  }
  // New width for a design resizes every copy of it, then tidies the sheet.
  function setDesignWidth(a: LocalAsset, raw: string) {
    setAssets((all) => all.map((x) => (x.id === a.id ? { ...x, addW: raw } : x)));
    const w = Number(raw);
    if (!(w > 0)) return;
    const h = round3((w * a.pxH) / a.pxW);
    if (Math.min(w, h) > SHEET_WIDTH_IN) { setMessage(`That's wider than the 24" sheet.`); return; }
    if (!items.some((i) => i.assetId === a.id)) return;
    const resized = items.map((it) => (it.assetId !== a.id ? it : it.rot % 180 ? { ...it, w: h, h: w } : { ...it, w, h }));
    commit(packWithGroups(resized, gap, uid));
    setSelectedIds([]);
  }

  // ---------- fill: as many copies of one design as fit on a sheet size
  const nextSize = sizes.find((x) => x.lengthIn > size.lengthIn) ?? null;
  // The design the toolbar Fill buttons use: the selected design, or the only one uploaded.
  const fillAsset = (() => {
    const ids = new Set(selItems.map((i) => i.assetId));
    if (ids.size === 1) return assetsById.get([...ids][0]) ?? null;
    return assets.length === 1 ? assets[0] : null;
  })();
  function fillSheet(a: LocalAsset, target: SheetSize) {
    const s = copySize(a);
    if (!s) return;
    // Only this design on the sheet: start over and fill the whole sheet.
    // Other designs too: keep them and fill the open space below them.
    const onlyThis = items.every((i) => i.assetId === a.id);
    const base = onlyThis ? [] : items;
    const y0 = base.length ? round3(usedLength(base) + gap) : 0;
    const opts: { w: number; h: number; rot: Rotation }[] = [{ w: s.w, h: s.h, rot: s.rot }];
    if (s.h <= SHEET_WIDTH_IN) opts.push({ w: s.h, h: s.w, rot: ((s.rot + 90) % 360) as Rotation });
    let best: { w: number; h: number; rot: Rotation; cols: number; rows: number } | null = null;
    for (const o of opts) {
      const cols = Math.floor((SHEET_WIDTH_IN + gap + 1e-6) / (o.w + gap));
      const rows = Math.floor((target.lengthIn - y0 + gap + 1e-6) / (o.h + gap));
      if (cols > 0 && rows > 0 && (!best || cols * rows > best.cols * best.rows)) best = { ...o, cols, rows };
    }
    if (!best) {
      setMessage(nextSize && target.lengthIn < nextSize.lengthIn ? `No more room on the ${target.label} sheet. Try Fill next size.` : `No more room on the ${target.label} sheet.`);
      return;
    }
    const added: SheetItem[] = [];
    for (let r = 0; r < best.rows; r++)
      for (let c = 0; c < best.cols; c++)
        added.push({ id: uid(), assetId: a.id, x: round3(c * (best.w + gap)), y: round3(y0 + r * (best.h + gap)), w: best.w, h: best.h, rot: best.rot });
    commit([...base, ...added]);
    setAutoSize(false);
    setManualLen(target.lengthIn);
    setSelectedIds([]);
    setMessage(null);
  }

  // ---------- arranging
  const arrange = (g = gap) => { if (items.length) { commit(packWithGroups(items, g, uid)); setSelectedIds([]); } };

  function scaleAll(pct: number) {
    if (!scaleBase.current) {
      if (!items.length) return;
      scaleBase.current = items;
      snapshot();
    }
    setScalePct(pct);
    setItems(packWithGroups(scaleBase.current, gap, uid, pct / 100));
    setSelectedIds([]);
  }
  function endScale() {
    scaleBase.current = null;
    setScalePct(100);
  }

  // Align: one design or one group lines up with the sheet; several line up
  // with each other (their combined box). Groups move as one piece.
  type AlignKind = "left" | "hcenter" | "right" | "top" | "vmiddle" | "bottom";
  function align(kind: AlignKind) {
    if (!selItems.length) return;
    const units = unitsOf(selItems).map((u) => ({ ...u, b: boundsOf(items.filter((i) => u.ids.includes(i.id))) }));
    const ref = units.length === 1
      ? { x: 0, y: 0, w: SHEET_WIDTH_IN, h: autoSize ? Math.max(size.lengthIn, used) : size.lengthIn }
      : boundsOf(selItems);
    const map = new Map<string, Partial<SheetItem>>();
    for (const u of units) {
      let dx = 0, dy = 0;
      if (kind === "left") dx = ref.x - u.b.x;
      if (kind === "hcenter") dx = ref.x + (ref.w - u.b.w) / 2 - u.b.x;
      if (kind === "right") dx = ref.x + ref.w - u.b.w - u.b.x;
      if (kind === "top") dy = ref.y - u.b.y;
      if (kind === "vmiddle") dy = ref.y + (ref.h - u.b.h) / 2 - u.b.y;
      if (kind === "bottom") dy = ref.y + ref.h - u.b.h - u.b.y;
      for (const it of items.filter((i) => u.ids.includes(i.id))) map.set(it.id, { x: round3(Math.max(0, it.x + dx)), y: round3(Math.max(0, it.y + dy)) });
    }
    snapshot();
    patch(map);
  }
  // Distribute: even gaps between 3+ designs/groups, across or down.
  function distribute(axis: "x" | "y") {
    const units = unitsOf(selItems).map((u) => ({ ...u, b: boundsOf(items.filter((i) => u.ids.includes(i.id))) }));
    if (units.length < 3) return;
    const pos = (b: { x: number; y: number }) => (axis === "x" ? b.x : b.y);
    const len = (b: { w: number; h: number }) => (axis === "x" ? b.w : b.h);
    units.sort((p, q) => pos(p.b) - pos(q.b));
    const start = pos(units[0].b), end = pos(units[units.length - 1].b) + len(units[units.length - 1].b);
    const space = (end - start - units.reduce((s, u) => s + len(u.b), 0)) / (units.length - 1);
    const map = new Map<string, Partial<SheetItem>>();
    let cursor = start;
    for (const u of units) {
      const d = cursor - pos(u.b);
      for (const it of items.filter((i) => u.ids.includes(i.id))) map.set(it.id, axis === "x" ? { x: round3(it.x + d) } : { y: round3(it.y + d) });
      cursor += len(u.b) + space;
    }
    snapshot();
    patch(map);
  }
  function group() {
    if (selUnits.length < 2) return;
    const gid = uid();
    commit(items.map((i) => (selSet.has(i.id) ? { ...i, groupId: gid } : i)));
  }
  function ungroup() {
    if (!selGrouped) return;
    commit(items.map((i) => (selSet.has(i.id) ? { ...i, groupId: undefined } : i)));
  }
  function deleteSelected() {
    if (!selItems.length) return;
    commit(items.filter((i) => !selSet.has(i.id)));
    setSelectedIds([]);
  }
  // Duplicate the selection (groups stay groups) into open space below.
  function duplicateSelected() {
    if (!selItems.length) return;
    const b = boundsOf(selItems);
    const gids = new Map<string, string>();
    const top = used + gap;
    const copies = selItems.map((i) => {
      let groupId = i.groupId;
      if (groupId) { if (!gids.has(groupId)) gids.set(groupId, uid()); groupId = gids.get(groupId); }
      return { ...i, id: uid(), groupId, x: round3(i.x - b.x), y: round3(top + i.y - b.y) };
    });
    commit([...items, ...copies]);
    setSelectedIds(copies.map((c) => c.id));
  }
  function rotateSel() {
    if (!sel) return;
    const rot = ((sel.rot + 90) % 360) as Rotation;
    snapshot();
    patch(new Map([[sel.id, { rot, w: sel.h, h: sel.w, x: Math.min(sel.x, Math.max(0, SHEET_WIDTH_IN - sel.h)) }]]));
  }
  function resizeSel(newW: number) {
    if (!sel || !selAsset || !(newW > 0)) return;
    const ratio = sel.h / sel.w;
    const w = Math.min(SHEET_WIDTH_IN, round3(newW));
    snapshot();
    patch(new Map([[sel.id, { w, h: round3(w * ratio), x: Math.min(sel.x, Math.max(0, SHEET_WIDTH_IN - w)) }]]));
  }

  // ---------- keyboard: undo/redo, select all, group, nudge, delete
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input,textarea,select");
      if (typing) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && k === "a") { e.preventDefault(); setSelectedIds(itemsRef.current.map((i) => i.id)); return; }
      if (mod && k === "g") { e.preventDefault(); if (e.shiftKey) ungroup(); else group(); return; }
      if (e.key === "Escape") { setSelectedIds([]); return; }
      if (!selItems.length) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); return; }
      const step = e.shiftKey ? 1 : SNAP;
      const b = boundsOf(selItems);
      let dx = 0, dy = 0;
      if (e.key === "ArrowLeft") dx = -Math.min(step, b.x);
      else if (e.key === "ArrowRight") dx = Math.min(step, SHEET_WIDTH_IN - b.x - b.w);
      else if (e.key === "ArrowUp") dy = -Math.min(step, b.y);
      else if (e.key === "ArrowDown") dy = step;
      else return;
      e.preventDefault();
      snapshot();
      patch(new Map(selItems.map((i) => [i.id, { x: round3(i.x + dx), y: round3(i.y + dy) }])));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const uploading = assets.some((a) => a.status === "uploading");
  const failedUpload = assets.some((a) => a.status === "error" && items.some((i) => i.assetId === a.id));
  const minPpi = selItems.reduce((m, i) => { const a = assetsById.get(i.assetId); return a ? Math.min(m, effectiveDpi(a, i)) : m; }, Infinity);

  const alignButtons: { kind: AlignKind; label: string; icon: React.ReactNode }[] = [
    { kind: "left", label: "Align left", icon: <path d="M4 3v18M8 7h10v4H8zM8 13h6v4H8z" /> },
    { kind: "hcenter", label: "Center across", icon: <path d="M12 3v18M6 7h12v4H6zM8 13h8v4H8z" /> },
    { kind: "right", label: "Align right", icon: <path d="M20 3v18M6 7h10v4H6zM10 13h6v4h-6z" /> },
    { kind: "top", label: "Align top", icon: <path d="M3 4h18M7 8h4v10H7zM13 8h4v6h-4z" /> },
    { kind: "vmiddle", label: "Center down", icon: <path d="M3 12h18M7 6h4v12H7zM13 8h4v8h-4z" /> },
    { kind: "bottom", label: "Align bottom", icon: <path d="M3 20h18M7 6h4v10H7zM13 10h4v6h-4z" /> },
  ];
  const alignTarget = selUnits.length === 1 ? "the sheet" : "each other";

  async function submitSheet(quantity: number, customer: { name: string; email: string; notes: string }) {
            const usedIds = new Set(items.map((i) => i.assetId));
            const res = await fetch("/api/gang-sheet/submit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                mode: "build", source: config.embed ? "jm" : "shopify", lengthIn: size.lengthIn, quantity, customer, items,
                assets: assets.filter((a) => usedIds.has(a.id)).map(({ id, name, url, contentType, pxW, pxH, isVector, hasTransparency }) => ({ id, name, url, contentType, pxW, pxH, isVector, hasTransparency })),
              }),
            });
            return res;
  }

  async function addToCart() {
    setCartBusy(true);
    setCartError(null);
    try {
      const res = await submitSheet(sheetQty, { name: "", email: "", notes: "" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      sendToCart(config, data, sheetQty);
      setCartAdded(data.number);
    } catch (e) {
      setCartError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setCartBusy(false);
    }
  }

  const canOrder = items.length > 0 && blocking.length === 0 && !uploading && !failedUpload && used <= MAX_LENGTH_IN;
  const orderReason = !items.length ? "Add a design to the sheet." : uploading ? "Waiting for uploads to finish…" : failedUpload ? "A design failed to upload. Remove it and upload again." : blocking[0]?.message;
  const railBtn = (on: boolean) => `flex h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-bold lg:w-12 lg:flex-none ${on ? "bg-[#1d2b4f] text-white" : "text-admin-ink/65 hover:bg-admin-ink/5"}`;
  const sectionTitle = "text-xs font-extrabold uppercase tracking-wide text-admin-ink/60";

  return (
    <div className="flex flex-col lg:min-h-0 lg:flex-1">
      <div className="grid flex-1 lg:min-h-0 lg:grid-cols-[64px_320px_minmax(0,1fr)_300px]">
        {/* ------------------------------------------------ icon rail */}
        <nav aria-label="Panels" className="flex gap-1 border-b border-admin-ink/10 bg-white p-2 lg:flex-col lg:items-center lg:border-b-0 lg:border-r lg:py-3">
          <button onClick={() => setDrawer("designs")} aria-pressed={drawer === "designs"} className={railBtn(drawer === "designs")}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
            Designs
          </button>
          <button onClick={() => setDrawer("layers")} aria-pressed={drawer === "layers"} className={railBtn(drawer === "layers")}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 13l9 5 9-5" /></svg>
            Layers
          </button>
        </nav>

        {/* ------------------------------------------------ designs / layers drawer */}
        <aside className="min-w-0 border-b border-admin-ink/10 bg-white p-4 lg:overflow-y-auto lg:border-b-0 lg:border-r">
          {drawer === "layers" ? (
            items.length ? (
            <LayersPanel
            bare
            items={items}
            assetsById={assetsById}
            selected={selSet}
            onPick={(ids, additive) => setSelectedIds(additive ? [...new Set([...selectedIds, ...ids])].filter((id) => !(selSet.has(id) && ids.every((x) => selSet.has(x)))) : ids)}
            onSelectAll={() => setSelectedIds(items.map((i) => i.id))}
            onGroup={group}
            onUngroup={ungroup}
            canGroup={selUnits.length > 1}
            canUngroup={selGrouped}
          />
            ) : (
              <Card bare title="Layers"><p className="text-sm text-admin-ink/60">Add designs to the sheet to see them here.</p></Card>
            )
          ) : (
          <Card title="Your designs" bare>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
              onClick={() => fileRef.current?.click()}
              className={`cursor-pointer rounded-xl border-2 border-dashed border-admin-ink/20 bg-admin-bg/60 px-4 text-center hover:border-admin-accent ${assets.length ? "py-3" : "py-6"}`}
            >
              <p className="font-semibold">Drop files or click to upload</p>
              <p className={`mt-1 text-xs text-admin-ink/60 ${assets.length ? "hidden" : ""}`}>PNG with a transparent background or vector PDF work best. SVG, JPG and WEBP also work.</p>
              <input ref={fileRef} type="file" multiple accept="image/png,application/pdf,.pdf,image/svg+xml,image/jpeg,image/webp" className="hidden" onChange={(e) => { if (e.target.files) onFiles(e.target.files); e.target.value = ""; }} />
            </div>
            {assets.length > 0 && (
              <ul className="mt-3 space-y-2">
                {assets.map((a) => {
                  const count = items.filter((i) => i.assetId === a.id).length;
                  const maxSharp = a.isVector ? null : a.pxW / DPI;
                  const w = Number(a.addW);
                  const open = openAssets.has(a.id);
                  return (
                    <li
                      key={a.id}
                      className={`group rounded-xl border p-2 transition-colors ${open ? "border-admin-ink/25 bg-admin-bg/40" : "border-admin-ink/10 hover:border-admin-ink/25"}`}
                    >
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setOpenAssets((o) => { const n = new Set(o); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })}
                          aria-expanded={open}
                          aria-label={`${open ? "Hide" : "Show"} details for ${a.name}`}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span className="h-10 w-10 flex-none rounded-md gs-checker grid place-items-center overflow-hidden">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={a.previewUrl} alt="" className="max-h-full max-w-full object-contain" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{a.name}</span>
                            <span className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] text-admin-ink/60">
                              {w > 0 ? `${w}" × ${round3((w * a.pxH) / a.pxW)}"` : "Set a width"}
                              {a.status === "uploading" && <span className="font-semibold text-blue-700">Uploading {Math.round(a.progress)}%</span>}
                              {a.status === "error" && <span className="font-semibold text-red-700">Upload failed</span>}
                              {a.status !== "error" && w > 0 && (a.isVector ? <span className="font-semibold text-emerald-700">Vector</span> : <span className={`font-semibold ${ppiLevel(a.pxW / w) === "great" ? "text-emerald-700" : ppiLevel(a.pxW / w) === "ok" ? "text-amber-700" : "text-red-700"}`}>{Math.round(a.pxW / w)} PPI</span>)}
                              {!a.hasTransparency && <span className="font-semibold text-amber-700" title="No transparent background">No transparency</span>}
                            </span>
                          </span>
                        </button>
                        <div className="flex flex-none items-center gap-1" role="group" aria-label={`Copies of ${a.name}`}>
                          <button type="button" onClick={() => setCopies(a, count - 1)} disabled={count === 0} className="gs-btn h-8 w-8 !px-0 text-base leading-none" aria-label={`One less ${a.name}`}>−</button>
                          <input
                            key={`c-${a.id}-${count}`}
                            defaultValue={count}
                            inputMode="numeric"
                            aria-label={`Number of copies of ${a.name}`}
                            title="Copies on the sheet"
                            className="gs-input !mt-0 !h-8 !w-11 !px-1 !py-0 text-center font-bold tabular-nums"
                            onBlur={(e) => setCopies(a, Number(e.target.value) || 0)}
                            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                          />
                          <button type="button" onClick={() => setCopies(a, count + 1)} className="gs-btn h-8 w-8 !px-0 text-base leading-none" aria-label={`One more ${a.name}`}>+</button>
                        </div>
                      </div>
                      {/* details: open on hover, keyboard focus, or a tap on the name */}
                      <div className={`${open ? "grid" : "hidden group-hover:grid group-focus-within:grid"} mt-2 grid-cols-[1fr_auto] items-end gap-x-3 gap-y-1.5 border-t border-admin-ink/10 pt-2`}>
                        <label className="text-xs text-admin-ink/70">Width (in)
                          <input
                            key={`w-${a.id}-${a.addW}`}
                            defaultValue={a.addW}
                            inputMode="decimal"
                            className="gs-input"
                            onBlur={(e) => e.target.value !== a.addW && setDesignWidth(a, e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                          />
                        </label>
                        <button onClick={() => removeAsset(a.id)} className="gs-btn h-[38px] text-red-700" aria-label={`Remove ${a.name}`}>Remove</button>
                        <div className="col-span-2 flex flex-wrap gap-1.5">
                          <button onClick={() => fillSheet(a, size)} className="gs-btn text-xs" title={`As many copies as fit on the ${size.label} sheet`}>Fill {size.label}</button>
                          {nextSize && <button onClick={() => fillSheet(a, nextSize)} className="gs-btn text-xs" title={`Move up to the ${nextSize.label} sheet and fill it`}>Fill {nextSize.label} · {money(nextSize.price)}</button>}
                        </div>
                        <p className="col-span-2 flex flex-wrap items-center gap-1.5 text-[11px] text-admin-ink/60">
                          {w > 0 && <PpiBadge ppi={a.isVector ? Infinity : a.pxW / w} />}
                          {a.isVector ? "Vector: sharp at any size" : `${a.pxW}×${a.pxH}px · sharp up to ${maxSharp!.toFixed(1)}" wide at ${RECOMMENDED_PPI} PPI, ${(a.pxW / MIN_PPI).toFixed(1)}" at ${MIN_PPI}`}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {assets.length > 0 && <p className="mt-2 text-[11px] text-admin-ink/50">Hover a design (or tap its name) for width and print details.</p>}
          </Card>
          )}
        </aside>

        {/* ------------------------------------------------ sheet */}
        <section className="flex min-w-0 flex-col lg:min-h-0">
          <div className="flex flex-wrap items-center gap-2 px-3 py-3 text-sm sm:px-5">
            <button className="gs-btn px-2.5" onClick={undo} disabled={!past.length} aria-label="Undo" title="Undo (Ctrl/⌘+Z)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
            </button>
            <button className="gs-btn px-2.5" onClick={redo} disabled={!future.length} aria-label="Redo" title="Redo (Shift+Ctrl/⌘+Z)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>
            </button>
            <span className="ml-1 text-admin-ink/65">{items.length} design{items.length === 1 ? "" : "s"} · {fmtIn(used)} of {size.lengthIn}&quot; used</span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg bg-admin-ink/5 p-0.5 text-xs font-semibold" role="group" aria-label="Controls">
                {([false, true] as const).map((v) => (
                  <button key={String(v)} onClick={() => setAdvanced(v)} aria-pressed={advanced === v} className={`rounded-md px-2.5 py-1.5 ${advanced === v ? "bg-white text-admin-ink shadow-sm" : "text-admin-ink/60"}`}>
                    {v ? "Advanced" : "Simple"}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5 rounded-lg border border-admin-ink/15 bg-white p-0.5">
                <button className="h-8 w-8 rounded-md text-lg leading-none hover:bg-admin-ink/5" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out">−</button>
                <button className="h-8 w-12 rounded-md text-center tabular-nums hover:bg-admin-ink/5" onClick={() => setZoom(1)} title="Reset zoom">{Math.round(zoom * 100)}%</button>
                <button className="h-8 w-8 rounded-md text-lg leading-none hover:bg-admin-ink/5" onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label="Zoom in">+</button>
                <button className="h-8 rounded-md border-l border-admin-ink/10 px-2.5 text-xs font-bold text-[#1d2b4f] hover:bg-admin-ink/5 disabled:opacity-40" onClick={() => setZoom(1)} disabled={zoom === 1} title="Reset zoom to fit the sheet width">Reset</button>
              </div>
            </div>
          </div>
          {(message || (gap < TIGHT_GAP_IN && items.length > 1)) && (
            <div className="space-y-2 px-3 pb-2 sm:px-5">
              {message && (
                <p className="flex items-center justify-between gap-2 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs text-blue-900" role="status">
                  {message}
                  <button onClick={() => setMessage(null)} className="font-bold" aria-label="Dismiss">×</button>
                </p>
              )}
              {gap < TIGHT_GAP_IN && items.length > 1 && (
                <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">Spacing under {TIGHT_GAP_IN}&quot; is tight. Check that designs don&apos;t touch and have room to be cut apart.</p>
              )}
            </div>
          )}
          <div className="flex-1 px-3 pb-3 sm:px-5 lg:min-h-0">
            <SheetCanvas
          lengthIn={autoSize ? Math.max(size.lengthIn, used) : size.lengthIn}
          sheetLen={size.lengthIn}
          zoom={zoom}
          items={items}
          assetsById={assetsById}
          selected={selSet}
          showGroups={advanced}
          onPressItem={pressItem}
          onMarquee={marqueeSelect}
          onClear={() => setSelectedIds([])}
          onPatch={patch}
          onBegin={snapshot}
          issueFor={itemIssue}
          bg={bg}
        />
          </div>
        </section>

        {/* ------------------------------------------------ settings */}
        <aside className="min-w-0 space-y-5 border-t border-admin-ink/10 bg-white p-4 text-sm lg:overflow-y-auto lg:border-l lg:border-t-0">
          {selItems.length > 0 ? (
          <Card bare title={sel ? "Selected design" : `${selItems.length} designs selected${selUnits.length === 1 && selGrouped ? " (group)" : ""}`}>
            {sel && selAsset ? (
              <>
                <p className="text-sm font-semibold truncate">{selAsset.name}{sel.groupId ? " · in a group" : ""}</p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-xs text-admin-ink/70">Width (in)
                    <input key={`w-${sel.id}-${sel.w}`} defaultValue={sel.w} inputMode="decimal" className="gs-input" onBlur={(e) => resizeSel(Number(e.target.value))} onKeyDown={(e) => e.key === "Enter" && resizeSel(Number((e.target as HTMLInputElement).value))} />
                  </label>
                  <label className="text-xs text-admin-ink/70">Height (in)
                    <input key={`h-${sel.id}-${sel.h}`} defaultValue={sel.h} inputMode="decimal" className="gs-input" onBlur={(e) => resizeSel((Number(e.target.value) * sel.w) / sel.h)} onKeyDown={(e) => e.key === "Enter" && resizeSel((Number((e.target as HTMLInputElement).value) * sel.w) / sel.h)} />
                  </label>
                </div>
                <p className="mt-1 text-xs text-admin-ink/60">Position {fmtIn(sel.x)} from left, {fmtIn(sel.y)} from top</p>
              </>
            ) : (
              <p className="text-sm text-admin-ink/70">Drag any of them to move them together. Drag the corner handle to resize them together.</p>
            )}
            <div className="mt-3"><PpiMeter ppi={minPpi} /></div>
            <div className="mt-3 flex flex-wrap gap-2">
              {sel && <button onClick={rotateSel} className="gs-btn">Rotate 90°</button>}
              <button onClick={duplicateSelected} className="gs-btn">Duplicate</button>
              {advanced && selUnits.length > 1 && <button onClick={group} className="gs-btn">Group</button>}
              {advanced && selGrouped && <button onClick={ungroup} className="gs-btn">Ungroup</button>}
              <button onClick={deleteSelected} className="gs-btn text-red-700">Delete</button>
            </div>
            <p className="mt-2 text-[11px] text-admin-ink/50">
              Shift-click or drag a box to select more. Arrow keys nudge ⅛&quot; (Shift = 1&quot;). Ctrl/⌘+Z undoes{advanced ? "; Ctrl/⌘+G groups." : "."}
            </p>
          </Card>
          ) : (
            <div className="rounded-xl bg-admin-bg/70 px-3 py-3 text-sm text-admin-ink/70">
              <p className="font-semibold text-admin-ink">Nothing selected</p>
              <p className="mt-0.5 text-xs">Click a design on the sheet to size, rotate or align it. Shift-click or drag a box to pick several.</p>
            </div>
          )}

          <section className="space-y-2 border-t border-admin-ink/10 pt-4">
            <h3 className={sectionTitle}>Align {selItems.length ? `to ${alignTarget}` : ""}</h3>
            <div className="grid grid-cols-6 gap-1">
              {alignButtons.map((b) => (
                <IconBtn key={b.kind} label={b.label} onClick={() => align(b.kind)} disabled={!selItems.length}>{b.icon}</IconBtn>
              ))}
            </div>
            {advanced && (
              <div className="flex flex-wrap gap-1">
                <IconBtn label="Space evenly across" onClick={() => distribute("x")} disabled={selUnits.length < 3}><path d="M4 4v16M20 4v16M9 8h2v8H9zM13 8h2v8h-2z" /></IconBtn>
                <IconBtn label="Space evenly down" onClick={() => distribute("y")} disabled={selUnits.length < 3}><path d="M4 4h16M4 20h16M8 9h8v2H8zM8 13h8v2H8z" /></IconBtn>
                <button className="gs-btn" onClick={group} disabled={selUnits.length < 2} title="Group (Ctrl/⌘+G)">Group</button>
                <button className="gs-btn" onClick={ungroup} disabled={!selGrouped} title="Ungroup (Shift+Ctrl/⌘+G)">Ungroup</button>
                <button className="gs-btn" onClick={() => setSelectedIds(items.map((i) => i.id))} disabled={!items.length}>Select all</button>
              </div>
            )}
          </section>

          <section className="space-y-3 border-t border-admin-ink/10 pt-4">
            <h3 className={sectionTitle}>Arrange</h3>
            <button onClick={() => arrange()} disabled={!items.length} className="gs-btn-primary w-full" title="Re-pack every design (groups stay together) with the spacing below">Auto-arrange</button>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => fillAsset && fillSheet(fillAsset, size)} disabled={!fillAsset} className="gs-btn" title={fillAsset ? `Fill the ${size.label} sheet with ${fillAsset.name}` : "Select a design on the sheet to fill with it"}>Fill {size.label.replace(" in", "")}</button>
              <button onClick={() => fillAsset && nextSize && fillSheet(fillAsset, nextSize)} disabled={!fillAsset || !nextSize} className="gs-btn" title={fillAsset && nextSize ? `Move up to ${nextSize.label} (${money(nextSize.price)}) and fill it with ${fillAsset.name}` : "Select a design on the sheet to fill with it"}>{nextSize ? `Fill ${nextSize.label.replace(" in", "")} ↑` : "Largest size"}</button>
            </div>
            {!fillAsset && assets.length > 1 && <p className="text-[11px] text-admin-ink/55">Select a design to fill the sheet with it.</p>}
            <label className="flex items-center gap-2">
              <span className="w-16 font-semibold">Scale all</span>
              <input
                type="range" min={25} max={300} step={1} value={scalePct} disabled={!items.length}
                onChange={(e) => scaleAll(Number(e.target.value))}
                onPointerUp={endScale} onKeyUp={endScale} onBlur={endScale} onTouchEnd={endScale}
                className="min-w-0 flex-1 accent-[#d42a32]"
                aria-label="Scale all designs"
              />
              <span className="w-11 text-right tabular-nums text-admin-ink/70">{scalePct}%</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="w-16 font-semibold">Spacing</span>
              <input
                type="number" inputMode="decimal" min={0} step={0.0625} value={gap}
                onChange={(e) => { const g = Math.max(0, Number(e.target.value) || 0); setGap(g); if (items.length) arrange(g); }}
                className="gs-input !mt-0 !w-20 py-1"
                aria-label="Spacing between designs, in inches"
              />
              <span className="text-admin-ink/60">in</span>
              <button onClick={() => { commit([]); setSelectedIds([]); }} disabled={!items.length} className="gs-btn ml-auto text-red-700">Clear</button>
            </label>
          </section>

          <section className="space-y-3 border-t border-admin-ink/10 pt-4">
            <h3 className={sectionTitle}>Sheet</h3>
            <label className="block text-xs text-admin-ink/70">Size
              <select
                value={autoSize ? "auto" : String(size.lengthIn)}
                onChange={(e) => { if (e.target.value === "auto") setAutoSize(true); else { setAutoSize(false); setManualLen(Number(e.target.value)); } }}
                className="gs-input font-semibold"
              >
                <option value="auto">Auto size: {size.label} · {money(size.price)}</option>
                {sizes.map((s) => <option key={s.lengthIn} value={s.lengthIn}>{s.label} · {money(s.price)}</option>)}
              </select>
            </label>
            <BackgroundPicker value={bg} onChange={setBg} />
            <p className="text-[11px] text-admin-ink/55">Switch to black or a shirt color to catch stray white edges before you print.</p>
          </section>
        </aside>
      </div>

      {/* ------------------------------------------------ order bar */}
      <div className="sticky bottom-0 z-30 border-t border-admin-ink/10 bg-white px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="min-w-0">
            <p className="font-extrabold">{size.label} sheet</p>
            <p className={`text-xs ${canOrder ? "text-admin-ink/60" : "text-red-700"}`}>
              {canOrder ? `${items.length} design${items.length === 1 ? "" : "s"}${issues.some((i) => i.level === "warn") ? " · check the warnings on the sheet" : " · ready to print"}` : orderReason}
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
            <div className="flex items-center gap-1" role="group" aria-label="Copies of this sheet">
              <span className="mr-1 text-xs font-semibold text-admin-ink/70">Sheets</span>
              <button className="gs-btn h-10 w-9 !px-0" onClick={() => setSheetQty((q) => Math.max(1, q - 1))} disabled={sheetQty <= 1} aria-label="One less sheet">−</button>
              <span className="w-8 text-center font-bold tabular-nums">{sheetQty}</span>
              <button className="gs-btn h-10 w-9 !px-0" onClick={() => setSheetQty((q) => Math.min(50, q + 1))} aria-label="One more sheet">+</button>
            </div>
            {config.embed && (
              <button className="gs-btn h-11 px-3 font-semibold sm:px-4" onClick={() => setCheckoutOpen(true)} disabled={!canOrder}>Check out<span className="hidden sm:inline"> now</span></button>
            )}
            <button className="gs-btn-primary h-11 flex-1 whitespace-nowrap px-5 text-base disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none" onClick={addToCart} disabled={!canOrder || cartBusy}>
              {cartBusy ? "Saving your sheet…" : `Add to cart · ${money(size.price * sheetQty)}`}
            </button>
          </div>
        </div>
        {cartError && <p className="mt-1 text-sm text-red-700" role="alert">{cartError}</p>}
        {cartAdded && !config.embed && <p className="mt-1 text-sm text-emerald-700" role="status">{cartAdded} added to your cart.</p>}
      </div>

      {checkoutOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#0f172a]/50 p-4" onClick={(e) => e.target === e.currentTarget && setCheckoutOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label="Check out" className="relative max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl">
            <button onClick={() => setCheckoutOpen(false)} className="absolute right-3 top-3 z-10 grid h-9 w-9 place-items-center rounded-lg text-admin-ink/60 hover:bg-admin-ink/5" aria-label="Close checkout">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
        <Checkout
          step={0}
          initialQty={sheetQty}
          config={config}
          size={size}
          issues={issues}
          disabled={!items.length || blocking.length > 0 || uploading || failedUpload || used > MAX_LENGTH_IN}
          disabledReason={!items.length ? "Add a design to the sheet." : uploading ? "Waiting for uploads to finish…" : failedUpload ? "A design failed to upload. Remove it and upload again." : blocking[0]?.message}
          message={message}
          submit={submitSheet}
        />
          </div>
        </div>
      )}
    </div>
  );
}
// ---------------------------------------------------------------------------
// Layers (Advanced): every copy, grouped copies nested under their group.
function LayersPanel(props: {
  bare?: boolean;
  items: SheetItem[];
  assetsById: Map<string, LocalAsset>;
  selected: Set<string>;
  onPick: (ids: string[], additive: boolean) => void;
  onSelectAll: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  canGroup: boolean;
  canUngroup: boolean;
}) {
  const { bare, items, assetsById, selected, onPick, onSelectAll, onGroup, onUngroup, canGroup, canUngroup } = props;
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // groups start collapsed
  const toggle = (k: string) => setExpanded((e) => { const n = new Set(e); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const rows: { key: string; group: boolean; ids: string[] }[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (it.groupId) {
      if (seen.has(it.groupId)) continue;
      seen.add(it.groupId);
      rows.push({ key: it.groupId, group: true, ids: items.filter((i) => i.groupId === it.groupId).map((i) => i.id) });
    } else rows.push({ key: it.id, group: false, ids: [it.id] });
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  const counter = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const r of rows) for (const id of r.ids) {
    const it = byId.get(id)!;
    const n = (counter.get(it.assetId) ?? 0) + 1;
    counter.set(it.assetId, n);
    labels.set(id, `${assetsById.get(it.assetId)?.name ?? "Design"} #${n}`);
  }
  const label = (id: string) => labels.get(id)!;
  const row = (id: string, nested?: boolean) => {
    const it = byId.get(id)!;
    const a = assetsById.get(it.assetId);
    const on = selected.has(id);
    return (
      <button
        key={id}
        type="button"
        onClick={(e) => onPick([id], e.shiftKey || e.metaKey || e.ctrlKey)}
        className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs ${nested ? "pl-6" : ""} ${on ? "bg-[#2d6cdf]/10 ring-1 ring-[#2d6cdf]/40" : "hover:bg-admin-ink/5"}`}
      >
        <span className="h-7 w-7 flex-none rounded gs-checker grid place-items-center overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a && <img src={a.previewUrl} alt="" className="max-h-full max-w-full object-contain" />}
        </span>
        <span className="min-w-0 flex-1 truncate font-semibold">{label(id)}</span>
        <span className="tabular-nums text-admin-ink/60">{round3(it.w)}×{round3(it.h)}&quot;</span>
      </button>
    );
  };
  return (
    <Card title="Layers" bare={bare}>
      <div className="mb-2 flex flex-wrap gap-1.5">
        <button className="gs-btn" onClick={onSelectAll}>Select all</button>
        <button className="gs-btn" onClick={onGroup} disabled={!canGroup}>Group</button>
        <button className="gs-btn" onClick={onUngroup} disabled={!canUngroup}>Ungroup</button>
      </div>
      <div className={`space-y-1 pr-1 ${bare ? "" : "max-h-[60vh] overflow-auto"}`}>
        {rows.map((r) =>
          r.group ? (
            <div key={r.key} className="rounded-lg border border-dashed border-[#7c4dff]/40 p-1">
              <div className={`flex items-center gap-1 rounded-md ${r.ids.every((id) => selected.has(id)) ? "bg-[#7c4dff]/10" : "hover:bg-[#7c4dff]/5"}`}>
                <button
                  type="button"
                  onClick={() => toggle(r.key)}
                  aria-expanded={expanded.has(r.key)}
                  aria-label={`${expanded.has(r.key) ? "Hide" : "Show"} copies in this group`}
                  className="grid h-7 w-7 flex-none place-items-center rounded text-[#5b2fd6] hover:bg-[#7c4dff]/10"
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={`transition-transform ${expanded.has(r.key) ? "rotate-90" : ""}`}><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <button
                  type="button"
                  onClick={(e) => onPick(r.ids, e.shiftKey || e.metaKey || e.ctrlKey)}
                  className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-left text-xs font-bold text-[#5b2fd6]"
                >
                  <span className="flex -space-x-2">
                    {[...new Set(r.ids.map((id) => byId.get(id)!.assetId))].slice(0, 3).map((aid) => (
                      <span key={aid} className="h-6 w-6 rounded gs-checker ring-1 ring-white grid place-items-center overflow-hidden">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {assetsById.get(aid) && <img src={assetsById.get(aid)!.previewUrl} alt="" className="max-h-full max-w-full object-contain" />}
                      </span>
                    ))}
                  </span>
                  <span className="truncate">Group · {r.ids.length} copies</span>
                </button>
              </div>
              {expanded.has(r.key) && r.ids.map((id) => row(id, true))}
            </div>
          ) : (
            row(r.ids[0])
          ),
        )}
      </div>
      <p className="mt-2 text-[11px] text-admin-ink/50">Click to select, Shift-click to add. Select copies and press Group to move them as one piece.</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
function SheetCanvas(props: {
  lengthIn: number; sheetLen: number; zoom: number; items: SheetItem[]; assetsById: Map<string, LocalAsset>;
  selected: Set<string>; showGroups: boolean;
  onPressItem: (it: SheetItem, additive: boolean) => string[];
  onMarquee: (ids: string[], additive: boolean) => void;
  onClear: () => void;
  onPatch: (map: Map<string, Partial<SheetItem>>) => void;
  onBegin: () => void;
  issueFor: (id: string) => { level: "error" | "warn" } | undefined;
  bg: string;
}) {
  const { lengthIn, sheetLen, zoom, items, assetsById, selected, showGroups, onPressItem, onMarquee, onClear, onPatch, onBegin, issueFor, bg } = props;
  const dark = bg !== "checker" && isDark(bg);
  const line = dark ? "255,255,255" : "23,32,56";
  const wrapRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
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
  type Orig = { id: string; x: number; y: number; w: number; h: number };
  const drag = useRef<{ kind: "move" | "resize"; sx: number; sy: number; origs: Orig[]; b: { x: number; y: number; w: number; h: number } } | null>(null);
  const marquee = useRef<{ x0: number; y0: number; additive: boolean } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const selItems = items.filter((i) => selected.has(i.id));
  const selBox = selItems.length ? boundsOf(selItems) : null;

  const startDrag = (e: React.PointerEvent, ids: string[], kind: "move" | "resize") => {
    const origs = items.filter((i) => ids.includes(i.id)).map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
    if (!origs.length) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onBegin();
    drag.current = { kind, sx: e.clientX, sy: e.clientY, origs, b: boundsOf(origs as SheetItem[]) };
  };
  const onItemDown = (e: React.PointerEvent, it: SheetItem) => {
    e.stopPropagation();
    const ids = onPressItem(it, e.shiftKey || e.metaKey || e.ctrlKey);
    if (ids.includes(it.id)) startDrag(e, ids, "move");
  };
  const toIn = (e: React.PointerEvent) => {
    const r = sheetRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / ppi, y: (e.clientY - r.top) / ppi };
  };
  const onSheetDown = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") { onClear(); return; } // touch: tap clears, swipe scrolls
    const p = toIn(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    marquee.current = { x0: p.x, y0: p.y, additive: e.shiftKey || e.metaKey || e.ctrlKey };
    setBox({ x: p.x, y: p.y, w: 0, h: 0 });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const m = marquee.current;
    if (m) {
      const p = toIn(e);
      setBox({ x: Math.min(m.x0, p.x), y: Math.min(m.y0, p.y), w: Math.abs(p.x - m.x0), h: Math.abs(p.y - m.y0) });
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.sx) / ppi, dy = (e.clientY - d.sy) / ppi;
    const map = new Map<string, Partial<SheetItem>>();
    if (d.kind === "move") {
      const mx = Math.min(Math.max(snap(dx), -d.b.x), SHEET_WIDTH_IN - d.b.x - d.b.w);
      const my = Math.max(snap(dy), -d.b.y);
      for (const o of d.origs) map.set(o.id, { x: round3(o.x + mx), y: round3(o.y + my) });
    } else {
      const minW = Math.min(...d.origs.map((o) => o.w));
      const fMin = 0.25 / minW, fMax = (SHEET_WIDTH_IN - d.b.x) / d.b.w;
      const f = Math.min(fMax, Math.max(fMin, (d.b.w + snap(dx)) / d.b.w));
      for (const o of d.origs) map.set(o.id, { x: round3(d.b.x + (o.x - d.b.x) * f), y: round3(d.b.y + (o.y - d.b.y) * f), w: round3(o.w * f), h: round3(o.h * f) });
    }
    onPatch(map);
  };
  const end = () => {
    const m = marquee.current;
    if (m && box) {
      if (box.w < 0.1 && box.h < 0.1) { if (!m.additive) onClear(); }
      else {
        const hit = items.filter((i) => i.x < box.x + box.w && i.x + i.w > box.x && i.y < box.y + box.h && i.y + i.h > box.y).map((i) => i.id);
        onMarquee(hit, m.additive);
      }
    }
    marquee.current = null;
    setBox(null);
    drag.current = null;
  };

  // dashed outline around each group (Advanced)
  const groupBoxes = showGroups
    ? [...new Set(items.filter((i) => i.groupId).map((i) => i.groupId!))].map((g) => ({ g, b: boundsOf(items.filter((i) => i.groupId === g)) }))
    : [];

  const height = lengthIn * ppi;
  return (
    <div ref={wrapRef} className="max-h-[75vh] overflow-auto rounded-xl border border-admin-ink/15 bg-white lg:h-full lg:max-h-none">
      <div
        ref={sheetRef}
        className={`relative ${bg === "checker" ? "gs-checker" : ""}`}
        style={{ width: SHEET_WIDTH_IN * ppi, height, ...bgStyle(bg) }}
        onPointerDown={onSheetDown}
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
        {groupBoxes.map(({ g, b }) => (
          <div key={g} className="pointer-events-none absolute rounded-sm border border-dashed border-[#7c4dff]" style={{ left: b.x * ppi - 3, top: b.y * ppi - 3, width: b.w * ppi + 6, height: b.h * ppi + 6 }} />
        ))}
        {items.map((it) => {
          const a = assetsById.get(it.assetId);
          if (!a) return null;
          const iss = issueFor(it.id);
          const sideways = it.rot % 180 !== 0;
          const artW = (sideways ? it.h : it.w) * ppi, artH = (sideways ? it.w : it.h) * ppi;
          const isSel = selected.has(it.id);
          return (
            <div
              key={it.id}
              onPointerDown={(e) => onItemDown(e, it)}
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
            </div>
          );
        })}
        {selBox && (
          <div className="pointer-events-none absolute border border-[#2d6cdf]/70" style={{ left: selBox.x * ppi - 1, top: selBox.y * ppi - 1, width: selBox.w * ppi + 2, height: selBox.h * ppi + 2 }}>
            <span
              onPointerDown={(e) => { e.stopPropagation(); startDrag(e, selItems.map((i) => i.id), "resize"); }}
              className="pointer-events-auto absolute -right-2 -bottom-2 h-4 w-4 cursor-nwse-resize touch-none rounded-sm border-2 border-white bg-[#2d6cdf]"
              aria-label="Resize selection"
            />
          </div>
        )}
        {box && (box.w > 0.05 || box.h > 0.05) && (
          <div className="pointer-events-none absolute border border-[#2d6cdf] bg-[#2d6cdf]/10" style={{ left: box.x * ppi, top: box.y * ppi, width: box.w * ppi, height: box.h * ppi }} />
        )}
        {items.length === 0 && (
          <div className={`pointer-events-none absolute inset-x-0 top-12 text-center ${dark ? "text-white/60" : "text-admin-ink/50"}`}>
            <p className="text-lg font-semibold">Your 24&quot;-wide sheet</p>
            <p className="text-sm">Upload designs and they&apos;ll appear here. Set each one&apos;s width and number of copies on the left.</p>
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
/**
 * Hands a saved sheet to the cart: the business website's cart (the designer
 * runs in its iframe) or the Shopify cart.
 */
function sendToCart(config: BuilderConfig, data: { id: string; number: string; lengthIn: number; variantId?: number | null }, qty: number) {
  if (config.embed) {
    if (window.parent === window) throw new Error("Open the designer from our website to use the cart.");
    window.parent.postMessage({ type: "jm-gs-add-to-cart", sheet: { id: data.id, number: data.number, lengthIn: data.lengthIn, qty } }, config.site || "*");
    return;
  }
  if (!data.variantId) throw new Error("We couldn't connect to the store to add this to your cart. Please try again in a minute.");
  const link = `${window.location.origin}/gang-sheet/${data.id}`;
  addToShopifyCart(data.variantId, qty, { "Gang sheet": data.number, "Size": `24 x ${data.lengthIn} in`, "Print file": link, "_gang_sheet_id": data.id });
}

function Checkout(props: {
  step: number;
  initialQty?: number;
  config: BuilderConfig;
  size: SheetSize;
  issues: { level: "error" | "warn"; message: string }[];
  disabled: boolean;
  disabledReason?: string;
  message: string | null;
  submit: (quantity: number, customer: { name: string; email: string; notes: string }) => Promise<Response>;
}) {
  const { step, config, size, issues, disabled, disabledReason, message, submit } = props;
  const [qty, setQty] = useState(String(props.initialQty ?? 1));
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

  async function go(kind: "cart" | "checkout" = "checkout") {
    setBusy(true); setError(null);
    try {
      const res = await submit(q, { name, email, notes });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      if (kind === "cart") {
        sendToCart(config, data, q);
        setBusy(false);
        return;
      }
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
      sendToCart(config, data, q);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <Card title={`${step ? `${step}. ` : ""}${config.embed ? "Check out" : "Add to cart"}`}>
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
      <button onClick={() => go("checkout")} disabled={disabled || busy} className="gs-btn-primary mt-3 w-full py-3 text-base disabled:cursor-not-allowed disabled:opacity-50">
        {busy ? (config.embed ? "Working on it…" : "Saving your sheet…") : config.embed ? "Check out now" : "Add to cart"}
      </button>
      {config.embed && (
        <button onClick={() => go("cart")} disabled={disabled || busy} className="gs-btn mt-2 w-full py-2.5 font-semibold disabled:cursor-not-allowed disabled:opacity-50">
          Add to cart and keep shopping
        </button>
      )}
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

function Card({ title, children, bare }: { title: string; children: React.ReactNode; bare?: boolean }) {
  if (bare)
    return (
      <section>
        <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-admin-ink/70">{title}</h2>
        {children}
      </section>
    );
  return (
    <div className="rounded-2xl border border-admin-ink/10 bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-extrabold uppercase tracking-wide text-admin-ink/70">{title}</h2>
      {children}
    </div>
  );
}
