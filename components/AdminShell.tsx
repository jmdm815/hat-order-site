"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Admin layout: one grouped left sidebar shared by every admin page
// (dashboard sections live at /admin?tab=…, standalone tools at their own
// routes), a slide-out drawer on phones, and a light content area.
// Section names honor the saved renames from /api/admin/tabs.
// ---------------------------------------------------------------------------

type Item = { id: string; label: string; href: string; icon: keyof typeof ICONS };
const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Sales",
    items: [
      { id: "orders", label: "Orders", href: "/admin/orders", icon: "clipboard" },
      { id: "quotes", label: "Quotes", href: "/admin?tab=quotes", icon: "file" },
      { id: "potential-quotes", label: "Potential Quotes", href: "/admin?tab=potential-quotes", icon: "file" },
      { id: "invoices", label: "Invoices", href: "/admin?tab=invoices", icon: "receipt" },
      { id: "customers", label: "Customers", href: "/admin?tab=customers", icon: "users" },
      { id: "reports", label: "Reports", href: "/admin/reports", icon: "chart" },
      { id: "quick-quote", label: "Quick Quote", href: "/admin?tab=quick-quote", icon: "bolt" },
      { id: "special-quotes", label: "Special Quotes", href: "/admin?tab=special-quotes", icon: "star" },
      { id: "special-invoices", label: "Special Invoices", href: "/admin?tab=special-invoices", icon: "receipt" },
    ],
  },
  {
    title: "Production",
    items: [
      { id: "jobs", label: "Jobs", href: "/admin?tab=jobs", icon: "briefcase" },
      { id: "tasks", label: "Tasks", href: "/admin?tab=tasks", icon: "check" },
      { id: "sanmar-order", label: "SanMar Order", href: "/admin/sanmar-order", icon: "truck" },
      { id: "dtf-orders", label: "DTF Orders", href: "/admin/dtf-orders", icon: "image" },
      { id: "sewouts", label: "Sewout Library", href: "/admin/sewouts", icon: "thread" },
    ],
  },
  {
    title: "Marketing",
    items: [
      { id: "social", label: "Social Studio", href: "/admin/social", icon: "spark" },
      { id: "garment-mockup", label: "Garment Mockups", href: "/admin?tab=garment-mockup", icon: "shirt" },
      { id: "mockup-studio", label: "AI Mockup Studio", href: "/admin?tab=mockup-studio", icon: "spark" },
      { id: "ai-mockups", label: "AI Product Mockups", href: "/admin?tab=ai-mockups", icon: "spark" },
      { id: "ad-studio", label: "Ad Studio", href: "/admin?tab=ad-studio", icon: "spark" },
      { id: "mockup-generator", label: "Mockup Generator", href: "/admin?tab=mockup-generator", icon: "image" },
    ],
  },
  {
    title: "Store & Pricing",
    items: [
      { id: "catalog", label: "Catalog", href: "/admin?tab=catalog", icon: "tag" },
      { id: "categories", label: "Categories", href: "/admin?tab=categories", icon: "grid" },
      { id: "pricing", label: "Decoration Pricing", href: "/admin?tab=pricing", icon: "dollar" },
      { id: "setup-charges", label: "Setup Charges", href: "/admin?tab=setup-charges", icon: "list" },
      { id: "garment-markup", label: "Garment Markup", href: "/admin?tab=garment-markup", icon: "trend" },
      { id: "settings", label: "Settings", href: "/admin?tab=settings", icon: "gear" },
      { id: "connector", label: "Claude Connector", href: "/admin/connector", icon: "external" },
    ],
  },
];

const ICONS = {
  clipboard: "M9 3h6a1 1 0 0 1 1 1v2H8V4a1 1 0 0 1 1-1zM8 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2M9 12h6M9 16h4",
  file: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5",
  receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  users: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 19v-1a4 4 0 0 0-3-3.9M16 3.1a3.5 3.5 0 0 1 0 6.8",
  bolt: "M13 2 4 14h7l-1 8 9-12h-7z",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z",
  briefcase: "M4 7h16v12H4zM9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M4 12h16",
  check: "M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  truck: "M3 6h11v10H3zM14 9h4l3 3v4h-7M7.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z",
  thread: "M7 3h10M7 21h10M8 3v18M16 3v18M8 8l8 3M8 13l8 3",
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  shirt: "M8 3 4 6l2 4 2-1v12h8V9l2 1 2-4-4-3a4 4 0 0 1-8 0z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 1 0 0-.01",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8a.5.5 0 1 0 0-.01",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  dollar: "M12 2v20M17 6.5C17 4.6 14.8 4 12 4S7 5 7 7.5 9.5 10.5 12 11s5 1.4 5 4-2.2 3.5-5 3.5-5-.8-5-2.5",
  list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6 6 18",
} as const;

