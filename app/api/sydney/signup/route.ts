import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getSquareClient, getSquareLocationId, isSquareConfigured } from "@/lib/square-client";
import { COLORS, DESIGNS, SIZES, SYDNEY, cleanRole, isEmail, roleProblem, type DesignKey, type DonationMethod, type SydneySignup } from "@/lib/sydney";
import { claimEmail, releaseEmail, saveSignup } from "@/lib/sydney-store";
import { sendSydneyEmails } from "@/lib/sydney-email";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const colorOk = (c: unknown) => typeof c === "string" && COLORS.some((x) => x.name === c);

export async function POST(request: Request) {
  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return bad("Something went wrong sending the form. Try again.");
  }

  const name = String(b.name ?? "").trim().slice(0, 60);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 120);
  const role = cleanRole(String(b.role ?? ""));
  const design = String(b.design ?? "") as DesignKey;
  const { color, backupColor, size } = b as { color: string; backupColor: string; size: string };
  const method = String(b.donationMethod ?? "none") as DonationMethod;
  const amount = Math.round(Number(b.donationAmount ?? 0) * 100) / 100;
  const sourceId = typeof b.sourceId === "string" ? b.sourceId : "";
  const donationOnly = b.kind === "donation";

  if (Date.now() >= Date.parse(SYDNEY.deadline)) return bad("Sign-ups are closed.", 403);
  if (!name) return bad("Add your name.");
  if (!isEmail(email)) return bad("Add a valid email so we can send your confirmation.");
  if (!donationOnly) {
    if (!role) return bad("Add the text for your crewneck.");
    const problem = roleProblem(role);
    if (problem) return bad(problem);
    if (!(design in DESIGNS)) return bad("Pick a design.");
    if (!colorOk(color)) return bad("Pick a color.");
    if (!colorOk(backupColor) || backupColor === color) return bad("Pick a backup color that's different from your first color.");
    if (!SIZES.includes(size)) return bad("Pick a size.");
  }
  if (!["none", "card", "zelle"].includes(method)) return bad("Pick how you'd like to donate.");
  if (donationOnly && method === "none") return bad("Pick a donation amount.");
  if (method !== "none" && (!(amount >= 1) || amount > 5000)) return bad("Donations can be from $1 to $5,000.");
  if (method === "card" && !sourceId) return bad("Enter your card details.");

  const id = randomUUID();
  // One crewneck per email. Donations on their own don't use up the email.
  if (!donationOnly && !(await claimEmail(email, id))) {
    return bad("This email already signed up for a crewneck. Check your inbox for the confirmation.", 409);
  }
  const undo = async () => {
    if (!donationOnly) await releaseEmail(email);
  };

  const signup: SydneySignup = {
    id,
    createdAt: new Date().toISOString(),
    name,
    email,
    kind: donationOnly ? "donation" : "crewneck",
    role: donationOnly ? "" : role,
    design: donationOnly ? "" : design,
    color: donationOnly ? "" : color,
    backupColor: donationOnly ? "" : backupColor,
    size: donationOnly ? "" : size,
    donation: { method, amount: method === "none" ? 0 : amount, ...(method === "card" && b.wallet === "apple_pay" ? { wallet: "apple_pay" as const } : {}) },
  };

  if (method === "card") {
    if (!isSquareConfigured()) {
      if (!sourceId.startsWith("demo-")) {
        await undo();
        return bad("Card payments aren't set up yet.", 503);
      }
      signup.donation.demo = true;
    } else {
      try {
        const res = await getSquareClient().payments.create({
          sourceId,
          idempotencyKey: `syd-${id.slice(0, 30)}`,
          amountMoney: { amount: BigInt(Math.round(amount * 100)), currency: "USD" },
          locationId: getSquareLocationId(),
          referenceId: `sydney-${id.slice(0, 8)}`,
          note: `Donation for Sydney's 1st birthday from ${name}`.slice(0, 500),
          buyerEmailAddress: email,
        });
        if (!res.payment?.id) throw new Error("No payment id returned");
        signup.donation.squarePaymentId = res.payment.id;
      } catch (err) {
        console.error("sydney signup: card charge failed", err);
        await undo();
        return bad("Your card didn't go through. Check the details or choose Zelle instead.", 402);
      }
    }
  }

  try {
    await saveSignup(signup);
  } catch (err) {
    console.error("sydney signup: save failed", err);
    // Card already charged: keep the claims so it can't be repeated, and tell the guest.
    if (method !== "card") await undo();
    return bad("We couldn't save your sign-up. Please try again in a minute.", 500);
  }

  await sendSydneyEmails(signup);
  return NextResponse.json({ ok: true, signup: { ...signup, email: undefined } });
}
