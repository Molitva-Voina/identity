const jwt = require('jsonwebtoken');
const { createPublicKey, randomUUID } = require('node:crypto');
const settings = require('../config/settings');

function signServiceToken({ audience, scopes = [] }) {
  const auth = settings.outboundServiceAuth;
  if (!auth.privateKey || !auth.keyId) throw new Error('Identity outbound service JWT is not configured');
  if (auth.ttlSeconds > 300) throw new Error('Identity outbound service JWT TTL must be <= 300 seconds');
  return jwt.sign(
    {
      sub: auth.subject,
      jti: randomUUID(),
      ...(scopes.length ? { scope: [...new Set(scopes)].sort().join(' ') } : {}),
    },
    auth.privateKey,
    {
      algorithm: 'RS256',
      keyid: auth.keyId,
      issuer: auth.issuer,
      audience,
      expiresIn: auth.ttlSeconds,
    },
  );
}

function serviceJwks() {
  const auth = settings.outboundServiceAuth;
  if (!auth.publicKey || !auth.keyId) return { keys: [] };
  return {
    keys: [{ ...createPublicKey(auth.publicKey).export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: auth.keyId }],
  };
}

module.exports = { signServiceToken, serviceJwks };
