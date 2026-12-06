// Sales TEST version: imported (for its side effect) before the admin quote
// builder on /sales pages. Any request the builder or its pop-ups make to
// /api/admin/* is sent to /api/sales/admin/* instead, where only safe
// lookups pass through and saves go to the separate test store — see
// app/api/sales/admin/[...path]/route.ts. Installed at module load so it is
// in place before any child component's first fetch, and it only rewrites
// while the page is under /sales.

const FLAG = "__jmSalesSandbox";

function rewrite(url: string): string {
  if (url.startsWith("/api/admin/")) return "/api/sales/admin/" + url.slice("/api/admin/".length);
  const abs = `${window.location.origin}/api/admin/`;
  if (url.startsWith(abs)) return `${window.location.origin}/api/sales/admin/` + url.slice(abs.length);
  return url;
}

if (typeof window !== "undefined" && !(window as unknown as Record<string, boolean>)[FLAG]) {
  (window as unknown as Record<string, boolean>)[FLAG] = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (!window.location.pathname.startsWith("/sales")) return original(input, init);
    if (typeof input === "string") return original(rewrite(input), init);
    if (input instanceof URL) return original(new URL(rewrite(input.href)), init);
    if (input instanceof Request && input.url !== rewrite(input.url)) return original(new Request(rewrite(input.url), input), init);
    return original(input, init);
  };
}

export {};
