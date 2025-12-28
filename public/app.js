const $ = (s) => document.querySelector(s);

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function loadProducts() {
  const r = await fetch("/api/products");
  const products = await r.json();
  const root = $("#products");
  root.innerHTML = "";

  for (const p of products) {
    const img = p.images?.[0];
    const el = document.createElement("div");
    el.className = "card";

    el.innerHTML = `
      ${img ? `<img class="thumb" src="${img}" alt="">` : ""}
      <h3>${escapeHtml(p.title)}</h3>
      <p class="price">${p.price_eur} €</p>
      <p>${escapeHtml(p.description)}</p>

      <p class="hint">Stock disponible : <b>${p.stock}</b></p>

      <label>Quantité</label>
      <input type="number" id="qty-${p.id}" min="1" step="1" value="1"
        ${p.stock <= 0 ? "disabled" : ""} />

      <label>Pseudo Discord (obligatoire)</label>
      <input type="text" id="discord-${p.id}" placeholder="ex: pseudo ou @pseudo"
        ${p.stock <= 0 ? "disabled" : ""} />

      <small class="hint">
        Sert uniquement à vérifier que l’acheteur est bien la personne qui m’a contacté sur Discord.
      </small>

      <button data-buy="${p.id}" data-stock="${p.stock}"
        ${p.stock <= 0 ? "disabled" : ""}>
        ${p.stock <= 0 ? "Rupture" : "Payer"}
      </button>

      <div class="paypal" id="pp-${p.id}"></div>
    `;

    root.appendChild(el);
  }

  root.querySelectorAll("[data-buy]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.getAttribute("data-buy"));
      const stock = Number(btn.getAttribute("data-stock"));
      const qty = Number(document.querySelector(`#qty-${id}`).value);
      const discord = document.querySelector(`#discord-${id}`).value.trim();

      if (!Number.isInteger(qty) || qty <= 0) {
        return alert("Quantité invalide.");
      }
      if (qty > stock) {
        return alert("Quantité supérieure au stock.");
      }
      if (!discord) {
        return alert("Entre ton pseudo Discord.");
      }

      btn.disabled = true;
      btn.textContent = "Chargement PayPal…";

      await mountPayPalButtons(id, qty, discord);
      btn.remove();
    });
  });
}

async function mountPayPalButtons(productId, quantity, discordTag) {
  const clientId = await (await fetch("/api/paypal-client-id")).text();
  if (!clientId) {
    alert("PayPal non configuré.");
    return;
  }

  let verifyCode = null;

  const s = document.createElement("script");
  s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=EUR&components=buttons`;
  s.onload = () => {
    paypal.Buttons({
      createOrder: async () => {
        const r = await fetch("/api/checkout/create-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productId, quantity, discordTag })
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || "Erreur commande");

        verifyCode = data.verifyCode;
        return data.paypalOrderId;
      },
      onApprove: async (data) => {
        const r = await fetch("/api/checkout/capture-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paypalOrderId: data.orderID })
        });
        const out = await r.json();
        if (!r.ok) throw new Error(out.error || "Erreur paiement");

        alert(
          "✅ Paiement validé\n\n" +
          "Code de commande : " + verifyCode + "\n\n" +
          "Envoie ce code sur Discord pour vérification."
        );

        window.location.reload();
      }
    }).render(`#pp-${productId}`);
  };

  document.head.appendChild(s);
}

loadProducts();