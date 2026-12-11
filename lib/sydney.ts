// Sydney's Onederland crewneck sign-up — shared settings (client + server).
// Public page: /sydney. Sign-up list: /admin/sydney.

export const SYDNEY = {
  kid: "Sydney",
  family: "the Medina girls",
  garment: "Gildan 18000 Heavy Blend crewneck",
  zelle: { name: "Jennifer Medina", altName: "Jennifer Castro", phone: "832-716-0450" },
};

export const DESIGNS = {
  A: "Starry script",
  C: "Moon and stars",
  D: "Stencil crew",
  E: "Varsity",
} as const;
export type DesignKey = keyof typeof DESIGNS;

// Gildan 18000 colors carried by Aviva Wholesale (Safety Green left off: out of stock).
export const COLORS: { name: string; hex: string }[] = [
  { name: "White", hex: "#f4f4f2" },
  { name: "Ash", hex: "#d9d7d8" },
  { name: "Sport Grey", hex: "#a7a8aa" },
  { name: "Dark Heather", hex: "#4b4d52" },
  { name: "Black", hex: "#1d1d1f" },
  { name: "Sand", hex: "#ddcdb0" },
  { name: "Light Pink", hex: "#f1bfd0" },
  { name: "Heliconia", hex: "#f4377d" },
  { name: "Light Blue", hex: "#9fcbe5" },
  { name: "Royal Blue", hex: "#1f55b0" },
  { name: "Navy", hex: "#1c2340" },
  { name: "Purple", hex: "#461a6f" },
  { name: "Red", hex: "#c8102e" },
  { name: "Maroon", hex: "#5a1f2b" },
  { name: "Orange", hex: "#e75e30" },
  { name: "Gold", hex: "#faa530" },
  { name: "Irish Green", hex: "#00a65a" },
  { name: "Forest Green", hex: "#123d27" },
  { name: "Military Green", hex: "#5b5d44" },
  { name: "Dark Chocolate", hex: "#3a2418" },
];
export const colorImage = (name: string) => `/sydney/18000_${name.replace(/ /g, "_")}.jpg`;

export const SIZES = ["S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"];

export const DONATION_PRESETS = [5, 15, 25, 50];

export const ROLE_MAX = 14;

// Only one MOM and one DAD. Everything else (GRANDMA, GRANDPA, AUNT…) can repeat.
const UNIQUE_GROUPS: Record<string, string[]> = {
  mom: ["MOM", "MOMMY", "MOMMA", "MAMA", "MOTHER"],
  dad: ["DAD", "DADDY", "DADA", "FATHER"],
};

export function cleanRole(s: string): string {
  return s.replace(/\s+/g, " ").trim().toUpperCase().slice(0, ROLE_MAX);
}

/** "mom" / "dad" when the text is one of the one-only names, else null. */
export function uniqueRoleKey(role: string): string | null {
  const bare = cleanRole(role).replace(/[^A-Z]/g, "");
  for (const [key, words] of Object.entries(UNIQUE_GROUPS)) if (words.includes(bare)) return key;
  return null;
}

export function isEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s.trim());
}

export type DonationMethod = "none" | "card" | "zelle";

export type SydneySignup = {
  id: string;
  createdAt: string;
  name: string;
  email: string;
  role: string;
  design: DesignKey;
  color: string;
  backupColor: string;
  size: string;
  donation: { method: DonationMethod; amount: number; wallet?: "apple_pay"; squarePaymentId?: string; demo?: boolean };
};
