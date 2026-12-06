import type { KatiaRow } from "./katia.ts";
import type { KatiaDetails } from "./katia-catalog.ts";
import type { Sql } from "./intake-upsert.ts";

export const SAVE_KATIA_SQL = `insert into katia_counts (tenant_id, card_location_key, card, quantity, cost_cents, counted_by)
select $1::uuid, x.key, x.card, x.quantity, x.cost_cents, $2
from jsonb_to_recordset($3::jsonb) as x(key text, card jsonb, quantity integer, cost_cents integer)
on conflict (tenant_id, card_location_key) do update set
  card = excluded.card || case when katia_counts.card ? 'details' then jsonb_build_object('details', katia_counts.card->'details') else '{}'::jsonb end, quantity = excluded.quantity, cost_cents = excluded.cost_cents,
  counted_by = excluded.counted_by, counted_at = now()
where (katia_counts.card - 'details', katia_counts.quantity, katia_counts.cost_cents)
  is distinct from (excluded.card, excluded.quantity, excluded.cost_cents)
returning card_location_key`;

export const KATIA_FILTER_LIMITS = { game: 60, location: 80, set: 50, finish: 50, condition: 4, language: 30 } as const;
type FilterName = keyof typeof KATIA_FILTER_LIMITS;
const FILTER_FIELDS = Object.keys(KATIA_FILTER_LIMITS) as FilterName[];
type KatiaFilters = Partial<Record<FilterName, string>>;

// Only suppress the exact zero count produced during a completed transfer.
// Keep ordinary zero counts, newer recounts and outstanding review rows visible.
const acceptedFilter = (hideAccepted: boolean) => hideAccepted ? `and not (
  k.quantity = 0 and exists (
    select 1 from katia_transfers t
    where t.tenant_id = k.tenant_id and t.card_location_key = k.card_location_key
      and t.state = 'accepted' and k.counted_at between t.sent_at and t.changed_at
  ) and not exists (
    select 1 from katia_transfers t
    where t.tenant_id = k.tenant_id and t.card_location_key = k.card_location_key
      and t.state in ('review', 'accepting')
  )
)` : "";

export function katiaStore(sql: Sql) {
  return {
    async save(tenant: string, by: string, rows: KatiaRow[]) {
      const params = rows.map(({ key, quantity, costCents, ...card }) => ({ key, card, quantity, cost_cents: costCents }));
      const changed = await sql(SAVE_KATIA_SQL, [tenant, by, JSON.stringify(params)]);
      return { accepted: rows.length, changed: changed.length };
    },
    async catalogInputs(tenant: string, keys: string[]) {
      return sql(`select card_location_key as key, card->>'game' as game, card->>'set' as set, card->>'number' as number,
        card->>'finish' as finish, card->>'language' as language from katia_counts
        where tenant_id = $1::uuid and card_location_key in (select jsonb_array_elements_text($2::jsonb))`, [tenant, JSON.stringify(keys)]);
    },
    async saveDetails(tenant: string, matches: { key: string; details: KatiaDetails }[]) {
      if (!matches.length) return 0;
      const changed = await sql(`update katia_counts k
        set card = jsonb_set(k.card, '{details}', coalesce(k.card->'details', '{}'::jsonb) || x.details)
        from jsonb_to_recordset($2::jsonb) as x(key text, details jsonb)
        where k.tenant_id = $1::uuid and k.card_location_key = x.key
        returning k.card_location_key`, [tenant, JSON.stringify(matches)]);
      return changed.length;
    },
    async remove(tenant: string, key: string, revision: string) {
      const rows = await sql(`delete from katia_counts
        where tenant_id = $1::uuid and card_location_key = $2 and counted_at::text = $3
        returning card_location_key`, [tenant, key, revision]);
      return rows.length === 1;
    },
    async filterOptions(tenant: string, hideAccepted = false) {
      // These choices come from all visible counts, not just the current page.
      return sql(`select f.field, lower(f.value) as value, min(f.value) as label, f.game
        from katia_counts k
        cross join lateral (values ${FILTER_FIELDS.map(field =>
          `('${field}', card->>'${field}', ${field === "set" ? "lower(card->>'game')" : "''"})`).join(", ")}) f(field, value, game)
        where k.tenant_id = $1 and f.value <> '' ${acceptedFilter(hideAccepted)}
        group by f.field, lower(f.value), f.game
        order by f.field, lower(f.value), f.game`, [tenant]);
    },
    async list(tenant: string, search: string, offset: number, hideAccepted = false, filters: KatiaFilters = {}) {
      // Column names come only from the fixed allowlist; all selected values are bound parameters.
      const conditions = FILTER_FIELDS.flatMap(field => filters[field] ? [[field, filters[field]] as const] : []);
      const rows = await sql(`select card_location_key, card, quantity, cost_cents, counted_at, counted_at::text as revision from katia_counts k
        where tenant_id = $1 and ($2 = '' or strpos(lower(concat_ws(' ', card->>'name', card->'details'->>'name', card->'details'->>'setName', card->>'set', card->>'number',
          card->>'game', card->>'finish', card->>'condition', card->>'language', card->>'location')), lower($2)) > 0)
        ${acceptedFilter(hideAccepted)}
        ${conditions.map(([field], i) => `and lower(card->>'${field}') = lower($${i + 4})`).join(" ")}
        order by lower(card->>'location'), lower(card->>'name'), card_location_key
        limit 101 offset $3`, [tenant, search, offset, ...conditions.map(([, value]) => value)]);
      return {
        rows: rows.slice(0, 100).map(r => ({ ...(r.card as object), quantity: r.quantity, costCents: r.cost_cents, countedAt: r.counted_at, key: r.card_location_key, revision: r.revision })),
        hasMore: rows.length > 100,
      };
    },
  };
}

export function isMissingKatia(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /katia_counts/.test(message) && /does not exist|42P01/i.test(message);
}
