const prisma = require('../api/models');
const { normalizeRoute } = require('../utils/route-utils');

const counters = new Map();
const durations = new Map();
const readiness = { postgres: 0, redis: 0, objectStorage: 0 };
const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const ALWAYS_EXPORTED_COUNTERS = ['identity_introspection_failures_total', 'identity_service_auth_failures_total'];
const esc = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
const labels = (values) =>
  Object.entries(values)
    .map(([key, value]) => `${key}="${esc(value)}"`)
    .join(',');
const metricKey = (name, values) => `${name}|${labels(values)}`;
function increment(name, values = {}, amount = 1) {
  const key = metricKey(name, values);
  counters.set(key, (counters.get(key) ?? 0) + amount);
}
function observe(name, values, seconds) {
  const key = metricKey(name, values);
  const current = durations.get(key) ?? { count: 0, sum: 0, buckets: HTTP_DURATION_BUCKETS.map(() => 0) };
  current.count += 1;
  current.sum += seconds;
  HTTP_DURATION_BUCKETS.forEach((upperBound, index) => {
    if (seconds <= upperBound) current.buckets[index] += 1;
  });
  durations.set(key, current);
}
function middleware(req, res, next) {
  const started = process.hrtime.bigint();
  res.once('finish', () => {
    const route = normalizeRoute(req);
    const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
    const method = req.method;
    increment('identity_http_requests_total', { method, route, status_class: statusClass });
    observe(
      'identity_http_request_duration_seconds',
      { method, route },
      Number(process.hrtime.bigint() - started) / 1e9,
    );
  });
  next();
}
function setReadiness(checks) {
  readiness.postgres = checks.postgres ? 1 : 0;
  readiness.redis = checks.oauthStore ? 1 : 0;
  readiness.objectStorage = checks.objectStorage ? 1 : 0;
}
async function databaseMetrics() {
  const [
    sessions,
    outbox,
    accounts,
    oldest,
    avatarDeletes,
    oldestAvatarDelete,
    avatarUploads,
    notificationOutbox,
    oldestNotification,
    rabbitOutbox,
    oldestRabbit,
    deliveryStates,
  ] = await Promise.all([
    prisma.authSession.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.outboxEvent.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.user.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.outboxEvent.findFirst({
      where: { status: { in: ['PENDING', 'FAILED'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.outboxEvent.count({
      where: { topic: { in: ['avatar.object-delete', 'media.avatar-delete'] }, status: { in: ['PENDING', 'FAILED'] } },
    }),
    prisma.outboxEvent.findFirst({
      where: { topic: { in: ['avatar.object-delete', 'media.avatar-delete'] }, status: { in: ['PENDING', 'FAILED'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.avatarUpload.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.outboxEvent.count({
      where: { topic: { startsWith: 'mail.' }, status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
    }),
    prisma.outboxEvent.findFirst({
      where: { topic: { startsWith: 'mail.' }, status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.outboxDelivery.count({
      where: { sink: 'rabbitmq', status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
    }),
    prisma.outboxDelivery.findFirst({
      where: { sink: 'rabbitmq', status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.outboxDelivery.groupBy({ by: ['sink', 'status'], _count: { _all: true } }),
  ]);
  const lines = [];
  for (const row of sessions) lines.push(`identity_sessions{status="${row.status.toLowerCase()}"} ${row._count._all}`);
  for (const row of outbox)
    lines.push(`identity_outbox_events{status="${row.status.toLowerCase()}"} ${row._count._all}`);
  for (const row of accounts) lines.push(`identity_accounts{status="${row.status.toLowerCase()}"} ${row._count._all}`);
  for (const row of avatarUploads) {
    lines.push(`identity_avatar_upload_sessions{status="${row.status.toLowerCase()}"} ${row._count._all}`);
  }
  for (const row of deliveryStates) {
    const channelLabels = `channel="${row.sink}",status="${row.status.toLowerCase()}"`;
    lines.push(`identity_event_channel_deliveries{${channelLabels}} ${row._count._all}`);
  }
  const oldestPendingAge = oldest ? Math.max(0, (Date.now() - oldest.createdAt.getTime()) / 1000) : 0;
  lines.push(`identity_outbox_oldest_pending_age_seconds ${oldestPendingAge}`);
  const oldestAvatarDeleteAge = oldestAvatarDelete
    ? Math.max(0, (Date.now() - oldestAvatarDelete.createdAt.getTime()) / 1000)
    : 0;
  lines.push(`identity_avatar_delete_queue_size ${avatarDeletes}`);
  lines.push(`identity_avatar_delete_oldest_age_seconds ${oldestAvatarDeleteAge}`);
  lines.push(`identity_avatar_orphan_cleanup_backlog ${avatarDeletes}`);
  lines.push(`identity_avatar_orphan_cleanup_oldest_age_seconds ${oldestAvatarDeleteAge}`);
  const oldestNotificationAge = oldestNotification
    ? Math.max(0, (Date.now() - oldestNotification.createdAt.getTime()) / 1000)
    : 0;
  lines.push(`identity_notification_outbox_size ${notificationOutbox}`);
  lines.push(`identity_notification_outbox_oldest_age_seconds ${oldestNotificationAge}`);
  const oldestRabbitAge = oldestRabbit ? Math.max(0, (Date.now() - oldestRabbit.createdAt.getTime()) / 1000) : 0;
  lines.push(`identity_rabbitmq_outbox_size ${rabbitOutbox}`);
  lines.push(`identity_rabbitmq_outbox_lag_seconds ${oldestRabbitAge}`);
  return lines;
}
function renderRuntimeMetrics() {
  const lines = [
    '# HELP identity_http_requests_total HTTP requests by normalized route and status class.',
    '# TYPE identity_http_requests_total counter',
  ];
  for (const name of ALWAYS_EXPORTED_COUNTERS) {
    if (!counters.has(metricKey(name, {}))) counters.set(metricKey(name, {}), 0);
  }
  lines.push(
    '# HELP identity_introspection_failures_total Inactive or invalid access-token introspection results.',
    '# TYPE identity_introspection_failures_total counter',
    '# HELP identity_service_auth_failures_total Rejected service credentials or service scopes.',
    '# TYPE identity_service_auth_failures_total counter',
  );
  for (const [key, value] of counters) {
    const [name, labelSet] = key.split('|');
    lines.push(`${name}${labelSet ? `{${labelSet}}` : ''} ${value}`);
  }
  lines.push(
    '# HELP identity_http_request_duration_seconds Request duration histogram.',
    '# TYPE identity_http_request_duration_seconds histogram',
  );
  for (const [key, value] of durations) {
    const [name, labelSet] = key.split('|');
    const bucketLabels = (le) => `{${labelSet ? `${labelSet},` : ''}le="${le}"}`;
    HTTP_DURATION_BUCKETS.forEach((upperBound, index) =>
      lines.push(`${name}_bucket${bucketLabels(upperBound)} ${value.buckets[index]}`),
    );
    lines.push(`${name}_bucket${bucketLabels('+Inf')} ${value.count}`);
    const suffix = labelSet ? `{${labelSet}}` : '';
    lines.push(`${name}_count${suffix} ${value.count}`, `${name}_sum${suffix} ${value.sum}`);
  }
  lines.push(
    '# TYPE identity_readiness gauge',
    `identity_readiness{dependency="postgres"} ${readiness.postgres}`,
    `identity_readiness{dependency="redis"} ${readiness.redis}`,
    `identity_readiness{dependency="object_storage"} ${readiness.objectStorage}`,
  );
  return lines;
}
async function render() {
  const lines = renderRuntimeMetrics();
  lines.push(...(await databaseMetrics()));
  return `${lines.join('\n')}\n`;
}

module.exports = { increment, middleware, normalizeRoute, observe, render, renderRuntimeMetrics, setReadiness };
