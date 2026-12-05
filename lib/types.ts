// Core data shapes for the hat + t-shirt ordering flow.
// Product mirrors the fields SanMar's PromoStandards / SanMar Integrated
// Services (SIS) API returns for a product, so lib/sanmar.ts can be swapped
// from mock data to a live API call without touching any UI code.

export type ProductType = "hat" | "shirt" | "tumbler" | "polo";

export type ProductCategory =
  | "Trucker"
  | "Structured"
  | "Unstructured"
  | "Dad Hat"
  | "Visor"
  | "Beanie"
  | "T-Shirt"
  | "Long Sleeve"
  | "Tank"
  | "Youth Tee"
  | "Tumbler"
  | "Polo"
  | "Performance Polo"
  | "Ladies Polo"
  | "Youth Polo";

export type ProductSize = {
  name: string;
  price: number;
  inventory: number;
  // SanMar only: "live" = this account's price from SanMar's pricing
  // service (sale price when one is active); "catalog" = the live lookup
  // failed or didn't match, so price is the catalog feed's list price,
  // which runs higher than what the shop actually pays.
  // "saved" = SanMar didn't answer, so this is the account price saved the
  // last time it did (priceSavedAt); still the shop's real price, not list.
  priceSource?: "live" | "saved" | "catalog";
  priceSavedAt?: string;
};

export type ProductColor = {
  colorName: string;
  // One approximate hex per "/"-separated segment of colorName (e.g.
  // "Aruba Blue/ Birch" -> ["#2a5ca8", "#c9bfa8"]), so the UI swatch can be
  // split to match multi-tone garments instead of showing one solid color.
  colorHexes: string[];
  // True when colorHexes is only guessed from the color name (SanMar's feed
  // has no swatch color); the UI then samples the real photo instead.
  colorHexApprox?: boolean;
  imageUrl: string; // front — flat/no-model photo for shirts, plain photo for hats
  // Original on-model URL to retry against if the derived flat/back photo
  // 404s or resolves to SanMar's placeholder (shirts only). See lib/sanmar.ts.
  imageFallbackUrl?: string;
  backImageUrl?: string; // best-effort derived back photo; may be absent/broken, UI must tolerate
  backImageFallbackUrl?: string;
  sizes?: ProductSize[]; // present for shirts (size-based pricing), absent for hats (one-size)
  // True when imageUrl/backImageUrl (respectively) were substituted by an
  // admin-uploaded custom photo (see ItemImageOverride) rather than derived
  // from the SanMar feed. The design canvas uses these to skip the
  // SanMar-photo-proxy/strict fallback logic for just the half (front/back)
  // that's actually a custom photo — front and back can each independently
  // have, or lack, one.
  imageIsOverride?: boolean;
  backImageIsOverride?: boolean;
};

// An admin-uploaded replacement photo for the design canvas, used when SanMar
// doesn't have a real flat/no-model photo for an item (or the admin just
// prefers a different image). Keyed by colorName so a specific color can get
// its own photo; colorName "*" is a fallback applied to any color that
// doesn't have a more specific entry. Uploaded via /api/admin/item-image,
// which pre-processes the image (trim + pad onto a square canvas) the same
// way /api/product-image does for real SanMar photos, so frontUrl/backUrl
// below are ready to render as-is.
export type ItemImageOverride = {
  colorName: string;
  frontUrl?: string;
  backUrl?: string;
};

export type Product = {
  styleNumber: string; // SanMar style number, e.g. "C112" — or a generated
  // "custom-<id>" for an admin-added product, see lib/custom-products-store.ts
  brandName: string; // e.g. "Port & Company"
  productName: string; // e.g. "Snapback Trucker Cap"
  description: string;
  productType: ProductType;
  category: ProductCategory;
  basePrice: number; // cheapest size/color price
  colors: ProductColor[];
  heroImageUrl: string;
  heroImageFallbackUrl?: string;
  // True when heroImageUrl is already one of our own processed assets (an
  // admin upload for a custom product) rather than a raw SanMar CDN URL —
  // tells the UI to render it directly instead of routing it through
  // /api/product-image, which only trusts SanMar/Unsplash hosts. Mirrors
  // ProductColor.imageIsOverride.
  heroImageIsOverride?: boolean;
  // True for a product an admin added by hand from the Catalog tab (see
  // lib/custom-products-store.ts) rather than one sourced from the SanMar
  // feed. Drives the "Custom" badge and Edit/Delete controls in the admin
  // catalog manager — SanMar-sourced products can only be shown/hidden.
  isCustom?: boolean;
};

