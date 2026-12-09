"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { approvalSheet, artOnWhite, compose, FONTS, imageArt, loadFont, LOOKS, textArt, toBlob, type Art, type Body, type FontId, type LookId, type Place } from "@/lib/engine";
import { makeZip } from "@/lib/zip";

const API = (process.env.NEXT_PUBLIC_TUMBLER_API ?? "https://hat-order-site.vercel.app").replace(/\/$/, "");
const TOKEN_KEY = "jm-tumbler-token";

type Photo = { img: HTMLImageElement; w: number; h: number; url: string };
type Pt = { x: number; y: number };
type Analysis = { found: boolean; body: Body; safe?: Body; outline?: { tl: Pt; tr: Pt; br: Pt; bl: Pt }; tiltDeg: number; finish: string; tone: "dark" | "light"; colorName: string; note: string };
type Account = { name: string; plan: "trial" | "paid" | "owner"; trialEnds: string | null; dailyLimit: number; rendersLeft: number; paidLimit: number; paidPrice: string };
type LibraryItem = { id: string; name: string; kind: "preview" | "realistic"; createdAt: string; thumb: string };
type Direction = "up" | "down" | "flat";
type Tab = "cup" | "design" | "place" | "save";
const TABS: [Tab, string][] = [["cup", "Cup"], ["design", "Design"], ["place", "Place"], ["save", "Save"]];
/** On phones only the chosen tab's settings show; on wide screens everything shows. */
const only = (on: boolean) => (on ? "" : "max-lg:hidden");
const ANGLE: Record<Direction, number> = { up: -90, down: 90, flat: 0 };

const store = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (v: string | null) => {
    try {
      if (v) localStorage.setItem(TOKEN_KEY, v);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
  },
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("That file couldn't be opened as a picture."));
    img.src = src;
  });
}
const readFile = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("That file couldn't be read."));
    r.readAsDataURL(f);
  });

/** Shrink a photo so it stays quick to draw and small enough to send. */
async function preparePhoto(file: File): Promise<Photo> {
  const src = await loadImage(await readFile(file));
  const k = Math.min(1, 1400 / Math.max(src.naturalWidth, src.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(src.naturalWidth * k);
  c.height = Math.round(src.naturalHeight * k);
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.88);
  return { img: await loadImage(url), w: c.width, h: c.height, url };
}

function saveAsFile(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
/** Computers download the file. Phones and tablets open the share sheet for pictures, which has "Save Image" (camera roll). */
async function save(blob: Blob, name: string) {
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && /^image\/(png|jpeg)$/.test(blob.type) && typeof navigator.share === "function") {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return; // they closed the sheet
      }
    }
  }
  saveAsFile(blob, name);
}
const niceDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "long", day: "numeric" });
const slug = (s: string) => s.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "design";

const label = "block text-sm font-semibold text-ink";
const hint = "text-sm text-muted";
const card = "rounded-lg border border-line bg-panel p-3 lg:p-4";
const btn = "rounded-md border border-line bg-white px-3 py-2 text-sm font-semibold text-ink hover:border-ink disabled:opacity-50 disabled:hover:border-line";
const primary = "rounded-md bg-laser px-4 py-2.5 text-sm font-semibold text-white hover:bg-laser-deep disabled:opacity-50";
const seg = (on: boolean) => `rounded-md border px-3 py-2 text-sm font-semibold ${on ? "border-laser bg-laser text-white" : "border-line bg-white text-ink hover:border-ink"}`;

// ---------------------------------------------------------------------------

export default function TumblerStudio() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    const saved = store.get();
    if (!saved) {
      setReady(true);
      return;
    }
    fetch(`${API}/api/tumbler-studio/login`, { headers: { Authorization: `Bearer ${saved}` } })
      .then(async (r) => {
        if (r.ok) {
          setToken(saved);
          setAccount((await r.json()).account ?? null);
        } else if (r.status === 401 || r.status === 403) store.set(null);
        else setToken(saved); // service hiccup: keep the sign-in, calls will say what's wrong
      })
      .catch(() => setToken(saved))
      .finally(() => setReady(true));
  }, []);

  const signOut = useCallback(() => {
    store.set(null);
    setToken(null);
  }, []);

  if (!ready) return <main className="min-h-dvh" />;
  if (!token)
    return (
      <SignIn
        onDone={(t, a) => {
          store.set(t);
          setToken(t);
          setAccount(a);
        }}
      />
    );
  return <Studio token={token} account={account} setRendersLeft={(n) => setAccount((a) => (a ? { ...a, rendersLeft: n } : a))} onSignOut={signOut} />;
}

