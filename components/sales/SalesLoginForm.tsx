"use client";

import { useState } from "react";

export default function SalesLoginForm() {
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/sales/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, password }),
    });
    if (res.ok) {
      window.location.href = "/sales";
      return;
    }
    const body = await res.json().catch(() => ({}));
    setError(body.error || "Couldn't sign in");
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="w-full max-w-sm bg-white rounded-2xl shadow-sm p-7 flex flex-col gap-4">
      <div>
        <div className="text-sm text-slate-500">JM Media</div>
        <h1 className="text-2xl font-bold">Sales sign in</h1>
      </div>
      <label className="flex flex-col gap-1 text-sm font-medium">
        User ID
        <input
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
          autoCapitalize="none"
          autoComplete="username"
          className="border border-slate-300 rounded-lg px-3 py-2.5 text-base font-normal"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          className="border border-slate-300 rounded-lg px-3 py-2.5 text-base font-normal"
        />
      </label>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <button
        disabled={busy}
        className="bg-admin-accent text-white rounded-lg py-3 font-semibold disabled:opacity-60"
      >
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
