// David Castro's graduation tumbler giveaway — shared settings (client + server).
// Public page: /david. Sign-up list: /admin/david.
import { roleProblem } from "./sydney";

export const DAVID = {
  grad: "David Castro, BSN, RN",
  first: "David",
  school: "UTHealth Houston Cizik School of Nursing",
  classOf: "Class of 2026",
  celebration: "Saturday, December 19",
  gift: "20 oz tumbler",
  // Same donation setup as the Sydney page: card/Apple Pay to JM Media's Square, or Zelle to Jennifer.
  zelle: { name: "Jennifer Medina", altName: "Jennifer Castro", phone: "832-716-0450" },
  // Sign-ups close Friday, December 18, 2026 at 5:00 pm Central (23:00 UTC).
  deadline: "2026-12-18T23:00:00Z",
  deadlineLabel: "Friday, December 18 at 5 pm",
};

// Font choices for the name on the back (Google Fonts; the page loads them all).
export const NAME_FONTS = {
  script: { label: "Script", family: '"Dancing Script", cursive', weight: 700, scale: 1 },
  elegant: { label: "Elegant", family: '"Great Vibes", cursive', weight: 400, scale: 1.12 },
  playful: { label: "Playful", family: "Pacifico, cursive", weight: 400, scale: 0.86 },
  classic: { label: "Classic", family: '"Playfair Display", serif', weight: 700, scale: 0.86 },
  block: { label: "Block", family: "Graduate, serif", weight: 400, scale: 0.62 },
  modern: { label: "Modern", family: "Montserrat, sans-serif", weight: 800, scale: 0.68 },
} as const;
export type NameFont = keyof typeof NAME_FONTS;
export const isNameFont = (k: unknown): k is NameFont => typeof k === "string" && k in NAME_FONTS;
export const fontLabel = (k: string) => (isNameFont(k) ? NAME_FONTS[k].label : "Script");

export const DONATION_PRESETS = [5, 15, 25, 50];

/** Most tumblers that can be given out. After that the page only takes donations. */
export const TUMBLER_LIMIT = 27;
export const SOLD_OUT_MESSAGE =
  "Thank you for being a part of David's celebration, but unfortunately we are out of cups. You can still support David by donating. Thank you!";
export const NAME_MAX = 14;

/** The name engraved on the back of the guest's tumbler. */
export function cleanEngrave(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}

/** Why this engraving text can't be used, or null when it's fine. */
export function engraveProblem(s: string): string | null {
  const p = roleProblem(cleanEngrave(s));
  if (!p || p.startsWith("MOM and DAD")) return null;
  return "Please choose different text for your tumbler.";
}

export function isEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
}

export type DonationMethod = "none" | "card" | "zelle";

export type DavidSignup = {
  id: string;
  createdAt: string;
  name: string;
  email: string;
  /** "donation" = gave without signing up for a tumbler. */
  kind: "tumbler" | "donation";
  /** Name engraved on the back of the tumbler ("" for donations only). */
  engrave: string;
  /** Font for the name on the back (older sign-ups: Script). */
  font?: NameFont;
  donation: { method: DonationMethod; amount: number; wallet?: "apple_pay"; squarePaymentId?: string; demo?: boolean };
  /** Which of the TUMBLER_LIMIT cups this sign-up holds (sign-ups from before the limit have none). */
  slot?: number;
};
