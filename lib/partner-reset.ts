import { createHash } from "crypto";

// Password-reset emails for the white-label partner site. The partner site
// makes the one-time link itself and asks this site to email it, because the
// email service lives here. Two fixed checks keep a leaked partner key from
// being used to send mail anywhere else:
//   - the recipient must be the partner's own address (only its SHA-256 is
//     kept here, since this repository is public), and
//   - the link must point at the partner site's /reset page.
export const PARTNER_RESET_EMAIL_HASHES = new Set<string>([
  "d7d311e3fab2c0665ece0ff8cd3049a2afc3c88b6d307882c7ffe913fb0f67e6", // Amazing T-Shirts (Macarena)
]);

export const PARTNER_SITE_ORIGINS = new Set<string>(["https://partner-quote-site.vercel.app"]);

export function isAllowedResetRecipient(email: string): boolean {
  const h = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  return PARTNER_RESET_EMAIL_HASHES.has(h);
}

export function isAllowedResetUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return PARTNER_SITE_ORIGINS.has(u.origin) && u.pathname === "/reset" && /^[A-Za-z0-9_-]{20,200}$/.test(u.searchParams.get("token") ?? "");
  } catch {
    return false;
  }
}
