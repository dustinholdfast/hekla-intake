# Katia: private physical counts

Open **Inventory → Count cards in Katia**. Count by box or binder, enter cards
manually or import the Katia CSV template, review the batch, then save. Search
saved counts or use **Recount** to prefill a row. Use **Remove**, then confirm,
to delete just that saved printing at that location. This is different from a
saved count of zero and does not affect listings. Use consistent set codes,
collector numbers, finishes, languages and storage labels. Names and USD
unit costs are optional. No marketplace or CardTrader connection is required.

Each save is an absolute quantity for a printing at one location. A repeated
identical save is a no-op; missing rows are not zeroed. Enter zero explicitly
for an empty location/printing combination. A batch with a repeated identity
is rejected so the user can provide one count instead of summing a recount.

The storage is scoped to the signed-in Hekla organization. Existing listing
inventory, reservations, exports and background sync do not consume Katia
counts. They should not be added together as one total until reconciled.
This first phase does not stage, publish or adjust listings. A later deliberate
transfer or listing flow must match exact printings against existing online
stock and reserve only the chosen quantity.

## Card details and values

Save counts to look up the exact set and collector number. A successful match
adds the catalog name, set, type and rarity when available. A name you entered
is preserved. Use **Look up details** on a saved row to fetch missing details
or refresh its estimate. Counts save before lookup, even if a source is down.

The estimate is a USD reference per card, never the unit cost or a sale price.
It is not condition-adjusted. Exact printing, supported finish and English
pricing must match before a value is shown. Riftbound uses RiftHunt's public
catalog and TCGplayer reference prices; other games use Hekla's card catalogs.
An unsupported or unpriced printing keeps a blank estimate. A temporary
lookup failure does not replace an older estimate; check its date.

## Enable and verify

1. Apply the additive `source/db/migrations/0015_katia_counts.sql` migration in
   an isolated Neon branch first. Deployment without the migration cannot
   write any counts.
2. Run `npm run check` from `source`.
3. Open `/inventory` as a signed-in test workspace, choose Katia, and save a
   small fictional batch. Submit it once again and verify counts do not
   increase. Save the same printing at a second location, then use Recount
   and confirm the first location is updated without touching the second. Remove the first
   test row and verify the second is still present after reloading.
4. In the test workspace, compare existing listing stock before and after the
   count. No listing calls or changes should occur. Do not use live listings
   for the first test.

## Separate Cloudflare Worker

Katia's standalone configuration is `source/wrangler.katia.toml`, with
Worker name `katia` and no scheduled tasks. The deployment entry point allows
only Katia’s page, assets, and authenticated API, so it cannot serve Hekla’s
webhooks, intake writes, or listing routes. From the `source` directory, use
`npx wrangler deploy --config wrangler.katia.toml` (also the Workers Builds
deploy command). Use the exact branch intended for Katia and disable previews.
Keep the production Hekla Worker configuration unchanged.

Configure `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `DATABASE_URL`
as runtime bindings in the new Worker. Use an isolated Neon branch with the
appropriate Hekla tenant record and migration 0015 applied before signed-in
testing. Do not put secrets in Git or build variables. Before using real
inventory, confirm the Clerk instance accepts the Katia origin and verify the
signed-in workflow. An unauthenticated request must not see, save or remove counts. Before a\nsigned-in removal check, confirm Katia shows the staging workspace and select\nonly a fictional row created for the test.
