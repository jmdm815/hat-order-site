import { NextRequest, NextResponse } from "next/server";
import { isSquareConfigured } from "@/lib/square-client";
import { shopCors } from "@/lib/shop-cors";

// Public settings the website's checkout page needs to show Square's card
// form: the application id and location id are meant to be public (they're
// what NEXT_PUBLIC_SQUARE_* already exposes on the invoice pay page). The
// website reads them from here so they live in one place.
export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: shopCors(req, "GET,OPTIONS") });
}

export function GET(req: NextRequest) {
  const appId = process.env.NEXT_PUBLIC_SQUARE_APP_ID ?? "";
  const locationId = process.env.NEXT_PUBLIC_SQUARE_LOCATION_ID ?? "";
  const live = isSquareConfigured() && Boolean(appId && locationId);
  return NextResponse.json(
    { live, appId: live ? appId : "", locationId: live ? locationId : "", environment: process.env.NEXT_PUBLIC_SQUARE_ENVIRONMENT === "production" ? "production" : "sandbox" },
    { headers: { ...shopCors(req, "GET,OPTIONS"), "Cache-Control": "no-store" } }
  );
}
