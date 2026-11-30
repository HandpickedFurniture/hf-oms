// HF OMS: order cards for the warehouse. Data lives in Supabase (schema hf), reached only through
// the fn_oms_* functions, which check that the signed-in person is an active HF OMS user.
// ?demo=1 runs with sample orders and no sign-in (nothing is saved).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";

const SUPABASE_URL = "https://jrevqijbzzwdcwxcnwfa.supabase.co";
const SUPABASE_KEY = "sb_publishable_I4J8srUWlXVnkI-9qGpPQg_XblXWZ8r"; // publishable key: safe in the browser
const DEMO = new URLSearchParams(location.search).has("demo");
// invite and reset links arrive as #access_token=...&type=invite|recovery; read it before the client clears the hash
const LINK_TYPE = new URLSearchParams(location.hash.slice(1)).get("type");
const sb = DEMO ? null : createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

const FLOW = ["new", "accepted", "ready", "dispatched", "delivered"];
const EXC = ["oos", "damaged", "issue", "returned"];
const LABEL = { new: "New", accepted: "Accepted", ready: "Ready", dispatched: "Dispatched", delivered: "Delivered",
  oos: "Out of stock", damaged: "Damaged", issue: "Issue", returned: "Returned" };
const NEXT = { new: ["accepted", "Accept"], accepted: ["ready", "Mark ready"], ready: ["dispatched", "Mark dispatched"],
  dispatched: ["delivered", "Mark delivered"] };
const CHANNEL = { shopify: "Website", danube: "Danube", whatsapp: "WhatsApp", home_trial: "Website", manual: "Manual", crm: "CRM" };

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = { me: null, orders: [], type: "all", q: "", overdueOnly: false, tab: "new", open: null, timer: null };

// ---------------------------------------------------------------- data layer
const api = DEMO ? demoApi() : {
  async me() { const { data, error } = await sb.rpc("fn_oms_me"); if (error) throw error; return data; },
  async board() { const { data, error } = await sb.rpc("fn_oms_board", { p_days: 14 }); if (error) throw error; return data || []; },
  async order(key) { const { data, error } = await sb.rpc("fn_oms_order", { p_key: key }); if (error) throw error; return data; },
  async setStatus(key, status, note, photo) {
    const { data, error } = await sb.rpc("fn_oms_set_status", { p_key: key, p_status: status, p_note: note ?? null, p_photo: photo ?? null });
    if (error) throw error; return data;
  },
  async comment(key, text, photo) { const { data, error } = await sb.rpc("fn_oms_comment", { p_key: key, p_text: text, p_photo: photo ?? null }); if (error) throw error; return data; },
  async setAwb(key, awb) { const { data, error } = await sb.rpc("fn_oms_set_awb", { p_key: key, p_awb: awb }); if (error) throw error; return data; },
  async upload(key, file) {
    const blob = await shrink(file);
    const path = `${key.replace(/[^a-zA-Z0-9_-]/g, "_")}/${Date.now()}.jpg`;
    const { error } = await sb.storage.from("hf-oms").upload(path, blob, { contentType: "image/jpeg" });
    if (error) throw error; return path;
  },
  async photoUrl(path) { const { data } = await sb.storage.from("hf-oms").createSignedUrl(path, 3600); return data?.signedUrl; },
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
  const lines = (o.lines || []).map((l) => `<li><span>${esc(l.sku)} × ${esc(l.qty)}</span>${l.bin ? `<span class="bin">Bin ${esc(l.bin)}</span>` : ""}</li>`).join("");
  const due = dueText(o);
  return `<button class="card s-${esc(o.status)} t-${esc(o.order_type)}${isOverdue(o) ? " overdue" : ""}" data-key="${esc(o.order_key)}">
    <div class="top"><span class="no">${esc(o.order_name)}</span>
      <span class="chips">${o.order_type === "home_trial" ? '<span class="chip ht">Home trial</span>' : `<span class="chip">${esc(CHANNEL[o.channel] || o.channel)}</span>`}
      ${o.order_type === "delivery" ? `<span class="chip cod">${esc(codText(o))}</span>` : ""}</span></div>
    <div>${esc(o.customer_name)}${o.city ? ` · ${esc(o.city)}` : ""}</div>
    <ul class="lines">${lines}</ul>
    <div class="meta"><span>${due ? (isOverdue(o) ? `<span class="chip over">${esc(due)}</span>` : esc(due)) : esc(LABEL[o.status] || "")}</span>
      <span>${o.awb_number ? "AWB " + esc(o.awb_number) + " · " : ""}${o.weight_kg ? esc(o.weight_kg) + " kg · " : ""}${o.comments ? o.comments + " comment" + (o.comments > 1 ? "s" : "") : "No comments"}</span></div>
  </button>`;
}

function renderBoard() {
  const list = visible();
  const by = Object.fromEntries([...FLOW, ...EXC].map((s) => [s, []]));
  list.forEach((o) => by[o.status]?.push(o));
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
  } catch (e) { if (!quiet) toast("Could not load orders: " + errMsg(e)); }
}

