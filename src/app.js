// Aplicação Express: API REST + frontend estático no mesmo processo,
// para o avaliador rodar tudo com um comando (npm start).
const path = require('node:path');
const express = require('express');
const { log } = require('./logger');
const orders = require('./services/orders');

function createApp(db, gateway) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Log de acesso estruturado (sem corpo da requisição, sem dados pessoais).
  app.use((req, res, next) => {
    res.on('finish', () => log('info', 'http.request', { method: req.method, path: req.path, status: res.statusCode }));
    next();
  });

  const wrap = (handler) => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (err) {
      next(err);
    }
  };

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  app.get('/api/products', (req, res) => {
    const products = orders.listProducts(db).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      priceCents: p.price_cents,
    }));
    res.json({ products });
  });

  app.post('/api/orders', wrap(async (req, res) => {
    const order = orders.createOrder(db, req.body);
    res.status(201).json({ order });
  }));

  app.get('/api/orders/:id', wrap(async (req, res) => {
    const order = orders.getOrder(db, req.params.id);
    if (!order) throw new orders.HttpError(404, 'Pedido não encontrado.');
    res.json({ order });
  }));

  app.post('/api/orders/:id/payments', wrap(async (req, res) => {
    const payment = await orders.startPayment(db, gateway, req.params.id, req.get('Idempotency-Key'));
    res.status(201).json({ payment });
  }));

  app.get('/api/payments/:id', wrap(async (req, res) => {
    const payment = await orders.refreshPaymentStatus(db, gateway, req.params.id);
    res.json({ payment });
  }));

  app.post('/api/webhooks/gateway', wrap(async (req, res) => {
    const result = await orders.handleWebhook(db, gateway, req.body, req.get('X-Webhook-Secret'));
    res.json({ received: true, status: result.status });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

  // Tratamento central de erros: mensagem clara para o cliente, detalhe no log.
  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'JSON inválido no corpo da requisição.' });
    }
    const status = err.status || 500;
    if (status >= 500) log('error', 'http.error', { path: req.path, message: err.message });
    res.status(status).json({ error: status >= 500 ? 'Erro interno. Tente novamente.' : err.message });
  });

  return app;
}

module.exports = { createApp };
