"use strict";

const el = id => document.getElementById("katia-" + id);
const manual = el("manual");
const finishField = manual.elements.namedItem("finish");
const gameField = manual.elements.namedItem("game");
const clearLegacyFinish = () => finishField.querySelector("option[data-legacy]")?.remove();
function loadSavedFinish(value) {
  clearLegacyFinish();
  const sameFinish = Array.from(finishField.options).find(option => option.value.toLowerCase() === value.toLowerCase());
  if (sameFinish) {
    finishField.value = sameFinish.value;
    return;
  }
  // Show an old finish on recount without offering it for new counts or changing the saved key.
  const legacy = new Option(value + " (saved)", value, false, true);
  legacy.hidden = true;
  legacy.disabled = true;
  legacy.dataset.legacy = "";
  finishField.append(legacy);
  finishField.value = value;
}
finishField.addEventListener("change", clearLegacyFinish);
gameField.addEventListener("change", clearLegacyFinish);
const removeDialog = el("remove-dialog");
let removing = null;
let transferring = null, transfersEnabled = false;
const transferDialog = el("transfer-dialog");
let draft = [], pending = false, offset = 0, search = "", generation = 0;
const filterFields = ["game", "location", "set", "finish", "condition", "language"];
const filterField = field => el("filter-" + field);
let filterOptions = [];
let filterOptionsDirty = true;
const money = cents => cents == null ? "" : (cents / 100).toFixed(2);

function show(view) {
  for (const id of ["boot", "login", "app"]) el(id).hidden = id !== view;
}

async function json(path, method, body) {
  const { response, data } = await api(path, { method, body: body == null ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(data.error || "Katia could not complete the request.");
  return data;
}

function action(label, fn) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost tiny";
  button.textContent = label;
  button.addEventListener("click", fn);
  return button;
}

function renderDraftRows() {
  el("draft").replaceChildren(...draft.map((row, index) => {
    const tr = document.createElement("tr");
    for (const value of [
      [row.name, row.game, row.set, "#" + row.number].filter(Boolean).join(" · "),
      row.location, [row.finish, row.condition, row.language].join(" · "), row.quantity, row.costUsd === "" ? "—" : "$" + row.costUsd,
    ]) tr.append(node("td", "", value));
    const actions = node("td");
    actions.append(action("Remove", () => {
      if (!pending) { draft.splice(index, 1); renderDraft(); }
    }));
    tr.append(actions);
    return tr;
  }));
}

function savedActions(row) {
  const group = node("div", "katia-row-actions");
  group.append(action("Recount", () => {
    if (pending) return;
    loadSavedFinish(row.finish);
    for (const key of ["location", "game", "set", "number", "name", "condition", "language", "quantity"]) {
      manual.elements.namedItem(key).value = row[key];
    }
    manual.elements.namedItem("costUsd").value = money(row.costCents);
    manual.elements.namedItem("quantity").focus();
  }));
  if (row.key) group.append(action("Look up details", () => change(async () => {
    await enrichCounts([row.key]);
    await loadSaved();
  })));
  if (row.key && row.revision) group.append(action("Remove", () => {
    if (pending || removeDialog.open) return;
    removing = row;
    removeDialog.returnValue = "cancel";
    el("remove-summary").textContent = [cardName(row), row.game, row.set + " #" + row.number, row.finish, row.condition, row.language, row.location, row.quantity + " copies"].join(" · ");
    removeDialog.showModal();
  }));
  if (transfersEnabled && row.quantity > 0 && row.key && row.revision) {
    group.append(action("Send to Hekla", () => {
      if (pending || transferDialog.open) return;
      transferring = row;
      transferDialog.returnValue = "cancel";
      el("transfer-card").textContent = [cardName(row), row.game, row.set + " #" + row.number, row.finish, row.condition, row.language, row.location].join(" · ");
      el("transfer-qty").max = Math.min(250, row.quantity);
      el("transfer-qty").value = 1;
      transferDialog.showModal();
      el("transfer-qty").focus();
    }));
  }
  return group;
}

function node(tag, className, value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined) item.textContent = value;
  return item;
}

