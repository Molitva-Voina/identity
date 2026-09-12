const prisma = require('../api/models');

const forbidden = /password|token|secret|cookie|authorization|oauth.*code/i;
function sanitizeAuditMetadata(value) {
  if (Array.isArray(value)) return value.map(sanitizeAuditMetadata);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !forbidden.test(key))
        .map(([key, item]) => [key, sanitizeAuditMetadata(item)]),
    );
  return value;
}
const recordAuthEvent = (event, db = prisma) =>
  db.authEvent.create({ data: { ...event, metadata: sanitizeAuditMetadata(event.metadata ?? {}) } });
async function listAuthEvents({ where, page, limit }) {
  const [items, total] = await prisma.$transaction([
    prisma.authEvent.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'desc' } }),
    prisma.authEvent.count({ where }),
  ]);
  return { items, total };
}
module.exports = { sanitizeAuditMetadata, recordAuthEvent, listAuthEvents };
