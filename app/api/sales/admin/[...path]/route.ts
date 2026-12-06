import { NextRequest, NextResponse } from "next/server";
import { getSalesUser } from "@/lib/sales-auth";
import { getDecorationTypes } from "@/lib/decoration-types-store";
import { getSetupCharges } from "@/lib/setup-charges-store";
import { getGarmentMarkupSettings } from "@/lib/garment-markup-store";
import { computeQuote, isValidQuoteInput, QuoteInput, QuoteInputError } from "@/lib/quote";
import { loadQuoteProducts } from "@/lib/quote-products";
import { renderQuotePdf, QuotePdfMode } from "@/lib/quote-pdf";
import {
  convertTestRecord,
  createTestRecord,
  deleteTestRecord,
  duplicateTestRecord,
  getTestRecord,
  listTestRecords,
  updateTestRecord,
} from "@/lib/sales-test-store";

export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Sales TEST sandbox for the admin quote builder
// ---------------------------------------------------------------------------
// The sales builder page reuses components/AdminQuoteBuilder unchanged, and
// rewrites every /api/admin/* request it makes to /api/sales/admin/* (see
// components/sales/SalesAdminSandbox.tsx). This route decides what each one
// may do:
//   - READ-ONLY lookups (catalog search, product prices, decoration types,
//     setup charges, terms, tax rates, markup table, quote math, preview
//     PDF) are forwarded to the real admin route with the server's agent key.
//   - Quotes/invoices are saved ONLY in the test store
//     (lib/sales-test-store.ts), never the real admin.
//   - Customers come from an empty test list, never the real customer list.
//   - Everything else (settings changes, emailing, orders, payments,
//     Pitbull cost saves…) is refused.
// ---------------------------------------------------------------------------

const READ_ONLY_GET = new Set([
  "decoration-types",
  "payment-terms",
  "setup-charges",
  "tax-rates",
  "garment-markup",
  "pitbull/prices",
  "pitbull/product",
  "pitbull/search",
  "quote/search-products",
  "quote/manual-product",
]);
const READ_ONLY_POST = new Set(["quote", "quote/pdf"]);

function refuse(what: string) {
  return NextResponse.json({ error: `${what} is turned off in the sales test version.` }, { status: 403 });
}

async function forward(req: NextRequest, path: string): Promise<NextResponse> {
  const key = process.env.AGENT_API_KEY;
  if (!key) return NextResponse.json({ error: "Lookups aren't set up on this deployment." }, { status: 503 });
  const res = await fetch(`${req.nextUrl.origin}/api/admin/${path}${req.nextUrl.search}`, {
    method: req.method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    body: req.method === "POST" ? await req.text() : undefined,
    cache: "no-store",
  });
  return new NextResponse(res.body, {
    status: res.status,
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/json",
      ...(res.headers.get("content-disposition")
        ? { "Content-Disposition": res.headers.get("content-disposition")! }
        : {}),
    },
  });
}

async function compute(body: QuoteInput) {
  const [productsByStyle, decorations, setupCharges, garmentMarkup] = await Promise.all([
    loadQuoteProducts(body.lines),
    getDecorationTypes(),
    getSetupCharges(),
    getGarmentMarkupSettings(),
  ]);
  return computeQuote(body, productsByStyle, decorations, setupCharges, garmentMarkup.breakpoints);
}

