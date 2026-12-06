"use client";

export default function SalesSignOut() {
  return (
    <button
      onClick={async () => {
        await fetch("/api/sales/logout", { method: "POST" });
        window.location.href = "/sales/login";
      }}
      className="text-sm text-slate-500 underline"
    >
      Sign out
    </button>
  );
}
