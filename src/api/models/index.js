const { PrismaClient } = require('@prisma/client');
const settings = require('../../config/settings');

const clientOptions = { transactionOptions: { maxWait: 10000, timeout: 15000 } };

if (settings.db.url) {
  clientOptions.datasources = {
    db: {
      url: settings.db.url,
    },
  };
}

const prisma = globalThis.__identityPrismaClient ?? new PrismaClient(clientOptions);

if (settings.api.nodeEnv !== 'production') {
  globalThis.__identityPrismaClient = prisma;
}

module.exports = prisma;
