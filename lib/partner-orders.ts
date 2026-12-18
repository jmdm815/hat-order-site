// Which of JM Media's own customers is the white-label partner. The partner
// site may read that customer's recent quotes/invoices (garments, colors,
// sizes and print locations only — no prices, costs or internal notes) so
// the partner can re-price an order with their own markup for their customer.
export const PARTNER_CUSTOMER_IDS = new Set<string>([
  "c648dc54-558c-4211-8520-0871df11a7a4", // Amazing T-Shirts (Macarena) / OG Design Services
]);

export const PARTNER_ORDER_MAX_AGE_DAYS = 90;
