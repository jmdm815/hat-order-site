"use client";

import { useCallback, useEffect, useState } from "react";
import { useCart } from "@/components/shop/Cart";

// Opens the gang sheet designer (hosted on the hat ordering site, which stores
// uploads and renders the 300 dpi print file) full-screen over this page. The
// designer posts back "close", "checkout" (with the Square checkout URL) or
// "add-to-cart" (a saved sheet: id, number, size, copies), which goes into this
// site's cart; the checkout endpoint re-reads the saved sheet by id.
// /dtf-transfers#build or #upload opens it directly, and Back closes it.

const DESIGNER_URL = process.env.NEXT_PUBLIC_GANG_SHEET_URL || "https://hat-order-site.vercel.app/gang-sheet";
const DESIGNER_ORIGIN = new URL(DESIGNER_URL).origin;
type Mode = "build" | "upload";

const OPEN_EVENT = "jm-open-designer";
export const openDesigner = (mode: Mode) => window.dispatchEvent(new CustomEvent<Mode>(OPEN_EVENT, { detail: mode }));

export function DtfDesignerProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [origin, setOrigin] = useState("");
  const { addSheet } = useCart();

  const open = useCallback((m: Mode) => {
    setLoaded(false);
    setMode(m);
    if (window.location.hash !== `#${m}`) window.history.pushState(null, "", `#${m}`);
  }, []);

  const close = useCallback(() => {
    setMode(null);
    if (window.location.hash) window.history.pushState(null, "", window.location.pathname + window.location.search);
  }, []);

  useEffect(() => {
    const onOpen = (e: Event) => open((e as CustomEvent<Mode>).detail);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, [open]);

  useEffect(() => {
    setOrigin(window.location.origin);
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      setMode(h === "build" || h === "upload" ? h : null);
    };
    fromHash();
    window.addEventListener("popstate", fromHash);
    return () => window.removeEventListener("popstate", fromHash);
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== DESIGNER_ORIGIN || !e.data || typeof e.data !== "object") return;
      if (e.data.type === "jm-gs-close") close();
      if (e.data.type === "jm-gs-add-to-cart" && e.data.sheet && typeof e.data.sheet === "object") {
        const s = e.data.sheet;
        addSheet({ id: String(s.id), number: String(s.number), lengthIn: Number(s.lengthIn), qty: Number(s.qty) || 1 });
        close();
      }
      const url = e.data.url;
      if (e.data.type === "jm-gs-checkout" && typeof url === "string" && (/^https:\/\//.test(url) || url.startsWith(`${window.location.origin}/`))) {
        window.location.href = url;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [close, addSheet]);

  useEffect(() => {
    if (!mode) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mode]);

  const src = mode && origin ? `${DESIGNER_URL}?embed=jm&mode=${mode}&site=${encodeURIComponent(origin)}` : "";

  return (
    <>
      {children}
      {mode && (
        <div className="designer" role="dialog" aria-modal="true" aria-label="DTF gang sheet designer">
          {!loaded && (
            <div className="designer-loading">
              <span className="spinner" aria-hidden="true" />
              <p>Opening the designer…</p>
              <button className="link-btn" onClick={close}>
                Cancel
              </button>
            </div>
          )}
          {src && (
            <iframe
              key={src}
              src={src}
              title="DTF gang sheet designer"
              onLoad={() => setLoaded(true)}
              allow="clipboard-write"
            />
          )}
        </div>
      )}
    </>
  );
}

export function OpenDesignerButton({ mode, className, children }: { mode: Mode; className?: string; children: React.ReactNode }) {
  return (
    <a
      href={`#${mode}`}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        openDesigner(mode);
      }}
    >
      {children}
    </a>
  );
}