function Icon({ name, className = "w-[18px] h-[18px]" }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

export const ADMIN_SECTION_LABELS: Record<string, string> = Object.fromEntries(
  GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label]))
);

function Nav({ active, labels, onNavigate }: { active?: string; labels: Record<string, string>; onNavigate?: () => void }) {
  return (
    <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
      {GROUPS.map((g) => (
        <div key={g.title}>
          <p className="px-3 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-admin-ink/50">{g.title}</p>
          <ul className="space-y-0.5">
            {g.items.map((it) => {
              const on = it.id === active;
              return (
                <li key={it.id}>
                  <Link
                    href={it.href}
                    onClick={onNavigate}
                    aria-current={on ? "page" : undefined}
                    className={`flex items-center gap-3 px-3 py-[7px] rounded-lg text-[15px] transition-colors ${
                      on
                        ? "bg-admin-accent text-admin-accent-ink font-semibold"
                        : "text-admin-ink/80 hover:bg-admin-ink/[0.06] hover:text-admin-ink"
                    }`}
                  >
                    <Icon name={it.icon} />
                    <span className="truncate">{labels[it.id] ?? it.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

// Phone layouts (iPhone Duo):
// - folded front screen (under 600 pt wide): top bar + bottom tab bar, with
//   every other section in a "More" sheet;
// - unfolded inner screen (600 to 1023 pt): a slim icon rail on the left
//   plus the same "More" sheet;
// - 1024 pt and up (computers): the full sidebar.
const TABS: string[] = ["orders", "quotes", "invoices", "customers"];
const RAIL: string[] = ["orders", "quotes", "potential-quotes", "invoices", "customers", "jobs", "tasks", "reports", "dtf-orders"];
const SHORT: Record<string, string> = { "potential-quotes": "Potential", "dtf-orders": "DTF", "quick-quote": "Quick", "sanmar-order": "SanMar" };
const ALL_ITEMS: Item[] = GROUPS.flatMap((g) => g.items);
const itemById = (id: string) => ALL_ITEMS.find((i) => i.id === id)!;

function MoreSheet({ active, labels, onClose }: { active?: string; labels: Record<string, string>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  return (
    <div className="lg:hidden fixed inset-0 z-50 flex items-end min-[600px]:items-stretch" role="dialog" aria-modal="true" aria-label="All sections">
      <button aria-label="Close" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full min-[600px]:w-[380px] min-[600px]:ml-[84px] max-h-[88dvh] min-[600px]:max-h-none min-[600px]:h-full bg-admin-card rounded-t-2xl min-[600px]:rounded-none shadow-xl flex flex-col pb-safe min-[600px]:pt-safe">
        <div className="px-4 pt-3 pb-2 flex items-center gap-2 border-b border-admin-ink/10">
          <span className="min-[600px]:hidden absolute left-1/2 -translate-x-1/2 top-1.5 w-10 h-1 rounded-full bg-admin-ink/20" aria-hidden />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a section"
            aria-label="Find a section"
            className="flex-1 min-w-0 h-11 mt-1 rounded-xl bg-admin-ink/[0.05] px-3 text-base text-admin-ink placeholder:text-admin-ink/45 outline-none focus:ring-2 focus:ring-admin-accent/40"
          />
          <button onClick={onClose} className="mt-1 h-11 px-3 rounded-xl text-[15px] font-semibold text-admin-ink hover:bg-admin-ink/[0.06]">Close</button>
        </div>
        <nav className="flex-1 overflow-y-auto overscroll-contain px-3 py-3 space-y-5">
          {GROUPS.map((g) => {
            const items = g.items.filter((it) => !query || (labels[it.id] ?? it.label).toLowerCase().includes(query));
            if (!items.length) return null;
            return (
              <div key={g.title}>
                <p className="px-1 mb-2 text-[13px] font-semibold text-admin-ink/55">{g.title}</p>
                <ul className="grid grid-cols-2 gap-2">
                  {items.map((it) => {
                    const on = it.id === active;
                    return (
                      <li key={it.id}>
                        <Link
                          href={it.href}
                          onClick={onClose}
                          aria-current={on ? "page" : undefined}
                          className={`flex items-center gap-2.5 min-h-[52px] px-3 rounded-xl text-[15px] leading-tight ${
                            on ? "bg-admin-accent text-admin-accent-ink font-semibold" : "bg-admin-ink/[0.04] text-admin-ink active:bg-admin-ink/[0.1]"
                          }`}
                        >
                          <Icon name={it.icon} className="w-5 h-5 shrink-0" />
                          <span className="min-w-0">{labels[it.id] ?? it.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          <Link href="/" onClick={onClose} className="flex items-center gap-2.5 min-h-[48px] px-3 rounded-xl text-[15px] text-admin-ink/70 active:bg-admin-ink/[0.08]">
            <Icon name="external" className="w-5 h-5" />
            View storefront
          </Link>
        </nav>
      </div>
    </div>
  );
}

export default function AdminShell({ active, children }: { active?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [sanmarProblems, setSanmarProblems] = useState<string[]>([]);
  const [sanmarChecking, setSanmarChecking] = useState(false);
  const [sanmarNote, setSanmarNote] = useState("");

  // "Check now" on the banner: re-runs the SanMar check (services + bot sign-in) and shows the fresh result.
  async function checkSanmarNow() {
    setSanmarChecking(true);
    setSanmarNote("");
    try {
      const r = await fetch("/api/admin/sanmar-health?bot=1", { method: "POST" });
      if (!r.ok) throw new Error();
      const d = (await r.json()) as { problems?: string[] };
      setSanmarProblems(d.problems ?? []);
      setSanmarNote((d.problems ?? []).length ? "Checked just now. Still not right." : "SanMar check passed just now. Pricing and the bot are working.");
    } catch {
      setSanmarNote("The check couldn't run. Try again in a minute.");
    } finally {
      setSanmarChecking(false);
    }
  }

  // SanMar pricing/bot status from the daily check (lib/sanmar-health.ts).
  useEffect(() => {
    fetch("/api/admin/sanmar-health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { problems?: string[] } | null) => setSanmarProblems(d?.problems ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/admin/tabs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { overrides?: Record<string, { label: string }> } | null) => {
        if (!d?.overrides) return;
        setLabels(Object.fromEntries(Object.entries(d.overrides).map(([k, v]) => [k, v.label])));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [open]);

  const label = (id: string) => labels[id] ?? itemById(id).label;
  const title = (active && (labels[active] ?? ADMIN_SECTION_LABELS[active])) || "Admin";
  const moreActive = !!active && !TABS.includes(active);
  const railMoreActive = !!active && !RAIL.includes(active);

  const brand = (
    <Link href="/admin?tab=quotes" className="flex items-center gap-2.5 min-w-0">
      <span className="grid place-items-center w-8 h-8 rounded-lg bg-admin-accent text-admin-accent-ink text-sm font-bold shrink-0">JM</span>
      <span className="leading-tight min-w-0">
        <span className="block text-[15px] font-bold text-admin-ink truncate">JM Digital Media</span>
        <span className="block text-xs text-admin-ink/55">Admin</span>
      </span>
    </Link>
  );
  const footer = (
    <div className="border-t border-admin-ink/10 px-3 py-3">
      <Link href="/" className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-admin-ink/70 hover:bg-admin-ink/[0.06] hover:text-admin-ink">
        <Icon name="external" />
        View storefront
      </Link>
    </div>
  );
  const moreIcon = (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6" aria-hidden><circle cx="5" cy="12" r="1.9" /><circle cx="12" cy="12" r="1.9" /><circle cx="19" cy="12" r="1.9" /></svg>
  );

  return (
    <div className="flex-1 flex min-h-screen bg-admin-bg">
      {/* Computer: full sidebar */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-admin-card border-r border-admin-ink/10 sticky top-0 h-screen">
        <div className="px-5 h-16 flex items-center border-b border-admin-ink/10">{brand}</div>
        <Nav active={active} labels={labels} />
        {footer}
      </aside>

      {/* Unfolded phone: icon rail */}
      <aside className="hidden min-[600px]:flex lg:hidden flex-col items-stretch w-[84px] shrink-0 bg-admin-card border-r border-admin-ink/10 sticky top-0 h-[100dvh] pt-safe pb-safe">
        <Link href="/admin?tab=quotes" aria-label="JM Digital Media admin home" className="grid place-items-center h-16 border-b border-admin-ink/10">
          <span className="grid place-items-center w-9 h-9 rounded-lg bg-admin-accent text-admin-accent-ink text-sm font-bold">JM</span>
        </Link>
        <nav className="flex-1 overflow-y-auto py-2 px-1.5 space-y-1" aria-label="Main sections">
          {RAIL.map((id) => {
            const it = itemById(id);
            const on = id === active;
            return (
              <Link
                key={id}
                href={it.href}
                aria-current={on ? "page" : undefined}
                className={`flex flex-col items-center justify-center gap-1 min-h-[58px] [@media(max-height:600px)]:min-h-[48px] [@media(max-height:600px)]:gap-0.5 rounded-xl text-[11px] leading-tight text-center ${
                  on ? "bg-admin-accent text-admin-accent-ink font-semibold" : "text-admin-ink/75 active:bg-admin-ink/[0.08]"
                }`}
              >
                <Icon name={it.icon} className="w-[22px] h-[22px]" />
                <span className="px-0.5 line-clamp-2">{labels[id] ?? SHORT[id] ?? it.label}</span>
              </Link>
            );
          })}
        </nav>
        <button
          onClick={() => setOpen(true)}
          aria-expanded={open}
          className={`mx-1.5 mb-2 flex flex-col items-center justify-center gap-1 min-h-[58px] rounded-xl text-[11px] ${
            railMoreActive ? "bg-admin-accent text-admin-accent-ink font-semibold" : "text-admin-ink/75 active:bg-admin-ink/[0.08]"
          }`}
        >
          {moreIcon}
          All
        </button>
      </aside>

      {open && <MoreSheet active={active} labels={labels} onClose={() => setOpen(false)} />}

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Phones: top bar with the section name */}
        <header className="lg:hidden sticky top-0 z-40 bg-admin-card/95 backdrop-blur border-b border-admin-ink/10 pt-safe">
          <div className="h-12 min-[600px]:h-14 px-4 flex items-center gap-3">
            <Link href="/admin?tab=quotes" aria-label="Admin home" className="min-[600px]:hidden grid place-items-center w-8 h-8 rounded-lg bg-admin-accent text-admin-accent-ink text-xs font-bold shrink-0">JM</Link>
            <span className="font-semibold text-[17px] text-admin-ink truncate">{title}</span>
          </div>
        </header>
        <main className="admin-main flex-1 w-full max-w-6xl mx-auto px-4 sm:px-5 lg:px-8 pt-4 lg:py-8 pb-[calc(84px+env(safe-area-inset-bottom))] min-[600px]:pb-8">
          {sanmarProblems.length > 0 && (
            <div role="alert" className="mb-4 rounded-lg border border-red-500 bg-red-50 px-4 py-3 text-sm text-red-900">
              <p className="m-0 font-semibold">SanMar pricing needs attention</p>
              <ul className="mt-1 mb-0 pl-5 list-disc">
                {sanmarProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <p className="mt-1 mb-0 text-xs">Quotes keep using your saved SanMar account prices (up to 14 days old) until this is fixed. Never list price.</p>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <button type="button" onClick={checkSanmarNow} disabled={sanmarChecking} className="rounded-md border border-red-700 bg-white px-3 py-1.5 text-sm font-semibold text-red-900 hover:bg-red-100 disabled:opacity-60">
                  {sanmarChecking ? "Checking, up to a minute…" : "Check now"}
                </button>
                {sanmarNote && <span className="text-xs font-semibold">{sanmarNote}</span>}
              </div>
            </div>
          )}
          {sanmarProblems.length === 0 && sanmarNote && (
            <div role="status" className="mb-4 rounded-lg border border-green-600 bg-green-50 px-4 py-3 text-sm font-semibold text-green-900">
              {sanmarNote}
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Folded phone: bottom tab bar */}
      <nav className="min-[600px]:hidden fixed bottom-0 inset-x-0 z-40 bg-admin-card/95 backdrop-blur border-t border-admin-ink/10 pb-safe" aria-label="Main sections">
        <ul className="grid grid-cols-5">
          {TABS.map((id) => {
            const it = itemById(id);
            const on = id === active;
            return (
              <li key={id}>
                <Link
                  href={it.href}
                  aria-current={on ? "page" : undefined}
                  className={`flex flex-col items-center justify-center gap-0.5 h-[58px] text-[11px] ${on ? "text-admin-accent font-semibold" : "text-admin-ink/60"}`}
                >
                  <Icon name={it.icon} className="w-6 h-6" />
                  <span className="truncate max-w-full px-1">{label(id)}</span>
                </Link>
              </li>
            );
          })}
          <li>
            <button
              onClick={() => setOpen(true)}
              aria-expanded={open}
              className={`w-full flex flex-col items-center justify-center gap-0.5 h-[58px] text-[11px] ${moreActive ? "text-admin-accent font-semibold" : "text-admin-ink/60"}`}
            >
              {moreIcon}
              More
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}

/** Page title + one-line description used at the top of each admin section. */
export function AdminPageHeader({
  title,
  description,
  actions,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
      <div className="min-w-0">
        <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight">{title}</h1>
        {description && <p className="mt-1 text-[15px] text-admin-ink/65 max-w-3xl">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 shrink-0">{actions}</div>}
    </div>
  );
}
