import { NextRequest, NextResponse } from "next/server";
import { verifyConnectorKey } from "@/lib/connector-key-store";
import { signPdfLink, type PdfMode } from "@/lib/pdf-link";
import { signDrawLink } from "@/lib/draw-link";
import { getSanmarInventory } from "@/lib/sanmar-services";
import { getAccountPricing, livePriceResolver } from "@/lib/sanmar-pricing";
import { addToShoppingBox, readShoppingBox, removeFromShoppingBox, type BoxItem } from "@/lib/sanmar-web";
import { getSanmarHealth, healthProblems } from "@/lib/sanmar-health-store";
import { runSanmarHealthCheck } from "@/lib/sanmar-health";

// ---------------------------------------------------------------------------
// JM Admin connector (MCP over Streamable HTTP, stateless JSON responses)
// ---------------------------------------------------------------------------
// Added to Claude as a custom connector with the URL from /admin/connector
// (…/api/mcp?key=…). Each tool is a thin wrapper over an existing admin API
// route, called on this same deployment with the server-side AGENT_API_KEY,
// so quotes priced here are exactly what the Quote Builder would produce and
// every rule those routes enforce (unconfirmed SanMar cost, email checks,
// duplicate guards) still applies. The connector key itself never grants
// more than these tools.
// ---------------------------------------------------------------------------

export const runtime = "nodejs";
export const maxDuration = 60;

// ---- SanMar stock and shopping box (the server's own SanMar sign-in) ------
// Same robot the admin's SanMar order page uses. It can add to the shopping
// box and read it; it never checks out and never removes anything.
async function sanmarStock(style: string, color?: string) {
  const styleNumber = style.trim().toUpperCase();
  // Stock and the shop's live signed-in account cost (same lookup as the
  // admin SanMar Order page). Cost is the raw SanMar price, no markup.
  const [parts, pricing] = await Promise.all([getSanmarInventory(styleNumber), getAccountPricing(styleNumber)]);
  const priceRows = pricing?.rows ?? null;
  if (!parts) throw new ToolError("SanMar stock isn't available right now (no SanMar web-service sign-in on the server, or SanMar didn't answer).");
  const want = (color ?? "").trim().toLowerCase();
  const rows = parts.filter((p) => !want || p.color.toLowerCase() === want);
  if (!rows.length) {
    const colors = Array.from(new Set(parts.map((p) => p.color))).sort();
    throw new ToolError(parts.length ? `Style ${style} has no color "${color}". Colors: ${colors.join(", ")}` : `SanMar has no stock record for style ${style}.`);
  }
  const resolve = priceRows ? livePriceResolver(priceRows, Array.from(new Set(parts.map((p) => p.color)))) : null;
  return {
    styleNumber,
    costNote: !pricing
      ? "Account cost isn't available right now (SanMar pricing didn't answer and no recent saved price). Never fall back to catalog price."
      : pricing.source === "live"
        ? "cost = the shop's live SanMar account price per piece (what JM Media pays, before any markup)."
        : `cost = the shop's SanMar account price saved ${pricing.fetchedAt} (SanMar didn't answer just now). Before any markup.`,
    sizes: rows.map((p) => {
      const cost = resolve?.(p.color, p.size);
      return {
        color: p.color,
        size: p.size,
        cost: cost ?? null,
        costSource: cost ? (pricing!.source === "live" ? "live account" : "saved account price") : "unavailable",
        total: p.total,
        warehouses: p.warehouses.filter((w) => w.qty > 0).map((w) => ({ name: w.name, qty: w.qty })),
      };
    }),
  };
}

// The box as sanmar.com shows it, with each line checked against the
// account price quotes use, so a mismatch is visible right away.
async function boxWithAccountPrices() {
  const box = await readShoppingBox();
  const styles = Array.from(new Set(box.lines.map((l) => l.style)));
  const pricing = new Map(await Promise.all(styles.map(async (st) => [st, await getAccountPricing(st)] as const)));
  const lines = box.lines.map((l) => {
    const p = pricing.get(l.style);
    const account = p ? livePriceResolver(p.rows, [l.color])(l.color, l.size) : undefined;
    const mismatch = account != null && l.unitPrice != null && Math.abs(account - l.unitPrice) > 0.005;
    return { ...l, quoteCost: account ?? null, priceMatchesQuotes: account == null || l.unitPrice == null ? null : !mismatch };
  });
  return { ...box, lines, mismatches: lines.filter((l) => l.priceMatchesQuotes === false).length };
}

