import { PREVIEW_IMAGE_HOSTS, RESOLVERS, collectorCore, riftboundNumberKey, type CardPreview, type PreviewQuery } from "./preview.ts";
import { GAMES, type Game } from "./sets.ts";

export const KATIA_DETAIL_LIMIT = 4;
type Printing = { game: string; set: string; number: string; finish: string; language: string };
export type KatiaDetails = {
  name: string; setName?: string; rarity?: string; cardType?: string; source: string;
  quote?: { cents: number; source: string; checkedAt: string };
};
type Raw = Record<string, any>;
type Json = (url: string) => Promise<Raw | null>;
const clean = (v: unknown) => typeof v === "string" ? v.trim().replace(/[\s\u0000-\u001f\u007f]+/g, " ").slice(0, 200) : "";
const lower = (v: unknown) => clean(v).toLowerCase();
const numKey = (v: unknown) => String(v ?? "").toLowerCase().replace(/^0+(?=\d)/, "");
function usd(v: unknown): number | null {
  if (typeof v !== "number" && (typeof v !== "string" || !/^\d+(\.\d+)?$/.test(v))) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= .01 && n <= 999999 ? Math.round(n * 100) : null;
}

const memo = new Map<string, { until: number; result: Promise<unknown> }>();
function cached<T>(key: string, load: () => Promise<T>, duration: number): Promise<T> {
  const oldest = memo.keys().next();
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.result as Promise<T>;
  if (!oldest.done && memo.size >= 600) memo.delete(oldest.value);
  const result = load();
  const entry = { until: Date.now() + duration, result };
  memo.set(key, entry);
  void result.then(value => {
    if (value == null || (typeof value === "object" && "name" in value && "source" in value && !("quote" in value))) {
      entry.until = Math.min(entry.until, Date.now() + 10 * 60_000);
    }
  }, () => { if (memo.get(key) === entry) memo.delete(key); });
  return result;
}
// RiftHunt asks applications to use its bulk files, refreshed at most daily.
const fetchJson: Json = url => cached(url, async () => {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const key = new Request(url);
  try { const hit = await cache?.match(key); if (hit) return await hit.json() as Raw; } catch {}
  const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "HeklaIntake/1.0 (Katia card catalog)" }, signal: AbortSignal.timeout(6500) });
  if (!response.ok) { await response.body?.cancel(); return null; }
  const raw = await response.json() as Raw;
  try {
    await cache?.put(key, new Response(JSON.stringify(raw), { headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" } }));
  } catch {}
  return raw;
}, 86400_000);

function exact(game: Game, printing: Printing, card: Raw): boolean {
  const set = printing.set.toLowerCase(), number = collectorCore(printing.number);
  switch (game) {
    case "Lorcana": return set === lower(card.set?.code) && numKey(number) === numKey(card.collector_number);
    case "Magic: The Gathering": return set === lower(card.set) && number.toLowerCase() === lower(card.collector_number);
    case "Pokémon": return [lower(card.set?.id), lower(card.set?.ptcgoCode)].includes(set) && numKey(number) === numKey(card.number);
    case "Yu-Gi-Oh!": {
      const expected = lower(number.includes("-") ? number : `${set}-${number}`);
      return expected.startsWith(set + "-") && Array.isArray(card.card_sets) && card.card_sets.some((entry: Raw) => lower(entry.set_code) === expected);
    }
    case "Riftbound": {
      const [rawSet, rawNumber, rawTail] = lower(card.riftboundId).split("-");
      const tail = printing.number.split("/")[1]?.trim();
      return rawSet === set && !!rawNumber && riftboundNumberKey(rawNumber) === riftboundNumberKey(number)
        && (!tail || numKey(tail) === numKey(rawTail));
    }
  }
}

async function riftDetails(printing: Printing, json: Json, now: () => Date): Promise<KatiaDetails | null> {
  const docs = await json("https://api.rifthunt.com/bulk/cards");
  const rows: Raw[] = Array.isArray(docs?.cards) ? docs.cards : [];
  const candidates = rows.filter(c => exact("Riftbound", printing, c));
  if (candidates.length !== 1) return null; // A shared Riot ID is not enough to price a promo.
  const c = candidates[0]!;
  if (!clean(c.name)) return null;
  const details: KatiaDetails = { name: clean(c.name), source: "RiftHunt", setName: clean(c.setName), rarity: clean(c.rarity), cardType: clean(c.type) };
  const f = lower(printing.finish), finish = f === "regular" ? "normal" : f;
  if (!["english", "en"].includes(lower(printing.language)) || !["normal", "foil"].includes(finish)
    || !Array.isArray(c.finishes) || !c.finishes.includes(finish) || typeof c.printing_id !== "string") return details;
  try {
    const prices = await json("https://api.rifthunt.com/bulk/prices");
    if (prices?.currency !== "USD" || lower(prices.source) !== "tcgplayer" || !Array.isArray(prices.prices)) return details;
    const quotes: Raw[] = prices.prices.filter((r: Raw) => r.printing_id === c.printing_id);
    const amount = quotes.length === 1 ? usd(quotes[0]?.finishes?.[finish]?.market) : null;
    const upstreamTime = Date.parse(String(quotes[0]?.updatedAt ?? ""));
    if (amount !== null) details.quote = {
      cents: amount, source: "TCGplayer via RiftHunt",
      checkedAt: Number.isFinite(upstreamTime) ? new Date(upstreamTime).toISOString() : now().toISOString(),
    };
  } catch {} // Public pricing can fail without losing the count or catalog facts.
  return details;
}

let scryfallNext = 0;
async function spaceScryfallRequests() {
  const now = Date.now();
  const start = Math.max(scryfallNext, now);
  scryfallNext = start + 120;
  if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
}
export async function lookupKatiaDetails(
  printing: Printing,
  deps?: { resolve?: (q: PreviewQuery) => Promise<CardPreview>; json?: Json; now?: () => Date },
): Promise<KatiaDetails | null> {
  const game = GAMES.find(g => g === printing.game);
  if (!game || !/^[a-z0-9][a-z0-9._-]{0,49}$/i.test(printing.set)
    || !/^[a-z0-9][a-z0-9*._/-]{0,39}$/i.test(printing.number)) return null;
  const run = async (): Promise<KatiaDetails | null> => {
    const now = deps?.now ?? (() => new Date());
    if (game === "Riftbound") return riftDetails(printing, deps?.json ?? fetchJson, now);
    const q = { game, set: printing.set, number: printing.number, name: "" };
    if (!deps && game === "Magic: The Gathering") await spaceScryfallRequests();
    const preview = await (deps?.resolve ?? RESOLVERS[game])(q);
    const c = preview.raw;
    if (!preview.found || !c || !exact(game, printing, c) || !clean(preview.name)) return null;
    let setName: unknown = c.set?.name, rarity: unknown = c.rarity, cardType: unknown = c.type;
    let amount: number | null = null, priceSource: string | null = null;
    const english = ["english", "en"].includes(lower(printing.language));
    const f = lower(printing.finish), finish = f === "regular" ? "normal" : f;
    if (game === "Magic: The Gathering") {
      setName = c.set_name; cardType = c.type_line ?? c.card_faces?.[0]?.type_line;
      const field = finish === "normal" || finish === "nonfoil" ? "usd" : finish === "foil" ? "usd_foil" : ["etched", "etched foil"].includes(finish) ? "usd_etched" : "";
      if (english && lower(c.lang) === "en" && field) amount = usd(c.prices?.[field]);
      priceSource = "Scryfall";
    } else if (game === "Lorcana") {
      cardType = Array.isArray(c.type) ? c.type.map(clean).filter(Boolean).join(" ") : c.type;
      const field = finish === "normal" ? "usd" : finish === "foil" || (finish === "enchanted" && lower(c.rarity) === "enchanted") ? "usd_foil" : "";
      if (english && lower(c.lang) === "en" && field) amount = usd(c.prices?.[field]);
      priceSource = "Lorcast";
    } else if (game === "Pokémon") {
      cardType = [c.supertype, ...(Array.isArray(c.subtypes) ? c.subtypes : [])].map(clean).filter(Boolean).join(" ");
      const field = ({ normal: "normal", foil: "holofoil", holofoil: "holofoil", "reverse holofoil": "reverseHolofoil", "reverse holo": "reverseHolofoil" } as Record<string, string>)[finish];
      if (english && typeof field === "string") amount = usd(c.tcgplayer?.prices?.[field]?.market);
      priceSource = "TCGplayer via Pokémon TCG API";
    } else {
      const expected = lower(printing.number.includes("-") ? printing.number : `${printing.set}-${collectorCore(printing.number)}`);
      const matches: Raw[] = c.card_sets.filter((r: Raw) => lower(r.set_code) === expected);
      setName = matches[0]?.set_name;
      rarity = matches.length === 1 ? matches[0]?.set_rarity : undefined;
    }
    const details: KatiaDetails = { name: clean(preview.name), source: clean(preview.source) };
    for (const [key, value] of [["setName", setName], ["rarity", rarity], ["cardType", cardType]] as const) if (clean(value)) details[key] = clean(value);
    if (amount !== null && priceSource) details.quote = { cents: amount, source: priceSource, checkedAt: now().toISOString() };
    return details;
  };
  return deps ? run() : cached(JSON.stringify(Object.values(printing).map(lower)), run, 60 * 60_000);
}

/** Public catalog art only. Never pass count keys, names, location or valuation to a provider. */
function artUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1500) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && (PREVIEW_IMAGE_HOSTS as readonly string[]).includes(url.origin)) return url.href;
  } catch {}
}

