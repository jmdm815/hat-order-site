"use client";

import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useCallback, useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// JM Remote on the phone: pair (code on the Mac + passkey), sign in with
// Face ID, then see and control the Mac's screen over a direct, encrypted
// WebRTC connection. The server only passes the connection setup between the
// two; video and taps go straight between phone and Mac.
//
// Taps: tap = click, double tap = double-click, press and hold = right-click.
// Drag: tap Drag then slide, or (trackpad mode) double-tap and slide on the second tap.
// Drag the edge strip to scroll the Mac. Pinch-free zoom with − / +.
// ---------------------------------------------------------------------------

type Status = {
  paired: boolean;
  signedIn: boolean;
  device: string | null;
  mac: { online: boolean; screen: { w: number; h: number } | null } | null;
  iceServers: RTCIceServer[] | null;
};

async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data as T;
}

function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
      </span>
      JM Remote
    </div>
  );
}

export default function RemoteApp() {
  const [status, setStatus] = useState<Status | null>(null);
  const [view, setView] = useState<"home" | "pair" | "viewer">("home");
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; }, [view]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<Status>("/api/remote/status"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't reach JM Remote.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of server status
    refresh();
    const t = setInterval(() => { if (document.visibilityState === "visible" && viewRef.current !== "viewer") refresh(); }, 8000);
    return () => clearInterval(t);
  }, [refresh]);

  async function signIn() {
    setBusy(true);
    setError("");
    try {
      const { options } = await api<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>("/api/remote/login/options", {});
      const response = await startAuthentication({ optionsJSON: options });
      await api("/api/remote/login/verify", { response });
      await refresh();
    } catch (e) {
      setError(e instanceof Error && e.name !== "NotAllowedError" ? e.message : "Sign-in was cancelled.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    await api("/api/remote/logout", {}).catch(() => {});
    await refresh();
  }

  if (view === "viewer" && status?.signedIn) {
    return <Viewer iceServers={status.iceServers ?? []} screen={status.mac?.screen ?? null} onClose={() => { setView("home"); refresh(); }} />;
  }
  if (view === "pair" || (status && !status.paired)) {
    return <Pair onDone={async () => { setView("home"); await refresh(); }} onCancel={status?.paired ? () => setView("home") : undefined} />;
  }

  return (
    <main className="screen">
      <Brand />
      {!status ? (
        <div className="card"><p>Loading…</p></div>
      ) : !status.signedIn ? (
        <div className="card">
          <h1>Sign in</h1>
          <p>Use Face ID or Touch ID on this phone.</p>
          <button className="btn" onClick={signIn} disabled={busy}>{busy ? "Waiting for Face ID…" : "Sign in with Face ID"}</button>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn secondary" onClick={() => setView("pair")}>Pair this phone</button>
        </div>
      ) : (
        <div className="card">
          <h1>Mac mini</h1>
          <div className="status">
            <span className={`dot ${status.mac?.online ? "on" : "off"}`} aria-hidden="true" />
            {status.mac?.online ? "Online and ready" : "Offline: make sure it's awake and JM Remote is running"}
          </div>
          <button className="btn" onClick={() => setView("viewer")} disabled={!status.mac?.online}>Connect to Mac</button>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn secondary" onClick={signOut}>Sign out</button>
        </div>
      )}
      <p className="fine">Private to JM Media. Only phones paired at the Mac can sign in.</p>
    </main>
  );
}

// ---------------------------------------------------------------------------
function Pair({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function pair(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { options } = await api<{ options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>("/api/remote/pair/options", { code });
      const response = await startRegistration({ optionsJSON: options });
      await api("/api/remote/pair/verify", { response, name: name || "iPhone" });
      onDone();
    } catch (err) {
      setError(err instanceof Error && err.name !== "NotAllowedError" ? err.message : "Pairing was cancelled.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="screen">
      <Brand />
      <form className="card" onSubmit={pair}>
        <h1>Pair this phone</h1>
        <p>On the Mac mini, open JM Remote and click <b>Pair a phone</b>. Enter the 6-digit code it shows.</p>
        <label className="field">
          Code from the Mac
          <input className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />
        </label>
        <label className="field">
          Name this phone
          <input placeholder="Jhairson's iPhone" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn" type="submit" disabled={busy || code.length !== 6}>{busy ? "Creating passkey…" : "Pair with Face ID"}</button>
        {error && <p className="error" role="alert">{error}</p>}
        {onCancel && <button type="button" className="btn secondary" onClick={onCancel}>Back</button>}
      </form>
      <p className="fine">Pairing creates a passkey on this phone. You&apos;ll use Face ID to sign in after that.</p>
    </main>
  );
}

// ---------------------------------------------------------------------------
type InputMsg =
  | { t: "move"; x: number; y: number }
  | { t: "click"; x: number; y: number; b: "left" | "right"; n: 1 | 2 }
  | { t: "down"; x: number; y: number }
  | { t: "drag"; x: number; y: number }
  | { t: "up"; x: number; y: number }
  | { t: "scroll"; x: number; y: number; dy: number }
  | { t: "type"; text: string }
  | { t: "key"; k: string; mods?: string[] }
  | { t: "ping" }
  | { t: "bye" }
  | { t: "windows" }
  | { t: "pick"; id: number | null };

type MacWindow = { id: number; app: string; title: string; img: string };

function Viewer({ iceServers: initialIce, screen, onClose }: { iceServers: RTCIceServer[]; screen: { w: number; h: number } | null; onClose: () => void }) {
  // Keep the first list: a new array would restart the connection.
  const [iceServers] = useState(initialIce);
  const [attempt, setAttempt] = useState(0);
  const retries = useRef(0);
  const [mode, setMode] = useState<"trackpad" | "touch">("trackpad");
  const [dragArmed, setDragArmed] = useState(false); // the Drag button: the next touch holds the mouse button down
  const held = useRef(false); // the Mac's mouse button is down right now
  const cursor = useRef({ x: 0.5, y: 0.5 });
  const [cursorPos, setCursorPos] = useState({ x: 0.5, y: 0.5 });
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const [phase, setPhase] = useState<"connecting" | "live" | "ended">("connecting");
  const [message, setMessage] = useState("Asking your Mac to share its screen…");
  const [zoom, setZoom] = useState(1);
  const [stageW, setStageW] = useState(390);
  const [stageH, setStageH] = useState(600);
  const [kbd, setKbd] = useState(false);
  const [text, setText] = useState("");
  const [toast, setToast] = useState("");
  const [aspect, setAspect] = useState(screen ? screen.w / screen.h : 16 / 10);
  const [showWins, setShowWins] = useState(false);
  const [wins, setWins] = useState<MacWindow[]>([]);
  const [winsLoading, setWinsLoading] = useState(false);
  const [view, setView] = useState<{ id: number | null; title: string }>({ id: null, title: "Whole screen" });

  const send = useCallback((m: InputMsg) => {
    const dc = dcRef.current;
    if (dc && dc.readyState === "open") dc.send(JSON.stringify(m));
  }, []);

  const flash = (t: string) => {
    setToast(t);
    setTimeout(() => setToast(""), 900);
  };

  // ---- connect
  useEffect(() => {
    let cancelled = false;
    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;
    pc.addTransceiver("video", { direction: "recvonly" });
    const dc = pc.createDataChannel("input", { ordered: true });
    dcRef.current = dc;
    const ping = setInterval(() => send({ t: "ping" }), 10_000);
    dc.onopen = () => { retries.current = 0; send({ t: "move", ...cursor.current }); };
    // Replies from the Mac: the window list and which view is showing.
    dc.onmessage = (m) => {
      if (typeof m.data !== "string") return;
      let r: { re?: string; id?: number | null; app?: string; title?: string; img?: string; current?: number | null; error?: string };
      try { r = JSON.parse(m.data); } catch { return; }
      if (r.re === "win" && typeof r.id === "number") {
        const w: MacWindow = { id: r.id, app: String(r.app || ""), title: String(r.title || ""), img: typeof r.img === "string" && r.img.startsWith("data:image/jpeg;base64,") ? r.img : "" };
        setWins((list) => [...list.filter((x) => x.id !== w.id), w]);
      } else if (r.re === "wins-done") {
        setWinsLoading(false);
      } else if (r.re === "view") {
        setView({ id: typeof r.id === "number" ? r.id : null, title: typeof r.title === "string" ? r.title : "Whole screen" });
        if (r.error) flash(r.error);
      }
    };
    // A dropped connection reconnects on its own, up to 3 times in a row.
    let dropped = false;
    const drop = (why: string) => {
      if (cancelled || dropped) return;
      dropped = true;
      if (retries.current < 3) {
        retries.current += 1;
        setPhase("connecting");
        setMessage("Connection dropped. Reconnecting…");
        setTimeout(() => { if (!cancelled) setAttempt((a) => a + 1); }, 1200);
      } else {
        setPhase("ended");
        setMessage(why);
      }
    };
    dc.onclose = () => drop("The connection ended.");

    pc.ontrack = (ev) => {
      const v = videoRef.current;
      if (!v) return;
      v.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
      v.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setPhase("live");
      if (pc.connectionState === "failed") drop("Couldn't connect to the Mac directly. Check that both have internet and try again.");
      if (pc.connectionState === "disconnected") setMessage("Connection dropped. Reconnecting…");
    };

    (async () => {
      try {
        await pc.setLocalDescription(await pc.createOffer());
        // Send the offer once the network paths are known (or after 3 s).
        await new Promise<void>((resolve) => {
          if (pc.iceGatheringState === "complete") return resolve();
          const t = setTimeout(resolve, 3000);
          pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
        });
        const { sid } = await api<{ sid: string }>("/api/remote/session/connect", { offer: pc.localDescription });
        setMessage("Waiting for your Mac to answer…");
        const until = Date.now() + 45_000;
        while (!cancelled && Date.now() < until) {
          const a = await api<{ waiting?: boolean; answer?: RTCSessionDescriptionInit; error?: string }>(`/api/remote/session/answer?sid=${sid}`);
          if (a.error) throw new Error(a.error);
          if (a.answer) {
            await pc.setRemoteDescription(a.answer);
            setMessage("Connecting…");
            return;
          }
          await new Promise((r) => setTimeout(r, 900));
        }
        if (!cancelled) throw new Error("Your Mac didn't answer. Make sure JM Remote is running on it.");
      } catch (e) {
        if (!cancelled) { setPhase("ended"); setMessage(e instanceof Error ? e.message : "Couldn't connect."); }
      }
    })();

    return () => {
      cancelled = true;
      clearInterval(ping);
      try { if (dc.readyState === "open") dc.send(JSON.stringify({ t: "bye" })); } catch { /* closing */ }
      pc.close();
    };
  }, [iceServers, send, attempt]);

  // ---- fit to width
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setStageW(el.clientWidth); setStageH(el.clientHeight); });
    ro.observe(el);
    setStageW(el.clientWidth);
    setStageH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // Fit the whole picture on screen (width or height, whichever runs out first), then zoom.
  const fitW = Math.max(100, Math.min(stageW, stageH > 0 ? stageH * aspect : stageW));
  const videoW = Math.round(fitW * zoom);
  const videoH = Math.round(videoW / aspect);

  // ---- taps → clicks
  const press = useRef<{ x: number; y: number; t: number; timer: ReturnType<typeof setTimeout> | null; moved: boolean; long: boolean; second: boolean } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);

  const norm = (clientX: number, clientY: number) => {
    const r = videoRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (clientY - r.top) / r.height)) };
  };

  // Trackpad mode: dragging moves the Mac pointer, a tap clicks where it is.
  const drag = useRef<{ x: number; y: number; t: number; sent: number } | null>(null);
  const keepCursorInView = (c: { x: number; y: number }) => {
    const st = stageRef.current, v = videoRef.current;
    if (!st || !v || zoom <= 1) return;
    const r = v.getBoundingClientRect(), sr = st.getBoundingClientRect();
    const px = r.left + c.x * r.width, py = r.top + c.y * r.height, pad = 40;
    if (px < sr.left + pad) st.scrollLeft -= sr.left + pad - px;
    if (px > sr.right - pad) st.scrollLeft += px - (sr.right - pad);
    if (py < sr.top + pad) st.scrollTop -= sr.top + pad - py;
    if (py > sr.bottom - pad) st.scrollTop += py - (sr.bottom - pad);
  };
  const where = (clientX: number, clientY: number) => (mode === "trackpad" ? { ...cursor.current } : norm(clientX, clientY));

  function onPointerDown(e: React.PointerEvent) {
    if (phase !== "live" || !e.isPrimary) return;
    const { clientX, clientY } = e;
    const prevTap = lastTap.current;
    // Second tap of a double tap in trackpad mode: sliding from here drags.
    const second = mode === "trackpad" && !!prevTap && Date.now() - prevTap.t < 350 && Math.hypot(clientX - prevTap.x, clientY - prevTap.y) < 30;
    if (mode === "trackpad" || dragArmed) {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = { x: clientX, y: clientY, t: Date.now(), sent: 0 };
    }
    if (dragArmed) {
      const p = where(clientX, clientY);
      if (mode === "touch") { cursor.current = { ...p }; setCursorPos(p); }
      send({ t: "down", ...p });
      held.current = true;
      navigator.vibrate?.(10);
      press.current = { x: clientX, y: clientY, t: Date.now(), timer: null, moved: false, long: false, second: false };
      return;
    }
    const timer = setTimeout(() => {
      if (!press.current || press.current.moved) return;
      press.current.long = true;
      const p = where(clientX, clientY);
      send({ t: "click", ...p, b: "right", n: 1 });
      navigator.vibrate?.(15);
      flash("Right-click");
    }, 550);
    press.current = { x: clientX, y: clientY, t: Date.now(), timer, moved: false, long: false, second };
  }
  function onPointerMove(e: React.PointerEvent) {
    const p = press.current;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > (mode === "trackpad" ? 6 : 10)) p.moved = true;
    const d = drag.current;
    if (!d || !videoRef.current || !p?.moved) return;
    if (mode === "touch") {
      // Touch mode drag: the Mac pointer follows the finger.
      if (!held.current) return;
      const pos = norm(e.clientX, e.clientY);
      cursor.current = { ...pos }; setCursorPos(pos); lastPos.current = { ...pos };
      if (Date.now() - d.sent > 20) { send({ t: "drag", ...pos }); d.sent = Date.now(); }
      return;
    }
    if (p.second && !held.current && !p.long) {
      // Double tap then slide: hold the button down where the pointer is.
      if (p.timer) { clearTimeout(p.timer); p.timer = null; }
      send({ t: "down", ...cursor.current });
      held.current = true;
      navigator.vibrate?.(10);
    }
    const now = Date.now();
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    const speed = Math.hypot(dx, dy) / Math.max(1, now - d.t); // px per ms
    const gain = 1.3 + Math.min(1.7, speed * 0.9); // faster swipes go farther
    const r = videoRef.current.getBoundingClientRect();
    const c = cursor.current;
    c.x = Math.min(1, Math.max(0, c.x + (dx * gain) / r.width));
    c.y = Math.min(1, Math.max(0, c.y + (dy * gain) / r.height));
    d.x = e.clientX; d.y = e.clientY; d.t = now;
    setCursorPos({ ...c });
    lastPos.current = { ...c };
    keepCursorInView(c);
    if (now - d.sent > 20) { send({ t: held.current ? "drag" : "move", ...c }); d.sent = now; }
  }
  function endPress(e: React.PointerEvent, cancelled: boolean) {
    const p = press.current;
    press.current = null;
    if (held.current) {
      // Let go of the Mac's mouse button where the pointer ended up.
      held.current = false;
      drag.current = null;
      if (p?.timer) clearTimeout(p.timer);
      send({ t: "up", ...cursor.current });
      setDragArmed(false);
      lastTap.current = null;
      return;
    }
    if (drag.current) { if (p?.moved) send({ t: "move", ...cursor.current }); drag.current = null; }
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    if (cancelled || p.moved || p.long || Date.now() - p.t > 500) return;
    const pos = where(e.clientX, e.clientY);
    if (mode === "touch") { cursor.current = { ...pos }; setCursorPos(pos); }
    const prev = lastTap.current;
    const isDouble = prev && Date.now() - prev.t < 350 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 30;
    send({ t: "click", ...pos, b: "left", n: isDouble ? 2 : 1 });
    lastTap.current = isDouble ? null : { t: Date.now(), x: e.clientX, y: e.clientY };
  }

  // ---- edge strip → Mac scroll
  const strip = useRef<{ y: number } | null>(null);
  const lastPos = useRef({ x: 0.5, y: 0.5 });
  function stripDown(e: React.PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    strip.current = { y: e.clientY };
  }
  function stripMove(e: React.PointerEvent) {
    const s = strip.current;
    if (!s) return;
    const dy = e.clientY - s.y;
    if (Math.abs(dy) < 6) return;
    send({ t: "scroll", ...lastPos.current, dy: Math.round(dy * 2) }); // finger up = page moves up, like scrolling on the phone
    s.y = e.clientY;
  }
  // remember where the last tap was, so scrolling happens over that spot
  const rememberPos = (e: React.PointerEvent) => { if (videoRef.current && phase === "live") lastPos.current = mode === "trackpad" ? { ...cursor.current } : norm(e.clientX, e.clientY); };

  function typeText(e: React.FormEvent) {
    e.preventDefault();
    if (!text) return;
    send({ t: "type", text });
    setText("");
  }
  const key = (k: string, mods?: string[]) => () => send({ t: "key", k, mods });

  function openWins() {
    if (showWins) { setShowWins(false); return; }
    setWins([]);
    setWinsLoading(true);
    setShowWins(true);
    send({ t: "windows" });
    // Older Mac app versions never answer; don't spin forever.
    setTimeout(() => setWinsLoading((l) => { if (l) flash("The Mac didn't send its windows. Restart JM Remote on the Mac."); return false; }), 8000);
  }
  function pick(id: number | null, title: string) {
    send({ t: "pick", id });
    setView({ id, title });
    setShowWins(false);
    setZoom(1);
    cursor.current = { x: 0.5, y: 0.5 };
    setCursorPos({ x: 0.5, y: 0.5 });
  }

  return (
    <div className="viewer">
      <div className="vbar">
        <span className="title">
          <span className={`dot ${phase === "live" ? "on" : "off"}`} aria-hidden="true" />
          <span className="vtitle">{phase === "live" ? (view.id === null ? "Mac mini" : view.title) : phase === "connecting" ? "Connecting…" : "Disconnected"}</span>
        </span>
        <button className="ibtn mode" aria-label={mode === "trackpad" ? "Trackpad mode: drag to move the pointer. Switch to touch mode" : "Touch mode: tap where you want to click. Switch to trackpad mode"} onClick={() => setMode((m) => (m === "trackpad" ? "touch" : "trackpad"))}>
          {mode === "trackpad" ? "Trackpad" : "Touch"}
        </button>
        <button className={`ibtn mode ${dragArmed ? "on" : ""}`} aria-label="Drag: your next touch holds the mouse button down so you can click and drag" aria-pressed={dragArmed} onClick={() => { setDragArmed((v) => { if (!v) flash(mode === "trackpad" ? "Slide to drag, lift to drop" : "Touch and slide to drag, lift to drop"); return !v; }); }} disabled={phase !== "live"}>
          Drag
        </button>
        <button className={`ibtn ${showWins ? "on" : ""}`} aria-label="Windows: pick one window or the whole screen" aria-pressed={showWins} onClick={openWins} disabled={phase !== "live"}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="7" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /><rect x="13" y="13" width="8" height="7" rx="1.5" /></svg>
        </button>
        <button className="ibtn" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(1, z - 0.5))} disabled={zoom <= 1}>−</button>
        <button className="ibtn" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(4, z + 0.5))}>+</button>
        <button className={`ibtn ${kbd ? "on" : ""}`} aria-label="Keyboard" aria-pressed={kbd} onClick={() => setKbd((k) => !k)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></svg>
        </button>
        <button className="ibtn danger" onClick={onClose}>Done</button>
      </div>

      <div className="stage-row">
      <div className="stage" ref={stageRef}>
        <div className="vwrap" style={{ width: videoW, height: videoH }}>
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          width={videoW}
          height={videoH}
          onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight); }}
          onResize={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight); }}
          onPointerDown={(e) => { rememberPos(e); onPointerDown(e); }}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endPress(e, false)}
          onPointerCancel={(e) => endPress(e, true)}
          onContextMenu={(e) => e.preventDefault()}
          style={{ width: videoW, height: videoH, touchAction: mode === "trackpad" || dragArmed ? "none" : undefined }}
        />
        {phase === "live" && (mode === "trackpad" || dragArmed) && (
          <span className="cursor-ring" aria-hidden="true" style={{ left: cursorPos.x * videoW, top: cursorPos.y * videoH }} />
        )}
        </div>
      </div>
        {phase !== "live" && (
          <div className="overlay-msg">
            <div>
              <p>{message}</p>
              {phase === "ended" && <button className="btn" onClick={onClose}>Back</button>}
            </div>
          </div>
        )}
        {phase === "live" && (
          <div className="scroll-strip" onPointerDown={stripDown} onPointerMove={stripMove} onPointerUp={() => (strip.current = null)} onPointerCancel={() => (strip.current = null)} aria-label="Drag up or down to scroll the Mac">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
            <span>Scroll</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </div>
        )}
        {showWins && (
          <div className="wins" role="dialog" aria-label="Choose what to show">
            <div className="wins-head">
              <strong>Show on your phone</strong>
              <button className="ibtn" onClick={() => setShowWins(false)}>Close</button>
            </div>
            <div className="wins-grid">
              <button className={`win ${view.id === null ? "current" : ""}`} onClick={() => pick(null, "Whole screen")}>
                <span className="win-thumb whole">
                  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
                </span>
                <span className="win-app">Whole screen</span>
                <span className="win-title">Everything on the Mac</span>
              </button>
              {wins.map((w) => (
                <button key={w.id} className={`win ${view.id === w.id ? "current" : ""}`} onClick={() => pick(w.id, w.title || w.app)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- live thumbnail sent by the Mac */}
                  <span className="win-thumb">{w.img ? <img src={w.img} alt="" /> : null}</span>
                  <span className="win-app">{w.app}</span>
                  <span className="win-title">{w.title && w.title !== w.app ? w.title : ""}</span>
                </button>
              ))}
            </div>
            {winsLoading && <p className="wins-note">Getting your open windows…</p>}
            {!winsLoading && wins.length === 0 && <p className="wins-note">No other windows are open on the Mac.</p>}
          </div>
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>

      {kbd && (
        <div className="kbd">
          <div className="kbd-row">
            <form onSubmit={typeText}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type, then Send" autoCapitalize="off" autoCorrect="off" enterKeyHint="send" aria-label="Text to type on the Mac" />
              <button className="ibtn" type="submit">Send</button>
            </form>
          </div>
          <div className="kbd-row">
            <button className="ibtn" onClick={key("return")}>Return</button>
            <button className="ibtn" onClick={key("delete")}>⌫</button>
            <button className="ibtn" onClick={key("tab")}>Tab</button>
            <button className="ibtn" onClick={key("escape")}>Esc</button>
            <button className="ibtn" aria-label="Left arrow" onClick={key("left")}>←</button>
            <button className="ibtn" aria-label="Up arrow" onClick={key("up")}>↑</button>
            <button className="ibtn" aria-label="Down arrow" onClick={key("down")}>↓</button>
            <button className="ibtn" aria-label="Right arrow" onClick={key("right")}>→</button>
          </div>
          <div className="kbd-row">
            <button className="ibtn" onClick={key("c", ["cmd"])}>⌘C</button>
            <button className="ibtn" onClick={key("v", ["cmd"])}>⌘V</button>
            <button className="ibtn" onClick={key("a", ["cmd"])}>⌘A</button>
            <button className="ibtn" onClick={key("z", ["cmd"])}>⌘Z</button>
            <button className="ibtn" onClick={key("r", ["cmd"])}>⌘R</button>
            <button className="ibtn" onClick={key("tab", ["cmd"])}>⌘Tab</button>
            <button className="ibtn" onClick={key("space", ["cmd"])}>⌘Space</button>
          </div>
        </div>
      )}
    </div>
  );
}
