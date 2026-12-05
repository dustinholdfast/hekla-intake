# Katia: private physical counts

Open **Inventory → Count cards in Katia**. Count by box or binder, enter cards
manually or import the Katia CSV template, review the batch, then save. Search
saved counts or use **Recount** to prefill a row. Use consistent set codes,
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

## Enable and verify

1. Apply the additive `source/db/migrations/0015_katia_counts.sql` migration in
   an isolated Neon branch first. Deployment without the migration cannot
   write any counts.
2. Run `npm run check` from `source`.
3. Open `/inventory` as a signed-in test workspace, choose Katia, and save a
   small fictional batch. Submit it once again and verify counts do not
   increase. Save the same printing at a second location, then use Recount
   and confirm the first location is updated without touching the second.
4. In the test workspace, compare existing listing stock before and after the
   count. No listing calls or changes should occur. Do not use live listings
   for the first test.