const nextArtRequest = new Map<Game, number>();
async function spaceArtworkCalls(game: Game) {
  const now = Date.now(), start = Math.max(nextArtRequest.get(game) ?? now, now);
  nextArtRequest.set(game, start + 130);
  if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
}

export async function lookupKatiaArtwork(
  printing: Printing, deps?: { resolve?: (q: PreviewQuery) => Promise<CardPreview>; json?: Json },
): Promise<{ thumb: string; full: string; name: string; source: string } | null> {
  const game = GAMES.find(g => g === printing.game);
  if (!game || !["english", "en"].includes(lower(printing.language))
    || !/^[a-z0-9][a-z0-9._-]{0,49}$/i.test(printing.set)
    || !/^[a-z0-9][a-z0-9*._/-]{0,39}$/i.test(printing.number)) return null;
  const run = async () => {
    const result = (thumbRaw: unknown, fullRaw: unknown, name: unknown, source: string) => {
      const thumb = artUrl(thumbRaw) ?? artUrl(fullRaw), full = artUrl(fullRaw) ?? thumb;
      return thumb && full ? { thumb, full, name: clean(name), source } : null;
    };
    if (game === "Riftbound") {
      const json = deps?.json ?? fetchJson;
      const docs = await json("https://api.rifthunt.com/bulk/cards");
      const rows: Raw[] = Array.isArray(docs?.cards) ? docs.cards : [];
      const candidates = rows.filter(c => exact(game, printing, c));
      if (candidates.length !== 1) return null;
      const id = candidates[0]!.printing_id;
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) return null;
      if (!deps) await spaceArtworkCalls(game);
      const card = await json("https://api.rifthunt.com/cards/" + id);
      if (card?.printing_id !== id || lower(card.lang) !== "en") return null;
      return result(card.images?.small, card.images?.large ?? card.images?.normal, card.name, "RiftHunt");
    }
    if (!deps) { if (game === "Magic: The Gathering") await spaceScryfallRequests(); else await spaceArtworkCalls(game); }
    const preview = await (deps?.resolve ?? RESOLVERS[game])({ game, set: printing.set, number: printing.number, name: "" });
    const card = preview.raw;
    if (!preview.found || !card || !exact(game, printing, card)) return null;
    if ((game === "Magic: The Gathering" || game === "Lorcana") && lower(card.lang) !== "en") return null;
    if (game === "Yu-Gi-Oh!" && card.card_images?.length !== 1) return null;
    const thumb = game === "Pokémon" ? card.images?.small
      : game === "Magic: The Gathering" ? (card.image_uris ?? card.card_faces?.[0]?.image_uris)?.small
      : game === "Lorcana" ? card.image_uris?.digital?.small
      : card.card_images?.[0]?.image_url_small;
    return result(thumb, preview.image, preview.name, clean(preview.source));
  };
  return deps ? run() : cached("art:" + JSON.stringify(Object.values(printing).map(lower)), run, 60 * 60_000);
}