async function sanmarHealth(runNow = false) {
  // runNow: quick re-check of the pricing and stock services (the full check
  // with the bot sign-in and price refresh runs daily, too long for here).
  const health = runNow ? await runSanmarHealthCheck({ refresh: false, web: false }) : await getSanmarHealth();
  const problems = healthProblems(health);
  return { healthy: problems.length === 0, problems, health };
}

function boxItems(raw: unknown): BoxItem[] {
  const list = Array.isArray(raw) ? raw : [];
  const items = list
    .map((r) => r as Json)
    .map((r) => ({ style: str(r.style ?? r.styleNumber).trim().toUpperCase(), color: str(r.color ?? r.colorName).trim(), size: str(r.size).trim().toUpperCase(), qty: Math.floor(Number(r.qty ?? r.quantity)) }))
    .filter((i) => i.style && i.color && i.size && i.qty > 0);
  if (!items.length) throw new ToolError("Give items as [{ style, color, size, qty }].");
  if (items.length > 40) throw new ToolError("At most 40 lines per call.");
  return items;
}

const BOX_WAREHOUSES = ["Seattle", "Cincinnati", "Dallas", "Reno", "Robbinsville", "Jacksonville", "Minneapolis", "Phoenix", "Richmond"];

// Optional per-line warehouse Jhairson picked, keyed like the stock map.
function boxWarehouses(raw: unknown): Map<string, string> {
  const picks = new Map<string, string>();
  for (const r of (Array.isArray(raw) ? raw : []) as Json[]) {
    const w = str(r?.warehouse).trim();
    if (!w) continue;
    const name = BOX_WAREHOUSES.find((n) => n.toLowerCase() === w.toLowerCase());
    if (!name) throw new ToolError(`Unknown warehouse "${w}". Use one of: ${BOX_WAREHOUSES.join(", ")}.`);
    const key = `${str(r.style ?? r.styleNumber).trim().toUpperCase()}|${str(r.color ?? r.colorName).trim().toLowerCase()}|${str(r.size).trim().toUpperCase()}`;
    picks.set(key, name);
  }
  return picks;
}

async function sanmarAddToBox(raw: unknown, dryRun: boolean) {
  const items = boxItems(raw);
  const picks = boxWarehouses(raw);
  // Dallas first; a size Dallas can't cover comes from the warehouse with the most.
  // A line with its own `warehouse` comes from that one (it must have enough).
  const stock = new Map<string, { name: string; qty: number }[]>();
  for (const style of Array.from(new Set(items.map((i) => i.style)))) {
    const parts = await getSanmarInventory(style);
    for (const p of parts ?? []) stock.set(`${style}|${p.color.toLowerCase()}|${p.size.toUpperCase()}`, p.warehouses);
  }
  for (const it of items) {
    const key = `${it.style}|${it.color.toLowerCase()}|${it.size}`;
    const pick = picks.get(key);
    if (!pick) continue;
    const whs = stock.get(key);
    const have = whs?.find((w) => w.name === pick)?.qty ?? 0;
    if (whs && have < it.qty) {
      const other = whs.filter((w) => w.qty >= it.qty).map((w) => `${w.name} ${w.qty}`).join(", ");
      throw new ToolError(`${it.style} ${it.color} ${it.size}: ${pick} has ${have}, need ${it.qty}. Warehouses with enough: ${other || "none"}. Nothing was added.`);
    }
  }
  const warehouseFor = (it: BoxItem) => {
    const pick = picks.get(`${it.style}|${it.color.toLowerCase()}|${it.size}`);
    if (pick) return pick;
    const whs = stock.get(`${it.style}|${it.color.toLowerCase()}|${it.size}`);
    if (!whs) return "Dallas";
    const dallas = whs.find((w) => w.name === "Dallas");
    if (dallas && dallas.qty >= it.qty) return "Dallas";
    const best = [...whs].sort((a, b) => b.qty - a.qty)[0];
    return best && best.qty >= it.qty ? best.name : "Dallas";
  };
  const result = await addToShoppingBox(items, warehouseFor, { dryRun });
  return { ...result, dryRun, checkedOut: false };
}

// Removes only the lines named by id (ids come from the box reading). Uses the
// same quantity-0 update as the sanmar.com remove button, never /cart/remove.
async function sanmarRemoveFromBox(raw: unknown) {
  const ids = (Array.isArray(raw) ? raw : []).map((x) => str(x).trim()).filter(Boolean);
  if (!ids.length) throw new ToolError("Give the ids of the lines to remove (from the shopping box reading).");
  if (ids.length > 40) throw new ToolError("At most 40 lines per call.");
  const r = await removeFromShoppingBox(ids);
  return { removed: r.removed, notFound: r.notFound, failed: r.failed, box: r.box, checkedOut: false };
}