const artwork = new Map(), artworkQueue = new Map();
const tiles = new Map();
let activeRow = null, imageObserver = null, fetchingArt = false, artTimer = null, detailMedia = null, detailTitle = null, detailCredit = null;
const narrowGallery = () => matchMedia("(max-width: 740px)").matches;
const cardName = row => row.name || row.details?.name || artwork.get(row.key)?.art?.name || row.set + " #" + row.number;

function showArt(frame, url, label, large = false) {
  if (url && frame.firstElementChild?.getAttribute("src") === url) return;
  const placeholder = node("span", "katia-art-placeholder", label);
  if (!url) { frame.replaceChildren(placeholder); return; }
  const img = node("img");
  img.alt = large ? label : "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.loading = large ? "eager" : "lazy";
  img.addEventListener("error", () => {
    if (img.parentElement === frame) frame.replaceChildren(node("span", "katia-art-placeholder", "Image unavailable"));
  }, { once: true });
  img.src = url;
  frame.replaceChildren(img);
}

function paintTile(row) {
  const tile = tiles.get(row.key);
  if (!tile) return;
  const label = cardName(row);
  tile.name.textContent = label;
  showArt(tile.media, artwork.get(row.key)?.art?.thumb, row.set + " #" + row.number);
}

function paintPreview() {
  if (!activeRow || !detailMedia) return;
  const state = artwork.get(activeRow.key), art = state?.art;
  const name = cardName(activeRow);
  detailTitle.textContent = name;
  showArt(detailMedia, art?.full, art ? name : state ? "No catalog image available" : "Looking up card image…", true);
  detailCredit.textContent = art ? "Catalog image · " + art.source : "";
}

function rememberArt(key, art, seconds) {
  if (artwork.size >= 500 && !artwork.has(key)) artwork.delete(artwork.keys().next().value);
  artwork.set(key, { art, until: Date.now() + seconds * 1000 });
}

async function drainArtwork() {
  artTimer = null;
  if (fetchingArt || !artworkQueue.size) return;
  fetchingArt = true;
  const keys = [...artworkQueue.keys()].slice(0, 4);
  try {
    const data = await json("/api/katia/details", "POST", { keys, gallery: true });
    const found = new Map((data.artwork || []).map(item => [item.key, item.art]));
    for (const key of keys) rememberArt(key, found.get(key) || null, found.get(key) ? 3600 : 180);
  } catch {
    for (const key of keys) rememberArt(key, null, 45);
  } finally {
    for (const key of keys) {
      const row = tiles.get(key)?.row;
      if (row) paintTile(row);
      if (activeRow?.key === key) paintPreview();
    }
    for (const key of keys) artworkQueue.delete(key);
    fetchingArt = false;
    if (artworkQueue.size) artTimer = setTimeout(drainArtwork, 130);
  }
}

function requestArtwork(row, priority = false) {
  if (!row?.key) return;
  if (artwork.get(row.key)?.until > Date.now()) return;
  if (priority) {
    const queued = [...artworkQueue.keys()].filter(key => key !== row.key);
    artworkQueue.clear();
    artworkQueue.set(row.key, true);
    for (const key of queued) artworkQueue.set(key, true);
  } else artworkQueue.set(row.key, true);
  if (!fetchingArt && artTimer == null) artTimer = setTimeout(drainArtwork, 40);
}

function selectCard(row) {
  if (activeRow === row) return;
  const previous = tiles.get(activeRow?.key);
  if (previous) previous.button.setAttribute("aria-pressed", "false");
  activeRow = row;
  const current = tiles.get(row.key);
  if (current) current.button.setAttribute("aria-pressed", "true");
  const inspector = el("inspector");
  detailTitle = node("h3", "katia-inspector-title", cardName(row));
  detailMedia = node("div", "katia-large-art");
  detailCredit = node("p", "katia-art-credit");
  const details = node("dl", "katia-card-facts");
  for (const [label, value] of [
    ["Game", row.game], ["Set / number", [row.details?.setName || row.set, "#" + row.number].join(" · ")],
    ["Finish", row.finish], ["Condition", row.condition], ["Language", row.language],
    ["Rarity", row.details?.rarity], ["Card type", row.details?.cardType],
    ["Storage location", row.location], ["Private count", row.quantity],
    ["Unit cost", row.costCents == null ? "Not recorded" : "$" + money(row.costCents)],
    ["Est. value / card", row.details?.quote ? "$" + money(row.details.quote.cents) : "No estimate"],
  ]) {
    if (value == null || value === "") continue;
    details.append(node("dt", "", label), node("dd", "", value));
  }
  const quote = row.details?.quote;
  const quoteSource = node("p", "katia-art-credit", quote ? [quote.source, quote.checkedAt?.slice(0, 10)].filter(Boolean).join(" · ") : "");
  const back = action("Back to cards", () => tiles.get(row.key)?.button.focus());
  back.classList.add("katia-gallery-back");
  inspector.replaceChildren(node("p", "katia-inspector-kicker", "Card details"), detailTitle, detailMedia, detailCredit, details, quoteSource, savedActions(row), back);
  paintPreview();
  requestArtwork(row, true);
}

