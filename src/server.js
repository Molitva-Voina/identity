const { validateConfiguration } = require('./config/validate');
validateConfiguration();
const app = require('./app');
const settings = require('./config/settings');
const prisma = require('./api/models');
const store = require('./integrations/redis/store');
const { logger } = require('./config/logger');
const { startJobs, stopJobs } = require('./jobs');
const rabbitmq = require('./integrations/rabbitmq-publisher');
const { version: appVersion } = require('../package.json');
const server = app.listen(settings.api.port, () => {
  logger.info({ component: 'api', appVersion, port: settings.api.port }, 'Identity API started');
  startJobs();
  rabbitmq.probe().catch((error) => {
    logger.warn({ errorCode: error.code ?? 'RABBITMQ_PROBE_FAILED' }, 'RabbitMQ startup probe failed');
  });
});
async function shutdown(signal) {
  logger.info({ signal }, 'Shutting down');
  server.close(async () => {
    await stopJobs();
    await rabbitmq.close();
    await Promise.allSettled([prisma.$disconnect(), store.close()]);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
module.exports = server;
