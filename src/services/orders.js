// Regras de negócio de pedidos e pagamentos.
// Estados do pedido:  pending -> paid | cancelled | failed
// Estados do pagamento: pending -> approved | cancelled | failed
// Um pedido só vira "paid" quando o gateway confirma "approved" — o
// frontend nunca decide isso.
const crypto = require('node:crypto');
const { log } = require('../logger');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function listProducts(db) {
  return db.prepare('SELECT id, name, description, price_cents FROM products ORDER BY id').all();
}

function validateCustomer(body) {
  const name = typeof body?.customerName === 'string' ? body.customerName.trim() : '';
  const email = typeof body?.customerEmail === 'string' ? body.customerEmail.trim().toLowerCase() : '';
  if (name.length < 2) throw new HttpError(400, 'Informe o nome do cliente.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Informe um e-mail válido.');
  return { name, email };
}

function validateItems(db, body) {
  if (!Array.isArray(body?.items) || body.items.length === 0) {
    throw new HttpError(400, 'O pedido precisa de pelo menos um item.');
  }
  const find = db.prepare('SELECT id, price_cents FROM products WHERE id = ?');
  return body.items.map((item) => {
    const product = find.get(item?.productId);
    if (!product) throw new HttpError(400, `Produto ${item?.productId} não existe.`);
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      throw new HttpError(400, 'Quantidade deve ser um inteiro entre 1 e 10.');
    }
    // O preço vem do banco, nunca do cliente.
    return { productId: product.id, quantity, unitPriceCents: product.price_cents };
  });
}

function createOrder(db, body) {
  const customer = validateCustomer(body);
  const items = validateItems(db, body);
  const totalCents = items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0);
  const orderId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO orders (id, customer_name, customer_email, total_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(orderId, customer.name, customer.email, totalCents, 'pending', now);
    const insertItem = db.prepare(
      'INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?)'
    );
    for (const item of items) insertItem.run(orderId, item.productId, item.quantity, item.unitPriceCents);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  log('info', 'order.created', { orderId, totalCents });
  return getOrder(db, orderId);
}

function getOrder(db, orderId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return null;
  const items = db
    .prepare(
      `SELECT oi.product_id AS productId, p.name, oi.quantity, oi.unit_price_cents AS unitPriceCents
       FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?`
    )
    .all(orderId);
  const payment = db
    .prepare('SELECT id, provider, status, amount_cents AS amountCents FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(orderId);
  return {
    id: order.id,
    customerName: order.customer_name,
    customerEmail: order.customer_email,
    totalCents: order.total_cents,
    status: order.status,
    createdAt: order.created_at,
    items,
    payment: payment || null,
  };
}

// Inicia o pagamento de um pedido. Idempotência: se o cliente enviar a
// mesma Idempotency-Key de novo (ex.: clicou duas vezes), devolvemos o
// pagamento já criado em vez de cobrar duas vezes.
async function startPayment(db, gateway, orderId, idempotencyKey) {
  const order = getOrder(db, orderId);
  if (!order) throw new HttpError(404, 'Pedido não encontrado.');
  if (order.status === 'paid') throw new HttpError(409, 'Pedido já está pago.');

  if (idempotencyKey) {
    const existing = db.prepare('SELECT * FROM payments WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing) {
      log('info', 'payment.idempotent_replay', { orderId, paymentId: existing.id });
      return { paymentId: existing.id, status: existing.status, provider: existing.provider, providerPaymentId: existing.provider_payment_id };
    }
  }

  const created = await gateway.createPayment({
    orderId,
    amountCents: order.totalCents,
    customerEmail: order.customerEmail,
  });

  const paymentId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO payments (id, order_id, provider, provider_payment_id, amount_cents, status, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(paymentId, orderId, gateway.provider, created.providerPaymentId, order.totalCents, created.status, idempotencyKey || null, now, now);

  log('info', 'payment.started', { orderId, paymentId, provider: gateway.provider });
  return { paymentId, status: created.status, provider: gateway.provider, providerPaymentId: created.providerPaymentId };
}

// Consulta o gateway e sincroniza pedido + pagamento no banco.
// Transições são de mão única: um pagamento finalizado nunca "desaprova".
async function refreshPaymentStatus(db, gateway, paymentId) {
  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (!payment) throw new HttpError(404, 'Pagamento não encontrado.');

  if (payment.status !== 'pending') {
    return { paymentId, status: payment.status, orderStatus: getOrder(db, payment.order_id).status };
  }

  const remote = await gateway.getPaymentStatus(payment.provider_payment_id);
  if (!remote) throw new HttpError(502, 'Gateway não reconhece esta transação.');

  const now = new Date().toISOString();
  db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
    .run(remote.status, now, paymentId, 'pending');

  const orderStatus = { approved: 'paid', cancelled: 'cancelled', failed: 'failed' }[remote.status];
  if (orderStatus) {
    db.prepare('UPDATE orders SET status = ? WHERE id = ? AND status = ?')
      .run(orderStatus, payment.order_id, 'pending');
  }

  log('info', 'payment.status_synced', { paymentId, orderId: payment.order_id, status: remote.status });
  return { paymentId, status: remote.status, orderStatus: getOrder(db, payment.order_id).status };
}

// Webhook: o gateway avisa o backend sobre a transação. Validamos o
// segredo compartilhado e tratamos duplicidade — o mesmo aviso pode
// chegar mais de uma vez e o efeito deve acontecer uma só (idempotência).
async function handleWebhook(db, gateway, body, secretHeader) {
  const expected = process.env.GATEWAY_WEBHOOK_SECRET;
  if (expected && secretHeader !== expected) {
    log('warn', 'webhook.rejected', { reason: 'invalid_secret' });
    throw new HttpError(401, 'Assinatura do webhook inválida.');
  }

  const providerPaymentId = body?.providerPaymentId;
  if (!providerPaymentId) throw new HttpError(400, 'Informe providerPaymentId.');

  const payment = db.prepare('SELECT * FROM payments WHERE provider_payment_id = ?').get(providerPaymentId);
  if (!payment) throw new HttpError(404, 'Transação não encontrada.');

  // Não confiamos no status do payload: consultamos o gateway, igual à
  // rota de consulta. Webhook duplicado cai no caminho já finalizado.
  const result = await refreshPaymentStatus(db, gateway, payment.id);
  log('info', 'webhook.processed', { paymentId: payment.id, status: result.status });
  return result;
}

module.exports = { HttpError, listProducts, createOrder, getOrder, startPayment, refreshPaymentStatus, handleWebhook };
