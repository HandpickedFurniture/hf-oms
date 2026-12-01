// Tracking dashboard (Handpicked staff only): Elite shipments and home trials against the delivery promise.
// Data: fn_oms_delivery_dashboard. The deviations are worked out in the database; this file only shows them.

const STAGE = { awaiting: "Waiting for pickup", picked: "With Elite", out: "Out for delivery", delivered: "Delivered", returned: "Returning", void: "Cancelled" };
const KIND = {
  slot_missed: "Missed customer time slot", slot_at_risk: "Time slot soon, not out for delivery",
  not_delivered: "Should have been delivered, still open", not_out: "Should be out for delivery, status does not show it",
  not_collected: "Not collected", returned: "Being returned",
  not_booked: "No AWB booked", ht_not_dispatched: "Home trial not dispatched", ht_not_delivered: "Home trial not delivered",
};
const KIND_ORDER = Object.keys(KIND);
const HT_LABEL = { new: "New", accepted: "Accepted", ready: "Accepted", dispatched: "Dispatched", delivered: "Delivered",
  oos: "Out of stock", damaged: "Damaged", issue: "Issue", returned: "Returned" };

// ---------------------------------------------------------------- customer time slot (used here and on order cards)
const todayDubai = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
export const slotText = (s) => (s?.date ? `${new Date(s.date + "T12:00:00+04:00").toLocaleDateString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "2-digit", month: "short" })}, ${s.from} to ${s.to}` : "");
export function slotFormHtml(slot, esc) {
  return `<form class="slot-form">
    <div class="row wrap"><label>Date <input type="date" name="date" required min="${todayDubai()}" value="${esc(slot?.date || "")}"></label>
    <label>From <input type="time" name="from" required value="${esc(slot?.from || "")}"></label>
    <label>To <input type="time" name="to" required value="${esc(slot?.to || "")}"></label></div>
    <input type="text" name="note" maxlength="200" placeholder="Note for the courier (optional)" value="${esc(slot?.note || "")}">
    <div class="row"><button class="btn primary">${slot ? "Change time slot" : "Save time slot"}</button>${slot ? '<button type="button" class="btn" data-slot-remove>Remove</button>' : ""}</div>
    <p class="muted small">Saving tells the Elite WhatsApp group (once the order has an AWB). Follow-ups are sent if the slot is at risk or missed.</p></form>`;
}
export function wireSlotForm(box, save) {
  const f = box.querySelector(".slot-form");
  if (!f) return;
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    if (v.to <= v.from) { alert("The end time must be later than the start time."); return; }
    if (confirm(`Save ${slotText(v)} and tell the Elite WhatsApp group?`)) save(v);
  };
  const rm = f.querySelector("[data-slot-remove]");
  if (rm) rm.onclick = () => { if (confirm("Remove the time slot? Elite is told if it was told before.")) save(null); };
}
export const slotSaved = (res, v) => (res?.unchanged ? "Nothing changed" : !v && !res?.told_elite ? "Time slot removed"
  : res?.told_elite ? (res.live ? "Saved. The Elite group is being told." : "Saved. The Elite message is waiting for you to send it.")
  : "Saved. The Elite group is told once the AWB exists.");

