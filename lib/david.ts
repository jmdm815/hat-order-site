// David Castro's graduation tumbler giveaway — shared settings (client + server).
// Public page: /david. Sign-up list: /admin/david.
import { roleProblem } from "./sydney";

export const DAVID = {
  grad: "David Castro, RN",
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

export const DONATION_PRESETS = [5, 15, 25, 50];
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
  donation: { method: DonationMethod; amount: number; wallet?: "apple_pay"; squarePaymentId?: string; demo?: boolean };
};
