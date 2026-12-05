import { WorkerEntrypoint } from "cloudflare:workers";
import worker from "./katia-worker.ts";
import { db, tenantForOrg } from "./tenants.ts";
import { transferStore, validTransferId, type KatiaInbox } from "./katia-transfers.ts";

export default worker;

// RPC only. The public Katia Worker never exposes these operations as HTTP endpoints.
export class KatiaTransferRPC extends WorkerEntrypoint<Env> implements KatiaInbox {
  private async tenant(org: string) {
    if (!this.env.KATIA_TRANSFER_ORG || org !== this.env.KATIA_TRANSFER_ORG) return null;
    return tenantForOrg(this.env, org);
  }
  private store() {
    return transferStore((query,args) => db(this.env).query(query,args));
  }
  async list(org: string) {
    const tenant = await this.tenant(org);
    return tenant ? this.store().list(tenant.id) : null;
  }
  async get(org: string, id: string) {
    const tenant = validTransferId(id) ? await this.tenant(org) : null;
    return tenant ? this.store().get(tenant.id,id) : null;
  }
  async change(org: string, user: string, id: string, action: "return" | "claim" | "release" | "complete", recordId?: string) {
    const tenant = validTransferId(id) && /^user_[\w]+$/.test(user) ? await this.tenant(org) : null;
    if (!tenant || !["return","claim","release","complete"].includes(action)) return null;
    return this.store().change(tenant.id,user,id,action,recordId);
  }
}
