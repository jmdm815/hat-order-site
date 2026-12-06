"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  DEMO_APPROVAL_CODE,
  DEMO_DISCOUNTS,
  type DemoLine,
  type DemoQuote,
  customerEach,
  customerTotal,
  houseTotal,
  money,
} from "@/lib/sales-demo-data";

const LEVELS = [0, 5, 10, 15, 20, 25, 30];

// Fires `fn` on a second tap within 450 ms. A single tap does nothing, so the
// hidden switches can't be hit by accident.
function useDoubleTap(fn: () => void) {
  const last = useRef(0);
  return () => {
    const now = Date.now();
    if (now - last.current < 450) {
      last.current = 0;
      fn();
    } else {
      last.current = now;
    }
  };
}

function Picture({ line }: { line: DemoLine }) {
  const c = line.colorHex;
  return (
    <div className="w-28 h-28 sm:w-32 sm:h-32 shrink-0 bg-slate-100 rounded-xl grid place-items-center">
      {line.picture === "hat" ? (
        <svg role="img" aria-label={`${line.color} ${line.name}`} width="96" height="96" viewBox="0 0 100 100">
          <path d="M18 62 C18 34 34 22 52 22 C70 22 84 34 84 62 Z" fill={c} />
          <path d="M52 22 C62 22 72 30 76 44 L84 62 L60 62 Z" fill="#000" opacity=".18" />
          <path d="M10 64 C30 58 70 58 92 64 C88 72 20 74 10 64 Z" fill={c} />
          <rect x="34" y="38" width="22" height="14" rx="3" fill="#f2b632" />
        </svg>
      ) : (
        <svg role="img" aria-label={`${line.color} ${line.name}`} width="96" height="96" viewBox="0 0 100 100">
          <path d="M36 14 L22 20 L8 36 L18 46 L26 40 L26 92 L74 92 L74 40 L82 46 L92 36 L78 20 L64 14 C60 20 40 20 36 14 Z" fill={c} />
          {line.picture === "polo" && <path d="M40 14 L50 30 L60 14 C56 18 44 18 40 14 Z" fill="#000" opacity=".2" />}
          <rect x="58" y="36" width="10" height="7" rx="1.5" fill="#f2b632" />
        </svg>
      )}
    </div>
  );
}

