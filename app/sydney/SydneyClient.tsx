"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import s from "./sydney.module.css";
import { designSvg, ART_FONTS } from "@/lib/sydney-art";
import {
  COLORS, DESIGNS, DONATION_PRESETS, ROLE_MAX, SIZES, SYDNEY, colorImage, isEmail, roleProblem,
  type DesignKey, type DonationMethod,
} from "@/lib/sydney";

type SquareCard = { attach: (el: HTMLElement) => Promise<void>; tokenize: () => Promise<{ status: string; token?: string; errors?: { message: string }[] }>; destroy?: () => Promise<void> };
type PayRequest = { update: (f: { total: { amount: string; label: string } }) => boolean };
type SquareSdk = {
  payments: (appId: string, locationId: string) => {
    card: () => Promise<SquareCard>;
    paymentRequest: (o: { countryCode: string; currencyCode: string; total: { amount: string; label: string } }) => PayRequest;
    applePay: (r: PayRequest) => Promise<SquareCard>;
  };
};
const totalFor = (n: number) => ({ amount: n.toFixed(2), label: "Donation for Sydney" });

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

const DEADLINE = Date.parse(SYDNEY.deadline);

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
        {left === 0 ? "Sign-ups are closed." : <>Place your orders before <b>{SYDNEY.deadlineLabel}</b></>}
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