// Decoration types used to be a fixed set (UV Patch / Engraved Patch /
// Embroidered / Screen Print). Admins can now add, edit, and delete
// decoration types from /admin (see lib/decoration-types-store.ts), so this
// is a plain string id (e.g. "uv-patch", or "vinyl-transfer-9f2a1c3d" for a
// freshly admin-created one) rather than a closed union.
export type DecorationType = string;

export type PlacementZone = {
  id: string; // stable id, e.g. uuid
  label: string; // "Front Center", "Left Chest", "Full Back"
  view: "front" | "back";
  x: number; // 0-100, % from left edge of the garment image, top-left corner of zone box
  y: number; // 0-100, % from top
  width: number; // 0-100, %
  height: number; // 0-100, %
};

export type ItemDecorationSetting = {
  decorationType: DecorationType;
  enabled: boolean;
  zones: PlacementZone[];
};

export type CatalogItemConfig = {
  styleNumber: string;
  decorations: ItemDecorationSetting[];
  // Admin-chosen replacement photo(s) for the design canvas — see
  // ItemImageOverride. Absent/empty means "use the SanMar catalog photo (or
  // the generated vector fallback if SanMar has none)" for every color.
  imageOverrides?: ItemImageOverride[];
  // Per-item override for whether the customer-facing live drag/resize
  // design canvas is offered. undefined = inherit the site-wide Settings-tab
  // default for this product type (hats/shirts); true/false forces it on or
  // off for this item specifically, regardless of the global setting.
  liveDesignerOverride?: boolean;
  // Which admin-curated Categories (see lib/categories-store.ts) this item
  // is shown under on the customer-facing curated homepage. Empty/undefined
  // means "not curated yet" — the item stays reachable from /catalog (the
  // full uncurated browse-by-type page) but won't appear on the homepage
  // until an admin assigns it to at least one category.
  categoryIds?: string[];
  // Per-item toggle for which action button(s) the curated catalog card
  // shows. undefined defaults to true for both, so a newly-curated item
  // gets both "Design Now" and "Get Quote" unless an admin turns one off.
  designEnabled?: boolean;
  quoteEnabled?: boolean;
};

// A customer-facing grouping an admin creates to curate the homepage catalog
// (e.g. "Hats", "Polos", "Tumblers", "Holiday Specials"). Deliberately
// decoupled from ProductType/ProductCategory above, which are internal
// plumbing for fetching from SanMar and matching decoration compatibility —
// a Category can mix products of any underlying ProductType, and an admin
// can create as many as they like, in any order. See lib/categories-store.ts.
export type Category = {
  id: string;
  name: string;
  sortOrder: number;
};

// A manually-entered customer record (see lib/customers-store.ts) — not
// tied to any order/checkout account system, just a name/contact-info card
// an admin can look up and pick from when starting a quote in the Quote
// Builder (components/AdminQuoteBuilder.tsx), instead of retyping the same
// customer's info every time they come back for another order.
// Extra people at a customer (e.g. several buyers at Amazon IAH3). The
// customer's own name/email/phone stay the primary contact.
export type CustomerContact = {
  id: string;
  name: string;
  role?: string;
  email?: string;
  phone?: string;
  notes?: string;
};

export type Customer = {
  id: string;
  contacts?: CustomerContact[];
  // The customer's name — the company/organization when it's a business
  // ("Legacy Ford"), or the person when it's an individual.
  name: string;
  // Primary contact person at that company ("Alicia Rodriguez"). Empty for
  // individuals. Extra people go in `contacts`.
  contactName?: string;
  company?: string;
  email?: string;
  phone?: string;
  notes?: string;
  // Percent (1-100) of the grand total this customer typically pays as a
  // deposit when placing an order (the rest due later, e.g. at pickup).
  // Undefined/100 means "pays in full". Copied onto a new quote's
  // depositPercent when this customer is picked in the Quote Builder, but
  // can be overridden per-quote — see lib/quote.ts's QuoteInput.
  defaultDepositPercent?: number;
  createdAt: string;
  updatedAt: string;
};

