// Testes automatizados da API com o runner nativo do Node (node:test).
// Rodam contra um banco SQLite em memória, sem tocar em dados reais.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const { MockGateway } = require('../src/services/paymentGateway');
const { createApp } = require('../src/app');

let server;
let baseUrl;

before(async () => {
  const db = openDatabase(':memory:');
  const app = createApp(db, new MockGateway());
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(() => server.close());

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function createOrder(email = 'cliente@exemplo.com') {
  const { status, body } = await request('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Cliente Teste',
      customerEmail: email,
      items: [{ productId: 1, quantity: 2 }],
    }),
  });
  assert.equal(status, 201);
  return body.order;
}

test('lista produtos com preço em centavos', async () => {
  const { status, body } = await request('/api/products');
  assert.equal(status, 200);
  assert.equal(body.products.length, 3);
  assert.equal(body.products[0].priceCents, 8990);
});

test('cria pedido calculando o total no servidor', async () => {
  const order = await createOrder();
  assert.equal(order.status, 'pending');
  assert.equal(order.totalCents, 8990 * 2);
});

test('rejeita pedido com e-mail inválido', async () => {
  const { status, body } = await request('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Cliente Teste',
      customerEmail: 'nao-e-email',
      items: [{ productId: 1, quantity: 1 }],
    }),
  });
  assert.equal(status, 400);
  assert.match(body.error, /e-mail/);
});

test('rejeita produto inexistente e quantidade inválida', async () => {
  const badProduct = await request('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Cliente Teste',
      customerEmail: 'cliente@exemplo.com',
      items: [{ productId: 999, quantity: 1 }],
    }),
  });
  assert.equal(badProduct.status, 400);

  const badQuantity = await request('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Cliente Teste',
      customerEmail: 'cliente@exemplo.com',
      items: [{ productId: 1, quantity: 0 }],
    }),
  });
  assert.equal(badQuantity.status, 400);
});

test('fluxo completo: paga e o pedido vira paid', async () => {
  const order = await createOrder();
  const started = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'teste-fluxo-completo' },
    body: JSON.stringify({}),
  });
  assert.equal(started.status, 201);
  assert.equal(started.body.payment.status, 'pending');

  const checked = await request(`/api/payments/${started.body.payment.paymentId}`);
  assert.equal(checked.body.payment.status, 'approved');
  assert.equal(checked.body.payment.orderStatus, 'paid');
});

test('idempotência: mesma chave devolve o mesmo pagamento', async () => {
  const order = await createOrder();
  const first = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'teste-idempotencia' },
    body: JSON.stringify({}),
  });
  const second = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'teste-idempotencia' },
    body: JSON.stringify({}),
  });
  assert.equal(second.body.payment.paymentId, first.body.payment.paymentId);
});

test('pagamento recusado marca o pedido como failed', async () => {
  const order = await createOrder('recusado@exemplo.com');
  const started = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const checked = await request(`/api/payments/${started.body.payment.paymentId}`);
  assert.equal(checked.body.payment.status, 'failed');
  assert.equal(checked.body.payment.orderStatus, 'failed');
});

test('webhook duplicado não muda o resultado', async () => {
  const order = await createOrder();
  const started = await request(`/api/orders/${order.id}/payments`, {
    method: 'POST',
    body: JSON.stringify({}),
  });

  const providerPaymentId = started.body.payment.providerPaymentId;
  const hook1 = await request('/api/webhooks/gateway', {
    method: 'POST',
    body: JSON.stringify({ providerPaymentId }),
  });
  const hook2 = await request('/api/webhooks/gateway', {
    method: 'POST',
    body: JSON.stringify({ providerPaymentId }),
  });
  assert.equal(hook1.body.status, 'approved');
  assert.equal(hook2.body.status, 'approved');

  const unknown = await request('/api/webhooks/gateway', {
    method: 'POST',
    body: JSON.stringify({ providerPaymentId: 'mock_inexistente' }),
  });
  assert.equal(unknown.status, 404);
});

test('pedido inexistente retorna 404', async () => {
  const { status } = await request('/api/orders/nao-existe');
  assert.equal(status, 404);
});