export default function SydneyClient() {
  const now = useNow();
  const closed = now !== null && now >= DEADLINE;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");
  const [design, setDesign] = useState<DesignKey>("A");
  const [color, setColor] = useState("Light Pink");
  const [backup, setBackup] = useState("");
  const [giveOnly, setGiveOnly] = useState(false);
  const [size, setSize] = useState("M");
  const [preset, setPreset] = useState<number | "custom" | 0>(0);
  const [custom, setCustom] = useState("");
  const [method, setMethod] = useState<Exclude<DonationMethod, "none">>("card");
  const [fontsReady, setFontsReady] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<null | { role: string; amount: number; method: DonationMethod; giveOnly: boolean }>(null);
  const cardRef = useRef<SquareCard | null>(null);
  const appleRef = useRef<SquareCard | null>(null);
  const [appleReady, setAppleReady] = useState(false);

  useEffect(() => {
    const fams = Object.values(ART_FONTS).map(([f, w]) => document.fonts.load(`${w} 40px "${f}"`));
    Promise.allSettled(fams).then(() => setFontsReady((n) => n + 1));
  }, []);

  const roleText = role.toUpperCase().slice(0, ROLE_MAX);
  const roleBad = roleProblem(roleText);
  const roleTaken = !giveOnly && Boolean(roleBad);
  const amount = preset === "custom" ? Math.round(Number(custom) * 100) / 100 || 0 : preset;
  const donating = amount > 0;
  const art = useMemo(
    () => (fontsReady > 0 ? designSvg(design, SYDNEY.kid, roleText.trim() || "YOUR TEXT") : null),
    [design, roleText, fontsReady],
  );
  function pickColor(c: string) {
    setColor(c);
    if (backup === c) setBackup("");
  }

  function check(): string {
    if (!name.trim()) return "Add your name.";
    if (!isEmail(email)) return "Add a valid email so we can send your confirmation.";
    if (giveOnly) return amount >= 1 ? "" : "Pick a donation amount of at least $1.";
    if (!roleText.trim()) return "Add the text for your crewneck.";
    if (!backup || backup === color) return "Pick a backup color in case your first color is out of stock.";
    if (roleBad) return roleBad;
    if (preset === "custom" && !(amount >= 1)) return "Enter a donation of at least $1, or pick No thanks.";
    return "";
  }

  async function send(sourceId: string, wallet?: "apple_pay") {
    setBusy(true);
    try {
      const res = await fetch("/api/sydney/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: giveOnly ? "donation" : "crewneck",
          name, email, role: roleText, design, color, backupColor: backup, size,
          donationMethod: donating ? method : "none", donationAmount: donating ? amount : 0, sourceId, wallet,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error ?? "Something went wrong. Try again.");
      }
      setDone({ role: roleText, amount: donating ? amount : 0, method: donating ? method : "none", giveOnly });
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

  const preview = (
    <div className={s.stage}>
      <svg viewBox="0 0 800 800" role="img" aria-label={`${DESIGNS[design]} design on a ${color} crewneck`}>
        <image href={colorImage(color)} x="0" y="0" width="800" height="800" />
        {art && <svg x="241" y="165" width="318" height="380" viewBox={art.viewBox} preserveAspectRatio="xMidYMin meet" dangerouslySetInnerHTML={{ __html: art.inner }} />}
      </svg>
    </div>
  );

  return (
    <div className={s.page}>
      <div className={s.wrap}>
        <header className={s.head}>
          <div>
            <h1 className={s.h1}><span className={s.kid}>Sydney&apos;s</span> first birthday crewnecks</h1>
            <p className={s.sub}>Pick a design, put your name on it, and we&apos;ll make you a free crewneck to pick up at the party.</p>
          </div>
          <Sponsor />
        </header>
        <Countdown now={now} />

        {closed && !done ? (
          <div className={s.doneGrid}>
            {preview}
            <div className={s.card}>
              <h2 className={s.h2}>Sign-ups are closed</h2>
              <p>Orders for Sydney&apos;s crewnecks closed {SYDNEY.deadlineLabel}. Thank you to everyone who signed up!</p>
            </div>
          </div>
        ) : done ? (
          <div className={s.doneGrid}>
            {preview}
            <div className={s.card}>
              <h2 className={s.h2}>{done.giveOnly ? "Thank you!" : "You're signed up!"}</h2>
              {done.giveOnly ? (
                <p>Thank you for your gift for Sydney. We sent a confirmation to <b>{email}</b>.</p>
              ) : (
                <p>Your <b>{done.role}</b> crewneck is on the list. We sent a confirmation to <b>{email}</b>.</p>
              )}
              {done.method === "card" && !done.giveOnly && <p>Thank you for your {money(done.amount)} gift for Sydney.</p>}
              {done.method === "zelle" && <ZelleBox amount={done.amount} />}
              {!done.giveOnly && <p className={s.note}>If your first color is out of stock, we&apos;ll use your backup color ({backup}).</p>}
            </div>
          </div>
        ) : (
          <form className={s.grid} onSubmit={submit} noValidate>
            {preview}
            <div className={s.card}>
              <div className={s.chips} role="group" aria-label="What would you like to do?">
                <button type="button" aria-pressed={!giveOnly} onClick={() => { setGiveOnly(false); setError(""); }}>Get a free crewneck</button>
                <button type="button" aria-pressed={giveOnly} onClick={() => { setGiveOnly(true); setError(""); if (preset === 0) setPreset(25); }}>Just donate</button>
              </div>
              {!giveOnly && (<>
              <h2 className={s.h2} style={{ marginTop: 18 }}>Make your crewneck</h2>
              <label className={s.lab} htmlFor="sy-role">Text on your crewneck</label>
              <input id="sy-role" className={s.input} value={role} maxLength={ROLE_MAX} onChange={(e) => { setRole(e.target.value); setError(""); }} placeholder="GRANDMA, UNCLE, AUNTIE…" autoComplete="off" />
              {roleTaken ? (
                <p className={s.err}>{roleBad}</p>
              ) : (
                <p className={s.hint}>Up to {ROLE_MAX} letters, like GRANDMA, GRANDPA, AUNTIE, UNCLE or your name.</p>
              )}

              <span className={s.lab}>Design</span>
              <div className={s.chips}>
                {(Object.keys(DESIGNS) as DesignKey[]).map((k) => (
                  <button type="button" key={k} aria-pressed={design === k} onClick={() => setDesign(k)}>{DESIGNS[k]}</button>
                ))}
              </div>

              <span className={s.lab}>Color: <b>{color}</b></span>
              <div className={s.swatches}>
                {COLORS.map((c) => (
                  <button type="button" key={c.name} title={c.name} aria-label={c.name} aria-pressed={color === c.name} style={{ background: c.hex }} onClick={() => pickColor(c.name)} />
                ))}
              </div>
              <label className={s.lab} htmlFor="sy-backup">Backup color, in case yours is out of stock <span className={s.req}>(required)</span></label>
              <select id="sy-backup" className={s.input} value={backup} required aria-required="true" onChange={(e) => { setBackup(e.target.value); setError(""); }}>
                <option value="" disabled>Choose a backup color (required)</option>
                {COLORS.filter((c) => c.name !== color).map((c) => <option key={c.name}>{c.name}</option>)}
              </select>

              <span className={s.lab}>Size (adult)</span>
              <div className={s.chips}>
                {SIZES.map((z) => <button type="button" key={z} aria-pressed={size === z} onClick={() => setSize(z)}>{z}</button>)}
              </div>
              </>)}

              <div className={s.two}>
                <div>
                  <label className={s.lab} htmlFor="sy-name">Your name</label>
                  <input id="sy-name" className={s.input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                </div>
                <div>
                  <label className={s.lab} htmlFor="sy-email">Email</label>
                  <input id="sy-email" className={s.input} type="email" value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} autoComplete="email" inputMode="email" />
                </div>
              </div>
              <p className={s.hint}>{giveOnly ? "Your receipt goes here." : "One crewneck per email. Your confirmation goes here."}</p>

              <div className={s.give}>
                <h3 className={s.h3}>Donate to Sydney</h3>
                <p className={s.small}>{giveOnly ? "" : "Optional. The crewneck is free either way. "}All donations go toward things for Sydney and the Medina girls.</p>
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
                            <button type="button" className={s.applePay} onClick={payWithApple} disabled={busy || roleTaken} aria-label={`${giveOnly ? "Donate" : "Sign up and donate"} ${money(amount)} with Apple Pay`} />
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
              <button className={s.submit} type="submit" disabled={busy || roleTaken}>
                {giveOnly
                  ? busy ? "Sending your gift…" : !donating ? "Pick an amount" : method === "card" ? `Donate ${money(amount)}` : `Done, I'll Zelle ${money(amount)}`
                  : busy ? "Signing you up…" : donating ? (method === "card" ? `Sign up and donate ${money(amount)}` : `Sign up (I'll Zelle ${money(amount)})`) : "Sign up for my free crewneck"}
              </button>
            </div>
          </form>
        )}

        <footer className={s.foot}>
          <Sponsor />
          <p>Crewnecks are {SYDNEY.garment}s, printed by JM Digital Media in Rosenberg, TX.</p>
        </footer>
      </div>
    </div>
  );
}

function ZelleBox({ amount }: { amount: number }) {
  const z = SYDNEY.zelle;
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
