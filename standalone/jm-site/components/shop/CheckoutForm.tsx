"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "@/components/shop/Cart";
import { money, priceCart, shop } from "@/shop/pricing";

// The site's own checkout, like the invoice pay page on the admin site: the
// card goes into Square's card form right here (no redirect), which returns a
// one-time token; /api/shop/pay on the admin site re-prices the cart, creates
// the Square order and charges that token for exactly the order total.

const SHOP_API = new URL(process.env.NEXT_PUBLIC_SHOP_CHECKOUT_URL || "https://hat-order-site.vercel.app/api/shop/checkout").origin;
const DESIGNER_ORIGIN = new URL(process.env.NEXT_PUBLIC_GANG_SHEET_URL || "https://hat-order-site.vercel.app/gang-sheet").origin;

type TokenResult = { status: string; token?: string; errors?: { message: string }[] };
type CardInstance = { attach: (el: HTMLElement | string) => Promise<void>; destroy?: () => Promise<void>; tokenize: () => Promise<TokenResult> };
type SquareSdk = { payments: (appId: string, locationId: string) => { card: (opts?: Record<string, unknown>) => Promise<CardInstance> } };
type Config = { live: boolean; appId: string; locationId: string; environment: "production" | "sandbox" };

const sdk = () => (window as unknown as { Square?: SquareSdk }).Square;

function loadSdk(env: Config["environment"]): Promise<void> {
  if (sdk()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = env === "production" ? "https://web.squarecdn.com/v1/square.js" : "https://sandbox.web.squarecdn.com/v1/square.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("The card form didn't load. Check your connection and refresh."));
    document.body.appendChild(s);
  });
}