// ---------------------------------------------------------------- order detail
async function openOrder(key, refresh) {
  state.open = key;
  let o;
  try { o = await api.order(key); } catch (e) { toast(errMsg(e)); return; }
  $("#dTitle").innerHTML = `${esc(o.order_name)} <span class="chip st s-${esc(o.status)} bg-bar">${esc(LABEL[o.status])}</span>
    ${o.order_type === "home_trial" ? '<span class="chip ht">Home trial</span>' : '<span class="chip">Delivery</span>'}`;
  $("#dSub").textContent = `${CHANNEL[o.channel] || o.channel} · sent to warehouse ${o.released_at ? fmtTime(o.released_at) : "-"}`;
  const next = NEXT[o.status];
  const exceptionBtns = EXC.filter((s) => s !== o.status).map((s) => `<button class="btn st s-${s} bg-bar" data-exc="${s}">${LABEL[s]}</button>`).join("");
  const backBtn = EXC.includes(o.status) ? `<button class="btn" data-set="accepted">Back to Accepted</button>` : "";
  const due = dueText(o);
  const mapQ = encodeURIComponent([o.address, o.city].filter(Boolean).join(", "));
  const items = (o.lines || []).map((l) => `<tr><td><b>${esc(l.sku)}</b>${l.bin ? `<br><span class="muted">Bin ${esc(l.bin)}</span>` : ""}</td><td>${esc(l.title)}</td><td>${esc(l.qty)}</td></tr>`).join("");
  const events = await Promise.all((o.events || []).slice().reverse().map(async (e) => {
    const photo = e.photo ? await api.photoUrl(e.photo) : null;
    const what = e.kind === "status" ? `<b>${esc(e.from ? LABEL[e.from] + " → " : "")}${esc(LABEL[e.to] || e.to)}</b>` : e.kind === "awb" ? "<b>AWB</b>" : "";
    return `<li><div class="who">${esc(e.by || "")}${e.company ? " · " + esc(e.company) : ""} · ${esc(fmtTime(e.at))}</div>
      <div>${what} ${esc(e.body || "")}</div>${photo ? `<a href="${esc(photo)}" target="_blank" rel="noopener"><img src="${esc(photo)}" alt="Photo"></a>` : ""}</li>`;
  }));
  $("#dBody").innerHTML = `
    <div class="section"><h4>Status</h4>
      ${due ? `<p class="${isOverdue(o) ? "chip over" : "muted"}" style="display:inline-block">${esc(due)}</p>` : ""}
      <div class="actions">${next ? `<button class="btn primary" data-set="${next[0]}">${next[1]}</button>` : ""}${backBtn}${exceptionBtns}</div></div>
    <div class="section"><h4>Items</h4><table class="items"><tr><th>Warehouse SKU</th><th>Item</th><th>Qty</th></tr>${items}</table>
      <p class="muted">${o.weight_kg ? "About " + esc(o.weight_kg) + " kg" : ""}${o.route === "heavy" ? " · Over 120 kg: Handpicked arranges transport" : ""}</p></div>
    <div class="section"><h4>Customer</h4><dl class="kv">
      <dt>Name</dt><dd>${esc(o.customer_name)}</dd>
      <dt>Phone</dt><dd>${o.phone ? `<a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>` : "-"}</dd>
      <dt>Address</dt><dd>${esc(o.address)}${o.city ? ", " + esc(o.city) : ""}${mapQ ? ` · <a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${mapQ}">Map</a>` : ""}</dd>
      <dt>Payment</dt><dd>${o.order_type === "home_trial" ? "Home trial (no payment)" : esc(codText(o))}</dd></dl></div>
    <div class="section"><h4>Air waybill</h4>
      ${o.awb_pdf_url ? `<p><a class="btn primary" target="_blank" rel="noopener" href="${esc(o.awb_pdf_url)}">Print AWB</a></p>` : ""}
      ${o.order_type === "home_trial" ? '<p class="muted">Our driver picks up home trials; no AWB needed.</p>' : `
      <form id="awbForm" class="row"><input id="awbInput" type="text" placeholder="Elite AWB number" value="${esc(o.awb_number || "")}"><button class="btn">Save</button></form>`}
      <p><button class="btn" id="printSlip">Print pick slip</button></p></div>
    <div class="section"><h4>Comments and history</h4>
      <form id="commentForm" class="comment-box">
        <textarea id="commentText" rows="2" placeholder="Write a comment for Handpicked / the warehouse"></textarea>
        <div class="row"><input id="commentPhoto" type="file" accept="image/*" capture="environment"><button class="btn primary">Add</button></div>
      </form>
      <ul class="timeline">${events.join("")}</ul></div>`;
  $("#drawer").hidden = false;

  $("#dBody").querySelectorAll("[data-set]").forEach((b) => b.onclick = () => changeStatus(o, b.dataset.set));
  $("#dBody").querySelectorAll("[data-exc]").forEach((b) => b.onclick = () => exception(o, b.dataset.exc));
  $("#printSlip").onclick = () => printSlip(o);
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
  try { await fn(); toast(ok); await load(true); } catch (e) { toast(errMsg(e), 4000); }
}
async function changeStatus(o, s) { await act(() => api.setStatus(o.order_key, s), `${o.order_name}: ${LABEL[s]}`); }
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
  dlg.showModal();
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
  if (DEMO) { $("#demoTag").hidden = false; return enter({ name: "Demo user", role: "warehouse", company: "Al Sharqi" }); }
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
  load();
  clearInterval(state.timer);
  state.timer = setInterval(() => !document.hidden && load(true), 60000);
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
$("#refreshBtn").onclick = () => load();
$("#search").oninput = (e) => { state.q = e.target.value; renderBoard(); };
$("#overdueOnly").onchange = (e) => { state.overdueOnly = e.target.checked; renderBoard(); };
document.querySelectorAll(".seg button").forEach((b) => b.onclick = () => {
  document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
  state.type = b.dataset.type; renderBoard();
});
$("#tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) { state.tab = b.dataset.tab; renderBoard(); } };
$("#board").onclick = (e) => { const c = e.target.closest(".card"); if (c) openOrder(c.dataset.key); };
$("#closeDrawer").onclick = () => { $("#drawer").hidden = true; state.open = null; };
$("#drawer").onclick = (e) => { if (e.target.id === "drawer") $("#closeDrawer").click(); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#drawer").hidden && !$("#noteDlg").open) $("#closeDrawer").click(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.me) load(true); });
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
  const today18 = (() => { const d = new Date(); d.setUTCHours(14, 0, 0, 0); return d.getTime(); })();
  const mk = (n, o) => ({ order_key: "demo:" + n, order_name: n, channel: "shopify", order_type: "delivery", cod_amount: 0, comments: 0,
    city: "Dubai", phone: "0500000000", address: "Villa 12, Street 4, Al Barsha", released_at: iso(now - 3 * h), due_at: iso(today18), events: [], ...o });
  const orders = [
    mk("#1031", { status: "new", customer_name: "Sara K.", cod_amount: 1250, weight_kg: 10.8, lines: [{ sku: "HF1370GG2030", title: "Simplicity Grey 200x300", qty: 1, bin: "I3-00-003" }] }),
    mk("HT-261130-02", { channel: "home_trial", order_type: "home_trial", status: "new", customer_name: "Omar A.", city: "Abu Dhabi",
      lines: [{ sku: "S11140WC2030", title: "Snow White 200x300", qty: 1 }, { sku: "E11140WC815", title: "Snow 80x150", qty: 1 }, { sku: "JT1WT2535C", title: "Pai White 250x350", qty: 1 }] }),
    mk("BB-S1-30000731002", { channel: "danube", status: "accepted", customer_name: "Rema T.", weight_kg: 2.2, lines: [{ sku: "E11140WC815", title: "Snow 80x150", qty: 1 }] }),
    mk("#1029", { status: "ready", customer_name: "Priya M.", awb_number: "ELT12345678", cod_amount: 640, due_at: iso(now - 2 * h), lines: [{ sku: "HFJF4CBK2030R", title: "Jute Flat 200x300", qty: 1 }], comments: 1 }),
    mk("#1027", { status: "dispatched", customer_name: "John D.", awb_number: "ELT12345601", lines: [{ sku: "ALS1000BB3040", title: "Alisa 300x400", qty: 1 }] }),
    mk("#1025", { status: "delivered", customer_name: "Fatima R.", lines: [{ sku: "HF2130CG1522", title: "Boho Cream Grey 150x220", qty: 1 }] }),
    mk("#1030", { status: "oos", customer_name: "Ali H.", lines: [{ sku: "E610ABkGo2030", title: "Eli Black Gold 200x300", qty: 1 }], comments: 1 }),
    mk("HT-261129-01", { channel: "home_trial", order_type: "home_trial", status: "dispatched", customer_name: "Nadia S.", lines: [{ sku: "HF1370GY2030", title: "Greg 200x300", qty: 1 }] }),
    mk("#1028", { status: "damaged", customer_name: "Mark P.", lines: [{ sku: "S11140G1523R", title: "Serenity Grey 150x230", qty: 1 }] }),
  ];
  const find = (k) => orders.find((o) => o.order_key === k);
  const ev = (o, e) => { o.events.push({ at: new Date().toISOString(), by: "Demo user", company: "Al Sharqi", ...e }); };
  return {
    async me() { return { name: "Demo user", role: "warehouse" }; },
    async board() { return orders.map((o) => ({ ...o })); },
    async order(k) { return { ...find(k) }; },
    async setStatus(k, s, note) { const o = find(k); ev(o, { kind: "status", from: o.status, to: s, body: note }); o.status = s; },
    async comment(k, text) { const o = find(k); ev(o, { kind: "comment", body: text }); o.comments++; },
    async setAwb(k, awb) { const o = find(k); o.awb_number = awb; ev(o, { kind: "awb", body: "AWB " + awb }); },
    async upload() { return null; },
    async photoUrl() { return null; },
  };
}
