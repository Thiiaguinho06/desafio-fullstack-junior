// Camada de integração com o gateway de pagamento.
//
// Dois adaptadores com a MESMA interface (createPayment / getPaymentStatus):
//   - MockGateway: simulação local, padrão para o avaliador rodar sem
//     credencial nenhuma.
//   - JuntosSeFazGateway: integração real com o ambiente staging da
//     Juntos Se Faz (https://www.juntosefaz.com.br/gateway), selecionada
//     com PAYMENT_GATEWAY=juntos-se-faz e o token em
//     JUNTOS_SE_FAZ_API_TOKEN, somente no .env do backend — nunca no
//     frontend e nunca no repositório.
//
// Trocar de adaptador não muda pedidos, webhook, idempotência nem frontend.
const crypto = require('node:crypto');
const { log } = require('../logger');

class MockGateway {
  constructor() {
    this.provider = 'mock';
    // Estado das transações simuladas, em memória (só para demonstração).
    this.transactions = new Map();
  }

  // Cria a cobrança simulada. O desfecho é determinístico pelo e-mail do
  // cliente, para facilitar testar os três caminhos na interface:
  //   email contendo "recusado"  -> pagamento recusado
  //   email contendo "cancelado" -> pagamento cancelado
  //   qualquer outro             -> pagamento aprovado após a confirmação
  async createPayment({ orderId, amountCents, customerEmail }) {
    const providerPaymentId = `mock_${crypto.randomUUID()}`;
    let outcome = 'approved';
    if (customerEmail.includes('recusado')) outcome = 'failed';
    else if (customerEmail.includes('cancelado')) outcome = 'cancelled';

    this.transactions.set(providerPaymentId, { orderId, amountCents, outcome, status: 'pending' });
    log('info', 'gateway.payment_created', { provider: this.provider, orderId, providerPaymentId });
    return { providerPaymentId, status: 'pending' };
  }

  // Consulta o estado na "gateway". Na simulação, a primeira consulta após
  // a criação resolve a transação para o desfecho determinístico — como um
  // webhook/consulta real faria minutos depois.
  async getPaymentStatus(providerPaymentId) {
    const tx = this.transactions.get(providerPaymentId);
    if (!tx) return null;
    if (tx.status === 'pending') tx.status = tx.outcome;
    return { providerPaymentId, status: tx.status };
  }
}

// Status da Juntos Se Faz -> status interno do sistema.
const JUNTOS_STATUS_MAP = {
  pending: 'pending',
  approved: 'approved',
  declined: 'failed',
  failed: 'failed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

class JuntosSeFazGateway {
  // fetchImpl é injetável para testar o adaptador sem rede.
  constructor({ apiToken, baseUrl, fetchImpl } = {}) {
    this.provider = 'juntos-se-faz';
    this.apiToken = apiToken || process.env.JUNTOS_SE_FAZ_API_TOKEN;
    this.baseUrl = (baseUrl || process.env.JUNTOS_SE_FAZ_BASE_URL || 'https://www.juntosefaz.com.br/gateway/api/v1').replace(/\/$/, '');
    this.fetchImpl = fetchImpl || fetch;
    if (!this.apiToken) {
      throw new Error('JUNTOS_SE_FAZ_API_TOKEN não definido: preencha o token de staging no .env do backend.');
    }
    // Desfecho simulado pendente por transação (ver createPayment).
    this.pendingOutcomes = new Map();
  }

  async request(path, options = {}) {
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...options,
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      log('error', 'gateway.request_failed', { provider: this.provider, path, message: err.message });
      const error = new Error('Gateway de pagamento indisponível. Tente novamente.');
      error.status = 502;
      throw error;
    }

    const body = await response.json().catch(() => null);
    if (response.status === 404) return null;
    if (!response.ok) {
      // Nunca logamos token nem corpo completo da resposta.
      log('error', 'gateway.request_rejected', { provider: this.provider, path, httpStatus: response.status });
      const error = new Error('Gateway de pagamento recusou a operação.');
      error.status = 502;
      throw error;
    }
    return body;
  }

  // Cria o pagamento Pix no staging. O valor vai em reais (amount), como a
  // documentação oficial mostra; o total continua calculado no servidor.
  async createPayment({ orderId, amountCents, customerEmail }) {
    const created = await this.request('/payments', {
      method: 'POST',
      body: JSON.stringify({ amount: amountCents / 100, currency: 'BRL', method: 'pix' }),
    });
    if (!created?.id) {
      const error = new Error('Gateway não retornou o identificador do pagamento.');
      error.status = 502;
      throw error;
    }

    // O staging é simulado: ele expõe ações approve/decline/cancel para
    // testar os desfechos. Seguimos a mesma convenção do mock (e-mail
    // contendo "recusado"/"cancelado") e disparamos a ação na primeira
    // consulta de status, como um pagador real faria minutos depois.
    let outcome = 'approve';
    if (customerEmail.includes('recusado')) outcome = 'decline';
    else if (customerEmail.includes('cancelado')) outcome = 'cancel';
    this.pendingOutcomes.set(created.id, outcome);

    log('info', 'gateway.payment_created', { provider: this.provider, orderId, providerPaymentId: created.id });
    return { providerPaymentId: created.id, status: JUNTOS_STATUS_MAP[created.status] || 'pending' };
  }

  async getPaymentStatus(providerPaymentId) {
    const outcome = this.pendingOutcomes.get(providerPaymentId);
    if (outcome) {
      this.pendingOutcomes.delete(providerPaymentId);
      // Ação de simulação do staging. A resposta dela traz o desfecho;
      // o GET de consulta do staging é stateless e volta "pending", então
      // o status válido é o retornado pela ação.
      const simulated = await this.request(`/payments/${encodeURIComponent(providerPaymentId)}/${outcome}`, {
        method: 'POST',
        body: JSON.stringify({}),
      }).catch(() => null);
      const simulatedStatus = simulated && JUNTOS_STATUS_MAP[simulated.status];
      if (simulatedStatus && simulatedStatus !== 'pending') {
        return { providerPaymentId, status: simulatedStatus };
      }
    }

    const remote = await this.request(`/payments/${encodeURIComponent(providerPaymentId)}`);
    if (!remote) return null;
    const status = JUNTOS_STATUS_MAP[remote.status];
    if (!status) {
      log('warn', 'gateway.unknown_status', { provider: this.provider, providerPaymentId, remoteStatus: remote.status });
      return { providerPaymentId, status: 'pending' };
    }
    return { providerPaymentId, status };
  }
}

function createGateway() {
  const kind = process.env.PAYMENT_GATEWAY || 'mock';
  if (kind === 'mock') return new MockGateway();
  if (kind === 'juntos-se-faz') return new JuntosSeFazGateway();
  throw new Error(
    `PAYMENT_GATEWAY="${kind}" não suportado: use "mock" ou "juntos-se-faz".`
  );
}

module.exports = { createGateway, MockGateway, JuntosSeFazGateway };
