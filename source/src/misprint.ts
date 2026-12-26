import { CARDTRADER_CONDITION } from "./cardtrader.ts";
import { verifyCardTraderSignature } from "./hmac.ts";
import { isRecordId, type SaleLine } from "./sales.ts";
import type { ExportQueueCard } from "./airtable.ts";
import { listableQty } from "./listable.ts";

// PROVISIONAL — verify against the live seller API. Discovered 2026-12-25: api.misprint.com does not
// resolve; the seller API the dashboard itself calls lives under https://www.misprint.com/api/seller/*
// (/api-keys and /validate-ask confirmed by probing). Header names and the listings paths are still guesses.
export const MISPRINT_API = {
  baseUrl: "https://www.misprint.com/api",
  authHeaders: (key: string, sellerId: string) => ({ "X-API-Key": key, "X-Seller-ID": sellerId }),
  account: "/seller/api-keys",
  inventory: "/seller/listings",
  create: "/seller/listings",
  signatureHeader: "X-Misprint-Signature",
  verifySignature: verifyCardTraderSignature, // base64 HMAC-SHA256 of the raw body
};

export const verifyMisprintSignature = MISPRINT_API.verifySignature;
export type Seller = { key: string; sellerId: string };
export class MisprintError extends Error {}

// Reserve one slot per attempt, including retries. Keep only key digests in isolate state.
const nextSlot = new Map<string, number>();
async function pace(key: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const id = new Uint8Array(digest).join(".");
  const now = Date.now();
  for (const [k, time] of nextSlot) if (time <= now) nextSlot.delete(k);
  const slot = nextSlot.get(id) ?? now;
  nextSlot.set(id, slot + 610);
  if (slot > now) await new Promise((resolve) => setTimeout(resolve, slot - now));
}

async function request(seller: Seller, path: string, fetcher: typeof fetch, listing?: Listing) {
  for (let attempt = 0; ; attempt++) {
    await pace(seller.key);
    const response = await fetcher(MISPRINT_API.baseUrl + path, {
      method: listing ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { ...MISPRINT_API.authHeaders(seller.key, seller.sellerId), "Content-Type": "application/json" },
      body: listing ? JSON.stringify(listing) : undefined,
    }).catch(() => { throw new MisprintError("Could not reach Misprint. Check inventory before retrying."); });
    if (response.ok) return response.json().catch(() => null);
    await response.body?.cancel();
    const delay = Number(response.headers.get("Retry-After") ?? 1);
    if (response.status !== 429 || attempt >= 2 || delay > 30) throw new MisprintError(`Misprint answered ${response.status}.`);
    await new Promise((resolve) => setTimeout(resolve, (Number.isFinite(delay) ? delay : 1) * 1000));
  }
}

export async function verifyMisprint(seller: Seller, fetcher = fetch) {
  const info = await request(seller, MISPRINT_API.account, fetcher) as { seller_id?: unknown } | null;
  if (!info || typeof info !== "object" || Array.isArray(info) || ("error" in info || (info.seller_id != null && String(info.seller_id) !== seller.sellerId)))
    throw new MisprintError("Could not verify the Misprint API key and Seller ID.");
  return { accountLabel: seller.sellerId, accountId: seller.sellerId };
}

export function misprintInventory(seller: Seller, fetcher = fetch) {
  return request(seller, MISPRINT_API.inventory, fetcher);
}

type Listing = { game: string; set: string; collector_number: string; finish: string; condition: string;
  quantity: number; price: number; currency: "USD"; external_id: string };

export async function createMisprintListing(seller: Seller, listing: Listing, fetcher = fetch) {
  const result = await request(seller, MISPRINT_API.create, fetcher, listing) as { id?: unknown } | null;
  const id = result?.id;
  if (!(typeof id === "string" && id.trim()) && !(typeof id === "number" && Number.isSafeInteger(id) && id > 0))
    throw new MisprintError("No listing ID returned. Check Misprint before retrying.");
  return String(id);
}

export function previewMisprint(card: ExportQueueCard) {
  const id = card.id, name = card.resolvedName || card.name || id;
  const no = (reason: string) => ({ id, name, ready: false as const, reason });
  if (card.misprintListingId === undefined) return no('Add the "Misprint Listing ID" single-line text field in Airtable first.');
  if (card.misprintListingId) return no("Already listed on Misprint.");
  if (card.status !== "Waitlist" && card.status !== "Listed") return no("Only Waitlist or Listed cards can be exported.");
  const quantity = listableQty(card), price = card.marketPriceUsd;
  if (!quantity) return no("No listable quantity.");
  if (!price || price < 0.01 || !Number.isFinite(price)) return no("No Market Price USD.");
  const condition = CARDTRADER_CONDITION[card.condition ?? ""];
  if (typeof condition !== "string") return no("Unsupported condition.");
  const set = card.setIdentifier || card.setNumber;
  if (!card.game || !set || !card.collectorNumber || !card.finish) return no("Missing game, set, collector number or finish.");
  const listing: Listing = { game: card.game, set, collector_number: card.collectorNumber, finish: card.finish,
    condition, quantity, price, currency: "USD", external_id: id };
  return { id, name, ready: true as const, price, quantity, condition, listing };
}

export async function sendMisprint(seller: Seller, card: ExportQueueCard, save: (fields: Record<string, string>) => Promise<void>, fetcher = fetch) {
  const row = previewMisprint(card);
  const { id, name } = row;
  if (!row.ready) return { id, name, listed: false as const, reason: row.reason };
  let listingId: string;
  try { listingId = await createMisprintListing(seller, row.listing, fetcher); }
  catch (error) { return { id, name, listed: false as const, reason: error instanceof MisprintError ? error.message : "Check Misprint before retrying." }; }
  const fields: Record<string, string> = { "Misprint Listing ID": listingId };
  if (card.status === "Waitlist") fields.Status = "Listed";
  let warning: string | undefined;
  try { await save(fields); }
  catch { warning = `Live listing ${listingId}. Airtable update failed. Save the Misprint Listing ID and mark Listed by hand before retrying.`; }
  return { id, name, listed: true as const, listingId, price: row.price, quantity: row.quantity, warning };
}

type Json = Record<string, unknown>;
const identifier = (value: unknown) => typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";

export function misprintSale(event: Json, decrement: boolean) {
  const delivery = identifier(event.delivery_id), order = identifier(event.order_id);
  const sold = Date.parse(String(event.sold_at));
  if (!delivery || delivery.length > 256 || !order || !Number.isFinite(sold) || !Array.isArray(event.lines) || !event.lines.length) return null;
  const lines: SaleLine[] = [];
  const keys = new Set<string>();
  for (const item of event.lines as Json[]) {
    const lineKey = identifier(item?.id);
    if (!lineKey || keys.has(lineKey)) return null;
    keys.add(lineKey);
    const qty = item.quantity, gross = item.gross_cents;
    if (typeof qty !== "number" || !Number.isSafeInteger(qty) || qty <= 0 ||
        typeof gross !== "number" || !Number.isSafeInteger(gross) || gross < 0) return null;
    const recordId = isRecordId(item.external_id) ? item.external_id : null;
    lines.push({ platform: "misprint", externalOrderId: order, orderCode: null, lineKey, recordId,
      game: identifier(item.game) || null, cardName: identifier(item.name) || null, qty, currency: "USD",
      grossCents: gross, feeCents: null, netCents: null, soldAt: new Date(sold).toISOString(), orderState: "sold",
      decrementOwner: decrement && recordId ? "hekla" : "none", raw: item });
  }
  return { deliveryKey: "misprint:delivery:" + delivery, lines };
}