export default function CheckoutForm() {
  const router = useRouter();
  const { items, sheets, fulfillment, setFulfillment, clear } = useCart();
  const priced = priceCart(items, fulfillment, sheets);
  const empty = priced.lines.length === 0 && priced.sheetLines.length === 0;

  const [contact, setContact] = useState({ name: "", email: "", phone: "" });
  const [addr, setAddr] = useState({ line1: "", line2: "", city: "", state: "TX", zip: "" });
  const [notes, setNotes] = useState("");
  const [config, setConfig] = useState<Config | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cardEl = useRef<HTMLDivElement>(null);
  const card = useRef<CardInstance | null>(null);

  useEffect(() => {
    fetch(`${SHOP_API}/api/shop/config`)
      .then((r) => r.json())
      .then((c: Config) => setConfig(c))
      .catch(() => setConfig({ live: false, appId: "", locationId: "", environment: "sandbox" }));
  }, []);

  useEffect(() => {
    if (!config?.live || empty) return;
    let cancelled = false;
    (async () => {
      try {
        await loadSdk(config.environment);
        const s = sdk();
        if (!s || cancelled || !cardEl.current) return;
        const c = await s.payments(config.appId, config.locationId).card({
          style: { input: { fontSize: "16px", color: "#18213a" }, ".input-container.is-focus": { borderColor: "#1d2b4f" } },
        });
        await c.attach(cardEl.current);
        if (cancelled) {
          c.destroy?.();
          return;
        }
        card.current = c;
        setCardReady(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : "The card form didn't load. Refresh the page.");
      }
    })();
    return () => {
      cancelled = true;
      card.current?.destroy?.();
      card.current = null;
      setCardReady(false);
    };
  }, [config, empty]);

  function check(): string {
    if (!contact.name.trim()) return "Enter your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email.trim())) return "Enter a valid email address.";
    if (contact.phone.replace(/\D/g, "").length < 10) return "Enter a phone number so we can text you about your order.";
    if (fulfillment === "ship") {
      if (!addr.line1.trim() || !addr.city.trim()) return "Enter your shipping address.";
      if (!/^[A-Za-z]{2}$/.test(addr.state.trim())) return "Enter the state as two letters, like TX.";
      if (!/^\d{5}(-\d{4})?$/.test(addr.zip.trim())) return "Enter a 5-digit ZIP code.";
    }
    return "";
  }

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const problem = check();
    if (problem) return setError(problem);
    setBusy(true);
    try {
      let sourceId = "demo";
      if (config?.live) {
        if (!card.current) throw new Error("The card form is still loading.");
        const t = await card.current.tokenize();
        if (t.status !== "OK" || !t.token) throw new Error(t.errors?.[0]?.message ?? "Check your card details.");
        sourceId = t.token;
      }
      const res = await fetch(`${SHOP_API}/api/shop/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, sheets, fulfillment, contact, address: addr, notes, sourceId, attemptId: crypto.randomUUID() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Your order didn't go through. Try again.");
      const q = new URLSearchParams({ f: fulfillment, ref: data.ref });
      if (data.demo) q.set("demo", "1");
      clear();
      router.push(`/shop/thanks?${q}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your order didn't go through. Try again.");
      setBusy(false);
    }
  }

  if (empty) {
    return (
      <div className="co-empty">
        <p className="lede">Your cart is empty.</p>
        <div className="dtf-ctas">
          <a className="btn btn-red" href="/shop">Browse products</a>
          <a className="btn btn-line" href="/dtf-transfers">DTF transfers</a>
        </div>
      </div>
    );
  }

  return (
    <form className="co-grid" onSubmit={pay} noValidate>
      <div className="co-main">
        <section className="co-card" aria-labelledby="co-contact">
          <h2 id="co-contact">Contact</h2>
          <div className="co-fields">
            <div className="field co-span">
              <label htmlFor="co-name">Name</label>
              <input id="co-name" autoComplete="name" value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} required />
            </div>
            <div className="field">
              <label htmlFor="co-email">Email</label>
              <input id="co-email" type="email" autoComplete="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} required />
            </div>
            <div className="field">
              <label htmlFor="co-phone">Mobile phone</label>
              <input id="co-phone" type="tel" autoComplete="tel" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} required />
            </div>
          </div>
        </section>

        <section className="co-card" aria-labelledby="co-delivery">
          <h2 id="co-delivery">Delivery</h2>
          <fieldset className="fulfil">
            <legend className="sr-only">How do you want it?</legend>
            <label className={fulfillment === "ship" ? "on" : ""}>
              <input type="radio" name="co-fulfil" checked={fulfillment === "ship"} onChange={() => setFulfillment("ship")} />
              <span>
                <b>Ship it</b>
                <small>{shop.shipping.note}</small>
              </span>
              <em>{money(priceCart(items, "ship", sheets).shippingCents)}</em>
            </label>
            <label className={fulfillment === "pickup" ? "on" : ""}>
              <input type="radio" name="co-fulfil" checked={fulfillment === "pickup"} onChange={() => setFulfillment("pickup")} />
              <span>
                <b>{shop.pickup.label}</b>
                <small>{shop.pickup.note}</small>
              </span>
              <em>{money(0)}</em>
            </label>
          </fieldset>
          {fulfillment === "ship" && (
            <div className="co-fields co-address">
              <div className="field co-span">
                <label htmlFor="co-line1">Street address</label>
                <input id="co-line1" autoComplete="address-line1" value={addr.line1} onChange={(e) => setAddr({ ...addr, line1: e.target.value })} />
              </div>
              <div className="field co-span">
                <label htmlFor="co-line2">Apt, suite, unit <span className="opt">(optional)</span></label>
                <input id="co-line2" autoComplete="address-line2" value={addr.line2} onChange={(e) => setAddr({ ...addr, line2: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="co-city">City</label>
                <input id="co-city" autoComplete="address-level2" value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
              </div>
              <div className="co-two">
                <div className="field">
                  <label htmlFor="co-state">State</label>
                  <input id="co-state" autoComplete="address-level1" maxLength={2} value={addr.state} onChange={(e) => setAddr({ ...addr, state: e.target.value.toUpperCase() })} />
                </div>
                <div className="field">
                  <label htmlFor="co-zip">ZIP</label>
                  <input id="co-zip" inputMode="numeric" autoComplete="postal-code" maxLength={10} value={addr.zip} onChange={(e) => setAddr({ ...addr, zip: e.target.value })} />
                </div>
              </div>
            </div>
          )}
          <div className="field co-notes">
            <label htmlFor="co-notes">Order notes <span className="opt">(optional)</span></label>
            <textarea id="co-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </section>

        <section className="co-card" aria-labelledby="co-pay">
          <h2 id="co-pay">Payment</h2>
          {config === null ? (
            <p className="muted">Loading the card form…</p>
          ) : config.live ? (
            <div ref={cardEl} className="co-card-form" />
          ) : (
            <p className="co-test">Test mode: online payments aren&apos;t switched on here, so no card is charged.</p>
          )}
          <p className="co-secure">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
            Card details go straight to Square, our payment processor. We never see or store your card number.
          </p>
        </section>
      </div>

      <aside className="co-summary" aria-labelledby="co-summary-h">
        <h2 id="co-summary-h">Order summary</h2>
        <ul className="co-lines">
          {priced.lines.map(({ product, qty, lineCents }) => (
            <li key={product.slug}>
              <span className="co-thumb">
                <img src={product.images[0]} alt="" width={56} height={70} />
                <span className="co-qty">{qty}</span>
              </span>
              <span className="co-line-name">
                {product.name}
                <small>{product.color}</small>
              </span>
              <b>{money(lineCents)}</b>
            </li>
          ))}
          {priced.sheetLines.map(({ sheet, label, lineCents }) => (
            <li key={sheet.id}>
              <span className="co-thumb cart-sheet-thumb">
                <img
                  src={`${DESIGNER_ORIGIN}/api/gang-sheet/${sheet.id}/file?kind=preview`}
                  alt=""
                  width={56}
                  height={70}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
                />
                <span className="co-qty">{sheet.qty}</span>
              </span>
              <span className="co-line-name">
                {label}
                <small>{sheet.number}</small>
              </span>
              <b>{money(lineCents)}</b>
            </li>
          ))}
        </ul>
        <dl className="totals">
          <div><dt>Subtotal</dt><dd>{money(priced.subtotalCents)}</dd></div>
          <div><dt>{fulfillment === "ship" ? "Shipping" : "Pickup"}</dt><dd>{money(priced.shippingCents)}</dd></div>
          <div><dt>Sales tax ({shop.taxRatePercent}%)</dt><dd>{money(priced.taxCents)}</dd></div>
          <div className="grand"><dt>Total</dt><dd>{money(priced.totalCents)}</dd></div>
        </dl>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn btn-red co-pay-btn" type="submit" disabled={busy || (config?.live === true && !cardReady)}>
          {busy ? "Placing your order…" : config && !config.live ? `Place test order · ${money(priced.totalCents)}` : `Pay ${money(priced.totalCents)}`}
        </button>
        <a className="co-back" href="/shop">Keep shopping</a>
      </aside>
    </form>
  );
}
