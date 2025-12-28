require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const session = require("express-session");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

const { initDb } = require("./db");

/* =======================
   DATA DIR (persistant)
   - Local: ./data
   - Render: /var/data (via env DATA_DIR)
======================= */
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, "data.sqlite");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

/* =======================
   APP & DB
======================= */
const app = express();
const db = initDb(DB_PATH);

app.use(helmet());
app.use(cors());
app.use(express.json());

app.set("trust proxy", 1);

app.use(session({
  secret: process.env.SESSION_SECRET || "dev-secret",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production"
  }
}));

/* =======================
   STATIC
======================= */
app.use("/uploads", express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, "public")));

/* =======================
   UPLOAD IMAGES
======================= */
const imgStorage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^\w.\-]+/g, "_");
    const uniq = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
    cb(null, `${uniq}_${safe}`);
  }
});

const uploadImages = multer({
  storage: imgStorage,
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB
});

/* =======================
   HELPERS
======================= */
function requireAdmin(req, res, next) {
  if (req.session?.isAdmin) return next();
  return res.status(401).json({ error: "Non autorisé" });
}

function productDTO(row) {
  const imgs = db.prepare("SELECT filename FROM images WHERE product_id=? ORDER BY id ASC")
    .all(row.id)
    .map(i => "/uploads/" + i.filename);

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    price_eur: (row.price_cents / 100).toFixed(2),
    stock: row.stock,
    created_at: row.created_at,
    images: imgs
  };
}

/* =======================
   EMAIL NOTIF
======================= */
function makeTransporter() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const to = process.env.ADMIN_NOTIFY_TO;

  if (!host || !user || !pass || !to) return null;

  return nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || "true") === "true",
    auth: { user, pass }
  });
}

async function sendAdminMail(order) {
  const transporter = makeTransporter();
  if (!transporter) return;

  const subject = `🛒 Nouvelle commande #${order.id} - ${order.product_title}`;
  const text =
`Nouvelle commande reçue

Produit: ${order.product_title}
Quantité: ${order.quantity}
Prix total: ${order.total_eur} €
Discord: ${order.discord_tag}
Code de commande: ${order.verify_code}
PayPal Order ID: ${order.paypal_order_id}

Vérification: demande au client son code de commande sur Discord, puis envoie-lui le produit.
`;

  await transporter.sendMail({
    from: process.env.SMTP_USER,
    to: process.env.ADMIN_NOTIFY_TO,
    subject,
    text
  });
}

/* =======================
   ADMIN AUTH (2 comptes)
======================= */
app.post("/api/admin/login", (req, res) => {
  const { email, password } = req.body || {};

  const candidates = [
    { email: process.env.ADMIN1_EMAIL, pass: process.env.ADMIN1_PASSWORD },
    { email: process.env.ADMIN2_EMAIL, pass: process.env.ADMIN2_PASSWORD }
  ].filter(x => x.email && x.pass);

  const ok = candidates.some(a =>
    String(email || "").toLowerCase() === String(a.email).toLowerCase() &&
    String(password || "") === String(a.pass)
  );

  if (!ok) return res.status(401).json({ error: "Identifiants invalides" });

  req.session.isAdmin = true;
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/admin/me", (req, res) => {
  res.json({ isAdmin: !!req.session?.isAdmin });
});

/* =======================
   PRODUCTS
======================= */
app.get("/api/products", (req, res) => {
  const rows = db.prepare("SELECT * FROM products ORDER BY id DESC").all();
  res.json(rows.map(productDTO));
});

app.post("/api/admin/products", requireAdmin, uploadImages.array("images", 8), (req, res) => {
  const { title, description, price_eur, stock } = req.body || {};

  if (!title || !description || price_eur == null || stock == null) {
    return res.status(400).json({ error: "Champs requis manquants" });
  }

  const price = Number(price_eur);
  const s = Number(stock);

  if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: "Prix invalide" });
  if (!Number.isInteger(s) || s < 0) return res.status(400).json({ error: "Stock invalide" });

  const price_cents = Math.round(price * 100);

  const info = db.prepare(
    "INSERT INTO products (title, description, price_cents, stock) VALUES (?,?,?,?)"
  ).run(title.trim(), description.trim(), price_cents, s);

  const pid = info.lastInsertRowid;
  for (const f of req.files || []) {
    db.prepare("INSERT INTO images (product_id, filename) VALUES (?,?)").run(pid, f.filename);
  }

  const row = db.prepare("SELECT * FROM products WHERE id=?").get(pid);
  res.status(201).json(productDTO(row));
});

app.delete("/api/admin/products/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);

  const imgs = db.prepare("SELECT filename FROM images WHERE product_id=?").all(id);
  for (const img of imgs) {
    const p = path.join(UPLOADS_DIR, img.filename);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  db.prepare("DELETE FROM products WHERE id=?").run(id);
  res.json({ ok: true });
});

/* =======================
   PAYPAL HELPERS
======================= */
app.get("/api/paypal-client-id", (req, res) => {
  res.type("text/plain").send(process.env.PAYPAL_CLIENT_ID || "");
});

