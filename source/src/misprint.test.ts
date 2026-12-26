import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { sealSecret, openSecret } from "./connections.ts";
import { newSecret, cardTraderSignature } from "./hmac.ts";
import { MISPRINT_API, verifyMisprint, misprintInventory, verifyMisprintSignature, previewMisprint, sendMisprint, misprintSale } from "./misprint.ts";
import { saleStoreWithQuery } from "./salesdb.ts";
import { misprintMode } from "./sync.ts";
import { applyPendingDecrements } from "./sales.ts";
import { cardsForExport, type ExportQueueCard } from "./airtable.ts";

const tenant = crypto.randomUUID();
const seller = () => ({ key: newSecret(), sellerId: crypto.randomUUID() });
const card = { id: "recAAAAAAAAAAAAAA", name: "Card", game: "Lorcana", setNumber: "1", collectorNumber: "007",
  finish: "Normal", condition: "LP", status: "Waitlist", qty: 5, reservedQty: 1, deckReservedQty: 2,
  marketPriceUsd: 1.37, misprintListingId: null } as ExportQueueCard;

test("Misprint secrets are encrypted and bound to their provider", async () => {
  const env = { CONNECTIONS_KEY: newSecret() } as Env;
  for (const provider of ["misprint", "misprint_webhook"] as const) {
    const key = newSecret();
    const sealed = await sealSecret(env, tenant, provider, key);
    assert.equal(await openSecret(env, tenant, provider, sealed), key);
    await assert.rejects(openSecret(env, tenant, provider === "misprint" ? "misprint_webhook" : "misprint", sealed));
  }
});

test("account check retries 429 with both credentials and inventory is read-only", async () => {
  const account = seller();
  let calls = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(init?.method, "GET");
    assert.equal(url, MISPRINT_API.baseUrl + (calls === 3 ? MISPRINT_API.inventory : MISPRINT_API.account));
    for (const [name, value] of Object.entries(MISPRINT_API.authHeaders(account.key, account.sellerId)))
      assert.equal(new Headers(init?.headers).get(name), value);
    if (calls === 1) return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
    return Response.json(calls === 3 ? [] : { seller_id: account.sellerId });
  };
  assert.equal((await verifyMisprint(account, fetcher)).accountId, account.sellerId);
  assert.deepEqual(await misprintInventory(account, fetcher), []);
  assert.equal(calls, 3);
});

test("preview and send both hold back invalid cards before any marketplace write", async () => {
  let calls = 0;
  for (const change of [{ status: "Sold" }, { status: "Skip" }, { misprintListingId: "existing" },
    { misprintListingId: undefined }, { marketPriceUsd: null }, { marketPriceUsd: 0 }, { condition: "unknown" }, { freeQty: 0 }]) {
    const row = { ...card, ...change };
    assert.equal(previewMisprint(row).ready, false);
    const result = await sendMisprint(seller(), row, async () => { calls++; }, async () => { calls++; return Response.json({}); });
    assert.equal(result.listed, false);
    if ("misprintListingId" in change && !change.misprintListingId) assert.match(result.reason!, /Misprint Listing ID/);
  }
  assert.equal(calls, 0);
});

test("send uses stored USD and free stock, and only changes status on Waitlist", async () => {
  for (const status of ["Waitlist", "Listed"]) {
    const account = seller();
    let saved;
    const result = await sendMisprint(account, { ...card, status, cardTraderListingId: status === "Listed" ? "123" : null },
      async (fields) => { saved = fields; }, async (url, init) => {
        assert.equal(url, MISPRINT_API.baseUrl + MISPRINT_API.create);
        assert.equal(init?.method, "POST");
        assert.deepEqual(JSON.parse(String(init?.body)), { game: card.game, set: "1", collector_number: "007", finish: "Normal",
          condition: "Slightly Played", quantity: 2, price: 1.37, currency: "USD", external_id: card.id });
        return Response.json({ id: 42 });
      });
    assert.equal(result.listed, true);
    assert.deepEqual(saved, { "Misprint Listing ID": "42", ...(status === "Waitlist" ? { Status: "Listed" } : {}) });
  }
});

