const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const normalizeEmail = (email) => email.trim().toLowerCase();
const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
const hashToken = (token) => createHash('sha256').update(token, 'utf8').digest('hex');
const safeEqual = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
};
const addSeconds = (date, seconds) => new Date(date.getTime() + seconds * 1000);
const requestContext = (req) => ({
  ipAddress: req.ip || null,
  userAgent: req.get('user-agent') || null,
  requestId: req.id,
});
const normalizeProfileInput = (profile) =>
  profile
    ? {
        ...profile,
        ...(Object.prototype.hasOwnProperty.call(profile, 'dioceseId')
          ? { dioceseId: profile.dioceseId == null ? null : BigInt(profile.dioceseId) }
          : {}),
      }
    : profile;
module.exports = {
  normalizeEmail,
  randomToken,
  hashToken,
  safeEqual,
  addSeconds,
  requestContext,
  normalizeProfileInput,
};
