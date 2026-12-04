// HF OMS: order cards for the warehouse. Data lives in Supabase (schema hf), reached only through
// the fn_oms_* functions, which check that the signed-in person is an active HF OMS user.
// ?demo=1 runs with sample orders and no sign-in (nothing is saved).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { takePhotos } from "./camera.js?v=6";
import { createDeliveries, demoDeliveries, slotText, slotFormHtml, wireSlotForm, slotSaved } from "./deliveries.js?v=6";

const SUPABASE_URL = "https://jrevqijbzzwdcwxcnwfa.supabase.co";
const SUPABASE_KEY = "sb_publishable_I4J8srUWlXVnkI-9qGpPQg_XblXWZ8r"; // publishable key: safe in the browser
const DEMO = new URLSearchParams(location.search).has("demo");
// ?demo=1 shows the warehouse view; ?demo=hf shows the Handpicked view (with "Suggest alternative")
const DEMO_ROLE = new URLSearchParams(location.search).get("demo") === "hf" ? "hf_admin" : "warehouse";
// invite and reset links arrive as #access_token=...&type=invite|recovery; read it before the client clears the hash
const LINK_TYPE = new URLSearchParams(location.hash.slice(1)).get("type");
const sb = DEMO ? null : createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const FLOW = ["new", "accepted", "dispatched", "delivered"];
const EXC = ["oos", "damaged", "issue", "returned"];
const LABEL = { new: "New", accepted: "Ready", ready: "Ready", dispatched: "Dispatched", delivered: "Delivered",
  oos: "Out of stock", damaged: "Damaged", issue: "Issue", returned: "Returned" };
const NEXT = { new: ["accepted", "Mark ready"], accepted: ["dispatched", "Mark dispatched"], dispatched: ["delivered", "Mark delivered"] };
// the "Ready" stage is stored as "accepted"; orders saved as "ready" by older versions show in the same stage
const stageOf = (s) => (s === "ready" ? "accepted" : s);
// photo stages (stored status -> name on screen)
const PHOTO_STAGE = { accepted: "Ready", dispatched: "Dispatch" };
const CHANNEL = { shopify: "Website", danube: "Danube", whatsapp: "WhatsApp", home_trial: "Website", manual: "Manual", crm: "CRM" };

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = { me: null, orders: [], type: "all", q: "", overdueOnly: false, tab: "new", open: null, timer: null, view: "orders" };