export function createDeliveries({ api, esc, errMsg, toast, root, openDrawer }) {
  // tile = the top filter (null shows the whole page); list = the chips above the shipment table
  const state = { data: null, tile: null, list: "open", q: "", page: "hf" };
  const TZ = "Asia/Dubai";
  const dayKey = (v) => (v ? new Date(v).toLocaleDateString("en-CA", { timeZone: TZ }) : "");
  const clock = (v) => new Date(v).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const when = (v) => (v ? new Date(v).toLocaleString("en-GB", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const date = (v) => (v ? new Date(v + (v.length === 10 ? "T12:00:00+04:00" : "")).toLocaleDateString("en-GB", { timeZone: TZ, weekday: "short", day: "2-digit", month: "short" }) : "–");
  const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+04:00`).getTime();
  const pct = (n, d) => (d ? Math.round((n / d) * 100) + "%" : "–");

  async function load(quiet) {
    try { state.data = await api.deliveries(); render(); return true; }
    catch (e) {
      if (!quiet) toast("Could not load tracking: " + errMsg(e), 4000);
      if (!state.data) root.innerHTML = `<p class="msg dl-pad">${esc(errMsg(e))}</p>`;
      return false;
    }
  }

  // Refresh button: ask for a new reading from Elite, then wait for it to arrive
  async function refreshNow(status) {
    let asked;
    try { asked = await api.deliveryRefresh(); }
    catch (e) { await load(true); toast("Could not ask Elite for new statuses: " + errMsg(e), 4500); return; }
    const before = state.data?.sync?.last_ok;
    if (!(await load())) return;
    const read = () => (state.data.sync?.last_ok ? clock(state.data.sync.last_ok) : "never");
    if (!asked.started) {
      toast(asked.reason === "closed" ? `Elite is read from 7 am to 11 pm. Showing the ${read()} reading.`
        : asked.reason === "recent" ? `Up to date: Elite was read at ${read()}, a few minutes ago.`
        : `Could not start a new reading. Showing the ${read()} reading.`, 4500);
      return;
    }
    status("Reading Elite…");
    toast("Reading the latest statuses from Elite. This can take a minute or two.", 5000);
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, api.pollMs || 6000));
      await load(true);
      if (state.data.sync?.last_ok !== before) { toast(`Elite statuses updated ${read()}`, 4000); return; }
      if (state.data.sync?.last_error) break;
    }
    toast(state.data.sync?.last_error ? "Elite could not be read: " + state.data.sync.last_error
      : "Elite is taking longer than usual. The page updates by itself.", 5000);
  }

  const rules = () => ({ t_collect_warn: "18:00", t_collect: "19:00", t_morning: "11:00", t_eod: "21:00", ...(state.data?.rules || {}) });
  const flagsByRef = () => {
    const m = new Map();
    (state.data.exceptions || []).forEach((x) => m.set(x.ref, [...(m.get(x.ref) || []), x]));
    return m;
  };
  const matches = (...v) => !state.q || v.join(" ").toLowerCase().includes(state.q);

  function statusBar() {
    const d = state.data, r = rules();
    const last = d.sync?.last_ok;
    const stale = !last || new Date(d.now) - new Date(last) > 45 * 60000;
    const night = stale && last && !d.sync.last_error;
    const mode = r.escalate_mode === "live" ? (r.elite_group_id ? "posting to the Elite group automatically" : "live, but the Elite group is not set up")
      : r.escalate_mode === "off" ? "switched off" : "preview only, nothing is posted by itself";
    return `<div class="dl-bar${stale && !night ? " bad" : last ? " ok" : ""}">
      <span>${last ? `Elite statuses read ${esc(when(last))}` : "Elite statuses have not been read yet"}${stale ? " · not fresh, so no new messages are prepared" : ""}</span>
      ${d.sync?.last_error ? `<span><b>Last read failed:</b> ${esc(d.sync.last_error)}</span>` : ""}
      <span>WhatsApp escalation: <b>${esc(mode)}</b></span>
      ${d.today_is_workday === false ? "<span><b>Today is not a delivery day</b></span>" : ""}
    </div>`;
  }

  function tiles() {
    const s = state.data.shipments, today = dayKey(state.data.now);
    const count = (f) => s.filter(f).length;
    const refs = new Set(state.data.exceptions.map((x) => x.ref));
    const t = [
      ["attention", "Needs attention", refs.size, "bad"],
      ["awaiting", STAGE.awaiting, count((x) => x.stage === "awaiting"), "tr-awaiting"],
      ["picked", STAGE.picked, count((x) => x.stage === "picked"), "tr-picked"],
      ["out", STAGE.out, count((x) => x.stage === "out"), "tr-out"],
      ["delivered", "Delivered today", count((x) => x.stage === "delivered" && dayKey(x.delivered_at) === today), "tr-delivered"],
      ["returned", STAGE.returned, count((x) => x.stage === "returned"), "tr-returned"],
    ];
    return `<div class="dl-tiles">${t.map(([k, label, n, cls]) =>
      `<button class="dl-tile ${cls}${k === "attention" && !n ? " calm" : ""}${state.tile === k ? " on" : ""}" data-tile="${k}" aria-pressed="${state.tile === k}"><span class="n">${n}</span><span>${esc(label)}</span></button>`).join("")}</div>`;
  }
  const TILE = { attention: "Needs attention", awaiting: STAGE.awaiting, picked: STAGE.picked, out: STAGE.out, delivered: "Delivered today", returned: STAGE.returned };

  function checkpoints() {
    const r = rules(), s = state.data.shipments.filter((x) => x.stage !== "void"), today = dayKey(state.data.now), now = new Date(state.data.now).getTime();
    const pickup = s.filter((x) => x.collect_day === today);
    const due = s.filter((x) => x.deliver_day === today);
    const items = [
      ["Collected today", r.t_collect, pickup.filter((x) => x.stage !== "awaiting").length, pickup.length, "booked for pickup today", "tr-picked"],
      ["Out or delivered", r.t_morning, due.filter((x) => x.stage === "delivered" || x.stage === "out" || dayKey(x.out_at) === today).length, due.length, "due for delivery today", "tr-out"],
      ["Delivered", r.t_eod, due.filter((x) => x.stage === "delivered").length, due.length, "due for delivery today", "tr-delivered"],
    ];
    return `<div class="dl-checks">${items.map(([label, t, done, total, what, cls]) => {
      const late = now >= at(today, t) && done < total, good = total && done === total;
      return `<div class="dl-check ${cls}${late ? " bad" : good ? " good" : ""}">
        <div class="h"><b>${esc(label)}</b><span>${late ? '<span class="chip over">Late</span> ' : good ? '<span class="chip done">Done</span> ' : ""}by ${esc(t)}</span></div>
        <div class="v">${done} <small>of ${total}</small></div>
        <div class="meter"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div>
        <div class="muted small">${esc(what)}</div></div>`;
    }).join("")}</div>`;
  }

  function deviations() {
    const ships = new Map(state.data.shipments.map((x) => [x.awb, x]));
    const list = state.data.exceptions.filter((x) => { const s = ships.get(x.ref) || {}; return matches(x.ref, x.label, x.detail, s.receiver || ""); });
    if (!list.length) return `<section class="dl-box"><h3>Deviations</h3><p class="muted">${state.q ? "Nothing matches the search." : "No deviations right now."}</p></section>`;
    const groups = KIND_ORDER.map((k) => [k, list.filter((x) => x.kind === k)]).filter(([, g]) => g.length);
    return `<section class="dl-box"><h3>Deviations <span class="count">${list.length}</span></h3>${groups.map(([k, g]) => `<div class="dl-group k-${k}">
      <h4><i class="dot"></i>${esc(KIND[k])} (${g.length})${g[0].to_role === "owner" ? ' <span class="chip">Handpicked only</span>' : ""}</h4>
      <div class="dl-scroll"><table class="dl-table"><tr><th>Shipment / order</th><th>Customer</th><th>Details</th><th>Due</th><th>Escalated</th></tr>
      ${g.map((x) => { const s = ships.get(x.ref); return `<tr class="tone"${s ? ` data-awb="${esc(x.ref)}" tabindex="0"` : ""}>
        <td><b>${esc(s ? x.ref : x.label || x.ref)}</b>${s ? `<br><span class="muted">${esc(x.label || "")}</span>` : ""}</td>
        <td>${esc(s?.receiver || "")}</td><td>${esc(x.detail)}</td><td>${esc(when(x.due_at))}</td>
        <td>${x.escalations ? `${x.escalations}× · ${esc(date(x.escalated_for))}` : "Not yet"}</td></tr>`; }).join("")}</table></div></div>`).join("")}</section>`;
  }

  function shipmentTable() {
    const flags = flagsByRef(), today = dayKey(state.data.now), r = rules(), now = new Date(state.data.now).getTime();
    // a search looks through every shipment, whatever chip is selected
    const f = state.tile || (state.q ? "all" : state.list);
    const list = state.data.shipments.filter((x) => (
      f === "all" ? true : f === "open" ? !["delivered", "void"].includes(x.stage) : f === "attention" ? flags.has(x.awb)
        : f === "delivered" ? x.stage === "delivered" && dayKey(x.delivered_at) === today : x.stage === f)
      && matches(x.awb, x.ref, x.receiver, x.destination, x.status));
    const chips = [["open", "Open"], ["attention", "Needs attention"], ["all", "All, last 14 days"], ["void", "Cancelled"]];
    return `<section class="dl-box"><h3>${state.tile ? esc(TILE[state.tile]) : "Elite shipments"} <span class="count">${list.length}</span></h3>
      ${state.tile || state.q ? "" : `<div class="dl-chips">${chips.map(([k, l]) => `<button data-list="${k}" class="${state.list === k ? "on" : ""}">${l}</button>`).join("")}</div>`}
      <div class="dl-scroll"><table class="dl-table"><tr><th>AWB / reference</th><th>Customer</th><th>Status</th><th>Booked</th><th>Picked up</th><th>Delivery due</th><th>Delivered</th></tr>
      ${list.map((x) => {
        const bad = flags.has(x.awb);
        const soon = !bad && x.stage === "awaiting" && x.collect_day === today && now >= at(today, r.t_collect_warn);
        return `<tr class="tone ${stageClass(x.stage)}" data-awb="${esc(x.awb)}" tabindex="0">
          <td><b>${esc(x.awb)}</b><br><span class="muted">${esc(x.ref)}</span></td>
          <td>${esc(x.receiver)}<br><span class="muted">${esc(x.destination)}</span></td>
          <td><span class="chip st ${stageClass(x.stage)} bg-bar">${esc(STAGE[x.stage] || x.stage)}</span>${bad ? flags.get(x.awb).map((d) => ` <span class="chip dev k-${esc(d.kind)}">${esc(KIND[d.kind] || d.kind)}</span>`).join("") : ""}${soon ? ' <span class="chip soon">Pickup due soon</span>' : ""}${x.slot_date ? ` <span class="chip ht">Slot ${esc(slotText(slotOf(x)))}</span>` : ""}
            ${x.problem && !["delivered", "void"].includes(x.stage) ? `<br><span class="chip problem">Elite note: ${esc(x.problem)}</span>` : ""}</td>
          <td>${esc(when(x.booked_at))}</td>
          <td>${x.picked_at ? esc(when(x.picked_at)) : x.stage === "void" ? "–" : `<span class="muted">due ${esc(date(x.collect_day))}</span>`}</td>
          <td>${x.stage === "void" ? "–" : esc(date(x.deliver_day))}</td><td>${esc(when(x.delivered_at))}</td></tr>`;
      }).join("") || '<tr><td colspan="7" class="muted">No shipments here.</td></tr>'}</table></div></section>`;
  }
  const slotOf = (x) => (x.slot_date ? { date: x.slot_date, from: x.slot_from, to: x.slot_to, note: x.slot_note } : null);
  const why = (x) => (x.owner_override === "other" ? "Marked not ours" : x.owner === "other" ? "Another client" : "Contents not matched");
  const unmatched = () => (state.data.others || []).filter((x) => !x.owner_override && x.owner !== "other" && !/void|cancel/i.test(x.status || ""));

  function pages() {
    const n = (state.data.others || []).length, u = unmatched().length;
    return `<div class="dl-chips dl-pages"><button data-page="hf" class="${state.page === "hf" ? "on" : ""}">Handpicked</button>
      <button data-page="other" class="${state.page === "other" ? "on" : ""}">Other shipments (${n})</button></div>
      ${state.page === "hf" && u ? `<div class="dl-bar bad"><span><b>${u} shipment${u > 1 ? "s" : ""}</b> could not be matched to your products and ${u > 1 ? "are" : "is"} not tracked. Check <b>Other shipments</b>.</span></div>` : ""}`;
  }

  function others() {
    const list = (state.data.others || []).filter((x) => matches(x.awb, x.ref, x.receiver, x.destination, x.goods, x.status));
    return `<section class="dl-box"><h3>Other shipments <span class="count">${list.length}</span></h3>
      <p class="muted small">On the same Elite account but not counted as Handpicked: they are left out of the dashboard and all messages. If one is yours, press This is ours.</p>
      <div class="dl-scroll"><table class="dl-table"><tr><th>AWB / reference</th><th>Customer</th><th>Contents</th><th>Elite status</th><th>Why it is here</th><th></th></tr>
      ${list.map((x) => `<tr><td><b>${esc(x.awb)}</b><br><span class="muted">${esc(x.ref)}</span></td><td>${esc(x.receiver)}<br><span class="muted">${esc(x.destination)}</span></td>
        <td>${esc(x.goods || "Not read")}</td><td>${esc(x.status || "–")}<br><span class="muted">${esc(date(x.booked_on))}</span></td>
        <td><span class="chip">${esc(why(x))}</span></td>
        <td><button class="btn small primary" data-own="${esc(x.awb)}" data-to="handpicked">This is ours</button>
          ${x.owner_override ? `<button class="btn small" data-own="${esc(x.awb)}" data-to="">Undo</button>` : ""}</td></tr>`).join("")
        || '<tr><td colspan="6" class="muted">Nothing here.</td></tr>'}</table></div></section>`;
  }

  function slots() {
    const today = dayKey(state.data.now);
    const list = state.data.shipments.filter((x) => x.slot_date && (x.slot_date >= today || !["delivered", "void"].includes(x.stage)) && matches(x.awb, x.ref, x.receiver))
      .sort((a, b) => (a.slot_date + a.slot_from).localeCompare(b.slot_date + b.slot_from));
    if (!list.length) return "";
    const flags = flagsByRef();
    return `<section class="dl-box"><h3>Customer time slots <span class="count">${list.length}</span></h3>
      <div class="dl-scroll"><table class="dl-table"><tr><th>Time slot</th><th>AWB / reference</th><th>Customer</th><th>Status</th></tr>
      ${list.map((x) => `<tr class="${(flags.get(x.awb) || []).some((f) => f.kind.startsWith("slot_")) ? "bad" : x.slot_date === today ? "warn" : ""}" data-awb="${esc(x.awb)}" tabindex="0">
        <td><b>${esc(slotText(slotOf(x)))}</b>${x.slot_note ? `<br><span class="muted">${esc(x.slot_note)}</span>` : ""}</td><td>${esc(x.awb)}<br><span class="muted">${esc(x.ref)}</span></td>
        <td>${esc(x.receiver)}<br><span class="muted">${esc(x.destination)}</span></td><td><span class="chip st ${stageClass(x.stage)} bg-bar">${esc(STAGE[x.stage] || x.stage)}</span></td></tr>`).join("")}</table></div></section>`;
  }

  const stageClass = (s) => "tr-" + (STAGE[s] ? s : "void");

  function homeTrials() {
    const flags = flagsByRef();
    const list = state.data.home_trials.filter((x) => matches(x.order_name, x.customer_name, x.city));
    const waiting = state.data.waiting_awb || [];
    return `<section class="dl-box"><h3>Home trials <span class="count">${list.length}</span></h3>
      <div class="dl-scroll"><table class="dl-table"><tr><th>Home trial</th><th>Customer</th><th>Status</th><th>Dispatch by</th><th>Last update</th></tr>
      ${list.map((x) => `<tr class="${flags.has(x.order_key) ? "bad" : ""}"><td><b>${esc(x.order_name)}</b></td><td>${esc(x.customer_name)}<br><span class="muted">${esc(x.city)}</span></td>
        <td><span class="chip st s-${esc(x.status === "ready" ? "accepted" : x.status)} bg-bar">${esc(HT_LABEL[x.status] || x.status)}</span></td><td>${esc(when(x.due_at))}</td><td>${esc(when(x.updated_at))}</td></tr>`).join("")
        || '<tr><td colspan="5" class="muted">No home trials in progress.</td></tr>'}</table></div>
      ${waiting.length ? `<h4>Courier orders still without an Elite AWB (${waiting.length})</h4><div class="dl-scroll"><table class="dl-table"><tr><th>Order</th><th>Customer</th><th>Warehouse status</th><th>Dispatch by</th></tr>
        ${waiting.map((x) => `<tr class="${flags.has(x.order_key) ? "bad" : ""}"><td><b>${esc(x.order_name)}</b></td><td>${esc(x.customer_name)}<br><span class="muted">${esc(x.city)}</span></td><td>${esc(HT_LABEL[x.status] || x.status)}</td><td>${esc(when(x.due_at))}</td></tr>`).join("")}</table></div>` : ""}</section>`;
  }

  function performance() {
    const r = rules(), s = state.data.shipments.filter((x) => x.stage !== "void"), today = dayKey(state.data.now), now = new Date(state.data.now).getTime();
    const days = [...new Set(s.flatMap((x) => [x.collect_day, x.deliver_day]))].filter((d) => d <= today).sort().reverse().slice(0, 12);
    return `<section class="dl-box"><h3>On-time record by day</h3><p class="muted small">Counts shipments booked in the last 14 days, plus any older ones still open.</p>
      <div class="dl-scroll"><table class="dl-table num"><tr><th>Day</th><th>Pickups due</th><th>Collected by ${esc(r.t_collect)}</th><th>Deliveries due</th><th>Delivered that day</th><th>Delivered later</th><th>Still open</th></tr>
      ${days.map((d) => {
        const p = s.filter((x) => x.collect_day === d), q = s.filter((x) => x.deliver_day === d);
        const onTime = p.filter((x) => x.picked_at && new Date(x.picked_at).getTime() <= at(d, r.t_collect)).length;
        const same = q.filter((x) => x.delivered_at && dayKey(x.delivered_at) <= d).length;
        const later = q.filter((x) => x.delivered_at && dayKey(x.delivered_at) > d).length;
        const open = q.filter((x) => x.stage !== "delivered").length;
        const pickupSettled = now >= at(d, r.t_collect);
        // a day still running is only coloured once everything due that day is done
        const score = (n, total) => `<span class="score ${n === total ? "good" : n / total >= 0.7 ? "fair" : "poor"}">${n} · ${pct(n, total)}</span>`;
        return `<tr><td>${esc(date(d))}${d === today ? " (today)" : ""}</td><td>${p.length}</td><td>${p.length && pickupSettled ? score(onTime, p.length) : "–"}</td>
          <td>${q.length}</td><td>${q.length ? (d < today || same === q.length ? score(same, q.length) : `${same} · ${pct(same, q.length)}`) : "–"}</td><td>${later}</td><td>${open}</td></tr>`;
      }).join("")}</table></div></section>`;
  }

  function messages() {
    const list = state.data.messages, group = !!rules().elite_group_id;
    const word = { preview: "Preview, not sent", pending: "Waiting to be sent", sending: "Sending", sent: "Sent", failed: "Failed", discarded: "Discarded", expired: "Expired, not sent" };
    return `<section class="dl-box"><h3>Escalation messages</h3>
      ${group ? "" : '<p class="muted small">The Elite WhatsApp group is not set up yet, so messages for Elite cannot be sent.</p>'}
      ${list.map((m, i) => `<details class="dl-msg"${i === 0 && m.status === "preview" ? " open" : ""}>
        <summary><b>${m.to_role === "elite_group" ? "To the Elite group" : "To Handpicked"}</b> · ${esc(when(m.created_at))} · <span class="chip msg-${esc(m.status)}">${esc(word[m.status] || m.status)}</span></summary>
        <pre>${esc(m.body)}</pre>${m.error ? `<p class="msg">${esc(m.error)}</p>` : ""}
        ${["preview", "failed"].includes(m.status) ? `<div class="row"><button class="btn primary small" data-send="${m.id}"${m.to_role === "elite_group" && !group ? " disabled" : ""}>Send on WhatsApp</button>
          <button class="btn small" data-discard="${m.id}">Discard</button></div>` : ""}</details>`).join("") || '<p class="muted">No messages yet.</p>'}</section>`;
  }

  function render() {
    if (!state.data) { root.innerHTML = '<p class="muted dl-pad">Loading tracking…</p>'; return; }
    const open = [...root.querySelectorAll("details.dl-msg")].map((d) => d.open);
    // a selected tile shows only its list, directly under the tiles; a search brings the matching lists to the top
    const body = () => state.tile ? `<div class="dl-showing"><span>Showing only <b>${esc(TILE[state.tile])}</b></span><button class="btn small" data-clear>Show everything</button></div>`
        + (state.tile === "attention" ? deviations() : shipmentTable())
      : state.q ? shipmentTable() + deviations() + homeTrials()
      : checkpoints() + slots() + deviations() + shipmentTable() + homeTrials() + performance() + messages();
    root.innerHTML = statusBar() + pages() + (state.page === "other" ? others() : tiles() + body());
    root.querySelectorAll("details.dl-msg").forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
  }

  // on a short screen the filtered list would start out of sight: bring it up under the top bar
  function reveal() {
    const el = root.querySelector(".dl-showing");
    if (!el) return;
    const head = document.querySelector(".topbar")?.offsetHeight || 0, y = el.getBoundingClientRect().top;
    if (y > innerHeight * 0.55 || y < head) window.scrollBy({ top: y - head - 8, behavior: "smooth" });
  }

  function showShipment(awb) {
    const s = state.data.shipments.find((x) => x.awb === awb);
    if (!s) return;
    const flags = flagsByRef().get(awb) || [];
    const box = openDrawer(`${esc(s.awb)} <span class="chip st ${stageClass(s.stage)} bg-bar">${esc(STAGE[s.stage] || s.stage)}</span>`, `${s.ref} · Elite`,
      `${flags.length ? `<div class="section"><h4>Deviations</h4>${flags.map((x) => `<div class="note-box"><b>${esc(KIND[x.kind] || x.kind)}</b> · ${esc(x.detail)}</div>`).join("")}</div>` : ""}
      <div class="section"><h4>Shipment</h4><dl class="kv"><dt>Customer</dt><dd>${esc(s.receiver)}</dd><dt>City</dt><dd>${esc(s.destination)}</dd><dt>Payment</dt><dd>${esc(s.pay_mode)}</dd>
        <dt>Elite status</dt><dd>${esc(s.status || "–")}</dd><dt>Pickup due</dt><dd>${esc(date(s.collect_day))}</dd><dt>Delivery due</dt><dd>${esc(date(s.deliver_day))}</dd>
        ${s.rescheduled_to ? `<dt>Rescheduled to</dt><dd>${esc(date(s.rescheduled_to))}</dd>` : ""}<dt>Attempts</dt><dd>${esc(s.attempts || 0)}</dd><dt>Contents</dt><dd>${esc(s.goods || "–")}</dd></dl></div>
      <div class="section"><h4>Customer time slot</h4>${slotOf(s) ? `<p><b>${esc(slotText(slotOf(s)))}</b></p>` : ""}
        ${["delivered", "void"].includes(s.stage) ? (slotOf(s) ? "" : '<p class="muted">Not needed any more.</p>') : slotFormHtml(slotOf(s), esc)}</div>
      <div class="section"><h4>History from Elite</h4><ul class="timeline">${(s.events || []).slice().reverse().map((e) =>
        `<li><div class="who">${esc(when(e.at))}${e.branch ? " · " + esc(e.branch) : ""}</div><div>${esc(e.text)}</div></li>`).join("") || "<li>No history read yet.</li>"}</ul></div>
      <div class="section"><button class="btn small" data-notours>Not our shipment</button></div>`);
    wireSlotForm(box, async (v) => {
      try { const res = await api.setSlot(null, s.awb, v); toast(slotSaved(res, v), 4000); await load(true); showShipment(awb); }
      catch (e) { toast(errMsg(e), 4000); }
    });
    box.querySelector("[data-notours]").onclick = async () => {
      if (!confirm(`Move ${s.awb} to Other shipments? It will no longer be tracked or reported.`)) return;
      try { await api.setOwner(s.awb, "other"); toast("Moved to Other shipments"); box.dataset.dirty = ""; document.querySelector("#closeDrawer").click(); await load(true); }
      catch (e) { toast(errMsg(e), 4000); }
    };
  }

  root.addEventListener("click", async (e) => {
    const page = e.target.closest("[data-page]");
    if (page) { state.page = page.dataset.page; render(); return; }
    const own = e.target.closest("[data-own]");
    if (own) {
      try { await api.setOwner(own.dataset.own, own.dataset.to || null); toast(own.dataset.to ? "Now tracked as Handpicked" : "Back to automatic"); await load(true); }
      catch (err) { toast(errMsg(err), 4000); }
      return;
    }
    const tile = e.target.closest("[data-tile]");
    if (tile) { state.tile = state.tile === tile.dataset.tile ? null : tile.dataset.tile; render(); reveal(); return; }
    if (e.target.closest("[data-clear]")) { state.tile = null; render(); return; }
    const chip = e.target.closest("[data-list]");
    if (chip) { state.list = chip.dataset.list; render(); return; }
    const send = e.target.closest("[data-send]"), drop = e.target.closest("[data-discard]");
    if (send || drop) {
      if (send && !confirm("Send this message on WhatsApp now?")) return;
      try {
        await api.deliveryMessage(Number((send || drop).dataset[send ? "send" : "discard"]), send ? "send" : "discard");
        toast(send ? "Queued: it goes out within 2 minutes" : "Discarded");
        await load(true);
      } catch (err) { toast(errMsg(err), 4000); }
      return;
    }
    const row = e.target.closest("tr[data-awb]");
    if (row) showShipment(row.dataset.awb);
  });
  root.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("tr[data-awb]")) showShipment(e.target.dataset.awb); });

  return { load, refreshNow, search(q) { state.q = q.trim().toLowerCase(); if (state.data) render(); } };
}

// ---------------------------------------------------------------- demo data (no network)
export function demoDeliveries() {
  const H = 36e5, D = 864e5;
  const key = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "Asia/Dubai" });
  const at = (offset, hhmm) => new Date(`${key(Date.now() + offset * D)}T${hhmm}:00+04:00`).toISOString();
  const day = (offset) => key(Date.now() + offset * D);
  let n = 0;
  const ship = (stage, bookedOffset, extra = {}) => {
    const i = n++, awb = String(1190000100 + i);
    const names = ["Sara K.", "Omar A.", "Rema T.", "Priya M.", "John D.", "Fatima R.", "Ali H.", "Nadia S.", "Mark P.", "Aisha B."];
    const booked = at(bookedOffset, "11:20"), picked = stage === "awaiting" || stage === "void" ? null : at(bookedOffset, i % 3 ? "18:50" : "20:55");
    const s = { awb, ref: i % 3 ? `BB-S1-300008${88000 + i}` : `HF-${1040 + i}`, receiver: names[i % names.length], destination: ["DUBAI", "ABU DHABI", "SHARJAH"][i % 3],
      pay_mode: "PREPAID", goods: "HF2130CG1522 x 1", stage, status: STAGE[stage], booked_at: booked, picked_at: picked, collect_day: day(bookedOffset), deliver_day: day(bookedOffset + 1),
      out_at: ["out", "delivered"].includes(stage) ? at(bookedOffset + 1, "08:40") : null,
      delivered_at: stage === "delivered" ? at(bookedOffset + 1, "13:10") : null, attempts: ["out", "delivered"].includes(stage) ? 1 : 0, ...extra };
    s.events = [["Shipment Information Received", s.booked_at], ["Shipment Picked Up", s.picked_at], ["With Delivery Courier", s.out_at], ["Delivered", s.delivered_at]]
      .filter(([, t]) => t).map(([text, t]) => ({ at: t, text, branch: "DIC" }));
    if (s.problem) s.events.push({ at: at(-1, "16:30"), text: s.problem, branch: "DIC" });
    return s;
  };
  const shipments = [ship("awaiting", 0), ship("awaiting", 0), ship("awaiting", -3), ship("picked", -1), ship("out", -1), ship("out", -2, { problem: "No Response", attempts: 2 }),
    ship("delivered", -1), ship("delivered", -1), ship("delivered", -2), ship("delivered", -2), ship("delivered", -3), ship("void", -2), ship("picked", 0), ship("returned", -6)];
  Object.assign(shipments[3], { slot_date: day(1), slot_from: "14:00", slot_to: "17:00", slot_note: "Call before arriving" });
  const others = [
    { awb: "1190000200", ref: "C-0064 | TRNS-00000", receiver: "Sample Person", destination: "DUBAI", status: "Delivered", booked_on: day(-4), goods: "Grip bottle 8g", owner: "other", owner_override: null },
    { awb: "1190000201", ref: "Sample-01122026", receiver: "Sample Buyer", destination: "SHARJAH", status: "Arrived Facility", booked_on: day(-1), goods: "HP-02 - 3", owner: "unconfirmed", owner_override: null },
  ];
  const exc = (kind, s, detail, to_role = "elite_group") => ({ kind, ref: s.awb || s.order_key, label: s.ref || s.order_name, detail, to_role,
    due_at: at(-1, "19:00"), escalations: 1, escalated_for: day(0) });
  const trials = [
    { order_key: "demo:HT-1", order_name: "HT-261201-01", customer_name: "Layla N.", city: "Dubai", status: "accepted", due_at: at(-1, "18:00"), updated_at: at(-1, "12:00") },
    { order_key: "demo:HT-2", order_name: "HT-261201-02", customer_name: "Chris W.", city: "Dubai", status: "dispatched", due_at: at(0, "18:00"), updated_at: at(0, "15:10") },
  ];
  const body = `Handpicked Furniture - delivery follow-up (sample)\n\n*Not collected (1)*\n- AWB ${shipments[2].awb} | ${shipments[2].ref} | SHARJAH | booked ${day(-3)}\n\nPlease check these and share an update. (Automated message)`;
  const messages = [{ id: 1, created_at: new Date(Date.now() - H).toISOString(), to_role: "elite_group", status: "preview", body }];
  let lastRead = Date.now() - 6 * 60000;
  const data = () => ({ now: new Date().toISOString(), sync: { last_ok: new Date(lastRead).toISOString() }, today_is_workday: true,
    rules: { escalate_mode: "preview", elite_group_id: "", t_collect_warn: "18:00", t_collect: "19:00", t_morning: "11:00", t_eod: "21:00" },
    shipments, others, messages, home_trials: trials, waiting_awb: [],
    exceptions: [exc("not_collected", shipments[2], `SHARJAH | pickup was due ${day(-3)}`), exc("not_delivered", shipments[5], "SHARJAH | 2 attempt(s) | last: No Response"),
      exc("returned", shipments[13], "DUBAI | Shipment return to shipper"), exc("ht_not_dispatched", trials[0], "Dubai | home trial | warehouse status accepted", "owner")] });
  return {
    pollMs: 700,
    async deliveries() { return data(); },
    async deliveryRefresh() {
      if (Date.now() - lastRead < 3 * 60000) return { started: false, reason: "recent" };
      setTimeout(() => (lastRead = Date.now()), 1500);
      return { started: true };
    },
    async deliveryMessage(id, action) { messages.find((m) => m.id === id).status = action === "send" ? "pending" : "discarded"; },
    async setSlot(key, awb, v) { Object.assign(shipments.find((s) => s.awb === awb), { slot_date: v?.date || null, slot_from: v?.from, slot_to: v?.to, slot_note: v?.note }); return { ok: true, told_elite: true, live: true }; },
    async setOwner(awb, to) {
      const i = others.findIndex((x) => x.awb === awb), j = shipments.findIndex((x) => x.awb === awb);
      if (to === "handpicked" && i >= 0) { const [x] = others.splice(i, 1); shipments.push({ ...x, stage: "picked", booked_at: new Date(Date.now() - D).toISOString(), collect_day: day(-1), deliver_day: day(0), events: [] }); }
      if (to === "other" && j >= 0) { const [x] = shipments.splice(j, 1); others.push({ ...x, owner: "handpicked", owner_override: "other", booked_on: day(-1) }); }
    },
  };
}
