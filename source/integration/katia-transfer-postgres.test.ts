import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {katiaRows} from "../src/katia.ts";
import {katiaStore} from "../src/katiadb.ts";
import {transferStore, transferDraft, type KatiaInbox} from "../src/katia-transfers.ts";
import {admitTransfer} from "../src/hekla-transfer-inbox.ts";

test("Katia ↔ Hekla round trip isolates tenant, preserves printing and cost, and never lists", async () => {
  const pg = new PGlite();
  try {
    const sql = async (query: string, params: unknown[]) => (await pg.query<Record<string, unknown>>(query,params)).rows;
    await pg.exec("create table tenants(id uuid primary key)");
    for (const path of ["0015_katia_counts", "0016_katia_transfers"])
      await pg.exec(readFileSync(new URL(`../db/migrations/${path}.sql`,import.meta.url),"utf8"));
    const a = "00000000-0000-4000-8000-000000000001", b = "00000000-0000-4000-8000-000000000002";
    const id = "00000000-0000-4000-8000-000000000100", two = "00000000-0000-4000-8000-000000000200";
    const count = katiaStore(sql), transfers = transferStore(sql);
    await sql("insert into tenants values($1),($2)",[a,b]);
    const [row] = katiaRows([{game:"Riftbound",set:"RAD",number:"150",finish:"Foil",condition:"NM",
      name:"Blade of the Exile",location:"QA Box",language:"English",quantity:5,costUsd:"1.23"}]);
    assert.ok(row);
    await count.save(a,"owner",[row]);
    const [saved] = (await count.list(a,"",0)).rows;
    assert.ok(saved);
    const rev = String(saved.revision);
    assert.equal(await transfers.reserve(b,"owner",id,row.key,rev,2),null);
    assert.equal(await transfers.reserve(a,"owner",id,row.key,rev,6),null);
    const sent = await transfers.reserve(a,"owner",id,row.key,rev,2);
    assert.ok(sent); assert.equal(sent.state,"review");
    assert.equal(await transfers.reserve(a,"owner",id,row.key,rev,2),null);
    assert.equal(await transfers.reserve(a,"owner",two,row.key,rev,2),null);
    assert.equal(await transfers.get(b,id),null);
    assert.equal((await transfers.list(b)).transfers.length,0);
    const inbox: KatiaInbox = {
      list: async org => transfers.list(org), get: async (org,token) => transfers.get(org,token),
      change: async (org,user,token,operation,record) => transfers.change(org,user,token,operation,record),
    };
    assert.equal((await count.list(a,"",0)).rows[0]?.quantity,3);
    const draft = transferDraft(sent);
    assert.ok(draft.ok);
    assert.equal(draft.card.qty,2);
    assert.equal(draft.card.finish,"Foil");
    assert.equal(draft.card.costBasisUsd,1.23);
    assert.equal(draft.card.notes,"Katia transfer " + id);
    assert.equal(transferDraft({...sent,card:{...sent.card,language:"Japanese"}}).ok,false);
    assert.equal((await inbox.change(a,"owner",id,"return"))?.state,"returned");
    assert.equal(await inbox.change(a,"owner",id,"return"),null);
    const [returned] = (await count.list(a,"",0)).rows;
    assert.equal(returned?.quantity,5);
    assert.equal((await transfers.list(a)).transfers.length,0);
    assert.equal((await transfers.get(a,id))?.state,"returned");
    assert.equal(returned?.costCents,123);
    const again = await transfers.reserve(a,"owner",two,row.key,String(returned?.revision),3);
    assert.ok(again);
    let attempts = 0, receipt: string|null = null;
    const makeDeps = () => ({
      inbox, org:a, user:"owner",
      prepare: async (card: typeof draft.card) => ({ok:true as const,card}),
      hasDuplicate: async () => false, findReceipt: async () => receipt,
      createWaitlist: async () => { attempts += 1; throw new Error("simulated timeout after send"); },
    });
    assert.equal((await admitTransfer(makeDeps(),two,true)).status,409);
    assert.equal(attempts,0);
    assert.equal((await admitTransfer({...makeDeps(),hasDuplicate: async () => true},two)).status,409);
    assert.equal((await inbox.get(a,two))?.state,"review");
    let lookups = 0;
    const prewriteFailure = await admitTransfer({...makeDeps(),hasDuplicate:async () => {
      if (++lookups === 2) throw new Error("Failed verifying the Waitlist before writing");
      return false;
    }},two);
    assert.match(prewriteFailure.error ?? "",/back in review/);
    assert.equal(attempts,0);
    assert.equal((await inbox.get(a,two))?.state,"review");
    assert.equal((await admitTransfer(makeDeps(),two)).status,502);
    assert.equal((await inbox.get(a,two))?.state,"accepting");
    assert.equal(await inbox.change(a,"owner",two,"return"),null);
    assert.equal((await admitTransfer(makeDeps(),two)).status,502);
    assert.equal(attempts,1);
    receipt = "rec00000000000001";
    assert.equal((await admitTransfer(makeDeps(),two,true)).transfer?.state,"accepted");
    assert.equal((await admitTransfer(makeDeps(),two)).transfer?.hekla_record_id,receipt);
    assert.equal(attempts,1);
    assert.equal(await inbox.change(a,"owner",two,"return"),null);
    assert.equal((await count.list(a,"",0,true)).rows[0]?.quantity,2);
    assert.deepEqual((await transfers.list(a)).transfers,[]);
    assert.equal((await transfers.get(a,two))?.state,"accepted");
    const third = "00000000-0000-4000-8000-000000000300";
    const fresh = (await count.list(a,"",0)).rows[0]!;
    assert.ok(await transfers.reserve(a,"owner",third,row.key,String(fresh.revision),2));
    assert.equal((await count.list(a,"",0,true)).rows[0]?.quantity,0);
    assert.ok(await transfers.change(a,"owner",third,"claim"));
    assert.equal((await count.list(a,"",0,true)).rows[0]?.quantity,0);
    assert.ok(await transfers.change(a,"owner",third,"complete","rec00000000000002"));
    assert.equal((await count.list(a,"",0,true,{location:"QA Box"})).rows.length,0);
    assert.deepEqual(await count.filterOptions(a,true),[]);
    assert.equal((await count.list(a,"",0)).rows[0]?.quantity,0);
    await count.save(b,"other",[{...row,quantity:0}]);
    assert.equal((await count.list(b,"",0,true)).rows[0]?.quantity,0);
    await count.save(a,"owner",[{...row,quantity:1}]);
    assert.equal((await count.list(a,"",0,true)).rows[0]?.quantity,1);
    await count.save(a,"owner",[{...row,quantity:0}]);
    assert.equal((await count.list(a,"",0,true)).rows[0]?.quantity,0);
  } finally { await pg.close(); }
});