// ---------------------------------------------------------------- data layer
const api = DEMO ? (() => {   // time slots are saved on an order (key) or on a shipment (AWB)
  const o = demoApi(), d = demoDeliveries();
  return { ...o, ...d, setSlot: (key, awb, v) => (key ? o.setSlot(key, awb, v) : d.setSlot(key, awb, v)) };
})() : {
  async me() { const { data, error } = await sb.rpc("fn_oms_me"); if (error) throw error; return data; },
  async board() { const { data, error } = await sb.rpc("fn_oms_board", { p_days: 14 }); if (error) throw error; return data || []; },
  async order(key) { const { data, error } = await sb.rpc("fn_oms_order", { p_key: key }); if (error) throw error; return data; },
  async setStatus(key, status, note, photo) {
    const { data, error } = await sb.rpc("fn_oms_set_status", { p_key: key, p_status: status, p_note: note ?? null, p_photo: photo ?? null });
    if (error) throw error; return data;
  },
  async comment(key, text, photo) { const { data, error } = await sb.rpc("fn_oms_comment", { p_key: key, p_text: text, p_photo: photo ?? null }); if (error) throw error; return data; },
  async setAwb(key, awb) { const { data, error } = await sb.rpc("fn_oms_set_awb", { p_key: key, p_awb: awb }); if (error) throw error; return data; },
  async alternatives(key, line, q) {
    const { data, error } = await sb.rpc("fn_oms_alternatives", { p_key: key, p_line_no: line, p_q: q || null }); if (error) throw error; return data || [];
  },
  async swap(key, line, itemSku, label, note) {
    const { data, error } = await sb.rpc("fn_oms_swap", { p_key: key, p_line_no: line, p_item_sku: itemSku, p_warehouse_sku: label, p_note: note });
    if (error) throw error; return data;
  },
  async upload(key, file) {
    const blob = await shrink(file);
    const path = `${key.replace(/[^a-zA-Z0-9_-]/g, "_")}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
    const { error } = await sb.storage.from("hf-oms").upload(path, blob, { contentType: "image/jpeg" });
    if (error) throw error; return path;
  },
  async photos(key, stage, paths) { const { error } = await sb.rpc("fn_oms_photos", { p_key: key, p_stage: stage, p_paths: paths }); if (error) throw error; },
  async photoUrl(path) { const { data } = await sb.storage.from("hf-oms").createSignedUrl(path, 3600); return data?.signedUrl; },
  async setSlot(key, awb, v) {
    const { data, error } = await sb.rpc("fn_oms_set_slot", { p_key: key, p_awb: awb, p_date: v?.date || null, p_from: v?.from || null, p_to: v?.to || null, p_note: v?.note || null });
    if (error) throw error; return data;
  },
  async setCustomer(key, c, tellElite) {
    const { data, error } = await sb.rpc("fn_oms_set_customer", { p_key: key, p_name: c.name, p_phone: c.phone, p_address: c.address, p_city: c.city, p_tell_elite: tellElite });
    if (error) throw error; return data;
  },
  async setOwner(awb, owner) { const { error } = await sb.rpc("fn_oms_set_owner", { p_awb: awb, p_owner: owner }); if (error) throw error; },
  async deliveries() { const { data, error } = await sb.rpc("fn_oms_delivery_dashboard", { p_days: 14 }); if (error) throw error; return data; },
  async deliveryRefresh() { const { data, error } = await sb.rpc("fn_oms_delivery_refresh"); if (error) throw error; return data; },
  async deliveryMessage(id, action) { const { error } = await sb.rpc("fn_oms_delivery_message", { p_id: id, p_action: action }); if (error) throw error; },
};

async function shrink(file, max = 1600) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = Object.assign(document.createElement("canvas"), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
}

// ---------------------------------------------------------------- helpers
function toast(msg, ms = 2600) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms); }
const errMsg = (e) => (e?.message || String(e)).replace(/^.*?ERROR:\s*/, "");
const fmtTime = (iso) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
function dueText(o) {
  if (!o.due_at || !["new", "accepted", "ready"].includes(o.status)) return "";
  const ms = new Date(o.due_at) - Date.now();
  const h = Math.abs(ms) / 36e5;
  const span = h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h)} h`;
  if (ms < 0) return `Overdue ${span}`;
  const d = new Date(o.due_at).toLocaleDateString("en-GB", { timeZone: "Asia/Dubai" });
  const today = new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Dubai" });
  return `Dispatch by 6 pm${d === today ? " today" : " " + new Date(o.due_at).toLocaleDateString("en-GB", { timeZone: "Asia/Dubai", weekday: "short" })}`;
}
const isOverdue = (o) => o.status && ["new", "accepted", "ready"].includes(o.status) && o.due_at && new Date(o.due_at) < Date.now();
const codText = (o) => (Number(o.cod_amount) > 0 ? `COD AED ${Number(o.cod_amount).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "Prepaid");

function visible() {
  const q = state.q.trim().toLowerCase();
  return state.orders.filter((o) => (state.type === "all" || o.order_type === state.type)
    && (!state.overdueOnly || isOverdue(o))
    && (!q || [o.order_name, o.customer_name, o.phone, o.city, o.awb_number, ...(o.lines || []).map((l) => l.sku + " " + l.title)]
      .join(" ").toLowerCase().includes(q)));
}

// ---------------------------------------------------------------- board
function cardHtml(o) {
  const lines = (o.lines || []).map((l) => `<li><span>${esc(l.sku)} × ${esc(l.qty)}${l.replaced ? ' <span class="chip chg">changed</span>' : ""}</span>${l.bin ? `<span class="bin">Bin ${esc(l.bin)}</span>` : ""}</li>`).join("");
  const due = dueText(o);
  return `<button class="card s-${esc(stageOf(o.status))} t-${esc(o.order_type)}${isOverdue(o) ? " overdue" : ""}" data-key="${esc(o.order_key)}">
    <div class="top"><span class="no">${esc(o.order_name)}</span>
      <span class="chips">${o.order_type === "home_trial" ? '<span class="chip ht">Home trial</span>' : `<span class="chip">${esc(CHANNEL[o.channel] || o.channel)}</span>`}
      ${o.order_type === "delivery" ? `<span class="chip cod">${esc(codText(o))}</span>` : ""}</span></div>
    <div>${esc(o.customer_name)}${o.city ? ` · ${esc(o.city)}` : ""}</div>
    ${o.slot ? `<div><span class="chip ht">Slot ${esc(slotText(o.slot))}</span></div>` : ""}
    <ul class="lines">${lines}</ul>
    <div class="meta"><span>${due ? (isOverdue(o) ? `<span class="chip over">${esc(due)}</span>` : esc(due)) : esc(LABEL[stageOf(o.status)] || "")}</span>
      <span>${o.awb_number ? "AWB " + esc(o.awb_number) + " · " : ""}${o.weight_kg ? esc(o.weight_kg) + " kg · " : ""}${o.comments ? o.comments + " comment" + (o.comments > 1 ? "s" : "") : "No comments"}</span></div>
  </button>`;
}

function renderBoard() {
  const list = visible();
  const by = Object.fromEntries([...FLOW, ...EXC].map((s) => [s, []]));
  list.forEach((o) => by[stageOf(o.status)]?.push(o));
  const col = (s, exc) => `<section class="col s-${s}${exc ? " exc" : ""}${state.tab === s ? " show" : ""}" data-status="${s}">
      <div class="col-head"><span>${LABEL[s]}</span><span class="count">${by[s].length}</span></div>
      <div class="col-body">${by[s].map(cardHtml).join("") || '<div class="empty">No orders</div>'}</div></section>`;
  $("#board").innerHTML = FLOW.map((s) => col(s)).join("") + '<div class="sep"></div>' + EXC.map((s) => col(s, true)).join("");
  $("#tabs").innerHTML = [...FLOW, ...EXC].map((s) => `<button data-tab="${s}" class="s-${s}${state.tab === s ? " on bg-bar" : ""}">${LABEL[s]}<span class="n">${by[s].length}</span></button>`).join("");
}

async function load(quiet) {
  try {
    state.orders = await api.board();
    renderBoard();
    $("#updated").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    if (state.open) await openOrder(state.open, true);
    return true;
  } catch (e) { if (!quiet) toast("Could not load orders: " + errMsg(e)); return false; }
}
// the Refresh button always says what happened; on Tracking it also asks for a new reading from Elite
async function manualRefresh() {
  const b = $("#refreshBtn");
  if (b.disabled) return;
  b.disabled = true; b.textContent = "Refreshing…";
  try {
    if (state.view === "deliveries") await deliveries.refreshNow((text) => (b.textContent = text));
    else if (await load()) toast("Orders updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
  } finally { b.disabled = false; b.textContent = "Refresh"; }
}

// ---------------------------------------------------------------- tracking dashboard (Handpicked only)
const deliveries = createDeliveries({ api, esc, errMsg, toast, root: $("#deliveries"),
  openDrawer(title, sub, html) { state.open = null; $("#dTitle").innerHTML = title; $("#dSub").textContent = sub; $("#dBody").innerHTML = html; $("#dBody").dataset.dirty = ""; $("#drawer").hidden = false; return $("#dBody"); } });
const refresh = (quiet) => (state.view === "deliveries" ? deliveries.load(quiet) : load(quiet));
function setView(view) {
  state.view = view === "deliveries" && state.me && state.me.role !== "warehouse" ? "deliveries" : "orders";
  const d = state.view === "deliveries";
  document.querySelectorAll("#viewSeg button").forEach((b) => b.classList.toggle("on", b.dataset.view === state.view));
  document.querySelectorAll(".orders-only").forEach((el) => el.classList.toggle("off", d));
  $("#deliveries").hidden = !d;
  $("#drawer").hidden = true; state.open = null;
  $("#search").placeholder = d ? "Search AWB, reference, customer" : "Search order, customer, SKU, AWB";
  $("#search").value = ""; state.q = ""; deliveries.search("");
  history.replaceState(null, "", location.pathname + location.search + (d ? "#tracking" : ""));
  refresh();
}

// ---------------------------------------------------------------- order detail
async function openOrder(key, refresh) {
  // do not redraw over something the person is typing
  if (refresh && $("#dBody").dataset.dirty === key) return;
  $("#dBody").dataset.dirty = "";
  state.open = key;
  let o;
  try { o = await api.order(key); } catch (e) { toast(errMsg(e)); return; }
  const stage = stageOf(o.status);
  $("#dTitle").innerHTML = `${esc(o.order_name)} <span class="chip st s-${esc(stage)} bg-bar">${esc(LABEL[stage])}</span>
    ${o.order_type === "home_trial" ? '<span class="chip ht">Home trial</span>' : '<span class="chip">Delivery</span>'}`;
  $("#dSub").textContent = `${CHANNEL[o.channel] || o.channel} · sent to warehouse ${o.released_at ? fmtTime(o.released_at) : "-"}`;
  const next = NEXT[stage];
  const exceptionBtns = EXC.filter((s) => s !== o.status).map((s) => `<button class="btn st s-${s} bg-bar" data-exc="${s}">${LABEL[s]}</button>`).join("");
  const backBtn = EXC.includes(o.status) ? `<button class="btn" data-set="accepted">Back to Ready</button>` : "";
  const due = dueText(o);
  const mapQ = encodeURIComponent([o.address, o.city].filter(Boolean).join(", "));
  const isHf = state.me && state.me.role !== "warehouse";
  const canSwap = isHf && ["oos", "damaged", "issue", "new", "accepted", "ready"].includes(o.status);
  const items = (o.lines || []).map((l) => `<tr><td><b>${esc(l.sku)}</b>${l.replaced ? ' <span class="chip chg">changed</span>' : ""}${l.bin ? `<br><span class="muted">Bin ${esc(l.bin)}</span>` : ""}</td><td>${esc(l.title)}</td><td>${esc(l.qty)}</td>
    ${canSwap ? `<td><button class="btn small${EXC.includes(o.status) ? " primary" : ""}" data-alt="${esc(l.line_no)}">Suggest alternative</button></td>` : ""}</tr>`).join("");
  const lastNote = EXC.includes(o.status) ? (o.events || []).filter((e) => e.kind === "status" && e.to === o.status).pop() : null;
  const shopEdits = (o.shopify_edits || []).map((x) => `<li>${esc(x.status === "pending" ? "Waiting" : x.status === "done" ? "Done" : x.status === "failed" ? "Failed" : x.status)}: ${esc(x.result || "queued")}</li>`).join("");
  const events = await Promise.all((o.events || []).filter((e) => e.kind !== "photo").reverse().map(async (e) => {
    const photo = e.photo ? await api.photoUrl(e.photo) : null;
    const what = e.kind === "status" ? `<b>${esc(e.from ? LABEL[e.from] + " → " : "")}${esc(LABEL[e.to] || e.to)}</b>` : e.kind === "awb" ? "<b>AWB</b>" : "";
    return `<li><div class="who">${esc(e.by || "")}${e.company ? " · " + esc(e.company) : ""} · ${esc(fmtTime(e.at))}</div>
      <div>${what} ${esc(e.body || "")}</div>${photo ? `<a href="${esc(photo)}" target="_blank" rel="noopener"><img src="${esc(photo)}" alt="Photo"></a>` : ""}</li>`;
  }));
  const shots = await Promise.all((o.events || []).filter((e) => e.kind === "photo" && e.photo).map(async (e) => ({ ...e, url: await api.photoUrl(e.photo) })));
  const gallery = Object.entries(PHOTO_STAGE).map(([s, name]) => {
    const mine = shots.filter((e) => e.to === s);
    return `<div class="stage"><div class="stage-head"><b>${name}</b><span class="muted">${mine.length ? mine.length + " photo" + (mine.length > 1 ? "s" : "") : "No photos yet"}</span>
      <button class="btn small" data-photo="${s}">Add photos</button></div>
      <div class="thumbs">${mine.map((e) => `<a href="${esc(e.url)}" target="_blank" rel="noopener" title="${esc((e.by || "") + " · " + fmtTime(e.at))}"><img src="${esc(e.url)}" alt="${name} photo, ${esc(fmtTime(e.at))}"></a>`).join("")}</div></div>`;
  }).join("");
  $("#dBody").innerHTML = `
    <div class="section"><h4>Status</h4>
      ${due ? `<p class="${isOverdue(o) ? "chip over" : "muted"}" style="display:inline-block">${esc(due)}</p>` : ""}
      <div class="actions">${next ? `<button class="btn primary" data-set="${next[0]}">${next[1]}</button>` : ""}${backBtn}${exceptionBtns}</div></div>
    ${lastNote ? `<div class="section"><h4>Warehouse note</h4><div class="note-box"><b>${esc(LABEL[o.status])}</b> · ${esc(lastNote.by || "")}: ${esc(lastNote.body || "")}</div></div>` : ""}
    <div class="section"><h4>Items</h4><table class="items"><tr><th>Warehouse SKU</th><th>Item</th><th>Qty</th>${canSwap ? "<th></th>" : ""}</tr>${items}</table>
      ${isHf && shopEdits ? `<p class="small"><b>Shopify order edits</b></p><ul class="small">${shopEdits}</ul>` : ""}
      <p class="muted">${o.weight_kg ? "About " + esc(o.weight_kg) + " kg" : ""}${o.route === "heavy" ? " · Over 120 kg: Handpicked arranges transport" : ""}</p></div>
    ${isHf || o.slot ? `<div class="section"><h4>Customer time slot</h4>${o.slot ? `<p><b>${esc(slotText(o.slot))}</b>${o.slot.note ? " · " + esc(o.slot.note) : ""}</p>` : ""}
      ${isHf && !["delivered", "returned"].includes(o.status) ? slotFormHtml(o.slot, esc) : ""}</div>` : ""}
    <div class="section"><h4>Photos</h4>${gallery}</div>
    <div class="section"><h4>Customer</h4><dl class="kv">
      <dt>Name</dt><dd>${esc(o.customer_name)}</dd>
      <dt>Phone</dt><dd>${o.phone ? `<a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>` : "-"}</dd>
      <dt>Address</dt><dd>${esc(o.address)}${o.city ? ", " + esc(o.city) : ""}${mapQ ? ` · <a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${mapQ}">Map</a>` : ""}</dd>
      <dt>Payment</dt><dd>${o.order_type === "home_trial" ? "Home trial (no payment)" : esc(codText(o))}</dd></dl>
      ${isHf ? `<details class="edit-cust"><summary class="btn small">Edit name, phone or address</summary>
        <form id="custForm"><label>Name <input type="text" name="name" required value="${esc(o.customer_name)}"></label>
          <label>Phone <input type="text" name="phone" required inputmode="tel" value="${esc(o.phone)}"></label>
          <label>Address <input type="text" name="address" required value="${esc(o.address)}"></label>
          <label>City <input type="text" name="city" required value="${esc(o.city)}"></label>
          ${o.awb_number ? '<label class="chk"><input type="checkbox" name="tell" checked> Tell the Elite WhatsApp group (the AWB label still shows the old details)</label>' : ""}
          <button class="btn primary">Save details</button></form></details>` : ""}</div>
    <div class="section"><h4>Air waybill</h4>
      ${o.awb_pdf_url ? `<p><a class="btn primary" target="_blank" rel="noopener" href="${esc(o.awb_pdf_url)}">Print AWB</a></p>` : ""}
      ${o.order_type === "home_trial" ? '<p class="muted">Our driver picks up home trials; no AWB needed.</p>' : `
      <form id="awbForm" class="row"><input id="awbInput" type="text" placeholder="Elite AWB number" value="${esc(o.awb_number || "")}"><button class="btn">Save</button></form>`}
      <p><button class="btn" id="printSlip">Print pick slip</button></p></div>
    <div class="section"><h4>Comments and history</h4>
      <form id="commentForm" class="comment-box">
        <textarea id="commentText" rows="2" placeholder="Write a comment for Handpicked / the warehouse"></textarea>
        <div class="row wrap"><button class="btn" type="button" id="commentCam">Take photo</button><input id="commentPhoto" type="file" accept="image/*"><button class="btn primary">Add</button></div>
      </form>
      <ul class="timeline">${events.join("")}</ul></div>`;
  $("#drawer").hidden = false;

  $("#dBody").querySelectorAll("[data-set]").forEach((b) => b.onclick = () => changeStatus(o, b.dataset.set));
  $("#dBody").querySelectorAll("[data-exc]").forEach((b) => b.onclick = () => exception(o, b.dataset.exc));
  $("#dBody").querySelectorAll("[data-alt]").forEach((b) => b.onclick = () => suggestAlternative(o, Number(b.dataset.alt)));
  $("#printSlip").onclick = () => printSlip(o);
  $("#dBody").querySelectorAll("[data-photo]").forEach((b) => b.onclick = () => addPhotos(o, b.dataset.photo));
  $("#commentCam").onclick = () => cameraInto($("#commentPhoto"), `${o.order_name}: comment photo`, o.order_key);
  wireSlotForm($("#dBody"), async (v) => {
    try { const res = await api.setSlot(o.order_key, o.awb_number || null, v); $("#dBody").dataset.dirty = ""; toast(slotSaved(res, v), 4000); await load(true); }
    catch (e) { toast(errMsg(e), 4000); }
  });
  const cust = $("#custForm");
  if (cust) cust.onsubmit = async (ev) => {
    ev.preventDefault();
    const v = Object.fromEntries(new FormData(cust)), tell = v.tell === "on";
    if (tell && !confirm("Save and send the new details to the Elite WhatsApp group?")) return;
    try {
      const res = await api.setCustomer(o.order_key, v, tell);
      $("#dBody").dataset.dirty = "";
      toast(res?.unchanged ? "Nothing changed" : res?.told_elite ? (res.live ? "Saved. The Elite group is being told." : "Saved. The Elite message is waiting for you to send it.") : "Saved", 4000);
      await load(true);
    } catch (e) { toast(errMsg(e), 4000); }
  };
  const awb = $("#awbForm");
  if (awb) awb.onsubmit = async (ev) => { ev.preventDefault(); await act(() => api.setAwb(o.order_key, $("#awbInput").value), "AWB saved"); };
  $("#commentForm").onsubmit = async (ev) => {
    ev.preventDefault();
    const text = $("#commentText").value.trim(); const file = $("#commentPhoto").files[0];
    if (!text && !file) return;
    await act(async () => api.comment(o.order_key, text, file ? await api.upload(o.order_key, file) : null), "Comment added");
  };
}

async function act(fn, ok) {
  try { await fn(); toast(ok); $("#dBody").dataset.dirty = ""; await load(true); } catch (e) { toast(errMsg(e), 4000); }
}
// upload the shots and file them under a stage
async function savePhotos(key, stage, files) {
  if (!files.length) return;
  toast(`Uploading ${files.length} photo${files.length > 1 ? "s" : ""}…`, 60000);
  const paths = [];
  for (const f of files) paths.push(await api.upload(key, f));
  await api.photos(key, stage, paths);
}
async function addPhotos(o, stage) {
  const files = await takePhotos({ title: `${o.order_name}: ${PHOTO_STAGE[stage]} photos`, ok: "Save photos" });
  if (files?.length) await act(() => savePhotos(o.order_key, stage, files), "Photos saved");
}
// marking Ready or Dispatched forward asks for photos first; "Back to Ready" and Delivered do not
async function changeStatus(o, s) {
  let files = [];
  if (PHOTO_STAGE[s] && NEXT[stageOf(o.status)]?.[0] === s) {
    files = await takePhotos({ title: `${o.order_name}: ${PHOTO_STAGE[s]} photos`, ok: NEXT[stageOf(o.status)][1], skip: "Continue without photo" });
    if (!files) return;   // cancelled: the status stays
  }
  await act(async () => { await savePhotos(o.order_key, s, files); await api.setStatus(o.order_key, s); }, `${o.order_name}: ${LABEL[s]}`);
}
// one camera shot into a file field (comment and exception notes)
async function cameraInto(input, title, key) {
  if (key) $("#dBody").dataset.dirty = key;   // keep the minute refresh from redrawing the field
  const files = await takePhotos({ title, ok: "Use photo", max: 1 });
  if (!files?.length) return;
  const dt = new DataTransfer(); dt.items.add(files[0]); input.files = dt.files;
}
function exception(o, s) {
  const dlg = $("#noteDlg");
  $("#noteTitle").textContent = `${o.order_name}: ${LABEL[s]}`;
  $("#noteText").value = ""; $("#notePhoto").value = "";
  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;
    const note = $("#noteText").value.trim(); const file = $("#notePhoto").files[0];
    if (!note) { toast("Please write what happened."); return; }
    await act(async () => api.setStatus(o.order_key, s, note, file ? await api.upload(o.order_key, file) : null), `${o.order_name}: ${LABEL[s]}`);
  };
  $("#noteCam").onclick = () => cameraInto($("#notePhoto"), `${o.order_name}: ${LABEL[s]} photo`);
  dlg.showModal();
}

// Handpicked only: replace an item (usually out of stock) and send the order back to the warehouse as New
async function suggestAlternative(o, lineNo) {
  const line = (o.lines || []).find((l) => Number(l.line_no) === lineNo);
  if (!line) return;
  const dlg = $("#altDlg");
  let picked = null;
  $("#altTitle").textContent = `${o.order_name}: suggest an alternative`;
  $("#altWas").textContent = `Now: ${line.sku} × ${line.qty} (${line.title})`;
  $("#altSearch").value = ""; $("#altNote").value = ""; $("#altOk").disabled = true;
  const show = async (q) => {
    $("#altList").innerHTML = '<p class="muted">Looking for stock at Al Sharqi…</p>';
    let list = [];
    try { list = await api.alternatives(o.order_key, lineNo, q); } catch (e) { $("#altList").innerHTML = `<p class="msg">${esc(errMsg(e))}</p>`; return; }
    picked = null; $("#altOk").disabled = true;
    $("#altList").innerHTML = list.length ? list.map((a, i) => `<label class="alt">
        <input type="radio" name="alt" value="${i}">
        <span><b>${esc(a.warehouse_sku)}</b> · ${esc(a.title || a.item_sku)}<br><span class="why">${esc(a.reason)}${a.bin ? " · Bin " + esc(a.bin) : ""}${a.price ? " · AED " + esc(Math.round(a.price)) : ""}</span></span>
        <span class="stk">${esc(Math.round(a.stock))} in stock</span></label>`).join("")
      : '<p class="muted">Nothing in stock matches. Try searching for another SKU or name.</p>';
    $("#altList").querySelectorAll("input[name=alt]").forEach((r) => r.onchange = () => { picked = list[Number(r.value)]; $("#altOk").disabled = false; });
  };
  $("#altGo").onclick = () => show($("#altSearch").value.trim());
  $("#altSearch").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); show($("#altSearch").value.trim()); } };
  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok" || !picked) return;
    const note = $("#altNote").value.trim();
    if (!note) { toast("Please add a note, for example that the customer agreed."); return; }
    await act(() => api.swap(o.order_key, lineNo, picked.item_sku, picked.warehouse_sku, note),
      `${o.order_name}: replaced with ${picked.warehouse_sku}, sent back to the warehouse as New`);
  };
  dlg.showModal();
  show("");
}

function printSlip(o) {
  const rows = (o.lines || []).map((l) => `<tr><td class="big">${esc(l.sku)}</td><td>${esc(l.title)}</td><td class="big">${esc(l.qty)}</td><td>${esc(l.bin || "")}</td><td></td></tr>`).join("");
  $("#printArea").innerHTML = `<div class="slip">
    <h2>${o.order_type === "home_trial" ? "HOME TRIAL" : "DELIVERY"} · ${esc(o.order_name)}</h2>
    <div>Handpicked Furniture LLC · ${esc(CHANNEL[o.channel] || o.channel)} · printed ${esc(fmtTime(new Date().toISOString()))}</div>
    <table><tr><th>Warehouse SKU</th><th>Item</th><th>Qty</th><th>Bin</th><th>Picked ✓</th></tr>${rows}</table>
    <p><b>Customer:</b> ${esc(o.customer_name)} · ${esc(o.phone)}<br><b>Address:</b> ${esc(o.address)}${o.city ? ", " + esc(o.city) : ""}</p>
    <p class="big">${o.order_type === "home_trial" ? "Our driver will collect" : esc(codText(o))}${o.awb_number ? " · AWB " + esc(o.awb_number) : ""}</p>
    <p>Packed by: ____________________ &nbsp; Date/time: ______________</p></div>`;
  window.print();
}

// ---------------------------------------------------------------- start-up and events
async function start() {
  if (DEMO) {
    $("#demoTag").hidden = false;
    $("#demoTag").textContent = DEMO_ROLE === "warehouse" ? "DEMO · warehouse" : "DEMO · Handpicked";
    return enter(DEMO_ROLE === "warehouse" ? { name: "Demo warehouse", role: "warehouse", company: "Al Sharqi" }
                                           : { name: "Demo Handpicked", role: "hf_admin", company: "Handpicked Furniture" });
  }
  const { data } = await sb.auth.getSession();
  if (!data.session) return showLogin(LINK_TYPE ? "This link has expired. Use 'Forgot password?' to get a new one." : "");
  if (LINK_TYPE === "invite" || LINK_TYPE === "recovery") return showSetPassword(data.session.user.email);
  try {
    const me = await api.me();
    if (!me) { await sb.auth.signOut(); return showLogin("This account has no access to HF OMS. Ask Handpicked to add you."); }
    enter(me);
  } catch (e) { showLogin(errMsg(e)); }
}
function showLogin(msg = "") { $("#app").hidden = true; $("#login").hidden = false; $("#loginMsg").textContent = msg; }
function enter(me) {
  state.me = me;
  $("#login").hidden = true; $("#app").hidden = false;
  $("#userBtn").textContent = `${me.name} · Sign out`;
  $("#viewSeg").hidden = me.role === "warehouse";
  setView(["#tracking", "#deliveries"].includes(location.hash) ? "deliveries" : "orders");
  clearInterval(state.timer);
  state.timer = setInterval(() => !document.hidden && refresh(true), 60000);
}

$("#loginForm").onsubmit = async (ev) => {
  ev.preventDefault();
  $("#loginMsg").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#loginEmail").value.trim(), password: $("#loginPassword").value });
  if (error) { $("#loginMsg").textContent = error.message; return; }
  start();
};
$("#forgotBtn").onclick = async () => {
  const email = $("#loginEmail").value.trim();
  if (!email) { $("#loginMsg").textContent = "Type your email first."; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $("#loginMsg").textContent = error ? error.message : "If the email has an account, a reset link is on its way.";
};
$("#userBtn").onclick = async () => { if (DEMO) return toast("Demo mode"); await sb.auth.signOut(); location.reload(); };
$("#refreshBtn").onclick = manualRefresh;
document.querySelectorAll("#viewSeg button").forEach((b) => b.onclick = () => setView(b.dataset.view));
$("#search").oninput = (e) => { if (state.view === "deliveries") return deliveries.search(e.target.value); state.q = e.target.value; renderBoard(); };
$("#overdueOnly").onchange = (e) => { state.overdueOnly = e.target.checked; renderBoard(); };
document.querySelectorAll("#typeSeg button").forEach((b) => b.onclick = () => {
  document.querySelectorAll("#typeSeg button").forEach((x) => x.classList.toggle("on", x === b));
  state.type = b.dataset.type; renderBoard();
});
$("#tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) { state.tab = b.dataset.tab; renderBoard(); } };
$("#board").onclick = (e) => { const c = e.target.closest(".card"); if (c) openOrder(c.dataset.key); };
$("#closeDrawer").onclick = () => { $("#drawer").hidden = true; state.open = null; $("#dBody").dataset.dirty = ""; };
$("#dBody").addEventListener("input", () => { if (state.open) $("#dBody").dataset.dirty = state.open; });
$("#drawer").onclick = (e) => { if (e.target.id === "drawer") $("#closeDrawer").click(); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#drawer").hidden && !document.querySelector("dialog[open]")) $("#closeDrawer").click(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.me) refresh(true); });
function showSetPassword(email) {
  $("#login").hidden = true; $("#app").hidden = true; $("#setpw").hidden = false;
  $("#setpwWho").textContent = email ? `Signed in as ${email}` : "";
}
$("#setpwForm").onsubmit = async (ev) => {
  ev.preventDefault();
  const a = $("#pw1").value, b = $("#pw2").value;
  if (a.length < 8) { $("#setpwMsg").textContent = "Use at least 8 characters."; return; }
  if (a !== b) { $("#setpwMsg").textContent = "The two passwords are different."; return; }
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) { $("#setpwMsg").textContent = error.message; return; }
  history.replaceState(null, "", location.pathname);
  $("#setpw").hidden = true;
  toast("Password saved");
  const me = await api.me();
  if (!me) return showLogin("This account has no access to HF OMS. Ask Handpicked to add you.");
  enter(me);
};

start();

// ---------------------------------------------------------------- demo data (no network)
function demoApi() {
  const now = Date.now(), h = 36e5;
  const iso = (ms) => new Date(ms).toISOString();
  const at18 = (days) => { const d = new Date(now + days * 864e5); d.setUTCHours(14, 0, 0, 0); return d.toISOString(); };
  const dueNext = now > Date.parse(at18(0)) ? at18(1) : at18(0);   // like the real rule: after 6 pm the due time is tomorrow
  const who = DEMO_ROLE === "warehouse" ? { by: "Demo warehouse", company: "Al Sharqi" } : { by: "Demo Handpicked", company: "Handpicked Furniture" };
  // sample rugs: [warehouse SKU, title, kg, bin]
  const R = {
    sg23: ["HF1370GG2030", "Simplicity Grey 200x300", 10.8, "I3-00-003"], gy23: ["HF1370GY2030", "Greg Grey/Gold 200x300", 10.8, "UP-FL-DK7"],
    gl23: ["HF1370GL2030", "Lamit Grey/Azure Blue 200x300", 10.8, ""], sn23: ["S11140WC2030", "Snow White 200x300", 10.8, "UP-FL-DK6"],
    sn815: ["E11140WC815", "Snow 80x150", 2.2, "I5-00-002"], pai2535: ["JT1WT2535C", "Pai White 250x350", 17.5, "UP-FL-DK11"],
    jf23: ["HFJF4CBK2030R", "Jute Flat Black 200x300", 14, ""], als34: ["ALS1000BB3040", "Alisa Brown 300x400", 21.6, ""],
    boho: ["HF2130CG1522", "Boho Cream Grey 150x220", 6.5, "I9-01-002"], eli23: ["E610ABkGo2030", "Eli Black Gold 200x300", 10.8, ""],
    ser1523: ["S11140G1523R", "Serenity Grey 150x230", 6.2, "I4-00-001"], leno1523: ["11140CLB1523", "Leno Beige White 150x230", 6.2, ""],
    rod23: ["2130CBk2030", "Rodos Cream Black 200x300", 10.8, ""], thermi815: ["HFJT1BG815", "Thermi Braided Beige 80x150", 3.1, "I9-01-001"],
    vyron23: ["HF1557CP2030", "Vyron Cream Multi 200x300", 10.8, ""], pluto1030: ["1370GGr1030", "Pluto Runner 100x300", 4.6, ""],
    marble1523: ["11235GG1523", "Marble Grey 150x230", 6.2, ""], mek23: ["WS1WBk2030R", "Meknes Wool White Black 200x300", 16, ""],
    round15: ["HFJT23Bk15", "Anatoli Black Round 150", 4.2, "I6-00-002"], greg1523: ["HF1370GY1523", "Greg Grey/Gold 150x230", 6.2, ""],
  };
  const L = (k, qty = 1) => ({ sku: R[k][0], item_sku: R[k][0], title: R[k][1], qty, weight_kg: R[k][2], bin: R[k][3] || null });
  const names = ["Sara K.", "Omar A.", "Rema T.", "Priya M.", "John D.", "Fatima R.", "Ali H.", "Nadia S.", "Mark P.", "Aisha B.", "Rahul V.", "Layla N.",
    "Chris W.", "Huda M.", "Arjun P.", "Mariam S.", "Tom B.", "Noor F.", "Daniel K.", "Zainab R.", "Kevin L.", "Hessa A.", "Anna M.", "Yusuf T.", "Meera J.", "Sam O."];
  const cities = ["Dubai", "Dubai", "Abu Dhabi", "Sharjah", "Dubai", "Ajman", "Dubai", "Ras Al Khaimah", "Dubai", "Al Ain"];
  let n = 0;
  const mk = (name, status, lines, o = {}) => {
    const i = n++;
    const kg = Math.round(lines.reduce((a, l) => a + l.weight_kg * l.qty, 0) * 10) / 10;
    return { order_key: "demo:" + name, order_name: name, channel: "shopify", order_type: "delivery", status, cod_amount: 0, comments: 0,
      customer_name: names[i % names.length], city: cities[i % cities.length], phone: "05" + String(10000000 + i * 7919).slice(0, 8),
      address: `Villa ${10 + i}, Street ${(i % 9) + 1}`, released_at: iso(now - (i % 6 + 1) * h), due_at: dueNext, weight_kg: kg,
      route: kg > 120 ? "heavy" : "courier", lines, events: [], ...o };
  };
  const HT = { channel: "home_trial", order_type: "home_trial" };
  const DN = { channel: "danube" };
  const orders = [
    // New
    mk("#1041", "new", [L("sg23")], { cod_amount: 1250 }),
    mk("#1042", "new", [L("boho"), L("sn815", 2)], { cod_amount: 980 }),
    mk("HT-261201-01", "new", [L("sn23"), L("sn815"), L("pai2535")], HT),
    mk("BB-S1-30000731044", "new", [L("leno1523")], DN),
    mk("#1043", "new", [L("als34", 6)], { cod_amount: 0, due_at: at18(1) }),          // over 120 kg: our transport
    mk("#1044", "new", [L("thermi815")], { due_at: iso(now - 1.5 * h) }),             // overdue
    mk("HT-261201-02", "new", [L("round15"), L("gy23")], { ...HT, due_at: at18(1) }),
    // Ready
    mk("#1037", "accepted", [L("jf23")], { cod_amount: 640 }),
    mk("BB-S1-30000731002", "accepted", [L("sn815")], DN),
    mk("#1038", "accepted", [L("rod23"), L("greg1523")], { cod_amount: 2150, due_at: iso(now - 0.5 * h) }),
    mk("HT-261130-03", "accepted", [L("vyron23"), L("marble1523")], HT),
    // Ready (saved by an older version)
    mk("#1033", "ready", [L("ser1523")], { awb_number: "ELT12345678", cod_amount: 520 }),
    mk("#1034", "ready", [L("pluto1030", 2)], { awb_number: "ELT12345679" }),
    mk("HT-261130-01", "ready", [L("gl23")], HT),
    mk("BB-S1-30000730990", "ready", [L("boho")], { ...DN, awb_number: "ELT12345680", due_at: iso(now - 2 * h) }),
    // Dispatched
    mk("#1027", "dispatched", [L("als34")], { awb_number: "ELT12345601" }),
    mk("#1029", "dispatched", [L("mek23")], { awb_number: "ELT12345602", cod_amount: 1890 }),
    mk("HT-261129-01", "dispatched", [L("gy23"), L("sg23")], HT),
    mk("BB-S1-30000730950", "dispatched", [L("leno1523")], { ...DN, awb_number: "ELT12345603" }),
    // Delivered
    mk("#1025", "delivered", [L("boho")], { awb_number: "ELT12345550" }),
    mk("#1026", "delivered", [L("sn23")], { awb_number: "ELT12345551", cod_amount: 1100 }),
    mk("HT-261128-02", "delivered", [L("vyron23")], HT),
    // Exceptions (with the warehouse note)
    mk("#1030", "oos", [L("eli23")], { comments: 1 }),
    mk("#1039", "oos", [L("sg23"), L("sn815")], { cod_amount: 1490 }),
    mk("BB-S1-30000731010", "oos", [L("marble1523")], DN),
    mk("#1028", "damaged", [L("ser1523")]),
    mk("#1035", "issue", [L("jf23")], { cod_amount: 640 }),
    mk("HT-261127-01", "returned", [L("pai2535"), L("round15")], HT),
  ];
  const notes = { "#1030": "Bin is empty, none of this label found", "#1039": "Simplicity Grey 200x300 not on the shelf; Snow 80x150 is fine",
    "BB-S1-30000731010": "Last piece has a stain in the corner, cannot send", "#1028": "Corner torn during picking, photo with Santhosh",
    "#1035": "Customer phone switched off, address unclear", "HT-261127-01": "Customer kept none; both rugs back, clean" };
  orders.forEach((o) => {
    o.events.push({ at: o.released_at, by: "HF system", company: "Handpicked Furniture", kind: "status", to: "new", body: "Sent to the warehouse" });
    if (notes[o.order_name]) o.events.push({ at: iso(now - 0.7 * h), by: "Santhosh Adhikari", company: "Al Sharqi", kind: "status", from: "new", to: o.status, body: notes[o.order_name] });
    if (o.comments) o.events.push({ at: iso(now - 0.4 * h), by: "Handpicked", company: "Handpicked Furniture", kind: "comment", body: "Checking with the customer now." });
    o.lines.forEach((l, i) => { l.line_no = i + 1; });
  });
  // alternatives offered for a swapped line (demo)
  const ALT = [
    { pick: "gy23", reason: "Same design and size, another colour", stock: 40 }, { pick: "gl23", reason: "Same design and size, another colour", stock: 46 },
    { pick: "greg1523", reason: "Same rug, another size", stock: 21 }, { pick: "sn23", reason: "Search result", stock: 26 },
    { pick: "rod23", reason: "Search result", stock: 22 }, { pick: "vyron23", reason: "Search result", stock: 27 },
  ];
  const find = (k) => orders.find((o) => o.order_key === k);
  const ev = (o, e) => { o.events.push({ at: new Date().toISOString(), ...who, ...e }); };
  return {
    async me() { return { name: who.by, role: DEMO_ROLE }; },
    async board() { return orders.map((o) => ({ ...o })); },
    async order(k) { return { ...find(k) }; },
    async setStatus(k, s, note) {
      const o = find(k);
      if (s === "new" && DEMO_ROLE === "warehouse") throw new Error("only Handpicked can move an order back to New");
      ev(o, { kind: "status", from: o.status, to: s, body: note }); o.status = s;
    },
    async comment(k, text) { const o = find(k); ev(o, { kind: "comment", body: text }); o.comments++; },
    async setAwb(k, awb) { const o = find(k); o.awb_number = awb; ev(o, { kind: "awb", body: "AWB " + awb }); },
    async alternatives(k, line, q) {
      const cur = find(k).lines.find((l) => l.line_no === line);
      const list = ALT.filter((a) => R[a.pick][0] !== cur.sku)
        .filter((a) => !q || (R[a.pick][0] + " " + R[a.pick][1]).toLowerCase().includes(q.toLowerCase()) || a.reason !== "Search result");
      return list.map((a) => ({ item_sku: R[a.pick][0], warehouse_sku: R[a.pick][0], title: R[a.pick][1], stock: a.stock, bin: R[a.pick][3] || null, reason: a.reason, _k: a.pick }));
    },
    async swap(k, line, itemSku, label, note) {
      const o = find(k); const l = o.lines.find((x) => x.line_no === line);
      const key = Object.keys(R).find((x) => R[x][0] === itemSku);
      ev(o, { kind: "swap", to: "new", body: `Replaced ${l.sku} (${l.title}) with ${label} (${R[key][1]}). ${note}` });
      Object.assign(l, L(key, l.qty), { line_no: line, replaced: true });
      o.status = "new"; o.due_at = dueNext;
      if (o.channel === "shopify") o.shopify_edits = [{ status: "pending", result: "demo: Shopify order would be edited (customer not notified)" }];
    },
    async setSlot(k, awb, v) { const o = find(k); o.slot = v; ev(o, { kind: "comment", body: v ? "Customer time slot saved" : "Customer time slot removed" }); return { ok: true, told_elite: !!o.awb_number, live: true }; },
    async setCustomer(k, c, tell) { const o = find(k); Object.assign(o, { customer_name: c.name, phone: c.phone, address: c.address, city: c.city }); ev(o, { kind: "comment", body: "Customer details changed" }); return { ok: true, told_elite: tell && !!o.awb_number, live: true }; },
    async upload(k, file) { return URL.createObjectURL(file); },
    async photos(k, stage, paths) { paths.forEach((p) => ev(find(k), { kind: "photo", to: stage, photo: p })); },
    async photoUrl(p) { return p; },
  };
}
