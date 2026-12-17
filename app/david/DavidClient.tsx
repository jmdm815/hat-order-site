"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import s from "./david.module.css";
import { DAVID, DONATION_PRESETS, NAME_FONTS, NAME_MAX, cleanEngrave, engraveProblem, isEmail, type DonationMethod, type NameFont, SOLD_OUT_MESSAGE } from "@/lib/david";

type SquareCard = { attach: (el: HTMLElement) => Promise<void>; tokenize: () => Promise<{ status: string; token?: string; errors?: { message: string }[] }>; destroy?: () => Promise<void> };
type PayRequest = { update: (f: { total: { amount: string; label: string } }) => boolean };
type SquareSdk = {
  payments: (appId: string, locationId: string) => {
    card: () => Promise<SquareCard>;
    paymentRequest: (o: { countryCode: string; currencyCode: string; total: { amount: string; label: string } }) => PayRequest;
    applePay: (r: PayRequest) => Promise<SquareCard>;
  };
};
const totalFor = (n: number) => ({ amount: n.toFixed(2), label: "Gift for David's graduation" });

const APP_ID = process.env.NEXT_PUBLIC_SQUARE_APP_ID;
const LOC_ID = process.env.NEXT_PUBLIC_SQUARE_LOCATION_ID;
const SQ_ENV = process.env.NEXT_PUBLIC_SQUARE_ENVIRONMENT ?? "sandbox";
const SQUARE_READY = Boolean(APP_ID && LOC_ID);
const SDK = SQ_ENV === "production" ? "https://web.squarecdn.com/v1/square.js" : "https://sandbox.web.squarecdn.com/v1/square.js";
const money = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`;

function CardField({ cardRef, appleRef, amount, onApple }: {
  cardRef: React.MutableRefObject<SquareCard | null>;
  appleRef: React.MutableRefObject<SquareCard | null>;
  amount: number;
  onApple: (ready: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const reqRef = useRef<PayRequest | null>(null);
  const startAmount = useRef(amount);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!SQUARE_READY) return;
    let gone = false;
    (async () => {
      try {
        const w = window as unknown as { Square?: SquareSdk };
        if (!w.Square) {
          await new Promise<void>((ok, no) => {
            const el = document.createElement("script");
            el.src = SDK;
            el.onload = () => ok();
            el.onerror = () => no(new Error("load"));
            document.body.appendChild(el);
          });
        }
        if (gone || !w.Square || !box.current) return;
        const payments = w.Square.payments(APP_ID!, LOC_ID!);
        const card = await payments.card();
        await card.attach(box.current);
        cardRef.current = card;
        // Apple Pay shows only where it works (Safari / iPhone with a card in Wallet).
        try {
          const req = payments.paymentRequest({ countryCode: "US", currencyCode: "USD", total: totalFor(startAmount.current) });
          reqRef.current = req;
          const ap = await payments.applePay(req);
          if (gone) return ap.destroy?.();
          appleRef.current = ap;
          onApple(true);
        } catch {
          onApple(false);
        }
      } catch {
        setErr("The card form didn't load. Refresh the page, or choose Zelle.");
      }
    })();
    return () => {
      gone = true;
      cardRef.current?.destroy?.();
      cardRef.current = null;
      appleRef.current?.destroy?.();
      appleRef.current = null;
      onApple(false);
    };
  }, [cardRef, appleRef, onApple]);
  useEffect(() => {
    try {
      reqRef.current?.update({ total: totalFor(amount) });
    } catch {
      // The Apple Pay sheet is open; it keeps the amount it opened with.
    }
  }, [amount]);
  if (!SQUARE_READY) return <p className={s.note}>Test mode: card payments aren&apos;t connected yet, so no card will be charged.</p>;
  return (
    <>
      <div ref={box} className={s.cardBox} />
      {err && <p className={s.err}>{err}</p>}
    </>
  );
}

const DEADLINE = Date.parse(DAVID.deadline);

function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  return now;
}

function Countdown({ now }: { now: number | null }) {
  const left = now === null ? null : Math.max(0, DEADLINE - now);
  const parts =
    left === null
      ? null
      : [
          [Math.floor(left / 86400000), "days"],
          [Math.floor(left / 3600000) % 24, "hours"],
          [Math.floor(left / 60000) % 60, "min"],
          [Math.floor(left / 1000) % 60, "sec"],
        ].filter(([n, u], i) => i > 0 || (n as number) > 0 || u !== "days");
  return (
    <div className={s.timer} role="timer" aria-live="off">
      <p className={s.timerText}>
        {left === 0 ? "Sign-ups are closed." : <>Place your orders before <b>{DAVID.deadlineLabel}</b></>}
      </p>
      {left !== 0 && (
        <div className={s.clock}>
          {(parts ?? [[0, "hours"], [0, "min"], [0, "sec"]]).map(([n, u]) => (
            <span key={u as string}>
              <b>{parts ? String(n).padStart(2, "0") : "--"}</b>
              {u}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}


const STEEL = "#dfe3e6";

/** The 20 oz tumbler (drawn in ChatGPT from the real cup), front and back, with the engraving in steel. */
function Tumblers({ engrave, font }: { engrave: string; font: NameFont }) {
  const name = engrave.trim() || "Your name";
  const f = NAME_FONTS[font];
  const nameSize = Math.min(70, 290 / Math.max(4, name.length * 0.5)) * f.scale;
  return (
    <svg viewBox="0 0 1240 940" role="img" aria-label={`Engraved 20 oz tumbler: front with the Cizik School of Nursing logo and Congratulations ${DAVID.grad}; back with ${name}`}>
      <rect width="1240" height="940" fill="#fff" />
      <image href="/david/tumbler-20oz-black.webp" x="0" y="0" width="600" height="900" />
      <image href="/david/tumbler-20oz-black.webp" x="640" y="0" width="600" height="900" />
      {/* Front */}
      <image href="/david/cizik-engraved.svg" x="160" y="320" width="280" height="67" />
      <text x="300" y="472" textAnchor="middle" fontFamily='"Dancing Script", cursive' fontWeight="700" fontSize="52" fill={STEEL}>Congratulations</text>
      <text x="300" y="530" textAnchor="middle" fontFamily="Graduate, serif" fontSize="22" fill={STEEL}>DAVID CASTRO, BSN, RN</text>
      <text x="300" y="572" textAnchor="middle" fontFamily="Nunito, sans-serif" fontWeight="700" fontSize="19" letterSpacing="4" fill={STEEL}>CLASS OF 2026</text>
      {/* Back */}
      <text x="940" y="500" textAnchor="middle" fontFamily={f.family} fontWeight={f.weight} fontSize={nameSize} fill={STEEL} opacity={engrave.trim() ? 1 : 0.55}>{name}</text>
      <text y="925" textAnchor="middle" fontFamily="Nunito, sans-serif" fontWeight="800" fontSize="22" letterSpacing="3" fill="#5a6b7a">
        <tspan x="300">FRONT</tspan><tspan x="940">BACK</tspan>
      </text>
    </svg>
  );
}

export default function DavidClient() {
  const now = useNow();
  const closed = now !== null && now >= DEADLINE;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [engrave, setEngrave] = useState("");
  const [touched, setTouched] = useState(false);
  const [font, setFont] = useState<NameFont>("script");
  const [giveOnly, setGiveOnly] = useState(false);
  const [preset, setPreset] = useState<number | "custom" | 0>(0);
  const [custom, setCustom] = useState("");
  const [method, setMethod] = useState<Exclude<DonationMethod, "none">>("card");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<null | { engrave: string; amount: number; method: DonationMethod; giveOnly: boolean }>(null);
  const [soldOut, setSoldOut] = useState(false);
  const cardRef = useRef<SquareCard | null>(null);
  const appleRef = useRef<SquareCard | null>(null);
  const [appleReady, setAppleReady] = useState(false);

  // Out of cups: only donations from here on.
  function markSoldOut() {
    setSoldOut(true);
    setGiveOnly(true);
    setPreset((p) => (p === 0 ? 25 : p));
  }
  useEffect(() => {
    fetch("/api/david/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { soldOut?: boolean }) => { if (d.soldOut) markSoldOut(); })
      .catch(() => {});
  }, []);

  // The name on the back starts as the guest's first name until they type their own.
  const engraveText = cleanEngrave(touched ? engrave : name.trim().split(" ")[0] ?? "");
  const engraveBad = engraveProblem(engraveText);
  const blocked = !giveOnly && Boolean(engraveBad);
  const amount = preset === "custom" ? Math.round(Number(custom) * 100) / 100 || 0 : preset;
  const donating = amount > 0;
  const preview = useMemo(() => <div className={s.stage}><Tumblers engrave={giveOnly ? DAVID.first : engraveText} font={giveOnly ? "script" : font} /></div>, [engraveText, giveOnly, font]);

  function check(): string {
    if (!name.trim()) return "Add your name.";
    if (!isEmail(email)) return "Add a valid email so we can send your confirmation.";
    if (giveOnly) return amount >= 1 ? "" : "Pick a donation amount of at least $1.";
    if (!engraveText) return "Add the name for the back of your tumbler.";
    if (engraveBad) return engraveBad;
    if (preset === "custom" && !(amount >= 1)) return "Enter a donation of at least $1, or pick No thanks.";
    return "";
  }

  async function send(sourceId: string, wallet?: "apple_pay") {
    setBusy(true);
    try {
      const res = await fetch("/api/david/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: giveOnly ? "donation" : "tumbler",
          name, email, engrave: engraveText, font,
          donationMethod: donating ? method : "none", donationAmount: donating ? amount : 0, sourceId, wallet,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.soldOut) {
        markSoldOut();
        setBusy(false);
        return;
      }
      if (!res.ok) throw new Error(data.error ?? "Something went wrong. Try again.");
      setDone({ engrave: engraveText, amount: donating ? amount : 0, method: donating ? method : "none", giveOnly });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
    setBusy(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = check();
    setError(problem);
    if (problem) return;
    let sourceId = "";
    if (donating && method === "card") {
      if (!SQUARE_READY) sourceId = "demo-card";
      else {
        setBusy(true);
        const r = await cardRef.current?.tokenize();
        setBusy(false);
        if (!r || r.status !== "OK" || !r.token) return setError(r?.errors?.[0]?.message ?? "Check your card details.");
        sourceId = r.token;
      }
    }
    await send(sourceId);
  }

  // Apple Pay: the payment sheet must open straight from the tap, so nothing is awaited before tokenize().
  async function payWithApple() {
    const problem = check();
    setError(problem);
    if (problem || !appleRef.current || busy) return;
    try {
      const r = await appleRef.current.tokenize();
      if (r.status !== "OK" || !r.token) {
        if (r.status !== "Cancel") setError(r.errors?.[0]?.message ?? "Apple Pay didn't go through.");
        return;
      }
      await send(r.token, "apple_pay");
    } catch {
      setError("Apple Pay didn't go through. Try your card instead.");
    }
  }

  return (
    <div className={s.page}>
      <div className={s.wrap}>
        <header className={s.head}>
          <div>
            <h1 className={s.h1}>Celebrating <span className={s.kid}>{DAVID.grad}</span></h1>
            <p className={s.sub}>{soldOut ? <>David graduated from the {DAVID.school}. His celebration is on {DAVID.celebration}.</> : <>David graduated from the {DAVID.school}. Sign up for a free engraved {DAVID.gift} to pick up at his celebration on {DAVID.celebration}.</>}</p>
          </div>
          <Sponsor />
        </header>
        <Countdown now={now} />

        {closed && !done ? (
          <div className={s.doneGrid}>
            {preview}
            <div className={s.card}>
              <h2 className={s.h2}>Sign-ups are closed</h2>
              <p>Tumbler sign-ups closed {DAVID.deadlineLabel}. Thank you to everyone who signed up!</p>
            </div>
          </div>
        ) : done ? (
          <div className={s.doneGrid}>
            {preview}
            <div className={s.card}>
              <h2 className={s.h2}>{done.giveOnly ? "Thank you!" : "You're signed up!"}</h2>
              {done.giveOnly ? (
                <p>Thank you for your gift for David. We sent a confirmation to <b>{email}</b>.</p>
              ) : (
                <p>Your tumbler with <b>{done.engrave}</b> on the back is on the list. We sent a confirmation to <b>{email}</b>.</p>
              )}
              {done.method === "card" && !done.giveOnly && <p>Thank you for your {money(done.amount)} gift for David.</p>}
              {done.method === "zelle" && <ZelleBox amount={done.amount} />}
            </div>
          </div>
        ) : (
          <form className={s.grid} onSubmit={submit} noValidate>
            {preview}
            <div className={s.card}>
              {soldOut ? (
                <p className={s.soldOut} role="status">{SOLD_OUT_MESSAGE}</p>
              ) : (
                <div className={s.chips} role="group" aria-label="What would you like to do?">
                  <button type="button" aria-pressed={!giveOnly} onClick={() => { setGiveOnly(false); setError(""); }}>Get a free tumbler</button>
                  <button type="button" aria-pressed={giveOnly} onClick={() => { setGiveOnly(true); setError(""); if (preset === 0) setPreset(25); }}>Just donate</button>
                </div>
              )}

              <div className={s.two} style={{ marginTop: 8 }}>
                <div>
                  <label className={s.lab} htmlFor="dv-name">Your name</label>
                  <input id="dv-name" className={s.input} value={name} onChange={(e) => { setName(e.target.value); setError(""); }} autoComplete="name" />
                </div>
                <div>
                  <label className={s.lab} htmlFor="dv-email">Email</label>
                  <input id="dv-email" className={s.input} type="email" value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} autoComplete="email" inputMode="email" />
                </div>
              </div>
              <p className={s.hint}>{giveOnly ? "Your receipt goes here." : "One tumbler per email. Your confirmation goes here."}</p>

              {!giveOnly && (
                <>
                  <label className={s.lab} htmlFor="dv-engrave">Name on the back of your tumbler</label>
                  <input id="dv-engrave" className={s.input} value={touched ? engrave : engraveText} maxLength={NAME_MAX} onChange={(e) => { setTouched(true); setEngrave(e.target.value); setError(""); }} placeholder="Your first name" autoComplete="off" />
                  {blocked ? <p className={s.err}>{engraveBad}</p> : <p className={s.hint}>Up to {NAME_MAX} letters. The front has the Cizik School of Nursing logo and &ldquo;Congratulations {DAVID.grad}, {DAVID.classOf}&rdquo;.</p>}
                  <span className={s.lab}>Font for your name</span>
                  <div className={s.chips} role="group" aria-label="Font for your name">
                    {(Object.keys(NAME_FONTS) as NameFont[]).map((k) => (
                      <button type="button" key={k} aria-pressed={font === k} onClick={() => setFont(k)} style={{ fontFamily: NAME_FONTS[k].family, fontWeight: NAME_FONTS[k].weight, fontSize: k === "block" || k === "modern" ? 14 : 18 }}>
                        {NAME_FONTS[k].label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <div className={s.give}>
                <h3 className={s.h3}>Give a gift for David</h3>
                <p className={s.small}>{giveOnly ? "" : "Optional. The tumbler is free either way. "}All donations will go to David.</p>
                <div className={s.chips}>
                  {!giveOnly && <button type="button" aria-pressed={preset === 0} onClick={() => setPreset(0)}>No thanks</button>}
                  {DONATION_PRESETS.map((n) => <button type="button" key={n} aria-pressed={preset === n} onClick={() => setPreset(n)}>{money(n)}</button>)}
                  <button type="button" aria-pressed={preset === "custom"} onClick={() => setPreset("custom")}>Custom</button>
                </div>
                {preset === "custom" && (
                  <div className={s.custom}>
                    <span>$</span>
                    <input className={s.input} inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))} placeholder="Amount" aria-label="Custom donation amount" />
                  </div>
                )}
                {donating && (
                  <>
                    <span className={s.lab}>Pay with</span>
                    <div className={s.chips}>
                      <button type="button" aria-pressed={method === "card"} onClick={() => setMethod("card")}>Card</button>
                      <button type="button" aria-pressed={method === "zelle"} onClick={() => setMethod("zelle")}>Zelle</button>
                    </div>
                    {method === "card" ? (
                      <>
                        {appleReady && (
                          <>
                            <button type="button" className={s.applePay} onClick={payWithApple} disabled={busy || blocked} aria-label={`${giveOnly ? "Donate" : "Sign up and donate"} ${money(amount)} with Apple Pay`} />
                            <p className={s.or}>or pay with a card</p>
                          </>
                        )}
                        <CardField cardRef={cardRef} appleRef={appleRef} amount={amount} onApple={setAppleReady} />
                      </>
                    ) : (
                      <ZelleBox amount={amount} />
                    )}
                  </>
                )}
              </div>

              {error && <p className={s.err} role="alert">{error}</p>}
              <button className={s.submit} type="submit" disabled={busy || blocked}>
                {giveOnly
                  ? busy ? "Sending your gift…" : !donating ? "Pick an amount" : method === "card" ? `Donate ${money(amount)}` : `Done, I'll Zelle ${money(amount)}`
                  : busy ? "Signing you up…" : donating ? (method === "card" ? `Sign up and donate ${money(amount)}` : `Sign up (I'll Zelle ${money(amount)})`) : "Sign up for my free tumbler"}
              </button>
            </div>
          </form>
        )}

        <footer className={s.foot}>
          <Sponsor />
          <p>Tumblers engraved by JM Digital Media in Rosenberg, TX.</p>
        </footer>
      </div>
    </div>
  );
}

function ZelleBox({ amount }: { amount: number }) {
  const z = DAVID.zelle;
  return (
    <div className={s.zelle}>
      <p>Send <b>{money(amount)}</b> by Zelle to <b>{z.phone}</b>.</p>
      <p>It goes to {z.name} (it may show as {z.altName}).</p>
    </div>
  );
}

function Sponsor() {
  return (
    <a className={s.sponsor} href="https://buyjmmedia.com" target="_blank" rel="noopener">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/jm-logo.png" alt="" width={44} height={44} />
      <span>Sponsored by<br /><b>JM Digital Media</b></span>
    </a>
  );
}
