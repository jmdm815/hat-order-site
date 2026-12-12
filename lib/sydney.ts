// Sydney's Onederland crewneck sign-up — shared settings (client + server).
// Public page: /sydney. Sign-up list: /admin/sydney.

export const SYDNEY = {
  kid: "Sydney",
  family: "the Medina girls",
  garment: "Gildan 18000 Heavy Blend crewneck",
  zelle: { name: "Jennifer Medina", altName: "Jennifer Castro", phone: "832-716-0450" },
  // Sign-ups close at midnight Central at the end of Friday, December 11, 2026 (reopened).
  deadline: "2026-12-12T06:00:00Z",
  deadlineLabel: "Friday, December 11, 2026 at midnight",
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

export function cleanRole(s: string): string {
  return s.replace(/\s+/g, " ").trim().toUpperCase().slice(0, ROLE_MAX);
}

// MOM and DAD (and every variation) aren't offered on this sign-up; those are made separately.
const PARENT_WORDS = [
  "MOM", "MOMS", "MOMMY", "MOMMA", "MOMMIE", "MOMI", "MAMA", "MAMMA", "MAMI", "MAMIS", "MAMITA", "MA", "MUM", "MUMMY", "MUMMA",
  "MOTHER", "MOMMA", "MADRE", "MAMAS", "DAD", "DADS", "DADDY", "DADDIE", "DADA", "DADDIO", "DADDYO", "PAPA", "PAPI", "PAPIS",
  "PAPITO", "PA", "POPS", "POPPA", "FATHER", "PADRE", "PAPAS", "MOMDAD",
];
const PARENT_FULL = ["MOTHER", "FATHER", "MOMMY", "DADDY", "MOMMA", "MAMA", "PAPA", "PAPI", "MAMI", "MADRE", "PADRE"];

// Profanity and obscene words. Long words are caught anywhere in the text;
// short ones only as a whole word, so GRASS, CLASS or HELLO aren't blocked.
const BAD_ANYWHERE = [
  "FUCK", "FUK", "FCK", "PHUC", "SHIT", "SHYT", "BITCH", "BICH", "BIATCH", "CUNT", "NIGG", "NIGA", "NIGGA", "FAGG", "FAGOT",
  "WHORE", "SLUT", "PUSSY", "COCK", "DICKHEAD", "PENIS", "VAGIN", "BOOB", "TITTIE", "TITTY", "PORN", "SEXY", "HORNY", "ASSHOLE",
  "DUMBASS", "JACKASS", "BADASS", "SMARTASS", "BASTARD", "MOTHERF", "MOFO", "JIZZ", "DILDO", "ANAL", "ORGASM", "NUDE", "NAKED",
  "STFU", "GTFO", "WTF", "BLOWJOB", "HANDJOB", "PENDEJ", "CHINGA", "CHINGON", "VERGA", "PINCHE", "CABRON", "MIERDA", "MARICON",
  "CULERO", "PANOCHA", "PUTITA", "PUTAS", "NALGAS", "TETAS", "NAZI", "HITLER", "KKK", "RETARD", "WEED", "STONER", "DRUNK",
];
const BAD_WORDS = [
  "ASS", "ASSES", "DICK", "DICKS", "TIT", "TITS", "CUM", "SEX", "HOE", "HOES", "HELL", "DAMN", "CRAP", "PISS", "RAPE", "PUTA", "PUTO", "JOTO",
  "CULO", "ZORRA", "PERRA", "PEDO", "HDP", "FAG", "FAGS", "SUCK", "SUCKS", "BALLS", "NUTS", "BUTT", "BUTTS", "POOP", "PEE",
  "KILL", "DIE", "DEAD", "GUN", "DRUGS", "BOOZE", "BEER", "420", "69",
];
const LEET: Record<string, string> = { "0": "O", "1": "I", "3": "E", "4": "A", "5": "S", "7": "T", "8": "B", "@": "A", "$": "S", "!": "I", "|": "I" };

function norm(s: string): string {
  return s
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[0-9@$!|]/g, (c) => LEET[c] ?? c);
}

/** Why this crewneck text can't be used, or null when it's fine. */
export function roleProblem(role: string): string | null {
  const raw = cleanRole(role);
  if (!raw) return null;
  const words = norm(raw).split(/[^A-Z]+/).filter(Boolean);
  const joined = words.join("");
  const squash = joined.replace(/(.)\1+/g, "$1"); // MOOOM -> MOM
  const rawDigits: string[] = raw.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  if (
    words.some((w) => PARENT_WORDS.includes(w) || PARENT_WORDS.includes(w.replace(/(.)\1+/g, "$1"))) ||
    PARENT_WORDS.includes(joined) || PARENT_WORDS.includes(squash) ||
    PARENT_FULL.some((p) => joined === p || joined.startsWith(p) && joined.length <= p.length + 2)
  ) {
    return "MOM and DAD crewnecks aren't part of this sign-up. Try GRANDMA, GRANDPA, AUNTIE, UNCLE or your name.";
  }
  if (
    BAD_ANYWHERE.some((b) => joined.includes(b) || squash.includes(b)) ||
    words.some((w) => BAD_WORDS.includes(w)) ||
    rawDigits.some((w) => BAD_WORDS.includes(w)) ||
    BAD_WORDS.includes(joined)
  ) {
    return "Please choose different text for your crewneck.";
  }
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
  /** "donation" = gave without signing up for a crewneck (crewneck fields are blank). */
  kind?: "crewneck" | "donation";
  role: string;
  design: DesignKey | "";
  color: string;
  backupColor: string;
  size: string;
  donation: { method: DonationMethod; amount: number; wallet?: "apple_pay"; squarePaymentId?: string; demo?: boolean };
};

export const designName = (k: string) => (k in DESIGNS ? DESIGNS[k as DesignKey] : "");
