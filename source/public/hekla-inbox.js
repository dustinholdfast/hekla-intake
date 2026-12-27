"use strict";

(() => {
  const el = key => document.getElementById("katia-inbox-" + key);
  const route = "/api/hekla/katia-inbox";
  const panel = el("panel");
  const app = document.getElementById("app-view");
  let busy = false, started = false, current = 0;
  const button = (label, callback) => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "ghost tiny";
    control.textContent = label;
    control.addEventListener("click",callback);
    return control;
  };
  const load = async () => {
    const request = ++current;
    const { response,data } = await api(route);
    if (request !== current) return;
    if ([401,403,404].includes(response.status)) { panel.hidden = true; return; }
    panel.hidden = false;
    if (!response.ok) throw new Error(data.error || "Transfers could not be loaded.");
    el("rows").replaceChildren(...data.transfers.map(t => {
      const line = document.createElement("li");
      const label = [t.card.name || t.card.details?.name, t.card.game, t.card.set + " #" + t.card.number,
        t.card.finish, t.card.condition, t.card.language, t.qty + " copies"].filter(Boolean).join(" · ");
      line.textContent = label + " ";
      if (t.state === "review") {
        line.append(button("Add to Waitlist",() => act(t.id,"admit","Add " + label + " to Waiting to list? This will not publish a listing.")),
          " ",button("Return to Katia",() => act(t.id,"return","Return " + label + " to the original Katia location?")));
      } else {
        line.append("Admission unverified. ",button("Check Waitlist",() => act(t.id,"check")));
      }
      return line;
    }));
  };
  const failed = error => { el("status").textContent = error.message || "Could not check the transfer."; };
  const act = async (id, action, question) => {
    if (busy || (question && !window.confirm(question))) return;
    busy = true;
    el("status").textContent = "Working…";
    try {
      const { response,data } = await api(route + "/" + id + "/" + action, {method:"POST",body:"{}"});
      if (!response.ok) throw new Error(data.error || "Could not complete the transfer.");
      el("status").textContent = action === "return" ? "Returned to Katia." : "Added to Waiting to list. No listing was published.";
      if (action !== "return") document.getElementById("refresh").click();
    } catch (error) { failed(error); }
    finally { await load().catch(() => {}); busy = false; }
  };
  el("refresh").addEventListener("click", () => { if (!busy) load().catch(failed); });
  const start = () => { if (!started && !app.hidden) { started = true; load().catch(failed); } };
  new MutationObserver(start).observe(app,{attributes:true,attributeFilter:["hidden"]});
  start();
})();
