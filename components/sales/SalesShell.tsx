"use client";

import Link from "next/link";

const NAV = [
  { id: "quotes", label: "Quotes", href: "/sales" },
  { id: "invoices", label: "Invoices", href: "/sales?tab=invoices" },
  { id: "demo", label: "Presentation demo", href: "/sales/demo" },
];

async function signOut() {
  await fetch("/api/sales/logout", { method: "POST" });
  window.location.href = "/sales/login";
}

export default function SalesShell({
  active,
  repName,
  children,
}: {
  active: string;
  repName: string;
  children: React.ReactNode;
}) {
  const brand = (
    <Link href="/sales" className="flex items-center gap-2.5 min-w-0">
      <span className="grid place-items-center w-8 h-8 rounded-lg bg-admin-accent text-admin-accent-ink text-sm font-bold shrink-0">JM</span>
      <span className="leading-tight min-w-0">
        <span className="block text-[15px] font-bold text-admin-ink truncate">JM Digital Media</span>
        <span className="block text-xs text-admin-ink/55">Sales · {repName}</span>
      </span>
    </Link>
  );
  return (
    <div className="flex-1 flex min-h-screen bg-admin-bg">
      <aside className="hidden lg:flex flex-col w-64 shrink-0 bg-admin-card border-r border-admin-ink/10 sticky top-0 h-screen">
        <div className="px-5 h-16 flex items-center border-b border-admin-ink/10">{brand}</div>
        <nav className="flex-1 px-3 py-4 space-y-1">
          {NAV.map((n) => (
            <Link
              key={n.id}
              href={n.href}
              aria-current={n.id === active ? "page" : undefined}
              className={`flex items-center px-3 py-2.5 rounded-lg text-[15px] ${
                n.id === active
                  ? "bg-admin-accent text-admin-accent-ink font-semibold"
                  : "text-admin-ink/80 hover:bg-admin-ink/[0.06]"
              }`}
            >
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-admin-ink/10 px-3 py-3">
          <button onClick={signOut} className="w-full text-left px-3 py-2 rounded-lg text-sm text-admin-ink/70 hover:bg-admin-ink/[0.06]">
            Sign out
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="lg:hidden sticky top-0 z-40 bg-admin-card/95 backdrop-blur border-b border-admin-ink/10 pt-safe">
          <div className="h-12 px-4 flex items-center justify-between gap-3">
            {brand}
            <button onClick={signOut} className="text-sm text-admin-ink/70">Sign out</button>
          </div>
          <nav className="flex gap-1 px-3 pb-2 overflow-x-auto">
            {NAV.map((n) => (
              <Link
                key={n.id}
                href={n.href}
                className={`px-3 py-1.5 rounded-lg text-sm whitespace-nowrap ${
                  n.id === active ? "bg-admin-accent text-admin-accent-ink font-semibold" : "text-admin-ink/75 bg-admin-ink/[0.04]"
                }`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
        </header>
        <div className="bg-amber-50 text-amber-900 text-sm px-4 py-2 border-b border-amber-200">
          Test version: quotes and invoices you make here are saved only in this test area. They don&apos;t go to the real admin, and nothing is emailed.
        </div>
        <main className="admin-main flex-1 w-full max-w-6xl mx-auto px-4 sm:px-5 lg:px-8 pt-4 lg:py-8 pb-8">{children}</main>
      </div>
    </div>
  );
}
