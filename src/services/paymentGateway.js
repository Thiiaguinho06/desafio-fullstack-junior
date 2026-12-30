// Camada de integração com o gateway de pagamento.
//
// O edital permite simulação documentada quando o sandbox exige credenciais
// aprovadas manualmente — é o caso de Pagsmile (conta + chaves AK/SK + IP na
// allowlist) e Juntos Se Faz (token de staging fornecido pelo gateway).
// Por isso o padrão é o MockGateway abaixo, claramente identificado.
//
// Para ligar um gateway real, crie outra classe com a MESMA interface
// (createPayment / getPaymentStatus) lendo as credenciais de variáveis de
// ambiente — nunca do frontend — e selecione em createGateway().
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

function createGateway() {
  const kind = process.env.PAYMENT_GATEWAY || 'mock';
  if (kind !== 'mock') {
    // Falha explícita em vez de fingir integração: sem credenciais de
    // sandbox aprovadas, nenhum gateway real é chamado.
    throw new Error(
      `PAYMENT_GATEWAY="${kind}" não implementado: use "mock" ou implemente o adaptador em src/services/paymentGateway.js`
    );
  }
  return new MockGateway();
}

module.exports = { createGateway, MockGateway };
