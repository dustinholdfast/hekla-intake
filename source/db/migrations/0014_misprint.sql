-- Misprint as a second marketplace: its connection (API key + Seller ID), its webhook secret, and its sales.
-- Safe to re-run. Both statements drop a check constraint and re-create it with a wider list (same pattern as
-- 0005 and 0012). No rows are changed or removed.

-- misprint: the seller's API key (the Seller ID is the non-secret account_id).
-- misprint_webhook: the secret Misprint signs webhook deliveries with.
alter table tenant_connections drop constraint if exists tenant_connections_provider_check;
alter table tenant_connections add constraint tenant_connections_provider_check
  check (provider in ('cardtrader', 'cardtrader_webhook', 'starfoil', 'resend', 'misprint', 'misprint_webhook'));

-- Misprint sales share the sales log.
alter table sales drop constraint if exists sales_platform_check;
alter table sales add constraint sales_platform_check
  check (platform in ('cardtrader', 'starfoil', 'allocation', 'misprint'));
