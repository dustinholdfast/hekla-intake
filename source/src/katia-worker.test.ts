import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./katia-worker.ts";

const request = (path: string, method = "GET") => new Request("https://katia.example" + path, { method });
const run = (path: string, method = "GET") => worker.fetch(request(path, method), {} as Env, {} as ExecutionContext);

test("deployment redirects to Katia and sends legacy inventory traffic to Hekla", async () => {
  assert.equal((await run("/")).headers.get("Location"), "https://katia.example/katia");
  assert.equal((await run("/inventory")).headers.get("Location"), "https://hekla-intake.dustin-eef.workers.dev/inventory");
});
test("no listing, intake, or settings routes or scheduled handler are exposed", async () => {
  for (const [method, path] of [["POST","/api/export/cardtrader/send"],["POST","/api/intake"],["DELETE","/api/inventory"],["PUT","/api/inventory/settings"],["POST","/api/allocations"],["GET","/sales"],["GET","/api/tcgplayer/pull.csv"]]) {
    assert.equal((await run(path!, method)).status, 404);
  }
  assert.equal("scheduled" in worker, false);
});
test("without configured authentication no count endpoint can read or write", async () => {
  for (const [method, path] of [["GET","/api/katia/counts"],["PUT","/api/katia/counts"],["DELETE","/api/katia/counts"],["POST","/api/katia/preview"],["POST","/api/katia/details"]]) {
    assert.equal((await run(path!, method)).status, 503);
  }
});
