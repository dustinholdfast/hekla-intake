// Marketplace export dialog. Uses state, $, api, shownCards and refreshAll from app.js / session.js.
// Flow: pick which cards → check eligibility (read-only) → review → approve → list.

const EXPORT_PAGE = 15;
const EXPORT_MAX = 200;
const marketExport = { platform: "cardtrader", label: "CardTrader", rows: [], canSend: false, busy: false };

document.addEventListener("DOMContentLoaded", () => {
  $("ct-export").addEventListener("click", () => openExport("cardtrader"));
  $("mp-export").addEventListener("click", () => openExport("misprint"));
  $("ct-check").addEventListener("click", checkExport);
  $("ct-send").addEventListener("click", sendExport);
  $("ct-close").addEventListener("click", () => $("ct-dialog").close());
  $("ct-body").addEventListener("change", updateSendButton);
});

function exportCandidates() {
  const shown = shownCards().filter((card) => card.status === "Waitlist" || (marketExport.platform === "misprint" && card.status === "Listed"));
  return { shown, list: shown.filter((card) => card.recommendation === "List") };
}

function openExport(platform) {
  if (marketExport.busy) return;
  marketExport.platform = platform;
  marketExport.label = platform === "misprint" ? "Misprint" : "CardTrader";
  $("export-title").textContent = "Export to " + marketExport.label;
  $("export-match").textContent = platform === "misprint" ? "Set / number" : "On CardTrader";
  $("ct-check").textContent = platform === "misprint" ? "Check for Misprint" : "Check against CardTrader";
  const { shown, list } = exportCandidates();
  marketExport.rows = [];
  marketExport.canSend = false;
  $("ct-intro").textContent = `Lists ${state.game} ${state.status} cards on your ${marketExport.label} account at their market price. Nothing is listed until you review the check and approve it.`;
  $("ct-scope-list").textContent = `Recommended List (${list.length})`;
  $("ct-scope-shown").textContent = `All ${shown.length} shown in the queue${state.search.trim() ? " for this search" : ""}`;
  const pick = list.length ? "list" : "shown";
  document.querySelectorAll("input[name=ctScope]").forEach((input) => { input.checked = input.value === pick; });
  $("ct-error").textContent = "";
  $("ct-result").textContent = "";
  $("ct-check").disabled = shown.length === 0;
  renderExportRows();
  $("ct-dialog").showModal();
}

function chosenCards() {
  const { shown, list } = exportCandidates();
  const scope = document.querySelector("input[name=ctScope]:checked")?.value;
  return scope === "list" ? list : shown;
}

async function checkExport() {
  if (marketExport.busy) return;
  const cards = chosenCards();
  $("ct-error").textContent = "";
  $("ct-result").textContent = "";
  if (cards.length === 0) { $("ct-error").textContent = "No cards to check."; return; }
  if (cards.length > EXPORT_MAX) { $("ct-error").textContent = `That is ${cards.length} cards. Narrow the search to ${EXPORT_MAX} or fewer.`; return; }
  marketExport.busy = true;
  marketExport.rows = [];
  const button = $("ct-check");
  button.disabled = true;
  try {
    for (let offset = 0; offset < cards.length; offset += EXPORT_PAGE) {
      button.textContent = `Checking ${offset}/${cards.length}…`;
      const page = cards.slice(offset, offset + EXPORT_PAGE);
      const { response, data } = await api(`/api/export/${marketExport.platform}/preview`, { method: "POST", body: JSON.stringify({ recordIds: page.map((card) => card.id) }) });
      if (!response.ok) throw new Error(data.error || "Could not check these cards.");
      marketExport.canSend = Boolean(data.canSend);
      for (const row of data.rows || []) marketExport.rows.push({ ...row, card: page.find((card) => card.id === row.id), checked: row.ready });
      renderExportRows();
    }
    const ready = marketExport.rows.filter((row) => row.ready).length;
    $("ct-result").textContent = `${ready} of ${marketExport.rows.length} can be listed.${marketExport.canSend ? "" : " Only an organization admin can list them."}`;
  } catch (error) {
    $("ct-error").textContent = error.message || String(error);
  } finally {
    marketExport.busy = false;
    button.disabled = false;
    button.textContent = marketExport.platform === "misprint" ? "Check for Misprint" : "Check against CardTrader";
    updateSendButton();
  }
}

