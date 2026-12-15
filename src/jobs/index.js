const settings = require('../config/settings');
const { logger } = require('../config/logger');
const { expireSessions, expireRoles, expireUploads, auditAvatars } = require('./cleanup');
const { processMail, processAvatarDeletes, processIntegration } = require('./outbox');
const { version: appVersion } = require('../../package.json');
const metrics = require('../services/metrics-service');
let timer;
const running = new Map();

function schedule(task) {
  if (running.has(task)) return running.get(task);
  const job = task.name;
  const active = Promise.resolve()
    .then(task)
    .then(
      () => metrics.increment('identity_background_jobs_total', { job, outcome: 'success' }),
      (err) => {
        metrics.increment('identity_background_jobs_total', { job, outcome: 'failure' });
        logger.error({ err, job }, 'Background job failed');
      },
    )
    .finally(() => running.delete(task));
  running.set(task, active);
  return active;
}
function run() {
  return Promise.all(
    [
      processMail,
      processIntegration,
      processAvatarDeletes,
      expireSessions,
      expireRoles,
      expireUploads,
      auditAvatars,
    ].map(schedule),
  );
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
  await Promise.all(running.values());
}
module.exports = { startJobs, stopJobs, run };