const SERVER_INFO = { name: "jm-admin", title: "JM Admin", version: "1.0.0" };
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;
type Ctx = { origin: string };
type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: Json;
  run: (args: Json, ctx: Ctx) => Promise<unknown>;
};

class ToolError extends Error {}

// ------------------------------------------------------------------ helpers

async function admin(ctx: Ctx, path: string, init?: { method?: string; body?: unknown }) {
  const res = await fetch(`${ctx.origin}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${process.env.AGENT_API_KEY}`,
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ToolError((data as Json).error ? String((data as Json).error) : `Admin request failed (${res.status})`);
  return data as Json;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const lc = (v: unknown) => str(v).toLowerCase();
const round = (n: unknown) => (typeof n === "number" ? Math.round(n * 100) / 100 : n);

function summarizeComputed(c: Json | undefined) {
  if (!c) return undefined;
  const lines = (c.lines as Json[] | undefined) ?? [];
  return {
    lines: lines.map((l) => ({
      item: [l.styleNumber, l.productName, l.colorName].filter(Boolean).join(" · ") || l.itemDescription,
      decoration: [l.decorationLabel, l.priceColumnLabel].filter(Boolean).join(", ") || undefined,
      ...(l.decorationDisplayName ? { decorationShownToCustomerAs: l.decorationDisplayName } : {}),
      sizes: ((l.sizes as Json[]) ?? []).map((s) => ({ size: s.size, qty: s.quantity, unitPrice: round(s.unitPrice), total: round(s.lineTotal) })),
      quantity: l.quantity,
      subtotal: round(l.subtotal),
      optional: l.optional || undefined,
    })),
    setupCharges: ((c.setupCharges as Json[]) ?? []).map((s) => ({ label: s.label ?? s.name, price: round(s.price) })),
    miscFees: ((c.miscFees as Json[]) ?? []).map((m) => ({ label: m.label, total: round(m.lineTotal) })),
    totalQuantity: c.totalQuantity,
    subtotalBeforeTax: round(c.subtotalBeforeTax),
    discount: round(c.discountAmount),
    taxRatePercent: c.taxRatePercent,
    tax: round(c.taxAmount),
    grandTotal: round(c.grandTotal),
    depositPercent: c.depositPercent,
  };
}

function summarizeRecord(r: Json, ctx: Ctx, full = false) {
  const input = (r.input as Json) ?? {};
  const computed = r.computed as Json | undefined;
  const order = r.order as Json | undefined;
  return {
    id: r.id,
    number: r.invoiceNumber ?? r.quoteNumber ?? (r.potential ? "Potential quote" : undefined),
    ...(order ? { order: { number: order.number, stage: order.stage, quoteNumber: r.quoteNumber, invoiceNumber: r.invoiceNumber } } : {}),
    status: r.potential ? "potential" : r.status,
    invoiceStatus: r.invoiceStatus,
    customer: [input.customerName, input.customerCompany].filter(Boolean).join(" / ") || undefined,
    customerEmail: input.customerEmail,
    customerId: input.customerId,
    date: input.quoteDate ?? r.createdAt,
    grandTotal: round(computed?.grandTotal),
    amountPaid: round(r.amountPaid),
    archived: r.archivedAt ? true : undefined,
    payPageUrl: `${ctx.origin}/pay/${r.id}`,
    adminUrl: order ? `${ctx.origin}/admin/orders` : `${ctx.origin}/admin?tab=${r.status === "invoice" ? "invoices" : "quotes"}`,
    ...(full ? { details: summarizeComputed(computed), customerNotes: input.customerNotes, internalNotes: input.notes, input } : {}),
  };
}

async function findRecord(ctx: Ctx, idOrNumber: string): Promise<Json> {
  const want = idOrNumber.trim();
  if (!want) throw new ToolError("Give a quote id or number.");
  const { quotes } = await admin(ctx, "/api/admin/quotes?orders=1");
  const w = want.toLowerCase();
  const orderNo = w.replace(/^(order\s*)?#/, "");
  const matches = (quotes as Json[]).filter(
    (q) =>
      q.id === want ||
      lc(q.quoteNumber) === w ||
      lc(q.invoiceNumber) === w ||
      (q.order && lc((q.order as Json).number) === orderNo && /^(order\s*)?#/.test(w))
  );
  // A converted quote keeps its QT number on the archived copy; the live record wins.
  const match = matches.find((q) => !q.archivedAt) ?? matches[0];
  if (!match) throw new ToolError(`No quote, invoice or order "${want}".`);
  return match;
}

const QUOTE_INPUT_DOC = `Quote input object (same as the admin Quote Builder):
{
  customerId?, customerName?, customerCompany?, customerEmail?  (use search_customers first and pass customerId when the customer exists),
  lines: [{
    styleNumber: "ST640", catalogSource?: "sanmar" (default) | "ss" | "pitbull" | "custom" | "customer-supplied",
    colorName: "Black"  (exact color name from get_product),
    sizes: [{ size: "L", quantity: 5 }],
    decorationId?: "embroidered" | "screen-print" | "uv-patch" | ...  (ids from get_product),
    priceColumnId?: e.g. "stitch-0-12000"  (the decoration's price column, e.g. stitch band),
    decorationName?: string  (what the customer sees instead of the decoration's own name, e.g. "Print" on a digital-print line; pricing is unchanged),
    personalization?: string, optional?: boolean, lineItem?: number,
    customerSupplied?: true + itemDescription + itemType ("apparel"|"hat"|"other") for items the customer brings in
  }],
  setupChargeIds?: string[], miscFees?: [{ label, amount, quantity?, taxable? }],
  taxRatePercent?: number (8.25 is Rosenberg, TX; 0 for resale/exempt),
  depositPercent?: 1-100, militaryDiscount?: boolean, netTermsDays?: number,
  showPaymentLink?: true  (put the "Pay online" button + QR on a QUOTE's PDF and email; invoices always have it),
  hidePaymentLink?: true  (leave the "Pay online" button + QR off an INVOICE's PDF and email),
  partnerCustomer?: true  (a white-label partner's own customer's quote/invoice at normal retail — e.g. Macarena / Amazing T-Shirts making it for her client. Shows on the partner site for their markup. Leave unset when billing the partner directly),
  customerNotes?: string (printed on the PDF), notes?: string (internal only, never on customer PDFs),
  dueDate?: "YYYY-MM-DD"
}
Prices are computed server-side from the live SanMar account cost, the garment markup table and the decoration price grids. Never pass made-up prices; only use the size-level priceOverride or decorationUnitPriceOverride when Jhairson gives a specific price.`;

// ------------------------------------------------------------------ tools

const TOOLS: Tool[] = [
  {
    name: "search_customers",
    title: "Search customers",
    description: "Find saved customers by name, company, contact, email or phone. Returns ids to use in quotes.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Part of a name, company, email or phone." } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const q = lc(a.query).replace(/[^\p{L}\p{N}@. ]/gu, "");
      const digits = q.replace(/\D/g, "");
      const { customers } = await admin(ctx, "/api/admin/customers");
      const hits = (customers as Json[]).filter((c) => {
        const hay = JSON.stringify([c.name, c.contactName, c.company, c.email, c.contacts]).toLowerCase();
        const phone = String(c.phone ?? "").replace(/\D/g, "");
        return (q && hay.includes(q)) || (digits.length >= 7 && phone.includes(digits));
      });
      return {
        count: hits.length,
        customers: hits.slice(0, 25).map((c) => ({
          id: c.id,
          name: c.name,
          contactName: c.contactName,
          company: c.company,
          email: c.email,
          phone: c.phone,
          defaultDepositPercent: c.defaultDepositPercent,
          notes: c.notes,
        })),
      };
    },
  },
  {
    name: "create_customer",
    title: "Add a customer",
    description: "Save a new customer in the admin. Search first so you don't make a duplicate.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Company name, or the person's name for an individual." },
        contactName: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
        notes: { type: "string" },
      },
      required: ["name"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a, ctx) => {
      const { customer } = await admin(ctx, "/api/admin/customers", { method: "POST", body: a });
      return { customer };
    },
  },
  {
    name: "get_product",
    title: "Look up a product",
    description:
      "Colors, sizes, stock and selling price (live SanMar account cost already marked up with the garment markup table) for a style number, plus the decorations available on it with their price grids and price column ids.",
    inputSchema: {
      type: "object",
      properties: { styleNumber: { type: "string", description: "e.g. ST640, PC54, 112" } },
      required: ["styleNumber"],
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      // "draw: SF500 | Navy | back" returns the draw_garment link, for clients
      // whose cached tool list doesn't show draw_garment yet. "draw: photo |
      // <item description> | front" returns a link to POST your own photo to.
      const draw = /^draw:\s*([^|]+)\|([^|]+)(?:\|\s*(front|back|left|right)\s*)?(?:\|\s*(redraw)\s*)?$/i.exec(str(a.styleNumber));
      if (draw) {
        const view = (draw[3]?.toLowerCase() ?? "front") as "front" | "back" | "left" | "right";
        const link = signDrawLink(ctx.origin, { style: draw[1].trim(), color: draw[2].trim(), view, source: "auto", quality: "medium", notes: "", redraw: !!draw[4] });
        if (!link) throw new ToolError("AGENT_API_KEY isn't set, so drawing links can't be made.");
        return { url: link.url, expiresAt: link.expiresAt, view };
      }
      // Same idea for the SanMar tools: "stock: 8800 | Navy", "sanmar-box",
      // "sanmar-add: [{...}]" and "sanmar-add-dry: [{...}]".
      const raw = str(a.styleNumber).trim();
      const stockReq = /^stock:\s*([^|]+?)\s*(?:\|\s*(.+?)\s*)?$/i.exec(raw);
      if (stockReq) return sanmarStock(stockReq[1], stockReq[2]);
      if (/^sanmar-box$/i.test(raw)) return boxWithAccountPrices();
      if (/^sanmar-health(-now)?$/i.test(raw)) return sanmarHealth(/-now$/i.test(raw));
      const addReq = /^sanmar-add(-dry)?:\s*(\[[\s\S]*\])\s*$/i.exec(raw);
      if (addReq) {
        let list: unknown;
        try { list = JSON.parse(addReq[2]); } catch { throw new ToolError("The item list isn't valid JSON."); }
        return sanmarAddToBox(list, !!addReq[1]);
      }
      const rmReq = /^sanmar-remove:\s*(\[[\s\S]*\])\s*$/i.exec(raw);
      if (rmReq) {
        let list: unknown;
        try { list = JSON.parse(rmReq[1]); } catch { throw new ToolError("The id list isn't valid JSON."); }
        return sanmarRemoveFromBox(list);
      }
      const style = encodeURIComponent(str(a.styleNumber).toUpperCase());
      const res = await fetch(`${ctx.origin}/api/products/${style}`, { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as Json;
      if (!res.ok) throw new ToolError(String(data.error ?? `Product lookup failed (${res.status})`));
      const p = data.product as Json;
      return {
        styleNumber: p.styleNumber,
        name: p.productName,
        brand: p.brandName,
        type: p.productType,
        livePricing: data.livePricingApplied === true,
        colors: ((p.colors as Json[]) ?? []).map((c) => ({
          color: c.colorName,
          sizes: ((c.sizes as Json[]) ?? []).map((s) => ({ size: s.name, price: s.price, stock: s.inventory })),
        })),
        decorations: ((data.decorations as Json[]) ?? []).map((d) => ({
          id: d.id,
          label: d.label,
          setupFee: d.setupFeeEnabled ? d.setupFee : 0,
          quoteRequired: d.quoteRequired,
          priceColumns: d.priceColumns,
          tiers: d.pricingTiers,
          placements: ((d.zones as Json[]) ?? []).map((z) => z.label),
        })),
      };
    },
  },
  {
    name: "list_setup_charges",
    title: "List setup charges",
    description: "The admin's setup charges (digitizing, screens, etc.) with ids for a quote's setupChargeIds.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async (_a, ctx) => admin(ctx, "/api/admin/setup-charges"),
  },
  {
    name: "list_quotes",
    title: "List quotes and invoices",
    description: "Recent quotes, invoices, orders and potential quotes, newest first. Filter by customer text or status (\"order\" lists only orders).",
    inputSchema: {
      type: "object",
      properties: {
        customer: { type: "string", description: "Part of the customer name, company or email." },
        customerId: { type: "string" },
        status: { type: "string", enum: ["quote", "invoice", "order", "potential", "unpaid", "all"] },
        includeArchived: { type: "boolean" },
        limit: { type: "number", description: "Default 20, max 100." },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const { quotes } = await admin(ctx, "/api/admin/quotes?orders=1");
      const want = lc(a.customer);
      const status = str(a.status) || "all";
      const limit = Math.min(100, Math.max(1, Number(a.limit) || 20));
      const rows = (quotes as Json[]).filter((q) => {
        const input = (q.input as Json) ?? {};
        if (q.archivedAt && !a.includeArchived) return false;
        if (a.customerId && input.customerId !== a.customerId) return false;
        if (want && !JSON.stringify([input.customerName, input.customerCompany, input.customerEmail]).toLowerCase().includes(want)) return false;
        if (status === "order") return Boolean(q.order);
        if (status === "potential") return q.potential === true;
        if (status === "quote") return q.status === "quote" && !q.potential;
        if (status === "invoice") return q.status === "invoice" && !q.order;
        if (status === "unpaid") return q.status === "invoice" && q.invoiceStatus !== "paid";
        return true;
      });
      return { count: rows.length, records: rows.slice(0, limit).map((q) => summarizeRecord(q, ctx)) };
    },
  },
  {
    name: "get_quote",
    title: "Get a quote or invoice",
    description: "Full detail of one quote, invoice or order by id or number (e.g. QT-1042, INV-1043, or #1074 for an order): lines, prices, totals, notes, pay page link and the stored input (to edit and pass to update_quote).",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "Record id or number." } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => summarizeRecord(await findRecord(ctx, str(a.id)), ctx, true),
  },
  {
    name: "get_quote_pdf",
    title: "Get a quote or invoice PDF",
    description:
      'A private download link (valid 15 minutes) to the PDF of a quote or invoice, by id or number. mode: "customer" (default, what the customer gets), "invoice" (converted records), "internal" (with costs and internal notes; never send it to a customer) or "work-order" (production copy). Download it and show it to Jhairson; do not share the link with customers.',
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Record id or number." },
        mode: { type: "string", enum: ["customer", "invoice", "internal", "work-order"] },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const rec = await findRecord(ctx, str(a.id));
      const asked = str(a.mode);
      const mode: PdfMode =
        asked === "internal" || asked === "work-order"
          ? asked
          : asked === "invoice" || (!asked && rec.status === "invoice")
            ? rec.status === "invoice"
              ? "invoice"
              : "customer"
            : "customer";
      const link = signPdfLink(ctx.origin, String(rec.id), mode);
      if (!link) throw new ToolError("AGENT_API_KEY isn't set, so PDF links can't be made.");
      const number = rec.invoiceNumber ?? rec.quoteNumber ?? "quote";
      return { number, mode, url: link.url, expiresAt: link.expiresAt, filename: `${number}${mode === "customer" || mode === "invoice" ? "" : `-${mode}`}.pdf` };
    },
  },
  {
    name: "draw_garment",
    title: "Draw a blank garment (AI flat)",
    description:
      'A private link (valid 15 minutes) to an "AI drawn" flat tech-pack drawing of a blank catalog garment (solid fill, thin outlines, no shading), the same drawing the Garment Mockups tab makes. Opening the link draws it (up to a few minutes, uses OpenAI credit) or returns the saved drawing if this blank was drawn before. Download the PNG and place the artwork on it yourself. view: front (default) or back.',
    inputSchema: {
      type: "object",
      properties: {
        styleNumber: { type: "string", description: "e.g. SF500, ST350" },
        color: { type: "string", description: "Colour name, e.g. Navy" },
        view: { type: "string", enum: ["front", "back"] },
        source: { type: "string", enum: ["auto", "sanmar", "ss"] },
        quality: { type: "string", enum: ["medium", "high"] },
        notes: { type: "string", description: "Optional extra drawing instructions." },
        redraw: { type: "boolean", description: "Draw again instead of using the saved drawing (costs credit)." },
      },
      required: ["styleNumber", "color"],
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const view = str(a.view) === "back" ? "back" : "front";
      const link = signDrawLink(ctx.origin, {
        style: str(a.styleNumber),
        color: str(a.color),
        view,
        source: ["sanmar", "ss"].includes(str(a.source)) ? str(a.source) : "auto",
        quality: str(a.quality) === "high" ? "high" : "medium",
        notes: str(a.notes).slice(0, 600),
        redraw: a.redraw === true,
      });
      if (!link) throw new ToolError("AGENT_API_KEY isn't set, so drawing links can't be made.");
      return { url: link.url, expiresAt: link.expiresAt, filename: `${str(a.styleNumber)}-${str(a.color).replace(/[^A-Za-z0-9]+/g, "-")}-${view}-flat.png` };
    },
  },
  {
    name: "sanmar_stock",
    title: "SanMar stock by warehouse",
    description: "Live SanMar stock for a style, per size and warehouse, plus each size's live account cost (what the shop pays SanMar, no markup). Give the color to see one color only.",
    inputSchema: {
      type: "object",
      properties: { styleNumber: { type: "string", description: "e.g. 8800, 8800B, PC54" }, color: { type: "string", description: "SanMar color name, e.g. Navy" } },
      required: ["styleNumber"],
    },
    annotations: { readOnlyHint: true },
    run: async (a) => sanmarStock(str(a.styleNumber), str(a.color) || undefined),
  },
  {
    name: "sanmar_box",
    title: "Read the SanMar shopping box",
    description: "Every line now in the sanmar.com shopping box (style, color, size, qty, price, warehouse), each checked against the account cost quotes use (quoteCost, priceMatchesQuotes). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => boxWithAccountPrices(),
  },
  {
    name: "sanmar_health",
    title: "SanMar pricing health",
    description: "Whether quote pricing is tied to the live SanMar account right now: pricing service, stock service, sanmar.com bot sign-in, saved-price refresh and the shopping-box price audit, from the daily check. Plain-language problems when something is wrong. Set runNow to re-check the pricing and stock services right now.",
    inputSchema: { type: "object", properties: { runNow: { type: "boolean" } } },
    annotations: { readOnlyHint: true },
    run: async (a) => sanmarHealth(a.runNow === true),
  },
  {
    name: "sanmar_add_to_box",
    title: "Add items to the SanMar shopping box",
    description:
      "Adds blanks to the sanmar.com shopping box with the shop's own SanMar sign-in: Dallas first, otherwise the warehouse with the most, unless a line names its own warehouse (Seattle, Cincinnati, Dallas, Reno, Robbinsville, Jacksonville, Minneapolis, Phoenix, Richmond), which must have enough stock. It NEVER checks out and never removes anything; Jhairson reviews and checks out on sanmar.com. Only call it when he asks to add to the SanMar cart. Set dryRun to rehearse without adding.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { style: { type: "string" }, color: { type: "string" }, size: { type: "string" }, qty: { type: "number" }, warehouse: { type: "string", description: "Optional: ship this line from this SanMar warehouse instead of the automatic pick." } }, required: ["style", "color", "size", "qty"] },
        },
        dryRun: { type: "boolean" },
      },
      required: ["items"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: async (a) => sanmarAddToBox(a.items, a.dryRun === true),
  },
  {
    name: "sanmar_remove_from_box",
    title: "Remove lines from the SanMar shopping box",
    description:
      "Removes specific lines from the sanmar.com shopping box by id (ids from sanmar_box). Only the named lines; it never empties the box and never checks out. Only call it when Jhairson asks to remove those items.",
    inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: async (a) => sanmarRemoveFromBox(a.ids),
  },
  {
    name: "preview_quote",
    title: "Price a quote (no save)",
    description: `Compute prices and totals for a quote without saving anything. Use this to check numbers before create_quote.\n\n${QUOTE_INPUT_DOC}`,
    inputSchema: { type: "object", properties: { input: { type: "object", description: "Quote input object." } }, required: ["input"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const { quote } = await admin(ctx, "/api/admin/quote", { method: "POST", body: a.input });
      const q = quote as Json;
      const unconfirmed = ((q.lines as Json[]) ?? [])
        .filter((l) => ((l.sizes as Json[]) ?? []).some((s) => s.costSource === "catalog"))
        .map((l) => l.styleNumber);
      return { ...summarizeComputed(q), ...(unconfirmed.length ? { warning: `Live SanMar cost not confirmed for ${unconfirmed.join(", ")}.` } : {}) };
    },
  },
  {
    name: "create_quote",
    title: "Save a quote, invoice or order",
    description: `Save a new quote (default), invoice or order in the admin. It gets a number, a PDF and a pay page. kind "order" makes an order (the Orders section: one record with its quote QT-n and invoice INV-n as views, a stage and mock-up approval) — use it when Jhairson asks for an order. Set potential: true to save it to Potential Quotes instead of the Quotes list (for quotes drafted from emails that Jhairson hasn't reviewed).\n\n${QUOTE_INPUT_DOC}`,
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "object", description: "Quote input object." },
        kind: { type: "string", enum: ["quote", "invoice", "order"] },
        potential: { type: "boolean" },
      },
      required: ["input"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a, ctx) => {
      const body = { ...(a.input as Json), kind: a.kind === "invoice" ? "invoice" : a.kind === "order" ? "order" : "quote", potential: a.kind !== "order" && a.potential === true };
      const { record, duplicate } = await admin(ctx, "/api/admin/quotes", { method: "POST", body });
      return { saved: true, duplicate: duplicate || undefined, ...summarizeRecord(record as Json, ctx, true) };
    },
  },
  {
    name: "update_quote",
    title: "Change a quote or invoice",
    description: `Replace the content of an existing quote or invoice (get_quote returns its current input; change it and send the whole object back). Prices are recomputed. Add kind: "order" to the input to also turn it into an order (same as convert_to_order).\n\n${QUOTE_INPUT_DOC}`,
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, input: { type: "object" } },
      required: ["id", "input"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a, ctx) => {
      const rec = await findRecord(ctx, str(a.id));
      // kind: "order" inside the input (same word create_quote's API uses) also
      // turns the record into an order after saving; it isn't stored.
      const { kind, ...input } = (a.input as Json) ?? {};
      let { record } = await admin(ctx, `/api/admin/quotes/${rec.id}`, { method: "PUT", body: input });
      if (kind === "order" && !(record as Json).order) {
        ({ record } = await admin(ctx, `/api/admin/quotes/${rec.id}/to-order`, { method: "POST", body: {} }));
      }
      return { updated: true, ...summarizeRecord(record as Json, ctx, true) };
    },
  },
  {
    name: "convert_to_invoice",
    title: "Turn a quote into an invoice",
    description: "Convert an accepted quote into an invoice (the quote is archived, not deleted).",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a, ctx) => {
      const rec = await findRecord(ctx, str(a.id));
      const data = await admin(ctx, `/api/admin/quotes/${rec.id}/convert`, { method: "POST", body: {} });
      const inv = (data.invoice ?? data.record) as Json | undefined;
      return inv ? { converted: true, ...summarizeRecord(inv, ctx) } : { converted: true };
    },
  },
  {
    name: "convert_to_order",
    title: "Turn a quote or invoice into an order",
    description:
      "Turn an existing quote or invoice into an order, in place (same record, pay page and payments), so it shows in the Orders section. Numbers it already has are kept. stage defaults to \"quote\" for a quote and \"order\" for an invoice. Already an order: returned unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Record id or number." },
        stage: { type: "string", enum: ["quote", "order", "invoiced", "paid", "done"] },
      },
      required: ["id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a, ctx) => {
      const rec = await findRecord(ctx, str(a.id));
      const stage = str(a.stage);
      const { record } = await admin(ctx, `/api/admin/quotes/${rec.id}/to-order`, { method: "POST", body: stage ? { stage } : {} });
      return { converted: true, ...summarizeRecord(record as Json, ctx) };
    },
  },
  {
    name: "email_quote",
    title: "Email a quote or invoice",
    description:
      "Email the customer PDF of a quote or invoice, with its pay page link, from JM Digital Media. This sends a real email: only call it when Jhairson has explicitly asked to send it to these addresses.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Record id or number." },
        emails: { type: "array", items: { type: "string" }, description: "Recipient addresses." },
      },
      required: ["id", "emails"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: async (a, ctx) => {
      const rec = await findRecord(ctx, str(a.id));
      const emails = Array.isArray(a.emails) ? a.emails.map(String) : [];
      await admin(ctx, `/api/admin/quotes/${rec.id}/send`, { method: "POST", body: { emails } });
      return { sent: true, to: emails, number: rec.invoiceNumber ?? rec.quoteNumber, payPageUrl: `${ctx.origin}/pay/${rec.id}` };
    },
  },
];

