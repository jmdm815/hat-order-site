# JM Tumbler Mockup Studio (standalone)

Password-protected tool that shows a name or logo laser engraved on a customer's cup photo. Engraving only (one tone, no color).

Lives in the hat-order-site repo under `standalone/tumbler-studio` and deploys as its own Vercel project (jm-tumbler-studio, root directory = this folder).

- The instant preview, lettering, placement, proof sheet and downloads all run in the browser (`lib/engine.ts`). Lettering is drawn from the font outlines in `public/fonts` (OFL fonts), never by AI.
- Sign-in, finding the cup in the photo, the realistic render and "redraw as clean laser art" run on the hat-order-site API (`/api/tumbler-studio/*`, code in `lib/tumbler-studio.ts` there), which holds the OpenAI key.

Settings on the hat-order-site Vercel project:
- `TUMBLER_STUDIO_PASSWORD` — the password handed to authorized users. Sign-in is off until it is set. Changing it signs everyone out.
- `TUMBLER_STUDIO_DAILY_LIMIT` — AI images per day across all users (default 40).
- `TUMBLER_STUDIO_ORIGINS` — extra site addresses allowed to call the API (the default jm-tumbler-studio.vercel.app is built in).
- `TUMBLER_STUDIO_MODEL` — optional image model override.

Setting on this app: `NEXT_PUBLIC_TUMBLER_API` to point at a different API address (default https://hat-order-site.vercel.app).
