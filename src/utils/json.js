const hiddenFields = new Set(['passwordHash', 'tokenHash', 'clientSecret']);
const jsonReplacer = (key, value) =>
  hiddenFields.has(key) ? undefined : typeof value === 'bigint' ? value.toString() : value;
const toJsonSafe = (value) => JSON.parse(JSON.stringify(value, jsonReplacer));
const success = (req, data, meta = {}) => ({ data: toJsonSafe(data), meta: { requestId: req.id, ...meta } });
module.exports = { jsonReplacer, toJsonSafe, success };