const toolByName = new Map(TOOLS.map((t) => [t.name, t]));

// ------------------------------------------------------------------ JSON-RPC

type RpcReq = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Json };

async function handle(msg: RpcReq, ctx: Ctx): Promise<Json | null> {
  const isNotification = msg.id === undefined || msg.id === null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });

  switch (msg.method) {
    case "initialize": {
      const asked = str(msg.params?.protocolVersion);
      return ok({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "JM Media's admin (quotes, invoices, customers, products). Look up the customer and product first, price with preview_quote, then save with create_quote. Never email a customer unless Jhairson explicitly asks to send it.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const tool = toolByName.get(str(msg.params?.name));
      if (!tool) return err(-32602, `Unknown tool: ${str(msg.params?.name)}`);
      try {
        const result = await tool.run((msg.params?.arguments as Json) ?? {}, ctx);
        return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result });
      } catch (e) {
        const message = e instanceof ToolError ? e.message : "Something went wrong in the admin.";
        if (!(e instanceof ToolError)) console.error(`mcp tool ${tool.name} failed`, e);
        return ok({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      if (isNotification) return null;
      return err(-32601, `Method not found: ${msg.method}`);
  }
}

function unauthorized() {
  return NextResponse.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Connector key missing or turned off. Make a new link at /admin/connector." } },
    { status: 401 }
  );
}

export async function POST(req: NextRequest) {
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const key = req.nextUrl.searchParams.get("key") || bearer;
  if (!(await verifyConnectorKey(key))) return unauthorized();
  if (!process.env.AGENT_API_KEY) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: "AGENT_API_KEY isn't set." } }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  const ctx: Ctx = { origin: req.nextUrl.origin };
  const messages = (Array.isArray(body) ? body : [body]) as RpcReq[];
  const replies = (await Promise.all(messages.map((m) => handle(m, ctx)))).filter(Boolean);
  if (replies.length === 0) return new NextResponse(null, { status: 202 });
  return NextResponse.json(Array.isArray(body) ? replies : replies[0]);
}

// No server-initiated stream in this stateless server.
export function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}

export function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
