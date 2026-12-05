"use strict";

const el = id => document.getElementById("katia-" + id);
const manual = el("manual");
const removeDialog = el("remove-dialog");
let removing = null;
let transferring = null, transfersEnabled = false;
const transferDialog = el("transfer-dialog");
let draft = [], pending = false, offset = 0, search = "", generation = 0;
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

function renderRows(target, rows, isDraft) {
  el(target).replaceChildren(...rows.map((row, i) => {
    const tr = document.createElement("tr");
    const cost = isDraft ? row.costUsd : money(row.costCents);
    const details = isDraft ? null : row.details;
    const displayName = row.name || details?.name;
    for (const [i, value] of [
      [displayName, row.game, row.set, "#" + row.number].filter(Boolean).join(" · "),
      row.location, [row.finish, row.condition, row.language].join(" · "), row.quantity, cost === "" ? "—" : "$" + cost,
      ...(!isDraft ? [details?.quote ? "$" + money(details.quote.cents) : "—"] : []),
    ].entries()) {
      const td = document.createElement("td");
      td.textContent = value;
      if (i === 0 && details) {
        const meta = document.createElement("small");
        meta.className = "katia-catalog-meta";
        meta.textContent = [row.name && row.name !== details.name ? "Catalog: " + details.name : "", details.setName, details.rarity, details.cardType, details.source].filter(Boolean).join(" · ");
        td.append(meta);
      }
      if (i === 5 && details?.quote) {
        const source = document.createElement("small");
        source.className = "katia-catalog-meta";
        source.textContent = [details.quote.source, details.quote.checkedAt.slice(0, 10)].join(" · ");
        td.append(source);
      }
      tr.append(td);
    }
    const actions = document.createElement("td");
    const button = action(isDraft ? "Remove" : "Recount", () => {
      if (pending) return;
      if (isDraft) { draft.splice(i, 1); renderDraft(); return; }
      for (const key of ["location", "game", "set", "number", "name", "finish", "condition", "language", "quantity"]) {
        manual.elements.namedItem(key).value = row[key];
      }
      manual.elements.namedItem("costUsd").value = cost;
      manual.elements.namedItem("quantity").focus();
    });
    const group = document.createElement("div");
    group.className = "katia-row-actions";
    group.append(button);
    if (!isDraft && row.key) group.append(action("Look up details", () => change(async () => {
      await enrichCounts([row.key]);
      await loadSaved();
    })));
    if (!isDraft && row.key && row.revision) {
      group.append(action("Remove", () => {
        if (pending || removeDialog.open) return;
        removing = row;
        removeDialog.returnValue = "cancel";
        el("remove-summary").textContent = `${row.name ? row.name + " · " : ""}${row.game} · ${row.set} #${row.number} · ${row.finish} · ${row.condition} · ${row.language} · ${row.location} (${row.quantity})`;
        removeDialog.showModal();
      }));
    }
    if (!isDraft && transfersEnabled && row.quantity > 0 && row.key && row.revision) {
      group.append(action("Send to Hekla", () => {
        if (pending || transferDialog.open) return;
        transferring = row;
        transferDialog.returnValue = "cancel";
        el("transfer-card").textContent = [displayName, row.game, row.set + " #" + row.number, row.finish, row.condition, row.language, row.location].filter(Boolean).join(" · ");
        el("transfer-qty").max = Math.min(250, row.quantity);
        el("transfer-qty").value = 1;
        transferDialog.showModal();
        el("transfer-qty").focus();
      }));
    }
    actions.append(group); tr.append(actions);
    return tr;
  }));
}

function renderDraft() {
  el("preview").hidden = !draft.length;
  el("batch-total").textContent = `${draft.length} rows · ${draft.reduce((n, r) => n + r.quantity, 0)} cards`;
  renderRows("draft", draft, true);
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

async function loadSaved(moveBackIfEmpty = false) {
  const version = ++generation;
  el("list-error").textContent = "";
  el("saved-status").textContent = "Loading private counts…";
  el("prev").disabled = true;
  el("next").disabled = true;
  try {
    const data = await json("/api/katia/counts?" + new URLSearchParams({ q: search, offset }));
    if (version !== generation) return;
    if (moveBackIfEmpty && !data.rows.length && offset > 0) {
      offset = Math.max(0, offset - 100);
      return loadSaved(true);
    }
    renderRows("saved", data.rows, false);
    el("saved-status").textContent = data.rows.length
      ? `Showing rows ${offset + 1}–${offset + data.rows.length}.`
      : search ? "No matching private counts." : "No private counts saved yet.";
    el("prev").disabled = offset === 0;
    el("next").disabled = !data.hasMore;
  } catch (error) {
    if (version !== generation) return;
    el("saved-status").textContent = "";
    renderRows("saved", [], false);
    el("list-error").textContent = error.message || "Could not load private counts.";
  }
}

manual.addEventListener("submit", event => {
  event.preventDefault();
  const row = Object.fromEntries(new FormData(manual));
  change(async () => {
    const result = await json("/api/katia/preview", "POST", { rows: [...draft, row] });
    draft = result.rows;
    renderDraft();
    for (const key of ["number", "name", "quantity", "costUsd"]) manual.elements.namedItem(key).value = "";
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
  search = ""; offset = 0; el("query").value = "";
  await loadSaved();
  if (Array.isArray(result.keys) && result.keys.length) {
    await enrichCounts(result.keys);
    await loadSaved();
  }
}));
el("clear").addEventListener("click", () => { if (!pending) { draft = []; renderDraft(); el("error").textContent = ""; } });
el("search").addEventListener("submit", event => { event.preventDefault(); search = el("query").value.trim(); offset = 0; loadSaved(); });
el("prev").addEventListener("click", () => { offset = Math.max(0, offset - 100); loadSaved(); });
el("next").addEventListener("click", () => { offset += 100; loadSaved(); });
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
