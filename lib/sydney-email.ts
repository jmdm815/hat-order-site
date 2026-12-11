import { Resend } from "resend";
import { renderSydneyMockup } from "./sydney-mockup";
import { SYDNEY, designName, type SydneySignup } from "./sydney";

// Confirmation email to the guest + a heads-up to the shop for each /sydney sign-up.
// Uses the same Resend setup as lib/email.ts (RESEND_API_KEY, EMAIL_FROM,
// ADMIN_NOTIFICATION_EMAIL). Never throws: a failed email never undoes a sign-up.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => `$${n.toFixed(2)}`;

function lines(s: SydneySignup): [string, string][] {
  const rows: [string, string][] =
    s.kind === "donation"
      ? []
      : [
          ["Text on your crewneck", s.role],
          ["Design", designName(s.design)],
          ["Color", s.color],
          ["Backup color", s.backupColor],
          ["Size", s.size],
        ];
  if (s.donation.method === "card") rows.push(["Donation", `${money(s.donation.amount)} (${s.donation.wallet === "apple_pay" ? "Apple Pay" : "card"}, paid)`]);
  if (s.donation.method === "zelle") rows.push(["Donation", `${money(s.donation.amount)} by Zelle`]);
  return rows;
}

function zelleNote(s: SydneySignup): { html: string; text: string } {
  if (s.donation.method !== "zelle") return { html: "", text: "" };
  const z = SYDNEY.zelle;
  const t = `Please send your ${money(s.donation.amount)} Zelle donation to ${z.phone} (${z.name} — it may show as ${z.altName}).`;
  return {
    html: `<p style="margin:16px 0 0;padding:12px;background:#fff4d6;border-radius:8px;font-size:14px;">${esc(t)}</p>`,
    text: t,
  };
}

export const mockupFilename = (s: SydneySignup) => `Sydney-crewneck-${s.role.replace(/[^A-Z0-9]+/gi, "-") || "mockup"}.jpg`;

