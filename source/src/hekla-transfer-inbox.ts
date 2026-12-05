import type { DraftCard } from "./fields.ts";
import { transferDraft, type KatiaInbox, type Transfer } from "./katia-transfers.ts";

export type InboxDeps = {
  inbox: KatiaInbox; org: string; user: string;
  prepare: (card: DraftCard) => Promise<{ ok: true; card: DraftCard } | { ok: false; error: string }>;
  hasDuplicate: (card: DraftCard) => Promise<boolean>;
  createWaitlist: (card: DraftCard) => Promise<string>;
  findReceipt: (id: string) => Promise<string|null>;
};

export async function admitTransfer(deps: InboxDeps, id: string, checkOnly = false): Promise<{ status: 200 | 404 | 409 | 502; transfer?: Transfer; error?: string }> {
  const { inbox, org, user } = deps;
  const selected = await inbox.get(org,id);
  if (!selected) return {status:404,error:"Transfer was not found in this workspace."};
  if (selected.state === "accepted") return {status:200,transfer:selected};
  if (selected.state === "returned") return {status:409,error:"These cards are already back in Katia."};
  const uncertain = {status:502 as const,error:"Admission is unverified. No further copies will be added or returned until it is checked. Use Check Waitlist again after refreshing."};
  if (selected.state === "accepting") {
    try {
      const receipt = await deps.findReceipt(id);
      if (!receipt) return uncertain;
      const settled = await inbox.change(org,user,id,"complete",receipt);
      if (settled) return {status:200,transfer:settled};
      const fresh = await inbox.get(org,id);
      return fresh?.state === "accepted" ? {status:200,transfer:fresh} : uncertain;
    } catch { return uncertain; }
  }
  if (checkOnly) return {status:409,error:"This transfer is no longer being admitted. Refresh the inbox."};
  const parsed = transferDraft(selected);
  if (!parsed.ok) return {status:409,error:parsed.error};
  const prepared = await deps.prepare(parsed.card);
  if (!prepared.ok) return {status:409,error:prepared.error};
  if (await deps.hasDuplicate(prepared.card)) {
    return {status:409,error:"Hekla already has this exact card in Waitlist or Listed. Nothing was merged or added. Return this transfer to Katia."};
  }
  // Do not treat a failed claim write as grounds to create anything.
  let claimed;
  try { claimed = await inbox.change(org,user,id,"claim"); }
  catch { return {status:409,error:"Another transfer may still be settling. Refresh before trying again."}; }
  if (!claimed) return {status:409,error:"The transfer changed. Refresh before trying again."};
  // No Airtable write has been attempted. Unwind the admission slot on a
  // read failure rather than asking the user to find a receipt that cannot exist.
  let duplicate: boolean;
  const release = () => inbox.change(org,user,id,"release").catch(() => null);
  try { duplicate = await deps.hasDuplicate(prepared.card); }
  catch {
    return await release() ? {status:502,error:"Could not check the Waitlist. Nothing was added; the transfer is back in review."} : uncertain;
  }
  if (duplicate) {
    return await release() ? {status:409,error:"A matching Hekla row appeared. Nothing was merged or added."} : uncertain;
  }
  try {
    const recordId = await deps.createWaitlist(prepared.card);
    const accepted = await inbox.change(org,user,id,"complete",recordId);
    return accepted ? {status:200,transfer:accepted} : uncertain;
  } catch { return uncertain; }
}
