import { admitTransfer } from "./hekla-transfer-inbox.ts";
import { validTransferId, type Transfer } from "./katia-transfers.ts";
import type { Hono, Context } from "hono";
import { createCards, findDuplicates, katiaTransferReceipt } from "./airtable.ts";
import { resolveMagicDraft } from "./cardtrader.ts";
import { connectionSecret } from "./connections.ts";
import type { DraftCard } from "./fields.ts";
import type { Tenant } from "./tenants.ts";

type Scope = { Bindings: Env; Variables: { tenant: Tenant; tenantEnv: Env; userId: string; orgRole: string | null } };
type TransferContext = Context<Scope>;
type Created = (c: TransferContext, card: DraftCard, id: string, transferId: string) => Promise<void>;
const enabled = (c: TransferContext) => c.env.KATIA_TRANSFER_ORG === c.var.tenant.clerkOrgId;
const unavailable = (c: TransferContext) => c.json({error:"Katia transfers are not enabled for this workspace."},404);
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
