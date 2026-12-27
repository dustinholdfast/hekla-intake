import assert from "node:assert/strict";
import { test } from "node:test";
import { katiaCsv, katiaRows } from "./katia.ts";

const card = { game: "Riftbound", set: "OGN", number: "001", name: "Test", finish: "Normal",
  condition: "NM", language: "English", location: "Box A", quantity: "12", costUsd: "" };

test("UTF-8/Excel CSV parses quoted fields and retains the printing number as text", () => {
  const csv = '\uFEFFgame,set,number,name,finish,condition,language,location,quantity,costUsd\r\nRiftbound,OGN,001,"Test, the ""First""",Normal,NM,English,Box A,12,1.25\r\n';
  const [row] = katiaRows(katiaCsv(csv));
  assert.equal(row?.name, 'Test, the "First"');
  assert.equal(row?.number, "001");
  assert.equal(row?.quantity, 12);
  assert.equal(row?.costCents, 125);
});

test("a repeated printing in the same location is not summed; variants and boxes remain separate", () => {
  assert.throws(() => katiaRows([card, { ...card, location: " box a ", quantity: 8 }]), /Combine them/);
  assert.equal(katiaRows([card, { ...card, location: "Box B" }, { ...card, finish: "Foil" }, { ...card, language: "Japanese" }, { ...card, condition: "LP" }]).length, 5);
});

test("unknown versus zero cost and explicit zero count stay distinct", () => {
  assert.equal(katiaRows([card])[0]?.costCents, null);
  const [row] = katiaRows([{ ...card, quantity: "0", costUsd: "0.00" }]);
  assert.equal(row?.quantity, 0);
  assert.equal(row?.costCents, 0);
});

test("invalid batches are rejected instead of partly counted", () => {
  for (const update of [{ quantity: "1.5" }, { quantity: "-1" }, { quantity: "" }, { costUsd: "1.999" }, { game: "constructor" }, { condition: "mint" }, { location: " " }, { name: "a\u0000b" }]) {
    assert.throws(() => katiaRows([card, { ...card, ...update }]), /Card row 2/);
  }
  assert.throws(() => katiaCsv('game,set,number,name,finish,condition,language,location,quantity,costUsd\nRiftbound,OGN,001,"unclosed'), /closing quote/);
  assert.throws(() => katiaCsv("game,set,number,finish,condition,language,location,quantity,price\n"), /template/);
  assert.throws(() => katiaCsv("game,set,number,finish,condition,language,location,quantity\nRiftbound,OGN"), /Column count/);
  assert.throws(() => katiaRows(Array(501).fill(card)), /500/);
});