function readFinishLabel(value) {
  const text = (value || "").trim();
  if (!text) return "—";
  const lower = text.toLowerCase();
  if (lower === "normal" || lower === "regular") return "Regular";
  return text;
}

function renderExportRows() {
  const money = (value) => (typeof value === "number" ? `$${value.toFixed(2)}` : "—");
  const cell = (text, className) => { const td = document.createElement("td"); td.textContent = text; if (className) td.className = className; return td; };
  $("ct-body").replaceChildren(...marketExport.rows.map((row) => {
    const tr = document.createElement("tr");
    const pick = document.createElement("td");
    if (row.ready && !row.done) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = row.checked;
      box.dataset.id = row.id;
      box.setAttribute("aria-label", `List ${row.name}`);
      pick.append(box);
    }
    const card = row.card || {};
    const label = [card.setIdentifier || card.setNumber, card.collectorNumber, row.name].filter(Boolean).join(" · ");
    tr.append(
      pick,
      cell(label),
      cell(row.ready ? (row.cardTraderName ?? [row.listing.set, row.listing.collector_number].join(" / ")) : "—"),
      cell(row.ready ? row.condition : card.condition || "—"),
      cell(card.finish ? readFinishLabel(card.finish) : (row.ready ? (row.foil ? "Foil" : "Regular") : "—")),
      cell(String(row.ready ? row.quantity : card.qty ?? "—")),
      cell(money(row.ready ? row.price : card.marketPriceUsd)),
      cell(row.note || (row.ready ? "Ready" : row.reason), row.done === "listed" ? "flash" : row.ready && !row.note ? "" : "warn"),
    );
    return tr;
  }));
  updateSendButton();
}

function selectedRows() {
  const picked = new Set([...document.querySelectorAll("#ct-body input[type=checkbox]:checked")].map((box) => box.dataset.id));
  return marketExport.rows.filter((row) => row.ready && !row.done && picked.has(row.id));
}

function updateSendButton() {
  const rows = selectedRows();
  const total = rows.reduce((sum, row) => sum + row.price * row.quantity, 0);
  const button = $("ct-send");
  button.disabled = marketExport.busy || !marketExport.canSend || rows.length === 0;
  button.textContent = rows.length ? `List ${rows.length} card${rows.length === 1 ? "" : "s"} on ${marketExport.label} ($${total.toFixed(2)})` : "List on " + marketExport.label;
}

async function sendExport() {
  const rows = selectedRows();
  if (marketExport.busy || rows.length === 0) return;
  const total = rows.reduce((sum, row) => sum + row.price * row.quantity, 0);
  if (!window.confirm(`Put ${rows.length} card${rows.length === 1 ? "" : "s"} up for sale on ${marketExport.label}, $${total.toFixed(2)} in total at the prices shown?`)) return;
  // Remember the choices, so a re-render keeps unticked rows unticked.
  const picked = new Set(rows.map((row) => row.id));
  for (const row of marketExport.rows) row.checked = picked.has(row.id);
  marketExport.busy = true;
  $("ct-error").textContent = "";
  updateSendButton();
  let listed = 0, failed = 0;
  try {
    for (let offset = 0; offset < rows.length; offset += EXPORT_PAGE) {
      $("ct-result").textContent = `Listing ${offset}/${rows.length}…`;
      const page = rows.slice(offset, offset + EXPORT_PAGE);
      const { response, data } = await api(`/api/export/${marketExport.platform}/send`, { method: "POST", body: JSON.stringify({ recordIds: page.map((row) => row.id) }) });
      if (!response.ok) throw new Error(data.error || "Could not list these cards.");
      for (const result of data.results || []) {
        const row = marketExport.rows.find((item) => item.id === result.id);
        if (!row) continue;
        if (result.listed) { listed++; row.done = "listed"; row.note = result.warning || `Listed (${result.listingId})`; }
        else { failed++; row.done = "failed"; row.note = result.reason || "Not listed."; }
      }
      renderExportRows();
    }
    $("ct-result").textContent = `Listed ${listed} card${listed === 1 ? "" : "s"} on ${marketExport.label}${failed ? ` · ${failed} not listed, see the Check column` : ""}.`;
  } catch (error) {
    $("ct-error").textContent = `${error.message || error} Listed ${listed} before stopping.`;
  } finally {
    marketExport.busy = false;
    renderExportRows();
    if (listed) await refreshAll(); // listed cards have moved from Waitlist to Listed
  }
}
