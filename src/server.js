const { openDatabase, defaultDatabasePath } = require('./db');
const { createGateway } = require('./services/paymentGateway');
const { createApp } = require('./app');
const { log } = require('./logger');

const port = Number(process.env.PORT) || 3000;
const db = openDatabase(defaultDatabasePath());
const gateway = createGateway();
const app = createApp(db, gateway);

app.listen(port, () => {
  log('info', 'server.started', { port, gateway: gateway.provider });
  console.log(`Loja rodando em http://localhost:${port}`);
});
