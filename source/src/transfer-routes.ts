import { admitTransfer } from "./hekla-transfer-inbox.ts";
import { transferDraft, transferStore, validTransferId, type Transfer } from "./katia-transfers.ts";
import { db } from "./tenants.ts";
import type { Hono, Context } from "hono";
import { createCards, findDuplicates, katiaTransferReceipt } from "./airtable.ts";
import { resolveMagicDraft } from "./cardtrader.ts";
import { connectionSecret } from "./connections.ts";
import type { DraftCard } from "./fields.ts";
import type { Tenant } from "./tenants.ts";

type Scope = { Bindings: Env; Variables: { tenant: Tenant; tenantEnv: Env; userId: string; orgRole: string | null } };
type TransferContext = Context<Scope>;
type Created = (c: TransferContext, card: DraftCard, id: string, transferId: string) => Promise<void>;
const storeFor = (c: TransferContext) => transferStore((query,args) => db(c.env).query(query,args));
const enabled = (c: TransferContext) => c.env.KATIA_TRANSFER_ORG === c.var.tenant.clerkOrgId;
const unavailable = (c: TransferContext) => c.json({error:"Katia transfers are not enabled for this workspace."},404);
async function body(c: TransferContext): Promise<Record<string,unknown>> {
  const input = await c.req.text().catch(() => "");
  if (!input || input.length > 12000) return {};
  try {
    const parsed = JSON.parse(input) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string,unknown> : {};
  } catch { return {}; }
}
const migrationMissing = (e: unknown) => /katia_transfers.*(does not exist|42P01)/i.test(String(e));

export function registerKatiaTransfers(app: Hono<Scope>) {
  app.get("/api/katia/transfers", async c => {
    if (!enabled(c)) return unavailable(c);
    try { return c.json(await storeFor(c).list(c.var.tenant.id,true)); }
    catch (error) {
      if (!migrationMissing(error)) throw error;
      return c.json({error:"The transfer database is not ready. No counts were changed."},503);
    }
  });

  app.post("/api/katia/transfers", async c => {
    if (!enabled(c)) return unavailable(c);
    const {id,key,revision,qty} = await body(c);
    if (!validTransferId(id) || typeof key !== "string" || key.length > 4096 || typeof revision !== "string" || revision.length > 80
        || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 250)
      return c.json({error:"Choose a saved row and a quantity from 1 to 250."},400);
    const tenant = c.var.tenant.id;
    const store = storeFor(c);
    const existing = await store.get(tenant,id);
    if (existing) return c.json({transfer:existing});
    const source = await store.source(tenant,key,revision);
    if (!source || source.quantity < qty) return c.json({error:"The count changed or is too low. Refresh it before transferring."},409);
    const draft = transferDraft({id,qty,card:source.card,cost_cents:source.cost_cents});
    if (!draft.ok) return c.json({error:draft.error},400);
    const moved = await store.reserve(tenant,c.var.userId,id,key,revision,qty) ?? await store.get(tenant,id);
    return moved ? c.json({transfer:moved},201) : c.json({error:"The count changed. No transfer was created; refresh and try again."},409);
  });

  app.post("/api/katia/transfers/:id/return", async c => {
    if (!enabled(c)) return unavailable(c);
    const id = c.req.param("id");
    if (!validTransferId(id)) return c.json({error:"Choose a valid transfer."},400);
    const result = await storeFor(c).change(c.var.tenant.id,c.var.userId,id,"return");
    return result ? c.json({transfer:result}) : c.json({error:"Only transfers awaiting review can return. Check the transfer state and the cost in the original location."},409);
  });
}

const inboxView = (t: Transfer) => {
  const { game,set,number,name,finish,condition,language,details } = t.card;
  return { id:t.id, qty:t.qty, state:t.state, card:{ game,set,number,name,finish,condition,language,details:details?.name ? {name:details.name} : undefined } };
};

export function registerHeklaInbox(app: Hono<Scope>, afterCreate: Created) {
  app.get("/api/hekla/katia-inbox", async c => {
    if (!enabled(c) || !c.env.KATIA_INBOX) return unavailable(c);
    const result = await c.env.KATIA_INBOX.list(c.var.tenant.clerkOrgId);
    return result ? c.json({transfers:result.transfers.map(inboxView)}) : unavailable(c);
  });
  app.post("/api/hekla/katia-inbox/:id/:action", async c => {
    if (!enabled(c) || !c.env.KATIA_INBOX) return unavailable(c);
    const { id, action } = c.req.param();
    if (!validTransferId(id) || !["return","admit","check"].includes(action)) return c.json({error:"Choose a valid transfer action."},400);
    const { tenant, userId, tenantEnv } = c.var;
    const org = tenant.clerkOrgId;
    const inbox = c.env.KATIA_INBOX;
    if (action === "return") {
      const result = await inbox.change(org,userId,id,"return");
      return result ? c.json({transfer:inboxView(result)}) : c.json({error:"This transfer can no longer be returned, or the original count has a different unit cost."},409);
    }
    if (action === "check") {
      const current = await inbox.get(org,id);
      if (current?.state !== "accepting" && current?.state !== "accepted") return c.json({error:"Only transfers already being admitted can be checked."},409);
    }
    const result = await admitTransfer({
      inbox,org,user:userId,
      prepare: async card => card.game === "Magic: The Gathering" ? resolveMagicDraft(await connectionSecret(c.env,tenant.id,"cardtrader"),card) : {ok:true,card},
      hasDuplicate: async card => (await findDuplicates(tenantEnv,card)).length > 0,
      findReceipt: token => katiaTransferReceipt(tenantEnv,"Katia transfer "+token),
      createWaitlist: async draft => {
        if (action === "check") throw new Error("Receipt check must never create a row.");
        const [saved] = await createCards(tenantEnv,[draft]);
        if (!saved || saved.notes !== draft.notes || saved.status !== "Waitlist" || saved.qty !== draft.qty)
          throw new Error("Airtable did not confirm the expected Waitlist row.");
        // Ledger is best effort, like normal Hekla intake. It must not produce a second stock write.
        try { await afterCreate(c,draft,saved.id,id); } catch { /* receipt remains recoverable */ }
        return saved.id;
      }
    },id,action === "check");
    return c.json({error:result.error,transfer:result.transfer ? inboxView(result.transfer) : undefined},result.status);
  });
}
