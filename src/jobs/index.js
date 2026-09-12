const settings = require('../config/settings');
const { logger } = require('../config/logger');
const { cleanupExpired } = require('./cleanup');
const { processOutbox } = require('./outbox');
const { version: appVersion } = require('../../package.json');
let timer;
let activeRun;
async function run() {
  if (activeRun) return activeRun;
  activeRun = (async () => {
    try {
      await cleanupExpired();
      await processOutbox();
    } catch (err) {
      logger.error({ err }, 'Background job failed');
    } finally {
      activeRun = undefined;
    }
  })();
  return activeRun;
}
function startJobs() {
  if (timer) return;
  if (!settings.jobs.enabled) {
    logger.info({ component: 'jobs', appVersion, enabled: false }, 'Identity jobs disabled');
    return;
  }
  timer = setInterval(run, settings.jobs.intervalMs);
  timer.unref();
  logger.info(
    { component: 'jobs', appVersion, enabled: true, intervalMs: settings.jobs.intervalMs },
    'Identity jobs started',
  );
  run();
}
async function stopJobs() {
  if (timer) clearInterval(timer);
  timer = null;
  await activeRun;
}
module.exports = { startJobs, stopJobs, run };