function SignIn({ onDone }: { onDone: (token: string, account: Account | null) => void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const r = await fetch(`${API}/api/tumbler-studio/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Sign-in didn't work. Please try again.");
      onDone(j.token, j.account ?? null);
    } catch (e2) {
      setErr(e2 instanceof TypeError ? "Can't reach the studio right now. Check your connection and try again." : (e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-line bg-panel p-6">
        <h1 className="text-2xl font-bold">Tumbler mockup studio</h1>
        <p className={`${hint} mt-1`}>See a name or logo engraved on a cup before it&apos;s made. Enter the password JM Media gave you.</p>
        <label htmlFor="pw" className={`${label} mt-5`}>
          Password
        </label>
        <input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-white px-3 py-2 text-base" />
        {err && (
          <p role="alert" className="mt-2 text-sm font-semibold text-red-700">
            {err}
          </p>
        )}
        <button type="submit" disabled={busy || !pw} className={`${primary} mt-4 w-full`}>
          {busy ? "Checking…" : "Open the studio"}
        </button>
      </form>
    </main>
  );
}

// ---------------------------------------------------------------------------

function Studio({ token, account, setRendersLeft, onSignOut }: { token: string; account: Account | null; setRendersLeft: (n: number) => void; onSignOut: () => void }) {
  const rendersLeft = account ? account.rendersLeft : null;
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [mine, setMine] = useState<Photo | null>(null); // the customer's own photo
  const [clean, setClean] = useState<Photo | null>(null); // its AI redraw, once made; they can switch between the two for free
  const found = useRef(new Map<string, Analysis>()); // cup analysis already done for a picture
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [finding, setFinding] = useState(false);

  const [mode, setMode] = useState<"text" | "image">("text");
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [fontId, setFontId] = useState<FontId>("clean");
  const [spacing, setSpacing] = useState(0.04);
  const [source, setSource] = useState<{ img: HTMLImageElement; url: string; name: string } | null>(null);
  const [threshold, setThreshold] = useState(0.55);
  const [invert, setInvert] = useState(false);

  const [dir, setDir] = useState<Direction>("up");
  const [fine, setFine] = useState(0);
  const [place, setPlace] = useState({ cx: 0.5, cy: 0.5, size: 0.36, curve: 1 });
  // Every engraving shows as bare steel: the coating burned away to silver.
  const look: LookId = "steel";
  const strength = 0.9;
  const [full, setFull] = useState(false); // mockup fills the screen, still draggable

  const [view, setView] = useState<"preview" | "ai" | "original">("preview");
  const [tab, setTab] = useState<Tab>("design"); // phones show one group of settings at a time, under the mockup
  const [ai, setAi] = useState<{ url: string; key: string } | null>(null);
  const [busy, setBusy] = useState<"" | "render" | "laser" | "zip" | "cup">("");
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [fontsReady, setFontsReady] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fontRef = useRef(new Map<FontId, Awaited<ReturnType<typeof loadFont>>>());

  const names = useMemo(() => text.split("\n").map((s) => s.trim()).filter(Boolean), [text]);
  const current = names[Math.min(active, Math.max(0, names.length - 1))] ?? "";

  useEffect(() => {
    let alive = true;
    loadFont(fontId)
      .then((f) => {
        if (!alive) return;
        fontRef.current.set(fontId, f);
        setFontsReady((n) => n + 1);
      })
      .catch(() => alive && setMsg({ kind: "error", text: "That lettering style didn't load. Check your connection and pick it again." }));
    return () => {
      alive = false;
    };
  }, [fontId]);

  const authed = useCallback(
    async (path: string, body: unknown) => {
      let r: Response;
      try {
        r = await fetch(`${API}/api/tumbler-studio/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      } catch {
        throw new Error("Can't reach the studio right now. Check your connection and try again.");
      }
      if (r.status === 401) {
        onSignOut();
        throw new Error("Please sign in again.");
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "That didn't work. Please try again.");
      if (typeof j.rendersLeft === "number") setRendersLeft(j.rendersLeft);
      return j;
    },
    [token, onSignOut, setRendersLeft],
  );

  // ------------------------------------------------------------ library (saved on the account, not this device)
  const [library, setLibrary] = useState<{ items: LibraryItem[]; max: number } | null>(null);
  const [libBusy, setLibBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");
  const lib = useCallback(
    async (method: "GET" | "DELETE", id = "") => {
      const r = await fetch(`${API}/api/tumbler-studio/library${id ? `/${id}` : ""}`, { method, headers: { Authorization: `Bearer ${token}` } });
      if (r.status === 401) onSignOut();
      return r;
    },
    [token, onSignOut],
  );
  useEffect(() => {
    let alive = true;
    lib("GET")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setLibrary(j))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [lib]);

  async function keep(image: string, name: string, kind: LibraryItem["kind"], quiet = false) {
    try {
      const j = await authed("library", { image, name, kind });
      setLibrary(j);
      if (!quiet) setMsg({ kind: "info", text: "Saved to your library." });
    } catch (e) {
      if (!quiet) setMsg({ kind: "error", text: (e as Error).message });
    }
  }
  const designName = () => (mode === "text" ? current : (source?.name.replace(/\.[^.]+$/, "") ?? "Logo")) || "Mockup";
  async function saveCurrent() {
    if (!photo || !art) return;
    setLibBusy("save");
    setMsg(null);
    const c = document.createElement("canvas");
    const realistic = view === "ai" && !!ai && !aiStale;
    if (realistic) {
      const img = await loadImage(ai!.url);
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d")!.drawImage(img, 0, 0);
    } else draw(c, art.canvas);
    await keep(c.toDataURL("image/jpeg", 0.9), designName(), realistic ? "realistic" : "preview");
    setLibBusy("");
  }
  async function downloadSaved(item: LibraryItem) {
    setLibBusy(item.id);
    try {
      const r = await lib("GET", item.id);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "That mockup couldn't be downloaded.");
      await save(await r.blob(), `${slug(item.name)}-${item.kind === "realistic" ? "realistic" : "mockup"}.jpg`);
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof TypeError ? "Can't reach the studio right now. Check your connection and try again." : (e as Error).message });
    } finally {
      setLibBusy("");
    }
  }
  async function deleteSaved(item: LibraryItem) {
    if (confirmDelete !== item.id) {
      setConfirmDelete(item.id);
      return;
    }
    setConfirmDelete("");
    setLibBusy(item.id);
    try {
      const r = await lib("DELETE", item.id);
      if (r.ok) setLibrary(await r.json());
      else throw new Error("That mockup couldn't be deleted. Please try again.");
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof TypeError ? "Can't reach the studio right now. Check your connection and try again." : (e as Error).message });
    } finally {
      setLibBusy("");
    }
  }

  // Artwork for one name (or the uploaded picture).
  const buildArt = useCallback(
    (name: string): (Art & { missing?: string[] }) | null => {
      if (mode === "image") return source ? imageArt(source.img, source.img.naturalWidth, source.img.naturalHeight, threshold, invert) : null;
      const f = fontRef.current.get(fontId);
      return f ? textArt(f, name, spacing) : null;
    },
    // fontsReady: rebuild once the chosen font arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, source, threshold, invert, fontId, spacing, fontsReady],
  );
  const art = useMemo(() => buildArt(current), [buildArt, current]);

  // The engravable area for this cup. The design is always kept inside it: too big shrinks to fit, too far slides back.
  const safe = analysis?.found && analysis.safe && photo ? analysis.safe : null;
  // When the cup's own shape is known the area is four corners that lean and taper with the cup; otherwise a plain rectangle.
  const quad = useMemo<Pt[] | null>(() => {
    const o = analysis?.found && photo ? analysis.outline : null;
    if (o) return [o.tl, o.tr, o.br, o.bl];
    return safe ? [{ x: safe.x, y: safe.y }, { x: safe.x + safe.w, y: safe.y }, { x: safe.x + safe.w, y: safe.y + safe.h }, { x: safe.x, y: safe.y + safe.h }] : null;
  }, [analysis, photo, safe]);
  const { fullPlace, limited } = useMemo(() => {
    const angle = ANGLE[dir] + fine;
    const p: Place = { ...place, angle };
    if (!quad || !photo || !art) return { fullPlace: p, limited: false };
    // The design is drawn turned by its direction plus the cup's own lean, so test its real corners.
    const rad = ((angle + (analysis?.found ? analysis.tiltDeg : 0)) * Math.PI) / 180;
    const ratio = art.canvas.height / art.canvas.width;
    const cos = Math.cos(rad), sin = Math.sin(rad), k = photo.h / photo.w;
    const inside = (x: number, y: number) => {
      for (let i = 0; i < 4; i++) {
        const a = quad[i], b = quad[(i + 1) % 4];
        if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < -1e-9) return false;
      }
      return true;
    };
    const fits = (cx: number, cy: number, size: number) => {
      const a = size / 2, b = (size * ratio) / 2; // half length and half height, in photo heights
      for (const [u, v] of [[-a, -b], [a, -b], [a, b], [-a, b]]) if (!inside(cx + (u * cos - v * sin) * k, cy + u * sin + v * cos)) return false;
      return true;
    };
    const mid = { x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4, y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4 };
    let { size, cx, cy } = p;
    if (!fits(cx, cy, size)) {
      // Too big to fit anywhere: shrink it at the middle of the area.
      if (!fits(mid.x, mid.y, size)) {
        let lo = 0, hi = size;
        for (let i = 0; i < 18; i++) {
          const m = (lo + hi) / 2;
          if (fits(mid.x, mid.y, m)) lo = m;
          else hi = m;
        }
        size = lo;
      }
      // Slide it back toward the middle only as far as needed.
      let lo = 0, hi = 1;
      for (let i = 0; i < 18; i++) {
        const t = (lo + hi) / 2;
        if (fits(p.cx + (mid.x - p.cx) * t, p.cy + (mid.y - p.cy) * t, size)) hi = t;
        else lo = t;
      }
      cx = p.cx + (mid.x - p.cx) * hi;
      cy = p.cy + (mid.y - p.cy) * hi;
    }
    const limited = size < p.size - 1e-4 || Math.abs(cx - p.cx) > 1e-4 || Math.abs(cy - p.cy) > 1e-4;
    return { fullPlace: { ...p, size, cx, cy }, limited };
  }, [place, dir, fine, quad, photo, art, analysis]);
  const shown = useRef(fullPlace);
  shown.current = fullPlace;

  // Light the safe-area outline up while the design is being moved or resized, and whenever it hits the edge.
  const [touching, setTouching] = useState(false);
  const placeKey = `${place.cx}|${place.cy}|${place.size}|${dir}|${fine}`;
  const firstPlace = useRef(true);
  useEffect(() => {
    if (firstPlace.current) {
      firstPlace.current = false;
      return;
    }
    setTouching(true);
    const t = setTimeout(() => setTouching(false), 1400);
    return () => clearTimeout(t);
  }, [placeKey]);
  const designKey = JSON.stringify([photo?.url.length, mode, current, fontId, spacing, source?.url.length, threshold, invert, fullPlace, look, strength]);
  const aiStale = !!ai && ai.key !== designKey;

  const draw = useCallback(
    (out: HTMLCanvasElement, a: HTMLCanvasElement | null) => {
      if (!photo) return;
      compose(out, { photo: photo.img, width: photo.w, height: photo.h, art: a, place: fullPlace, look, strength, body: analysis?.found ? analysis.body : null, tiltDeg: analysis?.found ? analysis.tiltDeg : 0 });
    },
    [photo, fullPlace, look, strength, analysis],
  );

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !photo || view === "ai") return;
    const id = requestAnimationFrame(() => {
      draw(c, view === "original" ? null : (art?.canvas ?? null));
      // On-screen guide only: never part of a download or a render.
      if (quad && view === "preview") {
        const ctx = c.getContext("2d")!;
        const u = Math.max(1, photo.w / 520);
        const on = touching || limited;
        ctx.save();
        ctx.strokeStyle = on ? "rgba(235,52,40,0.95)" : "rgba(235,52,40,0.32)";
        ctx.lineWidth = on ? 2.4 * u : 1.2 * u;
        ctx.lineJoin = "round";
        ctx.beginPath();
        quad.forEach((q, i) => (i ? ctx.lineTo(q.x * photo.w, q.y * photo.h) : ctx.moveTo(q.x * photo.w, q.y * photo.h)));
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [draw, art, photo, view, quad, touching, limited]);

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setMsg(null);
    try {
      const p = await preparePhoto(file);
      setMine(p);
      setClean(null);
      await usePhoto(p);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  // Show a cup picture (the customer's photo or the clean redraw) and find the cup in it.
  async function usePhoto(p: Photo) {
    try {
      setPhoto(p);
      setAnalysis(null);
      setAi(null);
      setView("preview");
      setFinding(true);
      try {
        const a = found.current.get(p.url) ?? ((await authed("analyze", { photo: p.url })) as Analysis);
        found.current.set(p.url, a);
        if (a.found && a.body.w > 0.05 && a.body.h > 0.05) {
          setAnalysis(a);
          const z = a.safe ?? a.body;
          const o = a.outline;
          setPlace((s) => ({ ...s, cx: o ? (o.tl.x + o.tr.x + o.br.x + o.bl.x) / 4 : z.x + z.w / 2, cy: o ? (o.tl.y + o.tr.y + o.br.y + o.bl.y) / 4 : z.y + z.h / 2, size: Math.min(0.8, z.h * 0.7) }));
          if (a.note) setMsg({ kind: "info", text: a.note });
        } else {
          setMsg({ kind: "info", text: "Couldn't find the cup on its own. Drag the design into place and set the curve by hand." });
        }
      } catch (e) {
        setMsg({ kind: "info", text: `${(e as Error).message} You can still place the design by hand.` });
      } finally {
        setFinding(false);
      }
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  async function redrawCup() {
    if (!photo) return;
    setBusy("cup");
    setMsg(null);
    try {
      const j = await authed("redraw", { photo: (mine ?? photo).url });
      const url = `data:image/jpeg;base64,${j.jpg}`;
      const img = await loadImage(url);
      const c: Photo = { img, w: img.naturalWidth, h: img.naturalHeight, url };
      setClean(c);
      await usePhoto(c);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }
  // Switch between the customer's photo and the clean graphic (free: nothing is redrawn).
  async function show(p: Photo | null) {
    if (!p || p === photo) return;
    setMsg(null);
    await usePhoto(p);
  }

  async function onArtFile(file: File | undefined) {
    if (!file) return;
    setMsg(null);
    try {
      const url = await readFile(file);
      setSource({ img: await loadImage(url), url, name: file.name });
      setMode("image");
      setDir("flat");
      setFine(0);
      if (analysis?.found) setPlace((s) => ({ ...s, size: Math.min(0.6, ((analysis.body.w * (photo?.w ?? 1)) / (photo?.h ?? 1)) * 0.6) }));
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  async function laserize() {
    if (!source) return;
    setBusy("laser");
    setMsg(null);
    try {
      const k = Math.min(1, 1024 / Math.max(source.img.naturalWidth, source.img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(source.img.naturalWidth * k);
      c.height = Math.round(source.img.naturalHeight * k);
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(source.img, 0, 0, c.width, c.height);
      const j = await authed("laserize", { image: c.toDataURL("image/jpeg", 0.9) });
      const url = `data:image/png;base64,${j.png}`;
      setSource({ img: await loadImage(url), url, name: `${source.name.replace(/\.[^.]+$/, "")}-laser.png` });
      setInvert(false);
      setThreshold(0.55);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function render() {
    if (!photo || !art) return;
    setBusy("render");
    setMsg(null);
    try {
      const c = document.createElement("canvas");
      draw(c, art.canvas);
      const j = await authed("render", {
        photo: photo.url,
        preview: c.toDataURL("image/jpeg", 0.88),
        artwork: artOnWhite(art.canvas).toDataURL("image/png"),
        finish: analysis?.found ? `${analysis.colorName} ${analysis.finish}` : undefined,
        look: look === "steel" ? "the coating is removed so bare silver stainless steel shows through" : look === "frost" ? "a white frosted etch" : "a dark charcoal anneal mark on bare stainless steel",
      });
      setAi({ url: `data:image/png;base64,${j.png}`, key: designKey });
      setView("ai");
      // A realistic render costs a cup, so it is kept automatically.
      loadImage(`data:image/png;base64,${j.png}`)
        .then((img) => {
          const k = document.createElement("canvas");
          k.width = img.naturalWidth;
          k.height = img.naturalHeight;
          k.getContext("2d")!.drawImage(img, 0, 0);
          return keep(k.toDataURL("image/jpeg", 0.9), designName(), "realistic", true);
        })
        .catch(() => {});
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  // ------------------------------------------------------------ downloads
  const details = (name: string): [string, string][] => [
    [mode === "text" ? "Text, exactly as it will be engraved" : "Artwork", mode === "text" ? name : (source?.name ?? "")],
    ...(mode === "text" ? ([["Lettering", FONTS.find((f) => f.id === fontId)!.name]] as [string, string][]) : []),
    ["Direction", dir === "flat" ? "Across the cup" : dir === "up" ? "Up the cup, reads bottom to top" : "Down the cup, reads top to bottom"],
    ["Engraving", LOOKS.find((l) => l.id === look)!.label],
    ["Date", new Date().toLocaleDateString()],
  ];

  async function filesFor(name: string, useAi: boolean): Promise<{ name: string; blob: Blob }[]> {
    const a = buildArt(name);
    if (!photo || !a) return [];
    const base = mode === "text" ? slug(name) : slug(source?.name.replace(/\.[^.]+$/, "") ?? "design");
    const c = document.createElement("canvas");
    let mock: CanvasImageSource = c;
    let mw = photo.w, mh = photo.h;
    if (useAi && ai) {
      const img = await loadImage(ai.url);
      mock = img;
      mw = img.naturalWidth;
      mh = img.naturalHeight;
      c.width = mw;
      c.height = mh;
      c.getContext("2d")!.drawImage(img, 0, 0);
    } else draw(c, a.canvas);
    const out = [
      { name: `${base}-mockup.png`, blob: await toBlob(c) },
      { name: `${base}-proof.png`, blob: await toBlob(approvalSheet(mock, mw, mh, details(name), "JM Media")) },
      { name: `${base}-artwork.png`, blob: await toBlob(a.canvas) },
    ];
    if (a.svg) out.push({ name: `${base}-artwork.svg`, blob: new Blob([a.svg], { type: "image/svg+xml" }) });
    return out;
  }

  /** Save an AI redraw (the clean cup graphic or the laser art) as its own picture. */
  async function saveRedraw(url: string, name: string) {
    try {
      const blob = await (await fetch(url)).blob();
      await save(blob, `${name}.${blob.type === "image/jpeg" ? "jpg" : "png"}`);
    } catch {
      setMsg({ kind: "error", text: "That picture couldn't be saved. Try again." });
    }
  }
  async function download(kind: "mockup" | "proof" | "artwork" | "svg" | "zip") {
    setMsg(null);
    try {
      if (kind === "zip") {
        setBusy("zip");
        const list = mode === "text" ? names : [current];
        const files: { name: string; blob: Blob }[] = [];
        for (const n of list) files.push(...(await filesFor(n, view === "ai" && !aiStale && n === current)));
        if (files.length) await save(await makeZip(files), `tumbler-mockups-${new Date().toISOString().slice(0, 10)}.zip`);
        return;
      }
      const files = await filesFor(current, view === "ai" && !aiStale);
      const f = files.find((x) => x.name.endsWith(kind === "svg" ? ".svg" : `-${kind}.png`));
      if (f) await save(f.blob, f.name);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy("");
    }
  }

  // ------------------------------------------------------------ drag to move
  const drag = useRef<{ x: number; y: number } | null>(null);
  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (view !== "preview" || !art) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  }
  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drag.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - drag.current.x) / r.width;
    const dy = (e.clientY - drag.current.y) / r.height;
    drag.current = { x: e.clientX, y: e.clientY };
    setPlace((s) => ({ ...s, cx: Math.min(1, Math.max(0, shown.current.cx + dx)), cy: Math.min(1, Math.max(0, shown.current.cy + dy)) }));
  }
  const nudge = (dx: number, dy: number) => setPlace((s) => ({ ...s, cx: Math.min(1, Math.max(0, shown.current.cx + dx)), cy: Math.min(1, Math.max(0, shown.current.cy + dy)) }));

  // Snap the design to a spot in the engravable area (or the cup / photo when no area was found).
  function snap(col: -1 | 0 | 1, row: -1 | 0 | 1) {
    if (!photo) return;
    if (quad) {
      // Aim at that spot of the outline; the fit above pulls the design just far enough inside.
      const u = (col + 1) / 2, v = (row + 1) / 2;
      const top = { x: quad[0].x + (quad[1].x - quad[0].x) * u, y: quad[0].y + (quad[1].y - quad[0].y) * u };
      const bottom = { x: quad[3].x + (quad[2].x - quad[3].x) * u, y: quad[3].y + (quad[2].y - quad[3].y) * u };
      setPlace((s) => ({ ...s, cx: top.x + (bottom.x - top.x) * v, cy: top.y + (bottom.y - top.y) * v }));
      return;
    }
    const r = analysis?.found ? analysis.body : { x: 0.08, y: 0.08, w: 0.84, h: 0.84 };
    const p = shown.current;
    const rad = (p.angle * Math.PI) / 180;
    const ratio = art ? art.canvas.height / art.canvas.width : 0.3;
    const hw = Math.min(r.w, (p.size * (Math.abs(Math.cos(rad)) + ratio * Math.abs(Math.sin(rad))) * photo.h) / photo.w) / 2;
    const hh = Math.min(r.h, p.size * (Math.abs(Math.sin(rad)) + ratio * Math.abs(Math.cos(rad)))) / 2;
    const cx = col < 0 ? r.x + hw : col > 0 ? r.x + r.w - hw : r.x + r.w / 2;
    const cy = row < 0 ? r.y + hh : row > 0 ? r.y + r.h - hh : r.y + r.h / 2;
    setPlace((s) => ({ ...s, cx, cy }));
  }

  const canRender = !!photo && !!art && !busy && rendersLeft !== 0;
  const missing = art && "missing" in art && art.missing?.length ? art.missing : null;

  const actions = (
            <div className={card}>
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={render} disabled={!canRender} className={primary}>
                  {busy === "render" ? "Rendering, about a minute…" : "Make a realistic render"}
                </button>
                <p className={hint}>
                  {rendersLeft === 0 ? "Today's AI cups are used up. Previews and downloads still work, and the count resets tomorrow." : `The preview is instant and free. A realistic render is a photo-quality version and uses 1 AI cup${rendersLeft != null && account?.plan !== "owner" ? `; ${rendersLeft} left today` : ""}.`}
                </p>
              </div>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
                <button className={btn} disabled={!photo || !art || !!libBusy} onClick={saveCurrent}>
                  {libBusy === "save" ? "Saving…" : "Save to library"}
                </button>
                <button className={btn} disabled={!photo || !art} onClick={() => download("mockup")}>Save mockup</button>
                <button className={btn} disabled={!photo || !art} onClick={() => download("proof")}>Save proof sheet</button>
                <button className={btn} disabled={!photo || !art} onClick={() => download("artwork")}>Save artwork (PNG)</button>
                <button className={btn} disabled={!photo || !art?.svg} onClick={() => download("svg")}>Save artwork (SVG)</button>
                <button className={btn} disabled={!photo || !art || !!busy} onClick={() => download("zip")}>
                  {busy === "zip" ? "Packing…" : mode === "text" && names.length > 1 ? `Save all ${names.length} names (ZIP)` : "Save everything (ZIP)"}
                </button>
              </div>
              {mode === "image" && <p className={`${hint} mt-2`}>SVG artwork is available for text. Logos save as PNG.</p>}
            </div>
  );
  const libraryBlock = (
      <section className={card}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-bold">Library</h2>
          {library && library.items.length > 0 && (
            <span className="text-sm tabular-nums text-muted">
              {library.items.length} of {library.max}
            </span>
          )}
        </div>
        {!library ? (
          <p className={`${hint} mt-1`}>Loading your saved mockups…</p>
        ) : library.items.length === 0 ? (
          <p className={`${hint} mt-1`}>Nothing saved yet. Press &quot;Save to library&quot; to keep a mockup here; realistic renders are kept automatically. Saved mockups stay with your account on any device.</p>
        ) : (
          <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {library.items.map((it) => (
              <li key={it.id} className="rounded-md border border-line bg-white p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={it.thumb} alt={`${it.name}, ${it.kind === "realistic" ? "realistic render" : "preview"}`} className="mx-auto h-36 w-auto max-w-full rounded-sm object-contain" />
                <p className="mt-2 truncate text-sm font-semibold">{it.name}</p>
                <p className="text-xs text-muted">
                  {it.kind === "realistic" ? "Realistic" : "Preview"}, {new Date(it.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  <button className="rounded border border-line px-2 py-1 text-xs font-semibold hover:border-ink disabled:opacity-50" disabled={libBusy === it.id} onClick={() => downloadSaved(it)}>
                    Download
                  </button>
                  <button
                    className={`rounded border px-2 py-1 text-xs font-semibold disabled:opacity-50 ${confirmDelete === it.id ? "border-red-700 bg-red-700 text-white" : "border-line hover:border-ink"}`}
                    disabled={libBusy === it.id}
                    onClick={() => deleteSaved(it)}
                    onBlur={() => setConfirmDelete("")}
                  >
                    {confirmDelete === it.id ? "Delete for good?" : "Delete"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
  );

  return (
    <main className="mx-auto max-w-[1280px] px-4 pb-16 pt-5 max-lg:flex max-lg:h-dvh max-lg:flex-col max-lg:overflow-hidden max-lg:px-2 max-lg:pb-0 max-lg:pt-2">
      <header className="flex shrink-0 items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-bold leading-tight lg:text-2xl">Tumbler mockup studio</h1>
          <p className={`${hint} max-lg:hidden`}>Laser engraving previews, one tone, no color.</p>
        </div>
        <div className="flex items-center gap-2 lg:gap-3">
          {account && (
            <div className="text-right">
              <p className="text-sm font-bold leading-tight">{account.name}</p>
              <p className="text-xs text-muted max-lg:hidden">{account.plan === "trial" ? (account.trialEnds ? `Free trial until ${niceDate(account.trialEnds)}` : "Free trial") : account.plan === "paid" ? `${account.dailyLimit} cups a day` : "Owner"}</p>
            </div>
          )}
          <button onClick={onSignOut} className={`${btn} whitespace-nowrap max-lg:px-2 max-lg:py-1 max-lg:text-xs`}>
            Sign out
          </button>
        </div>
      </header>
      {account?.plan === "trial" && (
        <p className="mt-3 rounded-md border border-line bg-panel px-3 py-2 text-sm max-lg:hidden">
          Your trial includes {account.dailyLimit} AI cups a day{account.trialEnds ? ` until ${niceDate(account.trialEnds)}` : ""}; {account.rendersLeft} left today. Want {account.paidLimit} a day? It&apos;s {account.paidPrice}: text JM Media at 281-344-1772 or email purchasing@buyjmmedia.com.
        </p>
      )}

      <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 lg:mt-5 lg:grid lg:grid-cols-[380px_1fr] lg:gap-5">
        {/* ------------------------------------------------ settings */}
        <div className="order-2 min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pb-3 lg:order-1 lg:overflow-visible lg:pb-0">
          {photo && (
            <section className={`${card} ${only(tab === "cup")}`}>
              <h2 className="text-lg font-bold max-lg:sr-only">Cup photo</h2>
              <label className={`${btn} inline-block cursor-pointer lg:mt-3`}>
                Use a different photo
                <input type="file" accept="image/*" className="sr-only" onChange={(e) => onPhoto(e.target.files?.[0])} />
              </label>
              {finding && <p className={`${hint} mt-2`}>Finding the cup…</p>}
              <div className="mt-4 border-t border-line pt-4">
                <p className="text-sm font-semibold">Photo not looking great?</p>
                <p className={hint}>Redraw the cup as a clean graphic on a white background: same cup, same color, no clutter.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button onClick={redrawCup} disabled={!!busy || finding || rendersLeft === 0} className={btn}>
                    {busy === "cup" ? "Redrawing, about a minute…" : clean ? "Redraw it again" : "Redraw as a clean graphic"}
                  </button>
                  {clean && (
                    <button onClick={() => saveRedraw(clean.url, "cup-clean-graphic")} className={btn}>
                      Save clean graphic
                    </button>
                  )}
                </div>
                <p className={`${hint} mt-1`}>Uses 1 AI cup.</p>
                {clean && mine && (
                  <div className="mt-3">
                    <span className={label}>Showing</span>
                    <div className="mt-1 grid grid-cols-2 gap-2" role="group" aria-label="Which cup picture">
                      <button className={seg(photo === mine)} aria-pressed={photo === mine} disabled={!!busy || finding} onClick={() => show(mine)}>
                        My photo
                      </button>
                      <button className={seg(photo === clean)} aria-pressed={photo === clean} disabled={!!busy || finding} onClick={() => show(clean)}>
                        Clean graphic
                      </button>
                    </div>
                    <p className={`${hint} mt-1`}>Switching back and forth is free.</p>
                  </div>
                )}
              </div>
            </section>
          )}

          <section className={`${card} ${only(tab === "design")}`}>
            <h2 className="text-lg font-bold max-lg:sr-only">What goes on it</h2>
            <div className="grid grid-cols-2 gap-2 lg:mt-3" role="group" aria-label="Design type">
              <button className={seg(mode === "text")} aria-pressed={mode === "text"} onClick={() => { setMode("text"); setDir("up"); }}>
                Text
              </button>
              <button className={seg(mode === "image")} aria-pressed={mode === "image"} onClick={() => { setMode("image"); setDir("flat"); }}>
                Logo or picture
              </button>
            </div>

            {mode === "text" ? (
              <div className="mt-2 space-y-2 lg:mt-4 lg:space-y-4">
                <div>
                  <label htmlFor="names" className={`${label} max-lg:sr-only`}>
                    Text
                  </label>
                  <textarea
                    id="names"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    rows={2}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    placeholder="Maria"
                    className="mt-1 w-full rounded-md border border-line bg-white px-3 py-2 text-base"
                  />
                  <p className={`${hint} max-lg:hidden`}>Engraved exactly as typed, capitals and all. Put each name on its own line to make one cup per name.</p>
                  <p className="text-xs text-muted lg:hidden">Engraved exactly as typed. One name per line makes one cup per name.</p>
                  {missing && (
                    <p role="alert" className="mt-1 text-sm font-semibold text-red-700">
                      This lettering style doesn&apos;t have: {missing.join(" ")}. Pick another style or remove it.
                    </p>
                  )}
                </div>
                <div>
                  <span className={`${label} max-lg:sr-only`}>Lettering style</span>
                  <div className="mt-1 grid grid-cols-2 gap-2 max-lg:-mx-1 max-lg:mt-0 max-lg:flex max-lg:overflow-x-auto max-lg:px-1 max-lg:py-1 max-lg:[&>button]:w-32 max-lg:[&>button]:shrink-0">
                    {FONTS.map((f) => (
                      <button key={f.id} onClick={() => setFontId(f.id)} aria-pressed={fontId === f.id} className={`rounded-md border bg-white px-2 pb-1.5 pt-2 text-left ${fontId === f.id ? "border-laser ring-2 ring-laser" : "border-line hover:border-ink"}`}>
                        <span className="block truncate text-2xl leading-8 text-ink" style={{ fontFamily: `"ts-${f.id}"` }}>
                          {current || "Maria"}
                        </span>
                        <span className="text-xs text-muted">{f.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <Slider id="spacing" label="Letter spacing" min={-0.02} max={0.3} step={0.01} value={spacing} onChange={setSpacing} />
              </div>
            ) : (
              <div className="mt-3 space-y-3 lg:mt-4 lg:space-y-4">
                <div>
                  <label className={`${btn} inline-block cursor-pointer`}>
                    {source ? "Use a different file" : "Choose a logo or picture"}
                    <input type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="sr-only" onChange={(e) => onArtFile(e.target.files?.[0])} />
                  </label>
                  <p className={`${hint} mt-2`}>Black and white art works best. Dark areas are what the laser engraves.</p>
                </div>
                {source && (
                  <>
                    <Slider id="threshold" label="How much gets engraved" min={0.1} max={0.95} step={0.01} value={threshold} onChange={setThreshold} />
                    <label className="flex items-center gap-2 text-sm font-semibold">
                      <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} className="h-4 w-4 accent-[var(--color-laser)]" />
                      Swap: engrave the light areas instead
                    </label>
                    <div>
                      <button onClick={laserize} disabled={!!busy || rendersLeft === 0} className={btn}>
                        {busy === "laser" ? "Redrawing, about a minute…" : "Redraw as clean laser art"}
                      </button>
                      {source.name.endsWith("-laser.png") && (
                        <button onClick={() => saveRedraw(source.url, slug(source.name.replace(/\.png$/, "")))} className={`${btn} ml-2`}>
                          Save laser art
                        </button>
                      )}
                      <p className={`${hint} mt-1`}>For photos and busy pictures. Uses 1 AI cup.</p>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          <section className={`${card} ${only(tab === "place")}`}>
            <h2 className="text-lg font-bold max-lg:sr-only">Placement</h2>
            <p className={`${hint} max-lg:hidden`}>Drag the design on the photo to move it.{safe ? " It stays inside the red outline, the area that can be engraved on this cup." : ""}</p>
            <div className="grid grid-cols-3 gap-2 max-lg:[&>button]:px-1 max-lg:[&>button]:py-1.5 max-lg:[&>button]:text-xs lg:mt-3" role="group" aria-label="Direction">
              {(
                [
                  ["up", "Up the cup"],
                  ["down", "Down the cup"],
                  ["flat", "Across"],
                ] as [Direction, string][]
              ).map(([d, l]) => (
                <button key={d} className={seg(dir === d)} aria-pressed={dir === d} onClick={() => { setDir(d); setFine(0); }}>
                  {l}
                </button>
              ))}
            </div>
            <div className="mt-2 space-y-2 lg:mt-4 lg:space-y-4">
              <Slider id="size" label="Size" min={0.04} max={0.95} step={0.005} value={place.size} onChange={(v) => setPlace((s) => ({ ...s, size: v }))} />
              <Slider id="fine" label="Tilt" min={-20} max={20} step={0.5} value={fine} onChange={setFine} suffix="°" />
              <Slider id="curve" label="Wrap around the cup" min={0} max={1.6} step={0.02} value={place.curve} onChange={(v) => setPlace((s) => ({ ...s, curve: v }))} />
              <div className="flex items-start gap-4 max-lg:justify-around">
                <div className="max-lg:flex max-lg:items-center max-lg:gap-2 max-lg:[&_button]:h-8">
                  <span className={`${label} max-lg:text-xs`}>Snap to</span>
                  <div className="mt-1 grid w-[132px] grid-cols-3 gap-1 rounded-md border border-line bg-white p-1 max-lg:mt-0 max-lg:w-[112px]" role="group" aria-label="Snap the design to a spot">
                    {([-1, 0, 1] as const).flatMap((row) =>
                      ([-1, 0, 1] as const).map((col) => {
                        const name = row === 0 && col === 0 ? "Center" : `${row < 0 ? "Top" : row > 0 ? "Bottom" : "Middle"} ${col < 0 ? "left" : col > 0 ? "right" : "center"}`;
                        return (
                          <button key={name} title={name} aria-label={name} disabled={!photo || !art} onClick={() => snap(col, row)} className="grid h-10 place-items-center rounded hover:bg-steel disabled:opacity-40">
                            <span aria-hidden className={`block rounded-full bg-ink ${row === 0 && col === 0 ? "h-3 w-3" : "h-2 w-2"}`} />
                          </button>
                        );
                      }),
                    )}
                  </div>
                </div>
                <p className={`${hint} pt-6 max-lg:hidden`}>The middle dot centers the design on the cup. The others put it at the top, bottom or a corner of the engravable area.</p>
                <div className="flex items-center gap-2 lg:hidden">
                  <span className={`${label} text-xs`}>Nudge</span>
                  <div className="grid w-[112px] grid-cols-3 gap-1 p-1">
                    <span />
                    <button className={`${btn} h-8 px-0 py-0`} aria-label="Move up" onClick={() => nudge(0, -0.004)}>↑</button>
                    <span />
                    <button className={`${btn} h-8 px-0 py-0`} aria-label="Move left" onClick={() => nudge(-0.004, 0)}>←</button>
                    <span />
                    <button className={`${btn} h-8 px-0 py-0`} aria-label="Move right" onClick={() => nudge(0.004, 0)}>→</button>
                    <span />
                    <button className={`${btn} h-8 px-0 py-0`} aria-label="Move down" onClick={() => nudge(0, 0.004)}>↓</button>
                    <span />
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 max-lg:hidden">
                <span className="text-sm font-semibold">Nudge</span>
                <button className={btn} aria-label="Move left" onClick={() => nudge(-0.004, 0)}>←</button>
                <button className={btn} aria-label="Move right" onClick={() => nudge(0.004, 0)}>→</button>
                <button className={btn} aria-label="Move up" onClick={() => nudge(0, -0.004)}>↑</button>
                <button className={btn} aria-label="Move down" onClick={() => nudge(0, 0.004)}>↓</button>
              </div>
            </div>
          </section>

          <div className={`space-y-4 lg:hidden ${only(tab === "save")}`}>
            {actions}
            {libraryBlock}
          </div>
        </div>

        {/* ------------------------------------------------ preview */}
        <div className="order-1 shrink-0 lg:order-2">
          <div className="lg:sticky lg:top-4">
            <div className={full ? "fixed inset-0 z-50 flex flex-col bg-panel p-2" : `${card} relative p-2 lg:p-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-2 max-lg:gap-1 max-lg:[&>button]:px-2 max-lg:[&>button]:py-1 max-lg:[&>button]:text-xs" role="group" aria-label="View">
                  <button className={seg(view === "preview")} aria-pressed={view === "preview"} onClick={() => setView("preview")}>
                    Preview
                  </button>
                  <button className={seg(view === "ai")} aria-pressed={view === "ai"} disabled={!ai} onClick={() => setView("ai")} style={!ai ? { opacity: 0.5 } : undefined}>
                    Realistic
                  </button>
                  <button className={seg(view === "original")} aria-pressed={view === "original"} disabled={!photo} onClick={() => setView("original")}>
                    Original
                  </button>
                  {photo && (
                    <button className={seg(full)} aria-pressed={full} onClick={() => setFull((f) => !f)}>
                      {full ? "Exit full screen" : "Full screen"}
                    </button>
                  )}
                </div>
                {mode === "text" && names.length > 1 && (
                  <div className="flex max-w-full gap-1 overflow-x-auto" role="group" aria-label="Which name">
                    {names.map((n, i) => (
                      <button key={`${n}-${i}`} onClick={() => setActive(i)} aria-pressed={n === current && i === Math.min(active, names.length - 1)} className={`whitespace-nowrap rounded-full border px-3 py-1 text-sm ${i === Math.min(active, names.length - 1) ? "border-ink bg-ink text-white" : "border-line bg-white"}`}>
                        {n}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className={`mt-1.5 grid place-items-center overflow-hidden rounded-md bg-steel ${full ? "min-h-0 flex-1" : "min-h-[30dvh] lg:mt-3 lg:min-h-[340px]"}`}>
                {!photo ? (
                  <label className="grid cursor-pointer place-items-center gap-3 p-4 text-center lg:p-10">
                    <span className="text-lg font-bold">Start with a photo of the cup</span>
                    <span className={hint}>A straight-on photo with the cup upright works best. Then add a name or a logo and see it engraved.</span>
                    <span className={primary}>Choose a photo</span>
                    <input type="file" accept="image/*" className="sr-only" onChange={(e) => onPhoto(e.target.files?.[0])} />
                  </label>
                ) : view === "ai" && ai ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={ai.url} alt="Realistic render of the engraved cup" className={`w-auto max-w-full ${full ? "max-h-[calc(100dvh-7.5rem)]" : "max-h-[30dvh] lg:max-h-[78dvh]"}`} />
                ) : (
                  <canvas
                    ref={canvasRef}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={() => (drag.current = null)}
                    onPointerCancel={() => (drag.current = null)}
                    aria-label="Cup preview. Drag to move the design."
                    className={`w-auto max-w-full touch-none ${full ? "max-h-[calc(100dvh-7.5rem)]" : "max-h-[30dvh] lg:max-h-[78dvh]"} ${view === "preview" && art ? "cursor-move" : ""}`}
                  />
                )}
              </div>

              {full && (
                <div className="mt-2 flex shrink-0 items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <Slider id="size-full" label="Size" min={0.04} max={0.95} step={0.005} value={place.size} onChange={(v) => setPlace((s) => ({ ...s, size: v }))} />
                  </div>
                  <button className={primary} onClick={() => setFull(false)}>
                    Done
                  </button>
                </div>
              )}
              {view === "ai" && aiStale && !full && <p className="mt-2 text-sm font-semibold text-amber-800">You changed the design after this render. Downloads use the instant preview until you render again.</p>}
              {msg && (
                <p role={msg.kind === "error" ? "alert" : "status"} onClick={() => setMsg(null)} className={`mt-2 text-sm max-lg:absolute max-lg:inset-x-3 max-lg:bottom-3 ${full ? "max-lg:bottom-16" : ""} max-lg:line-clamp-2 max-lg:rounded max-lg:bg-white/90 max-lg:px-2 max-lg:py-1 max-lg:text-xs ${msg.kind === "error" ? "font-semibold text-red-700" : "text-muted"}`}>
                  {msg.text}
                </p>
              )}
            </div>

            <div className="mt-2 grid grid-cols-4 gap-1 lg:hidden" role="group" aria-label="Settings">
              {TABS.map(([t, l]) => (
                <button key={t} className={`${seg(tab === t)} px-1 py-1.5 max-[360px]:text-xs`} aria-pressed={tab === t} disabled={t === "cup" && !photo} style={t === "cup" && !photo ? { opacity: 0.5 } : undefined} onClick={() => setTab(t)}>
                  {l}
                </button>
              ))}
            </div>
            <div className="mt-4 max-lg:hidden">{actions}</div>
          </div>
        </div>
      </div>
      <div className="mt-5 max-lg:hidden">{libraryBlock}</div>
    </main>
  );
}

function Slider({ id, label: l, min, max, step, value, onChange, suffix }: { id: string; label: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <div className="max-lg:flex max-lg:items-center max-lg:gap-3">
      <div className="flex items-baseline justify-between max-lg:w-24 max-lg:shrink-0 max-lg:flex-col max-lg:[&>label]:text-xs">
        <label htmlFor={id} className={label}>
          {l}
        </label>
        {suffix && <span className="text-sm tabular-nums text-muted">{value}{suffix}</span>}
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}
