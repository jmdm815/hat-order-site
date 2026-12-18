// Which of JM Media's own customers is the white-label partner. The partner
// site may read that customer's recent quotes/invoices marked "for partner's
// customer" (QuoteInput.partnerCustomer) — items, sizes, the retail prices on
// them and the partner's own cost after their commission (no garment cost, JM
// markup or internal notes) — so the partner can add their markup for their
// customer. Records that bill the partner directly are never sent.
export const PARTNER_CUSTOMER_IDS = new Set<string>([
  "c648dc54-558c-4211-8520-0871df11a7a4", // Amazing T-Shirts (Macarena) / OG Design Services
]);

export const PARTNER_ORDER_MAX_AGE_DAYS = 90;

// A partner's commission: this % comes off the decoration price only (not the
// garment, setup charges or fees). Used to show the partner their own cost on
// the retail-priced invoices made for their customers.
export const PARTNER_DECORATION_DISCOUNT_PERCENT: Record<string, number> = {
  "c648dc54-558c-4211-8520-0871df11a7a4": 30, // Amazing T-Shirts: 30% off decoration
};
