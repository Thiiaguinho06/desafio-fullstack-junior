// Entrada serverless (Vercel): reaproveita o mesmo app Express do servidor local.
const { openDatabase, defaultDatabasePath } = require('../src/db');
const { createGateway } = require('../src/services/paymentGateway');
const { createApp } = require('../src/app');

const db = openDatabase(defaultDatabasePath());
const gateway = createGateway();

module.exports = createApp(db, gateway);