export default function SalesQuoteScreen({ quote, repName }: { quote: DemoQuote; repName: string }) {
  const [view, setView] = useState<"rep" | "customer">("rep");
  const [level, setLevel] = useState(quote.startLevel);
  const [discount, setDiscount] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const [showDiscount, setShowDiscount] = useState(false);
  const [requested, setRequested] = useState(false);
  const [code, setCode] = useState("");

  const toCustomer = useDoubleTap(() => {
    setShowDetails(false);
    setShowDiscount(false);
    setView("customer");
  });
  const toRep = useDoubleTap(() => setView("rep"));

  const picked = DEMO_DISCOUNTS.find((d) => d.pct === discount)!;
  const approved = !picked.needsApproval || code.trim() === DEMO_APPROVAL_CODE;
  const appliedDiscount = approved ? discount : 0;

  const house = houseTotal(quote);
  const before = customerTotal(quote, level);
  const total = customerTotal(quote, level, appliedDiscount);
  const pieces = quote.lines.reduce((t, l) => t + l.sizes.reduce((s, z) => s + z.qty, 0), 0);
  const label = quote.kind === "invoice" ? "Invoice" : "Quote";

  const header = (statusTag: React.ReactNode) => (
    <div className="flex justify-between items-start gap-4">
      <div className="min-w-0">
        <div className="text-sm text-slate-500">JM Media · Rep: {repName}</div>
        <h1 className="text-xl sm:text-2xl font-bold">
          {label} {quote.id} · {quote.customer}
        </h1>
      </div>
      {statusTag}
    </div>
  );

  return (
    <main className="flex-1 w-full max-w-3xl mx-auto p-3 sm:p-6 touch-manipulation">
      {view === "rep" && (
        <Link href="/sales/demo" className="inline-block text-sm text-slate-500 mb-2">
          ‹ Sample quotes
        </Link>
      )}
      <div className="bg-white rounded-2xl shadow-sm p-5 sm:p-8 flex flex-col gap-5">
        {view === "rep" ? (
          <>
            {header(
              <span
                onClick={toCustomer}
                className="text-sm bg-slate-100 text-slate-700 px-3 py-1 rounded-full select-none cursor-default shrink-0"
              >
                {quote.status}
              </span>
            )}

            {quote.lines.map((l) => (
              <table key={l.style + l.color} className="w-full text-sm border-collapse">
                <caption className="text-left font-semibold pb-1.5">
                  {l.name} ({l.style}) · {l.color} · {l.decoration}
                </caption>
                <thead>
                  <tr className="text-xs text-slate-500 text-left">
                    <th className="py-1 font-medium">Size</th>
                    <th className="font-medium text-right">Qty</th>
                    <th className="font-medium text-right">Garment</th>
                    <th className="font-medium text-right">Decoration</th>
                    <th className="font-medium text-right">House each</th>
                  </tr>
                </thead>
                <tbody>
                  {l.sizes.map((z) => (
                    <tr key={z.size} className="border-t border-slate-200">
                      <td className="py-1.5">{z.size}</td>
                      <td className="text-right">{z.qty}</td>
                      <td className="text-right">
                        <span className="inline-flex items-center gap-1">
                          {money(z.garment)}
                          <svg aria-label="locked" role="img" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2">
                            <rect x="5" y="11" width="14" height="10" rx="2" />
                            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                          </svg>
                        </span>
                      </td>
                      <td className="text-right">{money(l.decorationEach)}</td>
                      <td className="text-right">{money(z.garment + l.decorationEach)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
            <p className="-mt-3 text-xs text-slate-500">Garment prices are set by JM Media. Reps can&apos;t change them.</p>

            <div className="flex items-center gap-2.5 text-xs text-slate-400">
              <span>Level</span>
              <button
                onClick={() => setLevel((v) => Math.max(0, v - 5))}
                aria-label="Lower price level"
                className="w-9 h-9 rounded-lg border border-slate-200 text-slate-400 text-base"
              >
                −
              </button>
              <span role="img" aria-label={`Price level ${level / 5} of 6`} className="flex gap-1">
                {LEVELS.map((v) => (
                  <span key={v} className={`w-[7px] h-[7px] rounded-full ${v <= level ? "bg-slate-400" : "bg-slate-200"}`} />
                ))}
              </span>
              <button
                onClick={() => setLevel((v) => Math.min(30, v + 5))}
                aria-label="Raise price level"
                className="w-9 h-9 rounded-lg border border-slate-200 text-slate-400 text-base"
              >
                +
              </button>
              <button onClick={() => setShowDetails((v) => !v)} className="ml-auto underline min-h-9">
                {showDetails ? "hide" : "details"}
              </button>
            </div>
            {showDetails && (
              <div className="-mt-3 text-xs text-slate-600">
                +{level}% over house · house {money(house)} → customer {money(total)} · your extra{" "}
                {money(total - house)}
              </div>
            )}

            <div className="border-t border-slate-200 pt-3">
              <button
                onClick={() => setShowDiscount((v) => !v)}
                className="text-sm text-slate-500 flex items-center gap-1.5 min-h-9"
                aria-expanded={showDiscount}
              >
                <span className={`inline-block transition-transform ${showDiscount ? "rotate-90" : ""}`}>›</span>
                Discount{appliedDiscount > 0 ? ` · ${appliedDiscount}%` : ""}
              </button>
              {showDiscount && (
                <div className="mt-2 flex flex-col gap-3">
                  <div className="flex gap-2 flex-wrap">
                    {DEMO_DISCOUNTS.map((d) => {
                      const on = d.pct === discount;
                      return (
                        <button
                          key={d.pct}
                          onClick={() => {
                            setDiscount(d.pct);
                            setRequested(false);
                            setCode("");
                          }}
                          className={`text-sm px-3 py-2 min-h-10 rounded-lg border ${
                            on
                              ? "bg-admin-accent text-white border-admin-accent"
                              : d.needsApproval
                                ? "border-dashed border-amber-600 text-amber-800 bg-white"
                                : "border-slate-300 bg-white"
                          }`}
                        >
                          {d.label}
                          {d.needsApproval ? " · needs approval" : ""}
                        </button>
                      );
                    })}
                  </div>
                  {picked.needsApproval && (
                    <div className="flex gap-2 items-center flex-wrap bg-amber-50 rounded-lg px-3 py-2.5 text-sm text-amber-900">
                      {approved ? (
                        <span>Approved. {discount}% is applied.</span>
                      ) : (
                        <>
                          <span>{discount}% needs your manager&apos;s OK.</span>
                          <button
                            onClick={() => setRequested(true)}
                            disabled={requested}
                            className="px-3 py-2 rounded-lg bg-amber-800 text-white disabled:opacity-70"
                          >
                            {requested ? "Request sent" : "Request manager approval"}
                          </button>
                          <label className="flex gap-1.5 items-center">
                            Code
                            <input
                              value={code}
                              onChange={(e) => setCode(e.target.value)}
                              inputMode="numeric"
                              className="w-20 px-2 py-1.5 border border-amber-400 rounded-md text-base bg-white"
                            />
                          </label>
                          {requested && (
                            <span className="w-full text-xs">
                              Demo: no message is really sent. Use code {DEMO_APPROVAL_CODE}.
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {header(null)}
            {quote.lines.map((l) => {
              const linePieces = l.sizes.reduce((s, z) => s + z.qty, 0);
              return (
                <div key={l.style + l.color} className="flex flex-col gap-3 border-t border-slate-200 pt-4">
                  <div className="flex gap-4 items-center">
                    <Picture line={l} />
                    <div className="min-w-0">
                      <div className="text-lg font-semibold">{l.name}</div>
                      <div className="text-sm text-slate-500">Style {l.style}</div>
                      <div className="flex items-center gap-2 mt-1.5">
                        <span className="w-[18px] h-[18px] rounded-full border border-slate-300" style={{ background: l.colorHex }} />
                        {l.color}
                      </div>
                      <div className="text-sm text-slate-600 mt-1">{l.decoration}</div>
                    </div>
                  </div>
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="text-sm text-slate-500 text-left">
                        <th className="py-1 font-medium">Size</th>
                        <th className="font-medium text-right">Qty</th>
                        <th className="font-medium text-right">Each</th>
                        <th className="font-medium text-right">Line total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {l.sizes.map((z) => {
                        const each = customerEach(z.garment, l.decorationEach, level);
                        return (
                          <tr key={z.size} className="border-t border-slate-100">
                            <td className="py-1.5">{z.size}</td>
                            <td className="text-right">{z.qty}</td>
                            <td className="text-right whitespace-nowrap">{money(each)}</td>
                            <td className="text-right whitespace-nowrap">{money(each * z.qty)}</td>
                          </tr>
                        );
                      })}
                      <tr className="border-t border-slate-200 font-semibold">
                        <td className="py-1.5">Pieces</td>
                        <td className="text-right">{linePieces}</td>
                        <td />
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>
              );
            })}
            <div className="flex justify-between border-t border-slate-200 pt-3">
              <span>Subtotal · {pieces} pieces</span>
              <span>{money(before)}</span>
            </div>
            {appliedDiscount > 0 && (
              <div className="flex justify-between text-green-800 -mt-3">
                <span>Discount ({appliedDiscount}%)</span>
                <span>−{money(before - total)}</span>
              </div>
            )}
            <div
              onClick={toRep}
              className="flex justify-between border-t border-slate-200 pt-3 text-2xl font-bold select-none"
            >
              <span>Total</span>
              <span>{money(total)}</span>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