async function paypalAccessToken() {
  const base = process.env.PAYPAL_BASE;
  const client = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;

  const auth = Buffer.from(`${client}:${secret}`).toString("base64");

  const r = await fetch(`${base}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  if (!r.ok) throw new Error("PayPal OAuth error");
  const data = await r.json();
  return data.access_token;
}

/* =======================
   CHECKOUT
======================= */
app.post("/api/checkout/create-order", async (req, res) => {
  try {
    const { productId, quantity, discordTag } = req.body || {};
    const pid = Number(productId);
    const qty = Number(quantity);

    if (!discordTag || !String(discordTag).trim()) {
      return res.status(400).json({ error: "Pseudo Discord requis" });
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: "Quantité invalide" });
    }

    const product = db.prepare("SELECT * FROM products WHERE id=?").get(pid);
    if (!product) return res.status(404).json({ error: "Produit introuvable" });
    if (product.stock < qty) return res.status(400).json({ error: "Stock insuffisant" });

    const verifyCode = crypto.randomBytes(4).toString("hex").toUpperCase();
    const totalValue = ((product.price_cents * qty) / 100).toFixed(2);

    const token = await paypalAccessToken();
    const base = process.env.PAYPAL_BASE;

    const r = await fetch(`${base}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          description: product.title,
          amount: { currency_code: "EUR", value: totalValue }
        }]
      })
    });

    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data?.message || "Create order failed", details: data });

    db.prepare(`
      INSERT INTO orders (product_id, discord_tag, verify_code, paypal_order_id, quantity, unit_price_cents, status)
      VALUES (?,?,?,?,?,?,?)
    `).run(pid, String(discordTag).trim(), verifyCode, data.id, qty, product.price_cents, "CREATED");

    res.json({ paypalOrderId: data.id, verifyCode });
  } catch (e) {
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

app.post("/api/checkout/capture-order", async (req, res) => {
  try {
    const { paypalOrderId } = req.body || {};
    if (!paypalOrderId) return res.status(400).json({ error: "paypalOrderId requis" });

    const token = await paypalAccessToken();
    const base = process.env.PAYPAL_BASE;

    const r = await fetch(`${base}/v2/checkout/orders/${paypalOrderId}/capture`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json"
      }
    });

    const data = await r.json();
    if (!r.ok) return res.status(400).json({ error: data?.message || "Capture failed", details: data });

    const status = data?.status;
    if (status !== "COMPLETED") {
      return res.status(400).json({ error: `Paiement non complété: ${status || "inconnu"}`, details: data });
    }

    // Décrémenter le stock en transaction + passer commande en CAPTURED
    const tx = db.transaction(() => {
      const order = db.prepare(`
        SELECT id, product_id, quantity, status
        FROM orders
        WHERE paypal_order_id = ?
      `).get(paypalOrderId);

      if (!order) throw new Error("Commande introuvable");
      if (order.status === "CAPTURED") return; // idempotent

      const product = db.prepare("SELECT stock FROM products WHERE id=?").get(order.product_id);
      if (!product) throw new Error("Produit introuvable");
      if (product.stock < order.quantity) throw new Error("Stock insuffisant");

      db.prepare("UPDATE products SET stock = stock - ? WHERE id=?")
        .run(order.quantity, order.product_id);

      db.prepare("UPDATE orders SET status=? WHERE paypal_order_id=?")
        .run("CAPTURED", paypalOrderId);
    });

    tx();

    // Email notif (best effort)
    const row = db.prepare(`
      SELECT o.id, o.discord_tag, o.verify_code, o.paypal_order_id, o.quantity, o.unit_price_cents,
             p.title as product_title
      FROM orders o
      JOIN products p ON p.id = o.product_id
      WHERE o.paypal_order_id = ?
    `).get(paypalOrderId);

    try {
      if (row) {
        const total_eur = ((row.unit_price_cents * row.quantity) / 100).toFixed(2);
        await sendAdminMail({
          id: row.id,
          product_title: row.product_title,
          quantity: row.quantity,
          total_eur,
          discord_tag: row.discord_tag,
          verify_code: row.verify_code,
          paypal_order_id: row.paypal_order_id
        });
      }
    } catch (e) {
      console.error("Email failed:", e.message);
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || "Erreur serveur" });
  }
});

/* =======================
   ORDERS (ADMIN)
======================= */
app.get("/api/admin/orders", requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT o.id, o.discord_tag, o.verify_code, o.paypal_order_id, o.quantity, o.status, o.delivery_status, o.created_at,
           p.title as product_title, p.price_cents
    FROM orders o
    JOIN products p ON p.id = o.product_id
    ORDER BY o.id DESC
  `).all();

  res.json(rows.map(r => ({
    id: r.id,
    product_title: r.product_title,
    price_eur: (r.price_cents / 100).toFixed(2),
    quantity: r.quantity,
    discord_tag: r.discord_tag,
    verify_code: r.verify_code,
    paypal_order_id: r.paypal_order_id,
    status: r.status,
    delivery_status: r.delivery_status,
    created_at: r.created_at
  })));
});

app.post("/api/admin/orders/:id/mark-sent", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  db.prepare(`UPDATE orders SET delivery_status='SENT' WHERE id=?`).run(id);
  res.json({ ok: true });
});

/* =======================
   START
======================= */
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ http://localhost:${PORT}`));