function renderGallery(rows) {
  const previous = activeRow?.key;
  const focused = document.activeElement;
  const focusKey = [...tiles].find(([, tile]) => focused === tile.button)?.[0];
  imageObserver?.disconnect();
  artworkQueue.clear();
  activeRow = null;
  tiles.clear();
  const wrap = el("gallery-layout");
  const grid = el("saved");
  el("inspector").replaceChildren();
  grid.replaceChildren();
  wrap.hidden = !rows.length;
  if (!rows.length) return;
  if ("IntersectionObserver" in window) imageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const tile = tiles.get(entry.target.dataset.key);
      if (!tile || tile.button !== entry.target) continue;
      requestArtwork(tile.row);
      imageObserver.unobserve(entry.target);
    }
  }, { rootMargin: "180px" });
  for (const row of rows) {
    const button = node("button", "katia-card-tile");
    button.type = "button";
    button.dataset.key = row.key;
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-controls", "katia-inspector");
    const media = node("span", "katia-tile-art");
    const name = node("span", "katia-tile-name");
    const meta = node("span", "katia-tile-meta", [row.set + " #" + row.number, row.finish].filter(Boolean).join(" · "));
    const location = node("span", "katia-tile-meta", [row.condition, row.location].filter(Boolean).join(" · "));
    const qty = node("span", "katia-tile-qty", row.quantity + "×");
    qty.setAttribute("aria-label", row.quantity + " copies");
    button.append(media, name, meta, location, qty);
    button.addEventListener("pointerenter", event => { if (event.pointerType === "mouse" && !narrowGallery() && !(document.activeElement !== el("inspector") && el("inspector").contains(document.activeElement))) selectCard(row); });
    button.addEventListener("focus", () => selectCard(row));
    button.addEventListener("click", () => { selectCard(row); el("inspector").focus({ preventScroll: !narrowGallery() }); });
    tiles.set(row.key, { row, button, media, name });
    grid.append(button);
    paintTile(row);
    if (imageObserver) imageObserver.observe(button); else requestArtwork(row);
  }
  selectCard(tiles.get(previous)?.row || rows[0]);
  if (focusKey) tiles.get(focusKey)?.button.focus({ preventScroll: true });
}

function renderDraft() {
  el("preview").hidden = !draft.length;
  el("batch-total").textContent = `${draft.length} rows · ${draft.reduce((n, r) => n + r.quantity, 0)} cards`;
  renderDraftRows();
}

function busy(value) {
  pending = value;
  for (const id of ["manual", "import"]) el(id).querySelector("button[type=submit]").disabled = value;
  for (const id of ["save", "clear"]) el(id).disabled = value;
}

async function change(work) {
  if (pending) return;
  el("error").textContent = "";
  el("status").textContent = "";
  busy(true);
  try { await work(); }
  catch (error) { el("error").textContent = error.message || "Katia request failed."; }
  finally { busy(false); }
}

function renderFilterOptions() {
  const game = filterField("game").value;
  for (const field of filterFields) {
    const select = filterField(field);
    const previous = select.value;
    const options = filterOptions.filter(option => option.field === field && (field !== "set" || !game || option.game === game));
    const unique = new Map();
    for (const option of options) if (!unique.has(option.value)) unique.set(option.value, option.label);
    // Keep a selection even if its last saved count was just removed or transferred.
    if (previous && !unique.has(previous)) unique.set(previous, select.selectedOptions[0].textContent);
    select.replaceChildren(select.options[0], ...Array.from(unique, ([value, label]) => new Option(label, value)));
    select.value = previous;
    select.disabled = !unique.size;
  }
}

