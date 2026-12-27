import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupKatiaArtwork, lookupKatiaDetails } from "./katia-catalog.ts";

const now = () => new Date("2026-12-05T12:00:00Z");
const rift = { game: "Riftbound", set: "OGN", number: "025", finish: "Normal", language: "English" };
const riftCard = { riftboundId: "ogn-025-298", printing_id: "standard", name: "Blind Fury", setName: "Origins", rarity: "Common", type: "Spell", finishes: ["normal","foil"] };
const prices = { source: "tcgplayer", currency: "USD", prices: [
  { printing_id: "other", finishes: { normal: { market: 200 } } },
  { printing_id: "standard", updatedAt: "2026-12-04T20:00:00Z", finishes: { normal: { market: 0.57 }, foil: { market: 8.10 } } },
] };
const deps = (cards: object[] = [riftCard]) => ({
  now,
  json: async (url: string) => url.endsWith("cards") ? { cards } : prices,
});

test("Riftbound value joins on printing ID and exact finish, not a nearby promo or price", async () => {
  const normal = await lookupKatiaDetails(rift, deps());
  assert.equal(normal?.name, "Blind Fury");
  assert.equal(normal?.quote?.cents, 57);
  assert.equal(normal?.quote?.checkedAt, "2026-12-04T20:00:00.000Z");
  assert.equal((await lookupKatiaDetails({ ...rift, finish: "Foil" }, deps()))?.quote?.cents, 810);
  assert.equal((await lookupKatiaDetails({ ...rift, language: "Japanese" }, deps()))?.quote, undefined);
  assert.equal((await lookupKatiaDetails({ ...rift, finish: "Foil" }, deps([{ ...riftCard, finishes: ["normal"] }])))?.quote, undefined);
  assert.equal(await lookupKatiaDetails({ ...rift, number: "SP25" }, deps()), null);
  assert.equal(await lookupKatiaDetails({ ...rift, number: "025/168" }, deps()), null);
  assert.equal(await lookupKatiaDetails(rift, deps([riftCard, { ...riftCard, printing_id: "promo" }])), null);
});
test("Magic looks up by set and collector only, with separate foil and etched quotes", async () => {
  const lookup = async (q: { name: string }) => {
    assert.equal(q.name, "");
    return { found: true, source: "Scryfall", name: "A sample", raw: { set: "neo", collector_number: "42", lang: "en", prices: { usd: "1.20", usd_foil: "2.10", usd_etched: "4.20" } } };
  };
  const magic = { ...rift, game: "Magic: The Gathering", set: "neo", number: "42", finish: "Etched" };
  assert.equal((await lookupKatiaDetails(magic, { resolve: lookup, now }))?.quote?.cents, 420);
  assert.equal((await lookupKatiaDetails({ ...magic, finish: "Special" }, { resolve: lookup, now }))?.quote, undefined);
  assert.equal(await lookupKatiaDetails({ ...magic, number: "43" }, { resolve: lookup, now }), null);
});
test("recognized but unpriced cards still get their details", async () => {
  const result = await lookupKatiaDetails({ ...rift, game: "Lorcana", set: "1", number: "207", finish: "Enchanted" }, { now, resolve: async () => ({
    found: true, source: "Lorcast", name: "Elsa - Spirit of Winter",
    raw: { collector_number: 207, lang: "en", set: { code: "1", name: "The First Chapter" }, rarity: "Enchanted", type: ["Character"], prices: { usd_foil: null } },
  }) });
  assert.equal(result?.name, "Elsa - Spirit of Winter");
  assert.equal(result?.setName, "The First Chapter");
  assert.equal(result?.quote, undefined);
});

test("Katia loads separate Riftbound thumbnail and full artwork by the exact public printing ID", async () => {
  const id = "6e497a3a-ec67-4efd-8a2b-3dbc5c05cefd";
  const row = { ...rift, set: "RAD", number: "150", finish: "Foil" };
  const card = { riftboundId: "rad-150-167", printing_id: id };
  const thumb = "https://images.rifthunt.com/cards/small/front/rad/150/blade-of-the-exile.webp?v=2da06b97e7d5";
  const full = thumb.replace("/small/", "/large/");
  const used: string[] = [];
  const json = async (url: string) => {
    used.push(url);
    if (url.endsWith("/bulk/cards")) return { cards: [card, { ...card, riftboundId: "rad-sp150-150" }] };
    assert.equal(url, "https://api.rifthunt.com/cards/" + id);
    return { printing_id: id, lang: "en", name: "Blade of the Exile", images: { small: thumb, large: full } };
  };
  assert.deepEqual(await lookupKatiaArtwork(row, { json }), { name: "Blade of the Exile", source: "RiftHunt", thumb, full });
  assert.equal(await lookupKatiaArtwork({ ...row, language: "Japanese" }, { json }), null);
  assert.equal(await lookupKatiaArtwork({ ...row, number: "151" }, { json }), null);
  assert.equal(used.length, 3);
  assert.equal(await lookupKatiaArtwork(row, { json: async () => ({ cards: [card, card] }) }), null);
});

test("Katia artwork rejects unapproved origins even on an exact catalog match", async () => {
  const row = { ...rift, game: "Magic: The Gathering", set: "NEO", number: "42" };
  const raw = { set: "neo", collector_number: "42", lang: "en", image_uris: { small: "https://cards.scryfall.io.example.net/test.jpg" } };
  assert.equal(await lookupKatiaArtwork(row, { resolve: async () => ({
    found: true, raw, name: "Test", source: "Scryfall", image: "http://cards.scryfall.io/test.jpg",
  }) }), null);
  const valid = await lookupKatiaArtwork(row, { resolve: async () => ({
    found: true, raw, name: "Test", source: "Scryfall", image: "https://cards.scryfall.io/test.jpg",
  }) });
  assert.equal(valid?.thumb, "https://cards.scryfall.io/test.jpg");
});