test("missing Airtable field holds each row without creating a listing", async (t) => {
  const ids = [card.id, "recBBBBBBBBBBBBBB"];
  const mock = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (new URL(url).searchParams.getAll("fields[]").includes("Misprint Listing ID"))
      return Response.json({ error: { message: 'Unknown field name: "Misprint Listing ID"' } }, { status: 422 });
    return Response.json({ records: ids.map(id => ({ id, fields: {} })) });
  });
  const rows = await cardsForExport({ AIRTABLE_API_KEY: newSecret() } as Env, ids, true);
  assert.equal(mock.mock.callCount(), 2);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const result = previewMisprint(row);
    assert.equal(result.ready, false);
    assert.match(result.reason, /Misprint Listing ID/);
  }
});

test("signature covers the entire raw delivery", async () => {
  const secret = newSecret(), body = JSON.stringify({ delivery_id: crypto.randomUUID() });
  const signature = await cardTraderSignature(secret, body);
  assert.ok(await verifyMisprintSignature(secret, body, signature));
  assert.ok(!await verifyMisprintSignature(secret, body + " ", signature));
  assert.ok(!await verifyMisprintSignature(secret, body, null));
});

test("Misprint deliveries and order lines dedupe atomically and stock ownership is independent", async () => {
  assert.equal(misprintMode({} as Env), "log");
  const event = { delivery_id: "delivery", order_id: "order", sold_at: new Date().toISOString(),
    lines: [1, 2].map((id) => ({ id, quantity: id, gross_cents: 137 * id, external_id: card.id })) };
  assert.equal(misprintSale({ ...event, delivery_id: null }, true), null);
  const log = misprintSale(event, false)!;
  assert.equal(log.lines[0]!.decrementOwner, "none");
  const pg = new PGlite();
  try {
    await pg.exec(`create table sync_state (tenant_id uuid, key text, value jsonb, primary key(tenant_id,key));
      create table stock_locks (tenant_id uuid, record_id text, holder text, expires_at timestamptz, primary key(tenant_id,record_id));
      create table sales (id serial, oversold boolean, tenant_id uuid, platform text, external_order_id text, order_code text, line_key text,
        record_id text, game text, card_name text, qty integer, currency text, gross_cents integer, fee_cents integer,
        net_cents integer, sold_at timestamptz, order_state text, decrement_owner text, raw jsonb, qty_before integer,
        qty_target integer, decrement_started_at timestamptz, decremented_at timestamptz, cancelled_at timestamptz, needs_review text,
        unique (tenant_id,platform,external_order_id,line_key));`);
    const store = saleStoreWithQuery(async (sql, args) => (await pg.query<Record<string, unknown>>(sql, args)).rows, ["misprint"]);
    const sale = misprintSale(event, true)!;
    assert.equal(await store.insertLines(tenant, sale.lines, sale.deliveryKey), 2);
    assert.equal(await store.insertLines(tenant, sale.lines.map(l => ({ ...l, lineKey: "new" + l.lineKey })), sale.deliveryKey), 0);
    assert.equal(await store.insertLines(tenant, sale.lines, "another"), 0);
    const pending = await store.pendingDecrements(tenant, 10);
    assert.deepEqual(pending.map(r => [r.platform, r.recordId, r.qty]), [["misprint", card.id, 1], ["misprint", card.id, 2]]);
    let qty = 5;
    const stock = { read: async () => qty, write: async (_id: string, target: number) => { qty = target; } };
    await applyPendingDecrements(store, stock, tenant);
    await applyPendingDecrements(store, stock, tenant);
    assert.equal(qty, 2);
    assert.deepEqual((await pg.query("select qty_before, qty_target from sales order by id")).rows,
      [{ qty_before: 5, qty_target: 4 }, { qty_before: 4, qty_target: 2 }]);
  } finally { await pg.close(); }
});
