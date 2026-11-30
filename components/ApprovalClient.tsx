"use client";

import { useEffect, useMemo, useState } from "react";

type View = {
  status: "pending" | "approved" | "changes" | "cancelled";
  reference: string;
  customer: string;
  message: string;
  createdAt: string;
  mockups: { id: string; label: string; src: string }[];
  checks: { id: string; text: string }[];
  response: { at: string; name: string; initials: string; note: string } | null;
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const initialsOf = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .join("");

export default function ApprovalClient({ token }: { token: string }) {
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [initials, setInitials] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [mode, setMode] = useState<"approve" | "changes">("approve");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`/api/approve/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        setView(d);
      })
      .catch((e) => setLoadError(e instanceof Error && e.message ? e.message : "This link couldn't be opened."));
  }, [token]);

  const allChecked = !!view && view.checks.every((c) => checked.includes(c.id));
  const initialsOk = /^[A-Za-z]{1,4}$/.test(initials.trim());
  const nameOk = name.trim().length >= 2;
  const mismatch = useMemo(() => {
    const expect = initialsOf(name);
    const got = initials.trim().toUpperCase();
    return nameOk && initialsOk && expect.length > 0 && got[0] !== expect[0];
  }, [name, initials, nameOk, initialsOk]);

  async function submit(body: Record<string, unknown>) {
    setSending(true);
    setError("");
    try {
      const r = await fetch(`/api/approve/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (d.view) setView(d.view);
      if (!r.ok) throw new Error(d.error);
      setConfirming(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That didn't go through. Try again.");
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  if (loadError) {
    return (
      <div className="rounded-2xl border border-black/10 bg-white p-6">
        <h1 className="text-2xl font-bold text-[#172038]">This link isn&apos;t working</h1>
        <p className="mt-2 text-[16px] text-[#3a4357]">{loadError}</p>
        <p className="mt-4 text-[15px] text-[#3a4357]">
          Questions? Email <a className="underline" href="mailto:purchasing@buyjmmedia.com">purchasing@buyjmmedia.com</a> or text 281-344-1772.
        </p>
      </div>
    );
  }
  if (!view) return <p className="text-[#3a4357]">Loading your mock-up…</p>;

  const images = (
    <ul className="space-y-4">
      {view.mockups.map((m, i) => (
        <li key={m.id} className="rounded-2xl border border-black/10 bg-white p-3">
          <a href={m.src} target="_blank" rel="noopener" className="block" aria-label={`Open mock-up ${i + 1} full size`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- private mock-up served through the proxy */}
            <img src={m.src} alt={m.label ? `Mock-up: ${m.label}` : `Mock-up ${i + 1}`} className="w-full h-auto rounded-xl bg-[#f3f5f9]" />
          </a>
          <div className="mt-2 flex items-center justify-between gap-2 text-[14px] text-[#3a4357]">
            <span className="font-semibold">{m.label || `Mock-up ${i + 1}`}</span>
            <span>Tap the image to zoom</span>
          </div>
        </li>
      ))}
    </ul>
  );

  if (view.status === "approved" && view.response) {
    return (
      <div className="space-y-6">
        <div className="rounded-2xl border border-[#166534]/25 bg-[#ecfbf1] p-6">
          <h1 className="text-2xl font-bold text-[#14532d]">Mock-up approved</h1>
          <p className="mt-2 text-[16px] text-[#14532d]">
            Thank you, {view.response.name}. We&apos;ll start production on {view.reference} exactly as shown below.
          </p>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px] text-[#14532d]">
            <dt className="font-semibold">Approved by</dt>
            <dd>{view.response.name}</dd>
            <dt className="font-semibold">Initials</dt>
            <dd>{view.response.initials}</dd>
            <dt className="font-semibold">Date</dt>
            <dd>{fmt(view.response.at)}</dd>
          </dl>
          <p className="mt-4 text-[14px] text-[#14532d]/80">You can come back to this link any time to see what you approved.</p>
        </div>
        {images}
      </div>
    );
  }

  if (view.status === "changes" && view.response) {
    return (
      <div className="space-y-6">
        <div className="rounded-2xl border border-black/10 bg-white p-6">
          <h1 className="text-2xl font-bold text-[#172038]">Thanks, we got your changes</h1>
          <p className="mt-2 text-[16px] text-[#3a4357]">We&apos;ll update the mock-up and send you a new one to approve. Nothing goes into production until you approve it.</p>
          <p className="mt-3 rounded-xl bg-[#f3f5f9] p-3 text-[15px] text-[#172038]">“{view.response.note}”</p>
        </div>
        {images}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[15px] font-semibold text-[#3a4357]">{view.reference}{view.customer ? ` · ${view.customer}` : ""}</p>
        <h1 className="mt-1 text-[28px] leading-tight font-bold text-[#172038]">Please review your mock-up</h1>
        <p className="mt-2 text-[16px] text-[#3a4357]">
          We print exactly what you approve. Take a minute and look over every detail before you sign off.
        </p>
      </div>

      {view.message && (
        <div className="rounded-2xl bg-[#eef2ff] p-4 text-[16px] text-[#1f2f5c]">
          <p className="text-[13px] font-semibold mb-1">Note from JM Media</p>
          <p className="whitespace-pre-line">{view.message}</p>
        </div>
      )}

      {images}

      <div className="flex gap-2 rounded-2xl bg-white border border-black/10 p-1" role="tablist" aria-label="Your answer">
        {(["approve", "changes"] as const).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              setMode(m);
              setError("");
            }}
            className={`flex-1 h-12 rounded-xl text-[16px] font-semibold ${mode === m ? "bg-[#1f2f5c] text-white" : "text-[#3a4357]"}`}
          >
            {m === "approve" ? "Approve" : "Request changes"}
          </button>
        ))}
      </div>

      {mode === "approve" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (allChecked && nameOk && initialsOk) setConfirming(true);
          }}
          className="space-y-5"
        >
          <fieldset className="rounded-2xl border border-black/10 bg-white p-4 sm:p-5">
            <legend className="px-1 text-[17px] font-bold text-[#172038]">Check each one</legend>
            <p className="text-[14px] text-[#3a4357] mb-3">Tick a box only after you&apos;ve actually checked it on the mock-up.</p>
            <ul className="space-y-2">
              {view.checks.map((c) => {
                const on = checked.includes(c.id);
                return (
                  <li key={c.id}>
                    <label className={`flex items-start gap-3 rounded-xl border p-3 cursor-pointer ${on ? "border-[#1f2f5c] bg-[#f3f6ff]" : "border-black/10"}`}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => setChecked((p) => (on ? p.filter((x) => x !== c.id) : [...p, c.id]))}
                        className="mt-0.5 h-6 w-6 shrink-0 accent-[#1f2f5c]"
                      />
                      <span className="text-[16px] text-[#172038] leading-snug">{c.text}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>

          <fieldset className="rounded-2xl border border-black/10 bg-white p-4 sm:p-5 space-y-4" disabled={!allChecked}>
            <legend className="px-1 text-[17px] font-bold text-[#172038]">Sign off</legend>
            {!allChecked && <p className="text-[14px] text-[#7a4b00]">Check every box above first.</p>}
            <label className="flex flex-col gap-1.5">
              <span className="text-[15px] font-semibold text-[#172038]">Your full name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                className="h-12 rounded-xl border border-black/20 px-3 text-[16px] disabled:bg-[#f3f5f9]"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-[15px] font-semibold text-[#172038]">Your initials</span>
              <input
                value={initials}
                onChange={(e) => setInitials(e.target.value.replace(/[^A-Za-z]/g, "").slice(0, 4).toUpperCase())}
                autoComplete="off"
                inputMode="text"
                placeholder={initialsOf(name) || "AB"}
                className="h-14 w-36 rounded-xl border border-black/20 px-3 text-[24px] font-bold tracking-[0.2em] disabled:bg-[#f3f5f9]"
              />
              {mismatch && <span className="text-[14px] text-[#7a4b00]">These don&apos;t match your name. Double-check them.</span>}
            </label>
          </fieldset>

          {error && <p className="text-[15px] text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={!allChecked || !nameOk || !initialsOk}
            className="w-full h-14 rounded-2xl bg-[#1f2f5c] text-white text-[17px] font-bold disabled:opacity-40"
          >
            Approve mock-up
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit({ action: "changes", name, note });
          }}
          className="space-y-4 rounded-2xl border border-black/10 bg-white p-4 sm:p-5"
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-[15px] font-semibold text-[#172038]">What needs to change?</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={4}
              placeholder="The phone number should be 281-555-0100, and the logo should be white."
              className="rounded-xl border border-black/20 px-3 py-2 text-[16px]"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-[15px] font-semibold text-[#172038]">Your name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className="h-12 rounded-xl border border-black/20 px-3 text-[16px]" />
          </label>
          {error && <p className="text-[15px] text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={sending || note.trim().length < 3 || !nameOk}
            className="w-full h-14 rounded-2xl bg-[#1f2f5c] text-white text-[17px] font-bold disabled:opacity-40"
          >
            {sending ? "Sending…" : "Send changes"}
          </button>
        </form>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-6 pb-[max(24px,env(safe-area-inset-bottom))]">
            <h2 id="confirm-title" className="text-[22px] font-bold text-[#172038]">Last check</h2>
            <p className="mt-2 text-[16px] text-[#3a4357]">
              You&apos;re approving {view.mockups.length === 1 ? "this mock-up" : `these ${view.mockups.length} mock-ups`} for {view.reference}. We&apos;ll produce it exactly as shown, including any spelling or color mistakes.
            </p>
            <div className="mt-4 rounded-xl bg-[#f3f5f9] p-3 text-[15px] text-[#172038]">
              Signed: <strong>{name.trim()}</strong> · Initials: <strong>{initials.trim().toUpperCase()}</strong>
            </div>
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={() => submit({ action: "approve", name, initials, checks: checked, confirmed: true })}
                disabled={sending}
                className="h-14 rounded-2xl bg-[#1f2f5c] text-white text-[17px] font-bold disabled:opacity-50"
              >
                {sending ? "Approving…" : "Yes, approve it"}
              </button>
              <button onClick={() => setConfirming(false)} disabled={sending} className="h-12 rounded-2xl border border-black/20 text-[16px] font-semibold text-[#172038]">
                Go back and look again
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
