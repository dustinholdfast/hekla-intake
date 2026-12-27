-- Private physical counts only. No marketplace stock, listing IDs or foreign writes.
create table katia_counts (
  tenant_id uuid not null references tenants (id) on delete cascade,
  card_location_key text not null,
  card jsonb not null,
  quantity integer not null check (quantity between 0 and 999999),
  cost_cents integer check (cost_cents between 0 and 99999999),
  counted_by text not null,
  counted_at timestamptz not null default now(),
  primary key (tenant_id, card_location_key)
);
