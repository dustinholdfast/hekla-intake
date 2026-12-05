# Katia to Hekla, then back before Waitlist admission

1. In Katia, open a saved private count. Pick **Send to Hekla**, choose copies, and confirm. This deducts only those copies from the exact original location and puts them in Hekla's review inbox. Move the physical copies to a separate pile before recounting.
2. In Hekla **Buy / Intake → From Katia**, choose **Return to Katia** to restore copies to their exact original location and original cost, or **Add to Waitlist** to convert them to ordinary Hekla stock. Sending and admitting do not publish to any marketplace.
3. Return is supported before Waitlist admission. Existing Waitlist, reserved, sold, or listed stock is not an eligible source for this release. If admission cannot be confirmed, use **Check Waitlist**. It only looks up the transfer's exact receipt; it never creates another Airtable row. Do not manually re-add stock or return it while the receipt is unresolved.

Hekla admits 1–250 English copies of a supported printing per transfer. Katia card estimates stay private and are not used as listing prices. Once Hekla accepts the transfer, it no longer appears in Katia’s transfer list. Counts with copies remaining stay visible; an emptied count is hidden once its transfer is accepted. The transfer record is retained for troubleshooting. This release refuses merges into existing Waitlist or Listed records and blocks returns that would combine incompatible recorded unit costs. Concurrent admissions to this inbox serialize per organization; if the provider lost the response, the admission slot stays locked until the receipt is found. Direct Airtable edits and other intake paths are not serialized against this inbox.

## Deployment sequence

- Apply additive migration `0016_katia_transfers.sql` only where Katia stores counts; grant its app role SELECT, INSERT and UPDATE on the new table. Hekla's own Neon database does not need this migration or Katia credentials.
- Katia uses `wrangler.katia.toml` with a private named Worker service entrypoint. Keep its standalone fetch allowlist, separate database, and lack of cron/marketplace operations.
- Hekla uses a Cloudflare service binding named `KATIA_INBOX` to service `katia`, entrypoint `KatiaTransferRPC`. Opt in both Workers by setting runtime `KATIA_TRANSFER_ORG` to the same verified Clerk organization, not a display name. Do not bypass the exact organization check by mapping unrelated tenants.
- Before opt-in, run `npm run check`. Test reserve, same-ID retry, stale count, wrong org, duplicate refusal, no listed writes, safe ambiguous-write recovery, and return. After opt-in, carry out a test from a clearly isolated fixture count, return it from Hekla's review inbox, and remove only the fixture count. Do not use real stock to test.