async function handle(req: NextRequest, segments: string[]): Promise<NextResponse> {
  const user = await getSalesUser();
  if (!user) return NextResponse.json({ error: "Sign in to the sales site first." }, { status: 401 });
  const repId = user.repId;
  const path = segments.join("/");
  const method = req.method;

  if (method === "GET" && READ_ONLY_GET.has(path)) return forward(req, path);
  if (method === "POST" && READ_ONLY_POST.has(path)) return forward(req, path);

  if (path === "customers" && method === "GET") return NextResponse.json({ customers: [], persistent: true });
  if (path.startsWith("customers")) return NextResponse.json({ customer: null });

  try {
    if (path === "quotes") {
      if (method === "GET") return NextResponse.json({ quotes: await listTestRecords(repId), persistent: true });
      if (method === "POST") {
        const body = await req.json().catch(() => null);
        if (!isValidQuoteInput(body)) return NextResponse.json({ error: "Invalid quote input" }, { status: 400 });
        const rawKind = (body as { kind?: unknown }).kind;
        if (rawKind === "order") return refuse("Creating orders");
        const kind = rawKind === "invoice" ? "invoice" : "quote";
        const { record, persisted } = await createTestRecord(repId, body, await compute(body), kind);
        return NextResponse.json({ ok: true, record, persisted });
      }
    }

    const m = path.match(/^quotes\/([^/]+)(?:\/(.+))?$/);
    if (m) {
      const [, id, action] = m;
      if (!action) {
        if (method === "GET") {
          const record = await getTestRecord(repId, id);
          return record
            ? NextResponse.json({ record })
            : NextResponse.json({ error: "Quote not found" }, { status: 404 });
        }
        if (method === "PUT") {
          const body = await req.json().catch(() => null);
          if (!isValidQuoteInput(body)) return NextResponse.json({ error: "Invalid quote input" }, { status: 400 });
          const { record, persisted } = await updateTestRecord(repId, id, body, await compute(body));
          return record
            ? NextResponse.json({ ok: true, record, persisted })
            : NextResponse.json({ error: "Quote not found" }, { status: 404 });
        }
        if (method === "DELETE") {
          return (await deleteTestRecord(repId, id))
            ? NextResponse.json({ ok: true, persisted: true })
            : NextResponse.json({ error: "Quote not found" }, { status: 404 });
        }
      }
      if (action === "convert" && method === "POST") {
        const { record, persisted } = await convertTestRecord(repId, id);
        return record
          ? NextResponse.json({ ok: true, record, persisted })
          : NextResponse.json({ error: "Quote not found" }, { status: 404 });
      }
      if (action === "duplicate" && method === "POST") {
        const body = await req.json().catch(() => null);
        const kind = body?.kind === "invoice" ? "invoice" : "quote";
        const { record, persisted } = await duplicateTestRecord(repId, id, kind);
        return record
          ? NextResponse.json({ ok: true, record, persisted })
          : NextResponse.json({ error: "Quote not found" }, { status: 404 });
      }
      if (action === "pdf" && method === "GET") {
        const record = await getTestRecord(repId, id);
        if (!record) return NextResponse.json({ error: "Quote not found" }, { status: 404 });
        const raw = req.nextUrl.searchParams.get("mode");
        const mode: QuotePdfMode =
          raw === "internal"
            ? "internal"
            : raw === "work-order"
              ? "work-order"
              : raw === "invoice" && record.status === "invoice"
                ? "invoice"
                : "customer";
        const pdf = await renderQuotePdf(record.computed, mode, {
          invoiceNumber: record.invoiceNumber,
          invoiceStatus: record.invoiceStatus,
          quoteNumber: record.quoteNumber,
        });
        const name = (record.invoiceNumber ?? record.quoteNumber ?? "test").toLowerCase();
        return new NextResponse(new Uint8Array(pdf), {
          headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}.pdf"` },
        });
      }
      if (action === "send") return refuse("Emailing customers");
      if (action === "to-order") return refuse("Turning quotes into orders");
    }
  } catch (err) {
    if (err instanceof QuoteInputError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error(`sales sandbox ${method} ${path} failed`, err);
    return NextResponse.json({ error: "Something went wrong in the test version." }, { status: 500 });
  }

  return refuse("That action");
}

type Ctx = { params: Promise<{ path: string[] }> };
export async function GET(req: NextRequest, { params }: Ctx) {
  return handle(req, (await params).path);
}
export async function POST(req: NextRequest, { params }: Ctx) {
  return handle(req, (await params).path);
}
export async function PUT(req: NextRequest, { params }: Ctx) {
  return handle(req, (await params).path);
}
export async function DELETE(req: NextRequest, { params }: Ctx) {
  return handle(req, (await params).path);
}
