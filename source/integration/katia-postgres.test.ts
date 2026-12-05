import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { katiaRows } from "../src/katia.ts";
import { katiaStore } from "../src/katiadb.ts";

test("private count persists, replaces rather than increments, isolates tenant, and leaves sale stock alone", async () => {
  const pg = new PGlite();
  try {
    const sql = async (query: string, params: unknown[]) => (await pg.query<Record<string, unknown>>(query, params)).rows;
    const [a, b] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"] as const;
    await pg.exec("create table tenants (id uuid primary key); create table sample_existing_listing (quantity int); insert into sample_existing_listing values(4)");
    await sql("insert into tenants values ($1), ($2)", [a, b]);
    await pg.exec(readFileSync(new URL("../db/migrations/0015_katia_counts.sql", import.meta.url), "utf8"));
    const store = katiaStore(sql);
    const card = { game: "Riftbound", set: "OGN", number: "012", name: "Test", finish: "Normal",
      condition: "NM", language: "English", location: "Binder 1", quantity: 12, costUsd: "1.50" };
    assert.deepEqual(await store.save(a, "one", katiaRows([card, { ...card, number: "014" }])), { accepted: 2, changed: 2 });
    assert.deepEqual(await store.save(a, "one", katiaRows([card])), { accepted: 1, changed: 0 });
    assert.equal((await store.list(a, "012", 0)).rows[0]?.quantity, 12);
    await store.save(a, "one", katiaRows([{ ...card, quantity: 8 }]));
    await store.save(b, "two", katiaRows([{ ...card, quantity: 3 }]));
    assert.equal((await store.list(a, "012", 0)).rows[0]?.quantity, 8);
    assert.equal((await store.list(a, "014", 0)).rows[0]?.quantity, 12);
    assert.equal((await store.list(b, "Binder 1", 0)).rows.length, 1);
    assert.equal((await store.list(b, "012", 0)).rows[0]?.quantity, 3);
    assert.equal((await store.list(a, "binder 1", 100)).rows.length, 0);
    await store.save(a, "one", katiaRows([{ ...card, quantity: 0 }]));
    assert.equal((await store.list(a, "012", 0)).rows[0]?.quantity, 0);
    assert.deepEqual(await sql("select quantity from sample_existing_listing", []), [{ quantity: 4 }]);
  } finally {
    await pg.close();
  }
});

test("remove uses the exact saved identity, tenant and revision; never touches other counts or listings", async () => {
  const pg = new PGlite();
  try {
    const sql = async (query: string, params: unknown[]) => (await pg.query<Record<string, unknown>>(query, params)).rows;
    const a = "00000000-0000-4000-8000-000000000001";
    const b = "00000000-0000-4000-8000-000000000002";
    await pg.exec("create table tenants (id uuid primary key); create table sample_existing_listing (quantity int); insert into sample_existing_listing values(4)");
    await sql("insert into tenants values ($1), ($2)", [a, b]);
    await pg.exec(readFileSync(new URL("../db/migrations/0015_katia_counts.sql", import.meta.url), "utf8"));
    const store = katiaStore(sql);
    const card = { game: "Riftbound", set: "DEMO", number: "004", name: "Test", finish: "Normal",
      condition: "NM", language: "English", location: "Box A", quantity: 3 };
    const [target, elsewhere] = katiaRows([card, { ...card, location: "Box B" }]);
    assert.ok(target && elsewhere);
    await store.save(a, "one", [target, elsewhere]);
    await store.save(b, "two", [target]);
    const before = (await store.list(a, "Box A", 0)).rows[0]!;
    assert.equal(before.key, target.key);
    assert.equal(typeof before.revision, "string");
    await store.save(a, "one", [{ ...target, quantity: 2 }]);
    const fresh = (await store.list(a, "Box A", 0)).rows[0]!;
    assert.notEqual(fresh.revision, before.revision);
    assert.equal(await store.remove(a, target.key, String(before.revision)), false);
    assert.equal(await store.remove(b, target.key, String(fresh.revision)), false);
    assert.equal(await store.remove(a, target.key, String(fresh.revision)), true);
    assert.equal(await store.remove(a, target.key, String(fresh.revision)), false);
    assert.equal((await store.list(a, "", 0)).rows.length, 1);
    assert.equal((await store.list(a, "Box B", 0)).rows[0]?.quantity, 3);
    assert.equal((await store.list(b, "Box A", 0)).rows[0]?.quantity, 3);
    assert.deepEqual(await sql("select quantity from sample_existing_listing", []), [{ quantity: 4 }]);
  } finally {
    await pg.close();
  }
});

test("catalog updates are tenant scoped and preserve manual name, cost, quantity and existing quotes", async () => {
  const pg = new PGlite();
  try {
    const sql = async (query: string, params: unknown[]) => (await pg.query<Record<string, unknown>>(query, params)).rows;
    const a = "00000000-0000-4000-8000-000000000001", b = "00000000-0000-4000-8000-000000000002";
    await pg.exec("create table tenants (id uuid primary key); create table sample_existing_listing (quantity int); insert into sample_existing_listing values(4)");
    await sql("insert into tenants values ($1), ($2)", [a, b]);
    await pg.exec(readFileSync(new URL("../db/migrations/0015_katia_counts.sql", import.meta.url), "utf8"));
    const store = katiaStore(sql);
    const [row] = katiaRows([{ game:"Riftbound", set:"OGN", number:"025", name:"My note", finish:"Normal",
      condition:"NM", language:"English", location:"Bin", quantity:3, costUsd:"0.50" }]);
    assert.ok(row);
    await store.save(a,"a",[row]);
    assert.deepEqual(await store.catalogInputs(b,[row.key]), []);
    const [input] = await store.catalogInputs(a,[row.key]);
    assert.equal(input?.number, "025");
    assert.equal("location" in input!, false);
    const quote = { cents:172, source:"TCGplayer via RiftHunt", checkedAt:"2026-12-04T00:00:00.000Z" };
    const details = { name:"Blind Fury", source:"RiftHunt", quote };
    assert.equal(await store.saveDetails(b,[{key:row.key,details}]), 0);
    assert.equal(await store.saveDetails(a,[{key:row.key,details}]), 1);
    assert.equal((await store.save(a,"a",[row])).changed, 0);
    assert.equal((await store.save(a,"a",[{...row,quantity:1}])).changed, 1);
    await store.saveDetails(a,[{key:row.key,details:{name:"Blind Fury",source:"RiftHunt",cardType:"Spell"}}]);
    const [saved] = (await store.list(a,"Blind Fury",0)).rows;
    assert.deepEqual(saved, {...saved, name:"My note", quantity:1, costCents:50, details:{...details,cardType:"Spell"}});
    assert.deepEqual(await sql("select quantity from sample_existing_listing", []), [{ quantity: 4 }]);
  } finally { await pg.close(); }
});