test("return does not overwrite a conflicting cost or produce a second receipt", async () => {
  const pg = new PGlite();
  try {
    const sql = async (query: string, params: unknown[]) => (await pg.query<Record<string, unknown>>(query,params)).rows;
    await pg.exec("create table tenants(id uuid primary key)");
    for (const path of ["0015_katia_counts", "0016_katia_transfers"])
      await pg.exec(readFileSync(new URL(`../db/migrations/${path}.sql`,import.meta.url),"utf8"));
    const a = "00000000-0000-4000-8000-000000000001", id = "00000000-0000-4000-8000-000000000100";
    await sql("insert into tenants values($1)",[a]);
    const count = katiaStore(sql), transfers = transferStore(sql);
    const [row] = katiaRows([{game:"Riftbound",set:"RAD",number:"150",finish:"Foil",condition:"NM",location:"QA Box",language:"English",quantity:3,costUsd:"1.23"}]);
    assert.ok(row);
    await count.save(a,"owner",[row]);
    const [saved] = (await count.list(a,"",0)).rows;
    assert.ok(await transfers.reserve(a,"owner",id,row.key,String(saved?.revision),1));
    await count.save(a,"owner",[{...row,quantity:2,costCents:175}]);
    assert.equal(await transfers.change(a,"owner",id,"return"),null);
    assert.equal((await transfers.get(a,id))?.state,"review");
    assert.equal((await transfers.list(a)).transfers[0]?.id,id);
    assert.equal((await count.list(a,"",0)).rows[0]?.quantity,2);
    assert.equal((await count.list(a,"",0)).rows[0]?.costCents,175);
    await count.save(a,"owner",[{...row,quantity:0,costCents:175}]);
    assert.equal((await transfers.change(a,"owner",id,"return"))?.state,"returned");
    assert.equal((await count.list(a,"",0)).rows[0]?.quantity,1);
    assert.equal((await count.list(a,"",0)).rows[0]?.costCents,123);
  } finally { await pg.close(); }
});