/** The guest's confirmation email (also used to send a sample). */
export function guestEmail(s: SydneySignup, hasMockup: boolean): { subject: string; html: string; text: string } {
  const rows = lines(s);
  const gaveOnly = s.kind === "donation";
  const table = rows
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#7a5a6c;">${esc(k)}</td><td style="padding:4px 0;font-weight:bold;">${esc(v)}</td></tr>`)
    .join("");
  const z = zelleNote(s);
  const gift =
    s.donation.method !== "none"
      ? `<p style="margin:12px 0 0;font-size:14px;">Thank you for your gift. All donations go toward things for ${esc(SYDNEY.kid)} and ${esc(SYDNEY.family)}.</p>`
      : "";

  const check = gaveOnly
    ? { html: "", text: "" }
    : {
        html: `<p style="margin:14px 0 0;padding:12px;background:#fde8ec;border-radius:8px;font-size:14px;">${hasMockup ? "Your crewneck mockup is attached. " : ""}Please check that everything is spelled right. Need a change? Reply to this email before <b>${esc(SYDNEY.deadlineLabel)}</b>. After that, crewnecks go to print and can't be changed.</p>`,
        text: `${hasMockup ? "Your crewneck mockup is attached. " : ""}Please check that everything is spelled right. Need a change? Reply to this email before ${SYDNEY.deadlineLabel}. After that, crewnecks go to print and can't be changed.`,
      };

  return {
      subject: gaveOnly ? `Thank you for your gift for ${SYDNEY.kid}` : `You're signed up for ${SYDNEY.kid}'s Onederland crewneck`,
      html: `<div style="font-family:Helvetica,Arial,sans-serif;color:#4a1832;max-width:480px;">
        <h2 style="margin:0 0 6px;">Thanks, ${esc(s.name)}!</h2>
        <p style="margin:0 0 14px;">${gaveOnly ? `Thank you for your donation for ${esc(SYDNEY.kid)}'s first birthday.` : `Your crewneck for ${esc(SYDNEY.kid)}'s first birthday is on the list. It's free, and we'll have it ready for the party.`}</p>
        <table style="border-collapse:collapse;font-size:14px;">${table}</table>
        ${gaveOnly ? "" : `<p style="margin:12px 0 0;font-size:13px;color:#7a5a6c;">If your first color is out of stock, we'll use your backup color.</p>`}
        ${check.html}${z.html}${gift}
        <p style="margin:20px 0 0;font-size:12px;color:#999;">Crewnecks sponsored by JM Digital Media — buyjmmedia.com</p>
      </div>`,
      text: [
        `Thanks, ${s.name}!`,
        gaveOnly ? `Thank you for your donation for ${SYDNEY.kid}'s first birthday.` : `Your crewneck for ${SYDNEY.kid}'s first birthday is on the list.`,
        "",
        ...rows.map(([k, v]) => `${k}: ${v}`),
        "",
        gaveOnly ? "" : "If your first color is out of stock, we'll use your backup color.",
        check.text,
        z.text,
        s.donation.method !== "none" ? `All donations go toward things for ${SYDNEY.kid} and ${SYDNEY.family}.` : "",
        "",
        "Crewnecks sponsored by JM Digital Media — buyjmmedia.com",
      ]
        .filter((l, i, a) => l !== "" || a[i - 1] !== "")
        .join("\n"),
  };
}

export async function sendSydneyEmails(s: SydneySignup): Promise<void> {
  if (!process.env.RESEND_API_KEY) {
    console.warn("sendSydneyEmails: RESEND_API_KEY not set, skipping");
    return;
  }
  const resend = new Resend(process.env.RESEND_API_KEY);
  const from = process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>";
  const gaveOnly = s.kind === "donation";
  const rows = lines(s);
  const table = rows
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#7a5a6c;">${esc(k)}</td><td style="padding:4px 0;font-weight:bold;">${esc(v)}</td></tr>`)
    .join("");

  let mockup: Buffer | null = null;
  if (!gaveOnly && s.design) {
    try {
      mockup = await renderSydneyMockup(s.design, s.role, s.color);
    } catch (err) {
      console.error("sendSydneyEmails: mockup render failed", err);
    }
  }
  const attachments = mockup ? [{ filename: mockupFilename(s), content: mockup }] : undefined;
  const replyTo = process.env.ADMIN_NOTIFICATION_EMAIL || undefined;

  try {
    const { error } = await resend.emails.send({ from, to: s.email, replyTo, attachments, ...guestEmail(s, Boolean(mockup)) });
    if (error) console.error("sendSydneyEmails: guest email error", error);
  } catch (err) {
    console.error("sendSydneyEmails: guest email failed", err);
  }

  const admin = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (!admin) return;
  try {
    const { error } = await resend.emails.send({
      from,
      to: admin,
      replyTo: s.email,
      attachments,
      subject: gaveOnly ? `New donation for ${SYDNEY.kid}: $${s.donation.amount.toFixed(2)} (${s.name})` : `New ${SYDNEY.kid} crewneck sign-up: ${s.role} (${s.name})`,
      html: `<div style="font-family:Helvetica,Arial,sans-serif;max-width:480px;">
        <p style="margin:0 0 10px;"><b>${esc(s.name)}</b> &lt;${esc(s.email)}&gt; ${gaveOnly ? "donated (no crewneck)" : "signed up"}.</p>
        <table style="border-collapse:collapse;font-size:14px;">${table}</table>
        <p style="margin:14px 0 0;font-size:13px;">All sign-ups: /admin/sydney</p>
      </div>`,
      text: [`${s.name} <${s.email}> signed up.`, ...rows.map(([k, v]) => `${k}: ${v}`), "All sign-ups: /admin/sydney"].join("\n"),
    });
    if (error) console.error("sendSydneyEmails: admin email error", error);
  } catch (err) {
    console.error("sendSydneyEmails: admin email failed", err);
  }
}