async function loadSaved(moveBackIfEmpty = false, refreshOptions = true) {
  const version = ++generation;
  if (refreshOptions) filterOptionsDirty = true;
  el("list-error").textContent = "";
  el("saved-status").textContent = "Loading private counts…";
  el("prev").disabled = true;
  el("next").disabled = true;
  try {
    const params = new URLSearchParams({ q: search, offset });
    for (const field of filterFields) if (filterField(field).value) params.set(field, filterField(field).value);
    const filtered = Boolean(search || filterFields.some(field => params.has(field)));
    if (filterOptionsDirty) params.set("options", "1");
    const data = await json("/api/katia/counts?" + params);
    if (version !== generation) return;
    if (Array.isArray(data.options)) {
      filterOptions = data.options;
      filterOptionsDirty = false;
      renderFilterOptions();
    }
    if (moveBackIfEmpty && !data.rows.length && offset > 0) {
      offset = Math.max(0, offset - 100);
      return loadSaved(true, false);
    }
    renderGallery(data.rows);
    el("saved-status").textContent = data.rows.length
      ? `Showing counts ${offset + 1}–${offset + data.rows.length}.`
      : filtered ? "No counts match these filters." : "No private counts saved yet.";
    el("prev").disabled = offset === 0;
    el("next").disabled = !data.hasMore;
  } catch (error) {
    if (version !== generation) return;
    el("saved-status").textContent = "";
    renderGallery([]);
    el("list-error").textContent = error.message || "Could not load private counts.";
  }
}

manual.addEventListener("submit", event => {
  event.preventDefault();
  const row = { ...Object.fromEntries(new FormData(manual)), finish: finishField.value };
  change(async () => {
    const result = await json("/api/katia/preview", "POST", { rows: [...draft, row] });
    draft = result.rows;
    renderDraft();
    if (finishField.selectedOptions[0]?.hasAttribute("data-legacy")) clearLegacyFinish();
    for (const key of ["number", "name", "costUsd"]) manual.elements.namedItem(key).value = "";
    const count = manual.elements.namedItem("quantity");
    count.value = count.defaultValue;
    manual.elements.namedItem("number").focus();
  });
});

el("import").addEventListener("submit", event => {
  event.preventDefault();
  const file = el("file").files[0];
  change(async () => {
    if (draft.length) throw new Error("Save or clear the current review before importing another batch.");
    if (!file || file.size > 250 * 1024) throw new Error("Choose a CSV up to 250 KiB.");
    const result = await json("/api/katia/preview", "POST", { csv: await file.text() });
    draft = result.rows;
    el("file").value = "";
    renderDraft();
  });
});

removeDialog.addEventListener("close", () => {
  const row = removing;
  removing = null;
  if (!row || removeDialog.returnValue !== "remove") return;
  change(async () => {
    try {
      await json("/api/katia/counts", "DELETE", { key: row.key, revision: row.revision });
      el("status").textContent = "Saved count removed. No listings updated.";
    } catch (error) {
      await loadSaved(true);
      el("list-error").textContent = error.message || "Could not remove this saved count.";
      return;
    }
    await loadSaved(true);
    if (!el("list-error").textContent) el("query").focus();
  });
});

async function loadTransfers() {
  const { response, data } = await api("/api/katia/transfers");
  if (response.status === 404) return;
  el("transfer-panel").hidden = false;
  if (!response.ok) {
    el("transfer-status").textContent = data.error || "Could not check transfers.";
    return;
  }
  transfersEnabled = true;
  el("transfer-status").textContent = data.transfers.length ? "" : "No transfers awaiting review.";
  const state = { review: "Waiting for Hekla review", accepting: "Checking Hekla Waitlist", accepted: "Added to Hekla Waitlist", returned: "Returned to Katia" };
  el("transfer-list").replaceChildren(...data.transfers.map(t => {
    const line = document.createElement("li");
    line.textContent = [t.card.name || t.card.details?.name, t.card.set + " #" + t.card.number, t.card.finish, t.card.location, t.qty + " copies", state[t.state]].filter(Boolean).join(" · ");
    if (t.state === "review") line.append(" ", action("Return to Katia", () => {
      if (pending || !window.confirm("Return these copies to their original Katia location?")) return;
      change(async () => {
        await json("/api/katia/transfers/" + t.id + "/return","POST",{});
        await loadTransfers();
        await loadSaved();
        el("status").textContent = "Copies returned to their original private count and removed from this transfer list.";
      });
    }));
    return line;
  }));
}

