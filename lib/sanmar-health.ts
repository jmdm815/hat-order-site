import { getLiveSanmarPricing, getAccountPricing, livePriceResolver } from "./sanmar-pricing";
import { getSanmarInventory } from "./sanmar-services";
import { readShoppingBox } from "./sanmar-web";
import { getCatalog } from "./sanmar";
import { getQuotes } from "./quotes-store";
import { getSanmarHealth, saveSanmarHealth, healthProblems, type SanmarHealth, type CheckResult } from "./sanmar-health-store";
import { sendSanmarHealthAlert } from "./email";

// ---------------------------------------------------------------------------
// Daily SanMar check (app/api/cron/sanmar-health, also runnable from the
// admin). Keeps quote pricing tied to the shop's real SanMar account:
//  1. account pricing service answers (reference style),
//  2. inventory service answers,
//  3. refreshes the saved account price of every style quoted in the last
//     90 days plus the curated catalog, so a SanMar outage falls back to a
//     price that's at most a day old instead of list price,
//  4. the sanmar.com bot can sign in, and every line in the shopping box is
//     priced the same as the account price quotes use (real-world audit),
//  5. emails the shop inbox once a day while anything is wrong.
// ---------------------------------------------------------------------------

const REFERENCE_STYLE = "ST640";
const MAX_REFRESH = 400;
const CONCURRENCY = 6;

const now = () => new Date().toISOString();
const check = (ok: boolean, detail: string): CheckResult => ({ ok, detail, at: now() });

async function stylesToRefresh(): Promise<string[]> {
  const styles = new Set<string>();
  const cutoff = Date.now() - 90 * 86_400_000;
  const quotes = await getQuotes().catch(() => []);
  for (const q of quotes) {
    if (new Date(q.updatedAt ?? q.createdAt).getTime() < cutoff) continue;
    for (const l of q.input?.lines ?? []) {
      if (!l.customerSupplied && l.styleNumber && (!l.catalogSource || l.catalogSource === "sanmar")) styles.add(l.styleNumber.toUpperCase());
    }
  }
  for (const type of ["hat", "shirt", "polo"] as const) {
    for (const p of await getCatalog(type).catch(() => [])) {
      if (styles.size >= MAX_REFRESH) break;
      styles.add(p.styleNumber.toUpperCase());
    }
  }
  return Array.from(styles).slice(0, MAX_REFRESH);
}

async function refreshSavedPrices(deadline: number) {
  const styles = await stylesToRefresh();
  let refreshed = 0;
  const failed: string[] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (i < styles.length && Date.now() < deadline) {
        const style = styles[i++];
        // getLiveSanmarPricing saves each success as the last good price.
        if (await getLiveSanmarPricing(style)) refreshed++;
        else failed.push(style);
      }
    })
  );
  return { at: now(), styles: styles.length, refreshed, failed: failed.slice(0, 50) };
}

async function auditShoppingBox(): Promise<{ signIn: CheckResult; audit: SanmarHealth["boxAudit"] }> {
  try {
    const box = await readShoppingBox();
    const mismatches: NonNullable<SanmarHealth["boxAudit"]>["mismatches"] = [];
    let checked = 0;
    const byStyle = new Map<string, typeof box.lines>();
    for (const l of box.lines) byStyle.set(l.style, [...(byStyle.get(l.style) ?? []), l]);
    for (const [style, lines] of byStyle) {
      const pricing = await getAccountPricing(style);
      if (!pricing) continue;
      const resolve = livePriceResolver(pricing.rows, Array.from(new Set(lines.map((l) => l.color))));
      for (const l of lines) {
        const account = resolve(l.color, l.size);
        if (!account || l.unitPrice == null) continue;
        checked++;
        if (Math.abs(account - l.unitPrice) > 0.005) {
          mismatches.push({ style, color: l.color, size: l.size, boxPrice: l.unitPrice, accountPrice: account });
        }
      }
    }
    return {
      signIn: check(true, `signed in; ${box.lines.length} line(s) in the box`),
      audit: { at: now(), lines: box.lines.length, checked, mismatches },
    };
  } catch (e) {
    return { signIn: check(false, (e as Error).message.slice(0, 300)), audit: null };
  }
}

export async function runSanmarHealthCheck(opts: { refresh?: boolean; web?: boolean; budgetMs?: number } = {}): Promise<SanmarHealth> {
  const start = Date.now();
  const budget = opts.budgetMs ?? 240_000;
  const prev = await getSanmarHealth();

  const [priceRows, inv] = await Promise.all([
    getLiveSanmarPricing(REFERENCE_STYLE),
    getSanmarInventory(REFERENCE_STYLE).catch(() => null),
  ]);
  const pricing = priceRows
    ? check(true, `account price received for ${REFERENCE_STYLE}`)
    : check(false, process.env.SANMAR_USERNAME ? "SanMar's pricing service didn't return your account price (3 tries)." : "SanMar login isn't configured on the server.");
  const inventory = inv?.length ? check(true, `stock received for ${REFERENCE_STYLE}`) : check(false, "SanMar's inventory service didn't answer.");

  let web: Awaited<ReturnType<typeof auditShoppingBox>> | null = null;
  if (opts.web !== false) web = await auditShoppingBox();

  const refresh = opts.refresh !== false && priceRows ? await refreshSavedPrices(start + budget) : prev.refresh;

  const next: SanmarHealth = {
    ...prev,
    checkedAt: now(),
    pricing,
    inventory,
    webSignIn: web ? web.signIn : prev.webSignIn,
    boxAudit: web ? web.audit ?? prev.boxAudit : prev.boxAudit,
    refresh,
  };

  const problems = healthProblems(next);
  const alertDue = !next.lastAlertAt || Date.now() - new Date(next.lastAlertAt).getTime() > 20 * 3_600_000;
  if (problems.length && alertDue) {
    await sendSanmarHealthAlert(problems).catch((e) => console.error("sanmar health alert failed", e));
    next.lastAlertAt = now();
  }
  await saveSanmarHealth(next);
  return next;
}
