const jwt = require('jsonwebtoken');
const { generateKeyPairSync, createPublicKey } = require('node:crypto');
const settings = require('../config/settings');

let privateKey = settings.auth.privateKey;
let publicKey = settings.auth.publicKey;
if (!privateKey || !publicKey) {
  if (settings.api.nodeEnv === 'production')
    throw new Error('JWT_PRIVATE_KEY and JWT_PUBLIC_KEY are required in production');
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  privateKey = pair.privateKey;
  publicKey = pair.publicKey;
}
const verificationKeys = {
  ...Object.fromEntries(Object.entries(settings.auth.publicKeys).map(([kid, key]) => [kid, key.replace(/\\n/g, '\n')])),
  [settings.auth.keyId]: publicKey,
};

const signAccessToken = ({ user, session, roles, permissions }) =>
  jwt.sign(
    {
      sub: user.id.toString(),
      sid: session.id,
      sv: user.sessionVersion,
      av: (user.authorizationVersion ?? BigInt(user.sessionVersion)).toString(),
      status: user.status,
      roles,
      permissions,
    },
    privateKey,
    {
      algorithm: 'RS256',
      keyid: settings.auth.keyId,
      issuer: settings.auth.issuer,
      audience: settings.auth.audience,
      expiresIn: settings.auth.accessTtlSeconds,
    },
  );

const verifyAccessToken = (token) => {
  const header = jwt.decode(token, { complete: true })?.header;
  const key = header?.kid && verificationKeys[header.kid];
  if (!key) throw new jwt.JsonWebTokenError('Unknown signing key');
  return jwt.verify(token, key, {
    algorithms: ['RS256'],
    issuer: settings.auth.issuer,
    audience: settings.auth.audience,
  });
};
const jwks = () => ({
  keys: Object.entries(verificationKeys).map(([kid, key]) => ({
    ...createPublicKey(key).export({ format: 'jwk' }),
    use: 'sig',
    alg: 'RS256',
    kid,
  })),
});

module.exports = { signAccessToken, verifyAccessToken, jwks };
