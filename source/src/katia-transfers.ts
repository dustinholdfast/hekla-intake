import { parseDraft, type DraftCard } from "./fields.ts";
import type { Sql } from "./intake-upsert.ts";

type StoredCard = { game: string; set: string; number: string; location: string; finish: string;
  condition: string; language: string; name?: string; details?: { name?: string; rarity?: string } };
export type Transfer = { id: string; card: StoredCard; qty: number; cost_cents: number | null;
  state: 'review' | 'accepting' | 'accepted' | 'returned'; hekla_record_id: string | null };
export type InboxState = { transfers: Transfer[] };
export interface KatiaInbox {
  list(org: string): Promise<InboxState|null>;
  get(org: string, id: string): Promise<Transfer|null>;
  change(org: string, user: string, id: string, action: "return" | "claim" | "release" | "complete", recordId?: string): Promise<Transfer|null>;
}
export const validTransferId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

export function transferDraft(t: Pick<Transfer, "id" | "card" | "cost_cents" | "qty">): { ok: true; card: DraftCard } | { ok: false; error: string } {
  const k = t.card;
  if (!["en", "english"].includes(k.language.toLowerCase())) return { ok: false, error: "Hekla intake can only preserve English printings right now." };
  return parseDraft({
    game: k.game, ...(k.game === "Lorcana" ? { setNumber: k.set } : { setIdentifier: k.set }),
    collectorNumber: k.number, cardName: k.name || k.details?.name, condition: k.condition, finish: k.finish,
    qty: t.qty, costBasisUsd: t.cost_cents == null ? undefined : t.cost_cents / 100,
    // Reference only. Do not send the private storage location to Airtable.
    notes: "Katia transfer " + t.id,
  });
}

const COLS = "id, card, qty, cost_cents, state, hekla_record_id";
export const transferStore = (sql: Sql) => ({
  async list(tenant: string, history = false): Promise<InboxState> {
    const rows = await sql(`select ${COLS} from katia_transfers where tenant_id = $1
      and (state in ('review','accepting') or ($2 and state = 'returned'))
      order by (state in ('review','accepting')) desc, sent_at desc, id limit 100`, [tenant, history]);
    return { transfers: rows as Transfer[] };
  },
  async get(tenant: string, id: string): Promise<Transfer|null> {
    const [row] = await sql(`select ${COLS} from katia_transfers where tenant_id = $1 and id = $2`, [tenant,id]);
    return (row as Transfer | undefined) ?? null;
  },
  async source(tenant: string, key: string, revision: string) {
    const [row] = await sql(`select card, quantity, cost_cents from katia_counts
      where tenant_id = $1 and card_location_key = $2 and counted_at::text = $3`, [tenant,key,revision]);
    return row as {card: StoredCard; quantity: number; cost_cents: number|null} | undefined;
  },
  async reserve(tenant: string, user: string, id: string, key: string, revision: string, qty: number): Promise<Transfer|null> {
    // Update and insert are one statement. A stale click or duplicate transfer cannot deduct twice.
    const rows = await sql(`with deducted as (
      update katia_counts k set quantity = k.quantity - $6::int, counted_at = clock_timestamp(), counted_by = $2
      where tenant_id = $1 and card_location_key = $4 and counted_at::text = $5 and quantity >= $6::int
        and not exists (select 1 from katia_transfers where tenant_id = $1 and id = $3)
      returning card_location_key, card, cost_cents
    ) insert into katia_transfers(tenant_id,id,card_location_key,card,qty,cost_cents,sent_by,changed_by)
      select $1,$3,card_location_key,card,$6,cost_cents,$2,$2 from deducted returning ${COLS}`, [tenant,user,id,key,revision,qty]);
    return (rows[0] as Transfer | undefined) ?? null;
  },
  async change(tenant: string, user: string, id: string, action: "return" | "claim" | "release" | "complete", recordId?: string): Promise<Transfer|null> {
    const params = [tenant, user, id];
    let rows;
    if (action === "return") {
      // Row lock excludes a concurrent acceptance. Restore to the original exact
      // location as an increment, refusing to combine different per-card costs.
      rows = await sql(`with chosen as (
        select * from katia_transfers where tenant_id = $1 and id = $3 and state = 'review' for update
      ), restored as (
        insert into katia_counts as k (tenant_id,card_location_key,card,quantity,cost_cents,counted_by,counted_at)
        select tenant_id,card_location_key,card,qty,cost_cents,$2,clock_timestamp() from chosen
        on conflict(tenant_id,card_location_key) do update set quantity = k.quantity + excluded.quantity,
          counted_by = excluded.counted_by, counted_at = excluded.counted_at,
          cost_cents = case when k.quantity = 0 then excluded.cost_cents else k.cost_cents end
        where (k.quantity = 0 or k.cost_cents is not distinct from excluded.cost_cents)
          and k.quantity + excluded.quantity <= 999999
        returning card_location_key
      ) update katia_transfers set state='returned',changed_by=$2,changed_at=clock_timestamp()
        where tenant_id=$1 and id=$3 and exists (select 1 from restored) returning ${COLS}`,params);
    } else if (action === "claim") {
      rows = await sql(`update katia_transfers set state='accepting',changed_by=$2,changed_at=clock_timestamp()
        where tenant_id=$1 and id=$3 and state='review' returning ${COLS}`,params);
    } else if (action === "release") {
      rows = await sql(`update katia_transfers set state='review',changed_by=$2,changed_at=clock_timestamp()
        where tenant_id=$1 and id=$3 and state='accepting' returning ${COLS}`,params);
    } else {
      if (typeof recordId !== "string" || !/^rec[A-Za-z0-9]{14}$/.test(recordId)) return null;
      rows = await sql(`update katia_transfers set state='accepted',changed_by=$2,changed_at=clock_timestamp(),hekla_record_id=$4
        where tenant_id=$1 and id=$3 and state='accepting' returning ${COLS}`,[...params,recordId]);
    }
    return (rows[0] as Transfer | undefined) ?? null;
  },
});
