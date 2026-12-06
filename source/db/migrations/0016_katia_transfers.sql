-- Inventory ownership is moved atomically within Katia. External acceptance is
-- separately claimed and never automatically retried after an ambiguous write.
create table katia_transfers (
  tenant_id uuid not null references tenants(id) on delete cascade,
  id uuid not null,
  card_location_key text not null,
  card jsonb not null,
  qty integer not null check (qty between 1 and 250),
  cost_cents integer check (cost_cents between 0 and 99999999),
  state text not null default 'review' check (state in ('review','accepting','accepted','returned')),
  sent_by text not null,
  changed_by text not null,
  sent_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  hekla_record_id text,
  check ((state = 'accepted') = (hekla_record_id is not null)),
  primary key (tenant_id, id)
);
create index katia_transfers_inbox on katia_transfers(tenant_id, sent_at desc, id) where state in ('review','accepting');

-- Serialize this integration's Airtable admissions per tenant. If the outcome
-- cannot be verified, block more admissions until reconciled; returns still work.
create unique index katia_transfer_one_accepting on katia_transfers(tenant_id) where state='accepting';
