const net = require('node:net');
const tls = require('node:tls');
const settings = require('../../config/settings');
const memory = new Map();
const cleanup = (key) => {
  const item = memory.get(key);
  if (item && item.expiresAt <= Date.now()) memory.delete(key);
};
const encode = (parts) =>
  Buffer.from(
    `*${parts.length}\r\n${parts
      .map((part) => {
        const value = String(part);
        return `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
      })
      .join('')}`,
  );
function parse(buffer, offset = 0) {
  const end = buffer.indexOf('\r\n', offset);
  if (end < 0) return null;
  const type = String.fromCharCode(buffer[offset]);
  const head = buffer.subarray(offset + 1, end).toString();
  if (type === '+' || type === ':') return { value: type === ':' ? Number(head) : head, offset: end + 2 };
  if (type === '-') throw new Error(head);
  if (type === '$') {
    const length = Number(head);
    if (length === -1) return { value: null, offset: end + 2 };
    const final = end + 2 + length + 2;
    if (buffer.length < final) return null;
    return { value: buffer.subarray(end + 2, end + 2 + length).toString(), offset: final };
  }
  if (type === '*') {
    const count = Number(head);
    const values = [];
    let cursor = end + 2;
    for (let i = 0; i < count; i += 1) {
      const parsed = parse(buffer, cursor);
      if (!parsed) return null;
      values.push(parsed.value);
      cursor = parsed.offset;
    }
    return { value: values, offset: cursor };
  }
  throw new Error('Unsupported Redis response');
}
async function command(...parts) {
  const url = new URL(settings.redis.url);
  const socketFactory = url.protocol === 'rediss:' ? tls.connect : net.connect;
  const commands = [];
  if (url.password)
    commands.push([
      'AUTH',
      ...(url.username ? [decodeURIComponent(url.username)] : []),
      decodeURIComponent(url.password),
    ]);
  const database = url.pathname.slice(1);
  if (database && database !== '0') commands.push(['SELECT', database]);
  commands.push(parts);
  return new Promise((resolve, reject) => {
    const socket = socketFactory({
      host: url.hostname,
      port: Number(url.port || 6379),
      servername: url.protocol === 'rediss:' ? url.hostname : undefined,
    });
    let buffer = Buffer.alloc(0);
    let expected = commands.length;
    const values = [];
    const timeout = setTimeout(() => socket.destroy(new Error('Redis timeout')), 3000);
    socket.on('connect', () => commands.forEach((item) => socket.write(encode(item))));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        while (values.length < expected) {
          const parsed = parse(buffer);
          if (!parsed) break;
          values.push(parsed.value);
          buffer = buffer.subarray(parsed.offset);
        }
        if (values.length === expected) {
          clearTimeout(timeout);
          socket.end();
          resolve(values.at(-1));
        }
      } catch (err) {
        socket.destroy(err);
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}
async function set(key, value, ttlSeconds) {
  if (settings.redis.url) {
    await command('SET', key, JSON.stringify(value), 'EX', ttlSeconds);
    return;
  }
  memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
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
    const value = await command('INCR', key);
    if (value === 1) await command('EXPIRE', key, ttlSeconds);
    return value;
  }
  cleanup(key);
  const item = memory.get(key);
  const value = Number(item?.value ?? 0) + 1;
  memory.set(key, { value, expiresAt: item?.expiresAt ?? Date.now() + ttlSeconds * 1000 });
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
async function close() {}
module.exports = { set, get, take, increment, ready, close };
