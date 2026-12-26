// Manual progress is a seller-confirmed snapshot. Stock and marketplace records are read-only here.
function openListingQueue(rows, scope) {
  const dialog = $("listing-dialog");
  const form = $("listing-card");
  const status = $("listing-status");
  const groups = new Map();
  for (const row of rows) {
    const available = row.listableQuantity ?? row.onHand;
    if (["Sold", "Skip"].includes(row.airtableStatus) || row.state !== "In hand" || available <= 0 || !row.finish || !row.condition ||
        !row.setLabel || !row.collectorNumber || !row.game || !row.language) continue;
    const fields = [row.name, row.game, row.setLabel, row.collectorNumber, row.finish, row.rarityNote, row.condition, row.language];
    const key = JSON.stringify(fields);
    const group = groups.get(key) || { key, row, quantity: 0 };
    group.quantity += available;
    groups.set(key, group);
  }
  const storageKey = key => JSON.stringify(["tcgplayer-listing-v1", scope, key]);
  const saved = key => JSON.parse(localStorage.getItem(storageKey(key)) || "{}");
  const skipped = new Set();
  let current, search, previous;
  const live = $("listing-live"), add = $("listing-add"), price = $("listing-price"), url = $("listing-url");
  const total = $("listing-total");
  function update() {
    const count = live.valueAsNumber + add.valueAsNumber;
    total.value = Number.isSafeInteger(count) && count >= 0 ? String(count) : "";
    add.max = String(Math.max(0, current.quantity - (live.valueAsNumber || 0)));
    const link = $("listing-product");
    const valid = /^https:\/\/(?:www\.)?tcgplayer\.com\/product\/\d+(?:[/?#]|$)/i.test(url.value);
    url.setCustomValidity(url.value && !valid ? "Enter a TCGplayer product URL." : "");
    link.hidden = !valid;
    if (valid) link.href = url.value;
    else link.removeAttribute("href");
  }
  function next() {
    try {
      current = Array.from(groups.values()).find(g => !skipped.has(g.key) && saved(g.key).live !== g.quantity);
      form.hidden = !current;
      if (!current) {
        status.textContent = "No more eligible cards in this filtered queue. Reopen to revisit skipped cards.";
        return;
      }
      previous = saved(current.key);
      const r = current.row;
      search = [r.name, r.setLabel, r.collectorNumber].join(" ");
      $("listing-name").textContent = r.name;
      $("listing-details").textContent = [r.game, r.setLabel, "#" + r.collectorNumber, r.finish, r.rarityNote, r.condition, r.language].filter(Boolean).join(" · ");
      status.textContent = current.quantity + " copies available to list. Verify the quantity already live in the Seller Portal.";
      live.value = previous.live ?? "";
      add.value = Math.max(0, current.quantity - (previous.live || 0));
      price.value = previous.price || r.marketPriceUsd || "";
      url.value = previous.url || "";
      update();
      $("listing-search").focus();
    } catch {
      form.hidden = true;
      status.textContent = "Saved listing progress could not be read in this browser.";
    }
  }
  async function copy(value) {
    if (!value) return;
    try { await navigator.clipboard.writeText(value); status.textContent = "Copied " + value; }
    catch { status.textContent = "Copy manually: " + value; }
  }
  $("listing-search").onclick = () => copy(search);
  $("listing-copy-price").onclick = () => copy(price.value);
  $("listing-copy-total").onclick = () => copy(total.value);
  form.oninput = event => {
    if (event.target === live) add.value = Math.max(0, current.quantity - live.valueAsNumber) || 0;
    update();
  };
  $("listing-skip").onclick = () => { skipped.add(current.key); next(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    if (Number(total.value) > current.quantity) {
      status.textContent = "The live total exceeds stock. Reconcile the marketplace quantity first.";
      return;
    }
    try {
      if (JSON.stringify(saved(current.key)) !== JSON.stringify(previous)) {
        next();
        status.textContent = "Progress changed in another tab. Review the refreshed queue.";
        return;
      }
      localStorage.setItem(storageKey(current.key), JSON.stringify({ live: Number(total.value), price: price.value, url: url.value }));
      next();
    } catch { status.textContent = "Progress could not be saved. Keep this card open."; }
  };
  dialog.showModal();
  next();
}
