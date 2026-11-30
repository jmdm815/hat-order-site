"use client";

export default function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="print:hidden shrink-0 h-11 px-5 rounded-full border border-black/20 text-[15px] font-semibold hover:bg-black/5"
    >
      Print
    </button>
  );
}
