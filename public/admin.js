const $ = (s) => document.querySelector(s);
let ORDERS_CACHE = [];

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function me() {
  const r = await fetch("/api/admin/me");
  return await r.json();
}

$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  const body = Object.fromEntries(fd.entries());

  const r = await fetch("/api/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  const data = await r.json();
  $("#loginMsg").textContent = r.ok ? "✅ Connecté" : ("❌ " + (data.error || "Erreur"));
  load();
});

$("#logout").addEventListener("click", async () => {
  await fetch("/api/admin/logout", { method: "POST" });
  load();
});

$("#create").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = $("#createMsg");
  msg.textContent = "Création…";

  const fd = new FormData(e.currentTarget);
  const r = await fetch("/api/admin/products", { method: "POST", body: fd });
  const data = await r.json();

  msg.textContent = r.ok ? "✅ Produit créé" : ("❌ " + (data.error || "Erreur"));
  if (r.ok) e.currentTarget.reset();

  loadProducts();
});

async function loadProducts() {
  const r = await fetch("/api/products");
  const products = await r.json();
  const root = $("#list");
  root.innerHTML = "";

  for (const p of products) {
    const div = document.createElement("div");
    div.style.borderTop = "1px solid rgba(255,255,255,.1)";
    div.style.paddingTop = "10px";
    div.style.marginTop = "10px";

    div.innerHTML = `
      <b>${escapeHtml(p.title)}</b> — ${p.price_eur} € — Stock: <b>${p.stock}</b>
      <button data-del="${p.id}" style="margin-left:8px;">Supprimer</button>
    `;
    root.appendChild(div);
  }

  root.querySelectorAll("[data-del]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del");
      const r = await fetch(`/api/admin/products/${id}`, { method: "DELETE" });
      if (!r.ok) alert("Suppression refusée (pas admin ?)");
      loadProducts();
    });
  });
}

function filterByDateRange(list) {
  const fromEl = $("#dateFrom");
  const toEl = $("#dateTo");
  const from = fromEl?.value ? new Date(fromEl.value + "T00:00:00") : null;
  const to = toEl?.value ? new Date(toEl.value + "T23:59:59") : null;

  return list.filter(o => {
    const d = new Date(o.created_at);
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  });
}

function renderOrders(orders) {
  const root = $("#orders");
  root.innerHTML = "";

  if (!orders.length) {
    root.innerHTML = `<div style="opacity:.8">Aucune commande.</div>`;
    return;
  }

  for (const o of orders) {
    const div = document.createElement("div");
    div.style.borderTop = "1px solid rgba(255,255,255,.1)";
    div.style.paddingTop = "10px";
    div.style.marginTop = "10px";

    div.innerHTML = `
      <b>#${o.id}</b> — ${escapeHtml(o.product_title)} — ${o.price_eur} € (x${o.quantity})
      <div style="opacity:.85; margin-top:4px">
        Discord: ${escapeHtml(o.discord_tag)} • Code: <b>${escapeHtml(o.verify_code)}</b>
      </div>
      <div style="opacity:.75; margin-top:4px">
        PayPal: ${escapeHtml(o.status)} • Livraison: ${escapeHtml(o.delivery_status)} • ${new Date(o.created_at).toLocaleString()}
      </div>
      <div style="margin-top:8px">
        <button data-sent="${o.id}">Marquer comme envoyé</button>
      </div>
    `;
    root.appendChild(div);
  }

  root.querySelectorAll("[data-sent]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-sent");
      await fetch(`/api/admin/orders/${id}/mark-sent`, { method: "POST" });
      loadOrders();
    });
  });
}

async function loadOrders() {
  const r = await fetch("/api/admin/orders");
  if (!r.ok) return;

  ORDERS_CACHE = await r.json();
  applyFilters();
}

function applyFilters() {
  const q = ($("#orderSearch")?.value || "").trim().toLowerCase();
  let list = filterByDateRange(ORDERS_CACHE);

  if (q) {
    list = list.filter(o => {
      const hay = [o.verify_code, o.discord_tag, o.product_title, String(o.id)]
        .join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  renderOrders(list);
}

$("#orderSearch")?.addEventListener("input", applyFilters);
$("#applyDateFilter")?.addEventListener("click", applyFilters);
$("#clearDateFilter")?.addEventListener("click", () => {
  $("#dateFrom").value = "";
  $("#dateTo").value = "";
  applyFilters();
});

async function load() {
  const who = await me();
  $("#logout").style.display = who.isAdmin ? "block" : "none";
  await loadProducts();
  if (who.isAdmin) await loadOrders();
}
load();