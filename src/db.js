// Banco de dados: SQLite pelo módulo nativo do Node (node:sqlite).
// Escolha: o avaliador roda o projeto com um comando, sem instalar banco.
// As tabelas são criadas automaticamente na primeira execução.
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const PRODUCTS = [
  { id: 1, name: 'Garrafa térmica 750ml', description: 'Aço inox, mantém a água gelada por até 24h.', price_cents: 8990 },
  { id: 2, name: 'Faixa elástica de treino', description: 'Kit com 3 intensidades para treino em casa.', price_cents: 4990 },
  { id: 3, name: 'Mochila esportiva 20L', description: 'Compartimento para tênis e bolso impermeável.', price_cents: 15990 },
];

function openDatabase(databasePath) {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents > 0)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL,
      PRIMARY KEY (order_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      provider TEXT NOT NULL,
      provider_payment_id TEXT,
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const insert = db.prepare(
    'INSERT OR IGNORE INTO products (id, name, description, price_cents) VALUES (?, ?, ?, ?)'
  );
  for (const p of PRODUCTS) insert.run(p.id, p.name, p.description, p.price_cents);

  return db;
}

function defaultDatabasePath() {
  if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
  // Na Vercel o disco é efêmero: banco do demo vive em /tmp e reinicia a cada cold start.
  if (process.env.VERCEL) return '/tmp/treino-store.db';
  return path.join(__dirname, '..', 'data.db');
}

module.exports = { openDatabase, defaultDatabasePath };