const refreshTransferViews = () => change(async () => {
  await Promise.all([loadTransfers(), loadSaved(true)]);
});
el("transfer-refresh").addEventListener("click", refreshTransferViews);
document.addEventListener("visibilitychange", () => {
  if (transfersEnabled && document.visibilityState === "visible") refreshTransferViews();
});
el("transfer-cancel").addEventListener("click", () => transferDialog.close("cancel"));
transferDialog.addEventListener("close", () => {
  const row = transferring;
  transferring = null;
  if (!row || transferDialog.returnValue !== "send") return;
  const id = crypto.randomUUID();
  const qty = el("transfer-qty").valueAsNumber;
  change(async () => {
    try {
      await json("/api/katia/transfers","POST",{id,key:row.key,revision:row.revision,qty});
      el("status").textContent = "Sent to Hekla for review. Nothing was listed.";
    } finally {
      await loadTransfers();
      await loadSaved();
    }
  });
});

async function enrichCounts(keys) {
  let matched = 0, attempted = 0, failed = false;
  for (let i = 0; i < keys.length; i += 4) {
    el("lookup-status").textContent = `Looking up card details: ${attempted} of ${keys.length} checked…`;
    const batch = keys.slice(i, i + 4);
    try {
      const result = await json("/api/katia/details", "POST", { keys: batch });
      matched += result.matched;
    } catch {
      failed = true;
      break;
    }
    attempted += batch.length;
  }
  el("lookup-status").textContent = failed ? "Counts are saved. The lookup couldn't finish. Use Look up details to try again."
    : matched === keys.length ? `Catalog details updated for ${matched} saved ${matched === 1 ? "count" : "counts"}.`
    : `Catalog details found for ${matched} of ${keys.length}. Unmatched counts are still saved.`;
}

el("save").addEventListener("click", () => change(async () => {
  if (!draft.length) return;
  const result = await json("/api/katia/counts", "PUT", { rows: draft });
  draft = [];
  renderDraft();
  el("status").textContent = `Saved privately: ${result.accepted} reviewed, ${result.changed} changed. No listings updated.`;
  await loadSaved(true);
  if (Array.isArray(result.keys) && result.keys.length) {
    await enrichCounts(result.keys);
    await loadSaved();
  }
}));
el("clear").addEventListener("click", () => { if (!pending) { draft = []; renderDraft(); el("error").textContent = ""; } });
function applyFilters() {
  search = el("query").value.trim();
  offset = 0;
  loadSaved(false, false);
}
el("search").addEventListener("submit", event => { event.preventDefault(); applyFilters(); });
for (const field of filterFields) filterField(field).addEventListener("change", () => {
  if (field === "game") {
    const game = filterField("game").value;
    const set = filterField("set");
    if (game && set.value && !filterOptions.some(option =>
      option.field === "set" && option.game === game && option.value === set.value)) set.value = "";
    renderFilterOptions();
  }
  applyFilters();
});
el("filter-clear").addEventListener("click", () => {
  el("query").value = "";
  for (const field of filterFields) filterField(field).value = "";
  renderFilterOptions();
  applyFilters();
});
el("prev").addEventListener("click", () => { offset = Math.max(0, offset - 100); loadSaved(false, false); });
el("next").addEventListener("click", () => { offset += 100; loadSaved(false, false); });
el("logout").addEventListener("click", signOut);
el("login-logout").addEventListener("click", signOut);
el("template").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob(["game,set,number,name,finish,condition,language,location,quantity,costUsd\r\n"], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = "katia-count-template.csv"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

(async () => {
  try {
    const clerk = await loadClerk();
    if (!clerk.user) { show("login"); clerk.mountSignIn(el("signin"), { forceRedirectUrl: "/katia" }); return; }
    el("login-logout").hidden = false;
    const session = await json("/api/session");
    el("tenant").textContent = session.tenant || "Hekla workspace";
    show("app");
    await loadTransfers().catch(() => {});
    await loadSaved();
  } catch (error) {
    show("login");
    el("login-error").textContent = error.message || "Could not open Katia.";
  }
})();