export type DecorationOption = {
  id: DecorationType;
  label: string;
  shortLabel: string;
  description: string;
  // Which product types this decoration type can be applied to. Drives both
  // the customer-facing catalog (only offered on matching products) and the
  // admin "Configure decorations" checklist.
  productTypes: ProductType[];
  minQuantity: number;
  setupFee: number; // one-time digitization / mold fee
  // Admin on/off switch for charging the setup fee at all, independent of
  // the dollar amount above — lets an admin run a "no setup fee" promotion
  // (or just decide a type shouldn't charge one) without losing the amount
  // they'd already entered. undefined/true = charge it (subject to the
  // existing 48+ units / repeat-logo waivers in lib/decorations.ts);
  // false = always waived for this decoration type.
  setupFeeEnabled?: boolean;
  pricingTiers: { minQty: number; pricePerUnit: number; pricesByColumn?: Record<string, number> }[];
  // Optional second pricing dimension (e.g. embroidery stitch-count bands:
  // "Up to 5,000", "5,001-10,000", ...). When empty/absent, pricing is just
  // the single pricePerUnit per tier, same as before. When an admin adds
  // columns from the Pricing tab, each tier can carry a price for each
  // column in pricingTiers[].pricesByColumn (keyed by PriceColumn.id); a
  // tier missing an entry for a given column falls back to that tier's
  // plain pricePerUnit. See getUnitPriceForQuantity in lib/decorations.ts.
  priceColumns?: PriceColumn[];
  // When true, this decoration type has no automatic price at all — the
  // customer can still select it and place their order, but every unit
  // price and setup fee for it is treated as 0 and the UI tells them
  // pricing depends on something we need to work out with them directly
  // (e.g. embroidery, where cost depends on stitch count). Admins set this
  // from the Pricing tab; pricingTiers/priceColumns are simply unused while
  // it's on, so nothing already entered is lost if it's turned back off.
  quoteRequired?: boolean;
  // When true, the customer sees a checkbox during customization: "I don't
  // know how many stitches my design has." Only meaningful for a decoration
  // type that has priceColumns (stitch-count bands) — checking it skips the
  // column picker, prices that decoration at 0 (same as quoteRequired), and
  // tells the customer we'll follow up with an accurate quote once we've
  // seen their design. Distinct from quoteRequired: that flag applies to
  // every order of this decoration type, this one is a per-order opt-in for
  // customers who genuinely don't know their stitch count yet.
  allowUnknownStitchCount?: boolean;
  turnaroundDays: string;
  acceptedFileTypes: string[];
};

export type PriceColumn = { id: string; label: string };

// A named, flat one-time charge an admin can attach to a quote — e.g.
// "Digitizing for embroidery" ($35) or "Logo vectorization" ($20). Unlike a
// decoration's own setupFee, these are NOT tied to any decoration type:
// they're picked individually per quote in the admin quote builder (see
// lib/setup-charges-store.ts, lib/quote.ts).
// taxable defaults to true when absent — only charges explicitly marked
// non-taxable (taxable: false) are excluded from a quote's taxable subtotal.
// See lib/quote.ts's tax calculation.
export type SetupChargeType = { id: string; label: string; price: number; taxable?: boolean };

// A reusable payment-terms preset an admin can pick when setting up a
// quote's "Payment terms" (e.g. "Pay in full", "50% deposit, 50% on
// pickup") — admin-editable, add/edit/delete, same pattern as
// SetupChargeType. depositPercent of 100 means pay in full; anything less
// is a deposit-now/balance-later split. See lib/payment-terms-store.ts.
export type PaymentTermOption = { id: string; label: string; depositPercent: number };

// A reusable sales-tax rate preset an admin can pick for a quote's "Tax"
// field (e.g. "No tax", "State sales tax — 8%") — admin-editable, add/edit/
// delete, same pattern as PaymentTermOption. ratePercent of 0 means no tax
// is applied. See lib/tax-rates-store.ts.
export type TaxRateOption = { id: string; label: string; ratePercent: number };

// Admin-editable override of an admin-dashboard tab's icon/label (the tab's
// `id` and its position in the menu stay fixed in code — see
// components/AdminDashboard.tsx — only how it's labeled/iconified is
// customizable). See lib/admin-tabs-store.ts.
export type AdminTabOverride = { label: string; icon: string };

// One row of the garment markup matrix (see lib/garment-markup-store.ts,
// lib/garment-markup.ts): garments whose vendor cost falls in [from, to]
// get marked up by markupPercent before decoration cost is added. Used only
// by the admin quote builder — never touches customer-site cart pricing.
export type GarmentMarkupBreakpoint = {
  id: string;
  from: number;
  to: number;
  markupPercent: number;
};

export type GarmentMarkupLookupMode = "total-quantity" | "per-style-quantity";

export type GarmentMarkupSettings = {
  breakpoints: GarmentMarkupBreakpoint[];
  lookupMode: GarmentMarkupLookupMode;
};

