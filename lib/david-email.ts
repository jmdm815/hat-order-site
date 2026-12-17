import { Resend } from "resend";
import { DAVID, fontLabel, type DavidSignup } from "./david";

// Confirmation email to the guest + a heads-up to the shop for each /david sign-up.
// Same Resend setup as the Sydney page. Never throws: a failed email never undoes a sign-up.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => `$${n.toFixed(2)}`;

function lines(s: DavidSignup): [string, string][] {
  const rows: [string, string][] = s.kind === "donation" ? [] : [["Gift", `${DAVID.gift}`], ["Name on the back", s.engrave], ["Font", fontLabel(s.font ?? "script")]];
  if (s.donation.method === "card") rows.push(["Donation", `${money(s.donation.amount)} (${s.donation.wallet === "apple_pay" ? "Apple Pay" : "card"}, paid)`]);
  if (s.donation.method === "zelle") rows.push(["Donation", `${money(s.donation.amount)} by Zelle`]);
  return rows;
}

const table = (rows: [string, string][]) =>
  rows
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#5a6b7a;">${esc(k)}</td><td style="padding:4px 0;font-weight:bold;">${esc(v)}</td></tr>`)
    .join("");

export function guestEmail(s: DavidSignup): { subject: string; html: string; text: string } {
  const rows = lines(s);
  const gaveOnly = s.kind === "donation";
  const z = DAVID.zelle;
  const zelle = s.donation.method === "zelle" ? `Please send your ${money(s.donation.amount)} Zelle donation to ${z.phone} (${z.name}; it may show as ${z.altName}).` : "";
  const check = gaveOnly
    ? ""
    : `Please check that the name for your tumbler is spelled right. Need a change? Reply to this email before ${DAVID.deadlineLabel}. After that, tumblers go to the engraver and can't be changed.`;
  const intro = gaveOnly
    ? `Thank you for your donation in honor of ${DAVID.grad}'s graduation.`
    : `Your free engraved ${DAVID.gift} for ${DAVID.grad}'s graduation celebration is on the list. We'll have it ready on ${DAVID.celebration}.`;
  return {
    subject: gaveOnly ? `Thank you for your gift for ${DAVID.first}'s graduation` : `You're signed up for ${DAVID.first}'s graduation tumbler`,
    html: `<div style="font-family:Helvetica,Arial,sans-serif;color:#1d2b3a;max-width:480px;">
      <h2 style="margin:0 0 6px;">Thanks, ${esc(s.name)}!</h2>
      <p style="margin:0 0 14px;">${esc(intro)}</p>
      <table style="border-collapse:collapse;font-size:14px;">${table(rows)}</table>
      ${check ? `<p style="margin:14px 0 0;padding:12px;background:#fdeee6;border-radius:8px;font-size:14px;">${esc(check)}</p>` : ""}
      ${zelle ? `<p style="margin:16px 0 0;padding:12px;background:#fff4d6;border-radius:8px;font-size:14px;">${esc(zelle)}</p>` : ""}
      ${s.donation.method !== "none" ? `<p style="margin:12px 0 0;font-size:14px;">Thank you for your gift. All donations will go to ${esc(DAVID.first)}.</p>` : ""}
      <p style="margin:20px 0 0;font-size:12px;color:#999;">Tumblers sponsored by JM Digital Media — buyjmmedia.com</p>
    </div>`,
    text: [`Thanks, ${s.name}!`, intro, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", check, zelle, s.donation.method !== "none" ? `All donations will go to ${DAVID.first}.` : "", "", "Tumblers sponsored by JM Digital Media — buyjmmedia.com"]
      .filter((l, i, a) => l !== "" || a[i - 1] !== "")
      .join("\n"),
  };
}

export async function sendDavidEmails(s: DavidSignup): Promise<void> {
  if (!process.env.RESEND_API_KEY) {
    console.warn("sendDavidEmails: RESEND_API_KEY not set, skipping");
    return;
  }
  const resend = new Resend(process.env.RESEND_API_KEY);
  const from = process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>";
  const replyTo = process.env.ADMIN_NOTIFICATION_EMAIL || undefined;
  try {
    const { error } = await resend.emails.send({ from, to: s.email, replyTo, ...guestEmail(s) });
    if (error) console.error("sendDavidEmails: guest email error", error);
  } catch (err) {
    console.error("sendDavidEmails: guest email failed", err);
  }

  const admin = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (!admin) return;
  const gaveOnly = s.kind === "donation";
  const rows = lines(s);
  try {
    const { error } = await resend.emails.send({
      from,
      to: admin,
      replyTo: s.email,
      subject: gaveOnly ? `New donation for ${DAVID.first}: ${money(s.donation.amount)} (${s.name})` : `New ${DAVID.first} tumbler sign-up: ${s.engrave} (${s.name})`,
      html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:480px;">
        <p style="margin:0 0 10px;"><b>${esc(s.name)}</b> &lt;${esc(s.email)}&gt; ${gaveOnly ? "donated (no tumbler)" : "signed up"}.</p>
        <table style="border-collapse:collapse;font-size:14px;">${table(rows)}</table>
        <p style="margin:14px 0 0;font-size:13px;">All sign-ups: /admin/david</p>
      </div>`,
      text: [`${s.name} <${s.email}> signed up.`, ...rows.map(([k, v]) => `${k}: ${v}`), "All sign-ups: /admin/david"].join("\n"),
    });
    if (error) console.error("sendDavidEmails: admin email error", error);
  } catch (err) {
    console.error("sendDavidEmails: admin email failed", err);
  }
}
