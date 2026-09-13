const settings = require('../config/settings');
function parseCookies(header = '') {
  const decode = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return Object.fromEntries(
    header
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes('='))
      .map((part) => {
        const index = part.indexOf('=');
        return [decode(part.slice(0, index)), decode(part.slice(index + 1))];
      }),
  );
}
const refreshCookieOptions = {
  httpOnly: true,
  secure: settings.auth.cookieSecure,
  sameSite: settings.auth.cookieSameSite,
  path: '/api/v1/auth',
  maxAge: settings.auth.idleTtlSeconds * 1000,
  ...(settings.auth.cookieDomain ? { domain: settings.auth.cookieDomain } : {}),
};
const getRefreshCookie = (req) => parseCookies(req.get('cookie'))[settings.auth.refreshCookieName];
const setRefreshCookie = (res, token) => res.cookie(settings.auth.refreshCookieName, token, refreshCookieOptions);
const clearRefreshCookie = (res) => res.clearCookie(settings.auth.refreshCookieName, refreshCookieOptions);
module.exports = { parseCookies, refreshCookieOptions, getRefreshCookie, setRefreshCookie, clearRefreshCookie };
