const express = require('express');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const rateLimit = require('../../middleware/rate-limit');
const originCheck = require('../../middleware/origin-check');
const { authenticateAccessToken, requireActiveUser } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { requestContext } = require('../../utils/security');
const { setRefreshCookie } = require('../../utils/cookies');
const oauth = require('../../services/oauth-service');
const authRouter = express.Router();
authRouter.get('/:provider/start', rateLimit('oauth'), validate(validators.oauthStart), async (req, res) => {
  const result = await oauth.startOAuth(req.validatedParams.provider, 'login', {
    returnUrl: req.validatedQuery.returnUrl,
  });
  res.redirect(302, result.authorizationUrl);
});
authRouter.get('/:provider/callback', validate(validators.oauthCallback), async (req, res) => {
  const result = await oauth.handleOAuthCallback(req.validatedParams.provider, req.validatedQuery, requestContext(req));
  res.redirect(302, result.redirectUrl);
});
authRouter.post('/exchange', originCheck, validate(validators.oauthExchange), async (req, res) => {
  const result = await oauth.exchangeOAuthFlow(req.body.flowCode, req.body, requestContext(req));
  if (result.refreshToken) {
    setRefreshCookie(res, result.refreshToken);
    delete result.refreshToken;
  }
  res.json(success(req, result));
});
authRouter.post('/registration-context', originCheck, validate(validators.oauthRegistrationContext), async (req, res) =>
  res.json(success(req, await oauth.getOAuthRegistrationContext(req.body.flowToken))),
);
authRouter.post('/complete-registration', originCheck, validate(validators.oauthComplete), async (req, res) => {
  const result = await oauth.completeOAuthRegistration(req.body.flowToken, req.body, requestContext(req));
  if (result.refreshToken) {
    setRefreshCookie(res, result.refreshToken);
    delete result.refreshToken;
  }
  res.status(201).json(success(req, result));
});

const meRouter = express.Router();
meRouter.use(authenticateAccessToken, requireActiveUser);
meRouter.get('/', async (req, res) => res.json(success(req, await oauth.listOAuthAccounts(req.auth.user.id))));
meRouter.post('/:provider/link', validate(validators.provider), async (req, res) =>
  res.json(success(req, await oauth.startOAuth(req.validatedParams.provider, 'link', { userId: req.auth.user.id }))),
);
meRouter.delete('/:provider', validate(validators.provider), async (req, res) => {
  await oauth.unlinkOAuthAccount(req.auth.user.id, req.validatedParams.provider, requestContext(req));
  res.status(204).end();
});
module.exports = { authRouter, meRouter };
