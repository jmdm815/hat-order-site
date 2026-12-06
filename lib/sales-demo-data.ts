// Sample data for the sales-team demo. Prices are made-up examples, not
// JM Media's real garment costs.

export type DemoSize = { size: string; qty: number; garment: number };
export type DemoLine = {
  style: string;
  name: string;
  color: string;
  colorHex: string;
  decoration: string;
  decorationEach: number;
  picture: "polo" | "hat" | "tee";
  sizes: DemoSize[];
};
export type DemoQuote = {
  id: string;
  kind: "quote" | "invoice";
  status: "Draft" | "Sent" | "Accepted" | "Paid" | "Unpaid";
  customer: string;
  contact: string;
  date: string;
  startLevel: number; // % over house price
  lines: DemoLine[];
};

export const DEMO_DISCOUNTS = [
  { pct: 0, label: "None" },
  { pct: 5, label: "5% repeat customer" },
  { pct: 10, label: "10% 100+ pieces" },
  { pct: 15, label: "15% special", needsApproval: true },
];

export const DEMO_APPROVAL_CODE = "4821";

export const DEMO_QUOTES: DemoQuote[] = [
  {
    id: "Q-1042",
    kind: "quote",
    status: "Draft",
    customer: "Bayou Roofing",
    contact: "Dana Pruitt",
    date: "2026-12-05",
    startLevel: 25,
    lines: [
      {
        style: "ST640",
        name: "Sport-Tek PosiCharge RacerMesh Polo",
        color: "Black",
        colorHex: "#1c1f24",
        decoration: "Embroidered logo · left chest",
        decorationEach: 9,
        picture: "polo",
        sizes: [
          { size: "S", qty: 4, garment: 10.15 },
          { size: "M", qty: 6, garment: 10.15 },
          { size: "L", qty: 6, garment: 10.15 },
          { size: "XL", qty: 5, garment: 10.15 },
          { size: "2XL", qty: 3, garment: 11.45 },
        ],
      },
    ],
  },
  {
    id: "Q-1043",
    kind: "quote",
    status: "Sent",
    customer: "Gulf Coast Landscaping",
    contact: "Ray Molina",
    date: "2026-12-04",
    startLevel: 25,
    lines: [
      {
        style: "112",
        name: "Richardson Trucker Cap",
        color: "Charcoal / Black",
        colorHex: "#3d4148",
        decoration: "UV printed patch · front",
        decorationEach: 6.5,
        picture: "hat",
        sizes: [{ size: "OSFA", qty: 36, garment: 4.85 }],
      },
      {
        style: "PC54",
        name: "Port & Company Core Cotton Tee",
        color: "Safety Green",
        colorHex: "#c6e93b",
        decoration: "DTF print · full back",
        decorationEach: 5,
        picture: "tee",
        sizes: [
          { size: "M", qty: 8, garment: 3.2 },
          { size: "L", qty: 10, garment: 3.2 },
          { size: "XL", qty: 8, garment: 3.2 },
          { size: "2XL", qty: 4, garment: 4.6 },
        ],
      },
    ],
  },
  {
    id: "INV-2207",
    kind: "invoice",
    status: "Unpaid",
    customer: "Rosenberg Youth Soccer",
    contact: "Coach Elena Vargas",
    date: "2026-12-02",
    startLevel: 20,
    lines: [
      {
        style: "PC54",
        name: "Port & Company Core Cotton Tee",
        color: "Royal",
        colorHex: "#2b54b8",
        decoration: "DTF print · front + number on back",
        decorationEach: 7,
        picture: "tee",
        sizes: [
          { size: "YS", qty: 12, garment: 2.95 },
          { size: "YM", qty: 14, garment: 2.95 },
          { size: "YL", qty: 10, garment: 2.95 },
        ],
      },
    ],
  },
];

export function houseTotal(q: DemoQuote): number {
  return q.lines.reduce(
    (t, l) => t + l.sizes.reduce((s, z) => s + (z.garment + l.decorationEach) * z.qty, 0),
    0
  );
}

export function customerEach(garment: number, decorationEach: number, levelPct: number): number {
  return Math.round((garment + decorationEach) * (1 + levelPct / 100) * 100) / 100;
}

export function customerTotal(q: DemoQuote, levelPct: number, discountPct = 0): number {
  const before = q.lines.reduce(
    (t, l) => t + l.sizes.reduce((s, z) => s + customerEach(z.garment, l.decorationEach, levelPct) * z.qty, 0),
    0
  );
  return before * (1 - discountPct / 100);
}

export function money(n: number): string {
  return "$" + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
