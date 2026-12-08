"use client";

import { useState } from "react";

// Shared label pickers for job-folder mock-ups — used by the job folder
// modal and the order page's "Mock-up approval" box. A mock-up's location
// and decoration type print under the image on the work order and on the
// production sheet, e.g. "Left Chest · Embroidery".

// Print locations offered in each dropdown. "Other…" reveals a text box for
// anything not listed; a saved custom label still shows (as itself).
export const LABEL_SUGGESTIONS = [
  "Front",
  "Back",
  "Left Chest",
  "Right Chest",
  "Left Sleeve",
  "Right Sleeve",
  "Nape",
  "Hat Front",
  "Hat Left Side",
  "Hat Right Side",
  "Hat Back",
];
export const OTHER_LABEL = "__other__";

export const METHOD_OPTIONS = ["Embroidery", "DTF Print", "Screen Print", "UV Print", "UV Patch", "Leather Patch", "Vinyl"];

// Best guess at the decoration type from a line's decoration label
// (e.g. "Embroidered Design / Patch, 0 - 12,000 Stitches" → "Embroidery").
export function methodFromDecoration(label?: string): string {
  const s = (label ?? "").toLowerCase();
  if (!s) return "";
  if (s.includes("embroid")) return "Embroidery";
  if (s.includes("leather")) return "Leather Patch";
  if (s.includes("uv") && s.includes("patch")) return "UV Patch";
  if (s.includes("uv")) return "UV Print";
  if (s.includes("screen")) return "Screen Print";
  if (s.includes("vinyl") || s.includes("htv")) return "Vinyl";
  if (s.includes("dtf") || s.includes("digital") || s.includes("transfer")) return "DTF Print";
  return "";
}

function PresetSelect({
  value,
  onChange,
  options,
  placeholder,
  otherPlaceholder,
  ariaLabel,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder: string;
  otherPlaceholder: string;
  ariaLabel: string;
  className: string;
}) {
  const [otherOpen, setOtherOpen] = useState(false);
  const isPreset = options.includes(value);
  const isOther = !isPreset && (value !== "" || otherOpen);
  return (
    <div className="flex flex-col gap-1">
      <select
        aria-label={ariaLabel}
        value={isPreset ? value : isOther ? OTHER_LABEL : ""}
        onChange={(e) => {
          const v = e.target.value;
          setOtherOpen(v === OTHER_LABEL);
          onChange(v === OTHER_LABEL ? "" : v);
        }}
        className={className}
      >
        <option value="">{placeholder}</option>
        {options.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
        <option value={OTHER_LABEL}>Other…</option>
      </select>
      {isOther && (
        <input
          autoFocus={value === ""}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={otherPlaceholder}
          aria-label={ariaLabel}
          className={className}
        />
      )}
    </div>
  );
}

export function LocationSelect({ value, onChange, className }: { value: string; onChange: (v: string) => void; className: string }) {
  return (
    <PresetSelect
      value={value}
      onChange={onChange}
      options={LABEL_SUGGESTIONS}
      placeholder="Location…"
      otherPlaceholder="e.g. Front — Left Chest"
      ariaLabel="Print location"
      className={className}
    />
  );
}

export function MethodSelect({ value, onChange, className }: { value: string; onChange: (v: string) => void; className: string }) {
  return (
    <PresetSelect
      value={value}
      onChange={onChange}
      options={METHOD_OPTIONS}
      placeholder="Embroidery or print…"
      otherPlaceholder="e.g. Puff embroidery"
      ariaLabel="Decoration type"
      className={className}
    />
  );
}
