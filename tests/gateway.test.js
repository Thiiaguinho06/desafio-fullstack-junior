// Testes do adaptador Juntos Se Faz com fetch falso (sem rede, sem token real).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JuntosSeFazGateway, createGateway } = require('../src/services/paymentGateway');

function fakeFetch(responses, calls) {
  return async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift();
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      json: async () => next.body,
    };
  };
}

test('cria pagamento Pix no staging com Bearer e valor em reais', async () => {
  const calls = [];
  const gateway = new JuntosSeFazGateway({
    apiToken: 'token-de-teste',
    fetchImpl: fakeFetch([{ status: 201, body: { id: 'payments_abc', status: 'pending' } }], calls),
  });

  const created = await gateway.createPayment({
    orderId: 'pedido-1',
    amountCents: 14990,
    customerEmail: 'cliente@exemplo.com',
  });

  assert.equal(created.providerPaymentId, 'payments_abc');
  assert.equal(created.status, 'pending');
  assert.equal(calls[0].url, 'https://www.juntosefaz.com.br/gateway/api/v1/payments');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer token-de-teste');
  assert.deepEqual(JSON.parse(calls[0].options.body), { amount: 149.9, currency: 'BRL', method: 'pix' });
});

test('consulta dispara a simulação e mapeia declined para failed', async () => {
  const calls = [];
  const gateway = new JuntosSeFazGateway({
    apiToken: 'token-de-teste',
    fetchImpl: fakeFetch(
      [
        { status: 201, body: { id: 'payments_xyz', status: 'pending' } },
        { status: 200, body: { id: 'payments_xyz', status: 'declined' } },
        { status: 200, body: { id: 'payments_xyz', status: 'declined' } },
      ],
      calls
    ),
  });

  await gateway.createPayment({ orderId: 'pedido-2', amountCents: 1000, customerEmail: 'recusado@exemplo.com' });
  const status = await gateway.getPaymentStatus('payments_xyz');

  assert.equal(status.status, 'failed');
  assert.match(calls[1].url, /\/payments\/payments_xyz\/decline$/);
});

test('sem token o adaptador falha explicitamente', () => {
  assert.throws(() => new JuntosSeFazGateway({ apiToken: '' }), /JUNTOS_SE_FAZ_API_TOKEN/);
});

test('createGateway usa mock por padrão', () => {
  delete process.env.PAYMENT_GATEWAY;
  assert.equal(createGateway().provider, 'mock');
});
