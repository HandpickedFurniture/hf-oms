// Deliveries dashboard (Handpicked staff only): Elite shipments and home trials against the delivery promise.
// Data: fn_oms_delivery_dashboard. The deviations are worked out in the database; this file only shows them.

const STAGE = { awaiting: "Waiting for pickup", picked: "With Elite", out: "Out for delivery", delivered: "Delivered", returned: "Returning", void: "Cancelled" };
const KIND = {
  not_collected: "Not collected", not_out: "Not out for delivery", not_delivered: "Not delivered on the due day", returned: "Being returned",
  not_booked: "No AWB booked", ht_not_dispatched: "Home trial not dispatched", ht_not_delivered: "Home trial not delivered",
};
const KIND_ORDER = Object.keys(KIND);
const HT_LABEL = { new: "New", accepted: "Accepted", ready: "Ready", dispatched: "Dispatched", delivered: "Delivered",
  oos: "Out of stock", damaged: "Damaged", issue: "Issue", returned: "Returned" };

export function createDeliveries({ api, esc, errMsg, toast, root, openDrawer }) {
  const state = { data: null, filter: "open", q: "" };
  const TZ = "Asia/Dubai";
  const dayKey = (v) => (v ? new Date(v).toLocaleDateString("en-CA", { timeZone: TZ }) : "");
  const clock = (v) => new Date(v).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const when = (v) => (v ? new Date(v).toLocaleString("en-GB", { timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "–");
  const date = (v) => (v ? new Date(v + (v.length === 10 ? "T12:00:00+04:00" : "")).toLocaleDateString("en-GB", { timeZone: TZ, weekday: "short", day: "2-digit", month: "short" }) : "–");
  const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+04:00`).getTime();
  const pct = (n, d) => (d ? Math.round((n / d) * 100) + "%" : "–");

  async function load(quiet) {
    try { state.data = await api.deliveries(); render(); }
    catch (e) {
      if (!quiet) toast("Could not load deliveries: " + errMsg(e), 4000);
      if (!state.data) root.innerHTML = `<p class="msg dl-pad">${esc(errMsg(e))}</p>`;
    }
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
    return `<div class="dl-bar${stale && !night ? " bad" : ""}">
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
      ["awaiting", STAGE.awaiting, count((x) => x.stage === "awaiting"), "s-ready"],
      ["picked", STAGE.picked, count((x) => x.stage === "picked"), "s-accepted"],
      ["out", STAGE.out, count((x) => x.stage === "out"), "s-dispatched"],
      ["delivered", "Delivered today", count((x) => x.stage === "delivered" && dayKey(x.delivered_at) === today), "s-delivered"],
      ["returned", STAGE.returned, count((x) => x.stage === "returned"), "s-returned"],
    ];
    return `<div class="dl-tiles">${t.map(([k, label, n, cls]) =>
      `<button class="dl-tile ${cls}${k === "attention" && !n ? " calm" : ""}${state.filter === k ? " on" : ""}" data-filter="${k}"><span class="n">${n}</span><span>${esc(label)}</span></button>`).join("")}</div>`;
  }

  function checkpoints() {
    const r = rules(), s = state.data.shipments.filter((x) => x.stage !== "void"), today = dayKey(state.data.now), now = new Date(state.data.now).getTime();
    const pickup = s.filter((x) => x.collect_day === today);
    const due = s.filter((x) => x.deliver_day === today);
    const items = [
      ["Collected today", r.t_collect, pickup.filter((x) => x.stage !== "awaiting").length, pickup.length, "booked for pickup today"],
      ["Out or delivered", r.t_morning, due.filter((x) => x.stage === "delivered" || x.stage === "out" || dayKey(x.out_at) === today).length, due.length, "due for delivery today"],
      ["Delivered", r.t_eod, due.filter((x) => x.stage === "delivered").length, due.length, "due for delivery today"],
    ];
    return `<div class="dl-checks">${items.map(([label, t, done, total, what]) => {
      const late = now >= at(today, t) && done < total;
      return `<div class="dl-check${late ? " bad" : total && done === total ? " good" : ""}">
        <div class="h"><b>${esc(label)}</b><span>by ${esc(t)}</span></div>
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
    return `<section class="dl-box"><h3>Deviations <span class="count">${list.length}</span></h3>${groups.map(([k, g]) => `
      <h4>${esc(KIND[k])} (${g.length})${g[0].to_role === "owner" ? ' <span class="chip">Handpicked only</span>' : ""}</h4>
      <div class="dl-scroll"><table class="dl-table"><tr><th>Shipment / order</th><th>Customer</th><th>Details</th><th>Due</th><th>Escalated</th></tr>
      ${g.map((x) => { const s = ships.get(x.ref); return `<tr class="bad"${s ? ` data-awb="${esc(x.ref)}" tabindex="0"` : ""}>
        <td><b>${esc(s ? x.ref : x.label || x.ref)}</b>${s ? `<br><span class="muted">${esc(x.label || "")}</span>` : ""}</td>
        <td>${esc(s?.receiver || "")}</td><td>${esc(x.detail)}</td><td>${esc(when(x.due_at))}</td>
        <td>${x.escalations ? `${x.escalations}× · ${esc(date(x.escalated_for))}` : "Not yet"}</td></tr>`; }).join("")}</table></div>`).join("")}</section>`;
  }

  function shipmentTable() {
    const flags = flagsByRef(), today = dayKey(state.data.now), r = rules(), now = new Date(state.data.now).getTime(), f = state.filter;
    const list = state.data.shipments.filter((x) => (
      f === "all" ? true : f === "open" ? !["delivered", "void"].includes(x.stage) : f === "attention" ? flags.has(x.awb)
        : f === "delivered" ? x.stage === "delivered" && dayKey(x.delivered_at) === today : x.stage === f)
      && matches(x.awb, x.ref, x.receiver, x.destination, x.status));
    const chips = [["open", "Open"], ["attention", "Needs attention"], ["all", "All, last 14 days"], ["void", "Cancelled"]];
    return `<section class="dl-box"><h3>Elite shipments <span class="count">${list.length}</span></h3>
      <div class="dl-chips">${chips.map(([k, l]) => `<button data-filter="${k}" class="${f === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="dl-scroll"><table class="dl-table"><tr><th>AWB / reference</th><th>Customer</th><th>Status</th><th>Booked</th><th>Picked up</th><th>Delivery due</th><th>Delivered</th></tr>
      ${list.map((x) => {
        const bad = flags.has(x.awb);
        const soon = !bad && x.stage === "awaiting" && x.collect_day === today && now >= at(today, r.t_collect_warn);
        return `<tr class="${bad ? "bad" : soon ? "warn" : ""}" data-awb="${esc(x.awb)}" tabindex="0">
          <td><b>${esc(x.awb)}</b><br><span class="muted">${esc(x.ref)}</span></td>
          <td>${esc(x.receiver)}<br><span class="muted">${esc(x.destination)}</span></td>
          <td><span class="chip st ${stageClass(x.stage)} bg-bar">${esc(STAGE[x.stage] || x.stage)}</span>${soon ? ' <span class="chip">pickup due soon</span>' : ""}
            ${x.problem && !["delivered", "void"].includes(x.stage) ? `<br><span class="muted">${esc(x.problem)}</span>` : ""}</td>
          <td>${esc(when(x.booked_at))}</td>
          <td>${x.picked_at ? esc(when(x.picked_at)) : x.stage === "void" ? "–" : `<span class="muted">due ${esc(date(x.collect_day))}</span>`}</td>
          <td>${x.stage === "void" ? "–" : esc(date(x.deliver_day))}</td><td>${esc(when(x.delivered_at))}</td></tr>`;
      }).join("") || '<tr><td colspan="7" class="muted">No shipments here.</td></tr>'}</table></div></section>`;
  }
  const stageClass = (s) => ({ awaiting: "s-ready", picked: "s-accepted", out: "s-dispatched", delivered: "s-delivered" }[s] || "s-returned");

  function homeTrials() {
    const flags = flagsByRef();
    const list = state.data.home_trials.filter((x) => matches(x.order_name, x.customer_name, x.city));
    const waiting = state.data.waiting_awb || [];
    return `<section class="dl-box"><h3>Home trials <span class="count">${list.length}</span></h3>
      <div class="dl-scroll"><table class="dl-table"><tr><th>Home trial</th><th>Customer</th><th>Status</th><th>Dispatch by</th><th>Last update</th></tr>
      ${list.map((x) => `<tr class="${flags.has(x.order_key) ? "bad" : ""}"><td><b>${esc(x.order_name)}</b></td><td>${esc(x.customer_name)}<br><span class="muted">${esc(x.city)}</span></td>
        <td><span class="chip st s-${esc(x.status)} bg-bar">${esc(HT_LABEL[x.status] || x.status)}</span></td><td>${esc(when(x.due_at))}</td><td>${esc(when(x.updated_at))}</td></tr>`).join("")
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
        return `<tr><td>${esc(date(d))}${d === today ? " (today)" : ""}</td><td>${p.length}</td><td>${p.length && pickupSettled ? `${onTime} · ${pct(onTime, p.length)}` : "–"}</td>
          <td>${q.length}</td><td>${q.length ? `${same} · ${pct(same, q.length)}` : "–"}</td><td>${later}</td><td>${open}</td></tr>`;
      }).join("")}</table></div></section>`;
  }

  function messages() {
    const list = state.data.messages, group = !!rules().elite_group_id;
    const word = { preview: "Preview, not sent", pending: "Waiting to be sent", sending: "Sending", sent: "Sent", failed: "Failed", discarded: "Discarded", expired: "Expired, not sent" };
    return `<section class="dl-box"><h3>Escalation messages</h3>
      ${group ? "" : '<p class="muted small">The Elite WhatsApp group is not set up yet, so messages for Elite cannot be sent.</p>'}
      ${list.map((m, i) => `<details class="dl-msg"${i === 0 && m.status === "preview" ? " open" : ""}>
        <summary><b>${m.to_role === "elite_group" ? "To the Elite group" : "To Handpicked"}</b> · ${esc(when(m.created_at))} · <span class="chip${m.status === "failed" ? " over" : ""}">${esc(word[m.status] || m.status)}</span></summary>
        <pre>${esc(m.body)}</pre>${m.error ? `<p class="msg">${esc(m.error)}</p>` : ""}
        ${["preview", "failed"].includes(m.status) ? `<div class="row"><button class="btn primary small" data-send="${m.id}"${m.to_role === "elite_group" && !group ? " disabled" : ""}>Send on WhatsApp</button>
          <button class="btn small" data-discard="${m.id}">Discard</button></div>` : ""}</details>`).join("") || '<p class="muted">No messages yet.</p>'}</section>`;
  }

  function render() {
    if (!state.data) { root.innerHTML = '<p class="muted dl-pad">Loading deliveries…</p>'; return; }
    const open = [...root.querySelectorAll("details.dl-msg")].map((d) => d.open);
    root.innerHTML = statusBar() + tiles() + checkpoints() + deviations() + shipmentTable() + homeTrials() + performance() + messages();
    root.querySelectorAll("details.dl-msg").forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
  }

  function showShipment(awb) {
    const s = state.data.shipments.find((x) => x.awb === awb);
    if (!s) return;
    const flags = flagsByRef().get(awb) || [];
    openDrawer(`${esc(s.awb)} <span class="chip st ${stageClass(s.stage)} bg-bar">${esc(STAGE[s.stage] || s.stage)}</span>`, `${s.ref} · Elite`,
      `${flags.length ? `<div class="section"><h4>Deviations</h4>${flags.map((x) => `<div class="note-box"><b>${esc(KIND[x.kind] || x.kind)}</b> · ${esc(x.detail)}</div>`).join("")}</div>` : ""}
      <div class="section"><h4>Shipment</h4><dl class="kv"><dt>Customer</dt><dd>${esc(s.receiver)}</dd><dt>City</dt><dd>${esc(s.destination)}</dd><dt>Payment</dt><dd>${esc(s.pay_mode)}</dd>
        <dt>Elite status</dt><dd>${esc(s.status || "–")}</dd><dt>Pickup due</dt><dd>${esc(date(s.collect_day))}</dd><dt>Delivery due</dt><dd>${esc(date(s.deliver_day))}</dd>
        ${s.rescheduled_to ? `<dt>Rescheduled to</dt><dd>${esc(date(s.rescheduled_to))}</dd>` : ""}<dt>Attempts</dt><dd>${esc(s.attempts || 0)}</dd></dl></div>
      <div class="section"><h4>History from Elite</h4><ul class="timeline">${(s.events || []).slice().reverse().map((e) =>
        `<li><div class="who">${esc(when(e.at))}${e.branch ? " · " + esc(e.branch) : ""}</div><div>${esc(e.text)}</div></li>`).join("") || "<li>No history read yet.</li>"}</ul></div>`);
  }

  root.addEventListener("click", async (e) => {
    const f = e.target.closest("[data-filter]");
    if (f) { state.filter = state.filter === f.dataset.filter && f.classList.contains("dl-tile") ? "open" : f.dataset.filter; render(); return; }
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

  return { load, search(q) { state.q = q.trim().toLowerCase(); if (state.data) render(); } };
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
      pay_mode: "PREPAID", stage, status: STAGE[stage], booked_at: booked, picked_at: picked, collect_day: day(bookedOffset), deliver_day: day(bookedOffset + 1),
      out_at: ["out", "delivered"].includes(stage) ? at(bookedOffset + 1, "08:40") : null,
      delivered_at: stage === "delivered" ? at(bookedOffset + 1, "13:10") : null, attempts: ["out", "delivered"].includes(stage) ? 1 : 0, ...extra };
    s.events = [["Shipment Information Received", s.booked_at], ["Shipment Picked Up", s.picked_at], ["With Delivery Courier", s.out_at], ["Delivered", s.delivered_at]]
      .filter(([, t]) => t).map(([text, t]) => ({ at: t, text, branch: "DIC" }));
    if (s.problem) s.events.push({ at: at(-1, "16:30"), text: s.problem, branch: "DIC" });
    return s;
  };
  const shipments = [ship("awaiting", 0), ship("awaiting", 0), ship("awaiting", -3), ship("picked", -1), ship("out", -1), ship("out", -2, { problem: "No Response", attempts: 2 }),
    ship("delivered", -1), ship("delivered", -1), ship("delivered", -2), ship("delivered", -2), ship("delivered", -3), ship("void", -2), ship("picked", 0), ship("returned", -6)];
  const exc = (kind, s, detail, to_role = "elite_group") => ({ kind, ref: s.awb || s.order_key, label: s.ref || s.order_name, detail, to_role,
    due_at: at(-1, "19:00"), escalations: 1, escalated_for: day(0) });
  const trials = [
    { order_key: "demo:HT-1", order_name: "HT-261201-01", customer_name: "Layla N.", city: "Dubai", status: "accepted", due_at: at(-1, "18:00"), updated_at: at(-1, "12:00") },
    { order_key: "demo:HT-2", order_name: "HT-261201-02", customer_name: "Chris W.", city: "Dubai", status: "dispatched", due_at: at(0, "18:00"), updated_at: at(0, "15:10") },
  ];
  const body = `Handpicked Furniture - delivery follow-up (sample)\n\n*Not collected (1)*\n- AWB ${shipments[2].awb} | ${shipments[2].ref} | SHARJAH | booked ${day(-3)}\n\nPlease check these and share an update. (Automated message)`;
  const messages = [{ id: 1, created_at: new Date(Date.now() - H).toISOString(), to_role: "elite_group", status: "preview", body }];
  const data = () => ({ now: new Date().toISOString(), sync: { last_ok: new Date(Date.now() - 6 * 60000).toISOString() }, today_is_workday: true,
    rules: { escalate_mode: "preview", elite_group_id: "", t_collect_warn: "18:00", t_collect: "19:00", t_morning: "11:00", t_eod: "21:00" },
    shipments, messages, home_trials: trials, waiting_awb: [],
    exceptions: [exc("not_collected", shipments[2], `SHARJAH | pickup was due ${day(-3)}`), exc("not_delivered", shipments[5], "SHARJAH | 2 attempt(s) | last: No Response"),
      exc("returned", shipments[13], "DUBAI | Shipment return to shipper"), exc("ht_not_dispatched", trials[0], "Dubai | home trial | warehouse status accepted", "owner")] });
  return { async deliveries() { return data(); }, async deliveryMessage(id, action) { messages.find((m) => m.id === id).status = action === "send" ? "pending" : "discarded"; } };
}