export type ArtworkPlacement = {
  zoneId: string;
  zoneLabel: string;
  view: "front" | "back";
  xPct: number; // 0-1, center of art relative to the zone box width
  yPct: number; // 0-1, center of art relative to the zone box height
  scale: number; // art width as a fraction of the zone box width (1 = fills zone width)
};

export type CartLineDecoration = {
  decorationId: DecorationType;
  placement: string; // human-readable zone label
  artworkFileName?: string;
  artworkPlacement?: ArtworkPlacement; // set only for shirt lines with live-preview positioning
  notes?: string;
  // Selected PriceColumn id (e.g. a stitch-count band), when the decoration
  // type has priceColumns configured. Absent = decoration has no columns,
  // or the plain pricePerUnit applies.
  priceColumnId?: string;
  // True when this decoration was quoteRequired at the time this line was
  // added to the cart (see DecorationOption.quoteRequired) — carried onto
  // the line itself so cart/checkout/order-history can show "custom quote"
  // without needing to re-look-up the (possibly since-edited) decoration
  // type. unitPrice/unitDecorationPrice and setupFee are 0 wherever this
  // is true.
  quoteRequired?: boolean;
  // True when the customer checked "I don't know how many stitches my
  // design has" for this decoration (see DecorationOption.allowUnknownStitchCount).
  // Like quoteRequired, this forces unitPrice/setupFee to 0 and shows
  // "we'll follow up with a quote" messaging instead of an automatic price.
  unknownStitchCount?: boolean;
};

// One artwork or text element positioned within a print location's zone.
// Box coordinates (x/y/width/height) are percent-of-zone, same convention
// as PlacementZone/DragResizeBox's Box — top-left corner, not center.
export type DesignLayer = {
  id: string;
  kind: "image" | "text";
  fileName?: string; // image layers — informational only, no file is uploaded to a server in this prototype
  text?: string; // text layers
  color?: string; // text layers — hex color
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number; // degrees
};

// One print location on a shirt order — a specific decoration method at a
// specific zone, with its own artwork/text layers and its own share of
// pricing. A shirt CartLine can have several of these (front + back, for
// example), each priced independently and summed into the line's totals.
export type PrintLocation = {
  id: string;
  zoneId: string;
  zoneLabel: string;
  view: "front" | "back";
  decorationId: DecorationType;
  layers: DesignLayer[]; // may be empty — a location can be ordered as a quote-only placeholder with no artwork yet
  unitPrice: number; // this location's per-unit decoration price at the order's total quantity
  setupFee: number; // this location's one-time setup/digitization fee
  // Selected PriceColumn id for this location's decoration type (e.g. a
  // stitch-count band), when that decoration type has priceColumns
  // configured. Absent = no columns, or the plain pricePerUnit applies.
  priceColumnId?: string;
  // True when this location's decoration type is quoteRequired — unitPrice
  // and setupFee above are 0 and the customer was told we'll follow up
  // with pricing instead of it being computed automatically.
  quoteRequired?: boolean;
  // True when the customer checked "I don't know how many stitches my
  // design has" for this location (see DecorationOption.allowUnknownStitchCount).
  unknownStitchCount?: boolean;
};

export type SizeQuantity = { size: string; quantity: number; unitBasePrice: number };

export type CartLine = {
  id: string;
  styleNumber: string;
  productType: ProductType;
  colorName: string;
  size?: string; // hats: one-size marker (legacy single-decoration flow)
  sizes?: SizeQuantity[]; // shirts: quantity ordered per size
  quantity: number; // total units (sum of `sizes[].quantity` for shirts)
  decoration?: CartLineDecoration; // hats (legacy single-decoration flow)
  printLocations?: PrintLocation[]; // shirts: 1+ print locations, each separately priced
  notes?: string; // shirts: general order notes from the design step
  unitBasePrice: number; // hats: the size's price; shirts: quantity-weighted average across sizes (informational)
  unitDecorationPrice: number; // total decoration price per unit, summed across all print locations
  setupFee: number; // total one-time setup fees, summed across all print locations
  lineTotal: number;
};

export type PaymentMethodId =
  | "card"
  | "afterpay"
  | "klarna"
  | "affirm"
  | "zelle";

export type CustomerInfo = {
  name: string;
  email: string;
  phone: string;
  company?: string;
  shippingAddress1: string;
  shippingAddress2?: string;
  city: string;
  state: string;
  zip: string;
  sameLogoBefore: boolean;
};
