"use client";

export default function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="rounded-lg bg-[#1d2b3a] px-3 py-1.5 text-sm font-bold text-white">
      Print
    </button>
  );
}
