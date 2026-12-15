const Redis = require('ioredis');
const settings = require('../../config/settings');
const memory = new Map();
const maxKeys = 10000;
function cleanup(key) {
  const item = memory.get(key);
  if (item && item.expiresAt <= Date.now()) memory.delete(key);
}
function store(key, item) {
  if (!memory.has(key) && memory.size >= maxKeys) {
    for (const candidate of memory.keys()) cleanup(candidate);
    if (memory.size >= maxKeys) throw new Error('Memory store capacity reached');
  }
  memory.set(key, item);
}
let client;
let pending = 0;
async function command(...parts) {
  client ??= new Redis(settings.redis.url, {
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: 3000,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    retryStrategy: () => null,
  });
  const active = client;
  if (active.status === 'end') {
    client = null;
    return command(...parts);
  }
  if (pending >= 256) throw new Error('Redis queue full');
  pending++;
  try {
    return await active.call(...parts);
  } finally {
    pending--;
  }
}
const counterScript = `
  local value = redis.call('INCR', KEYS[1])
  if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return value
`;
async function set(key, value, ttlSeconds) {
  if (settings.redis.url) {
    await command('SET', key, JSON.stringify(value), 'EX', ttlSeconds);
    return;
  }
  store(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}
async function take(key) {
  if (settings.redis.url) {
    const raw = await command('GETDEL', key);
    return raw ? JSON.parse(raw) : null;
  }
  cleanup(key);
  const item = memory.get(key);
  memory.delete(key);
  return item?.value ?? null;
}
async function get(key) {
  if (settings.redis.url) {
    const raw = await command('GET', key);
    return raw ? JSON.parse(raw) : null;
  }
  cleanup(key);
  return memory.get(key)?.value ?? null;
}
async function increment(key, ttlSeconds) {
  if (settings.redis.url) {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) throw new Error('Invalid counter lifetime');
    return command('EVAL', counterScript, 1, key, ttlSeconds);
  }
  cleanup(key);
  const item = memory.get(key);
  const value = Number(item?.value ?? 0) + 1;
  store(key, { value, expiresAt: item?.expiresAt ?? Date.now() + ttlSeconds * 1000 });
  return value;
}
async function ready() {
  try {
    if (!settings.redis.url) return !settings.redis.required;
    return (await command('PING')) === 'PONG';
  } catch {
    return false;
  }
}
async function close() {
  client?.disconnect();
  client = null;
}
module.exports = { set, get, take, increment, ready, close };
