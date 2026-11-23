const { createHash } = require('node:crypto');
const prisma = require('../api/models');
const settings = require('../config/settings');
const store = require('../integrations/redis/store');
const vk = require('../integrations/oauth/vk-provider');
const yandex = require('../integrations/oauth/yandex-provider');
const { randomToken, normalizeEmail } = require('../utils/security');
const { errors } = require('../errors/app-error');
const { createSession, issueAccess } = require('./session-service');
const { recordAuthEvent } = require('./audit-service');
const { enqueue, enqueueIdentityEvent, enqueueRabbitEvent } = require('./outbox-service');
const { replaceActionToken } = require('./auth-service');
const { validateProfile } = require('./profile-policy');
const adapters = { vk, yandex };
const dbProvider = { vk: 'VK', yandex: 'YANDEX' };
const providerLabel = { vk: 'ВКонтакте', yandex: 'Яндекс' };
const challenge = (verifier) => createHash('sha256').update(verifier).digest('base64url');

function existingOAuthEmailError(provider, providerSuppliedEmail) {
  const message = providerSuppliedEmail
    ? `На email, связанный с аккаунтом ${providerLabel[provider]}, уже зарегистрирован аккаунт. ` +
      `Войдите существующим способом и привяжите ${providerLabel[provider]} в профиле.`
    : 'На этот email уже зарегистрирован аккаунт. Войдите в него и привяжите социальную сеть в профиле.';
  return errors.emailAlreadyRegistered(message);
}

async function syncVerifiedProviderEmail(linked, normalized, context) {
  if (!normalized.emailVerified || !normalized.email) return;
  const providerEmail = normalizeEmail(normalized.email);
  if (providerEmail !== normalizeEmail(linked.user.email)) return;
  const providerAlreadyVerified = linked.providerEmailVerified && linked.providerEmail === providerEmail;
  if (providerAlreadyVerified && linked.user.emailVerifiedAt) return;

  await prisma.$transaction(async (db) => {
    await db.oAuthAccount.update({
      where: { id: linked.id },
      data: {
        providerEmail,
        providerEmailVerified: true,
        profile: normalized.raw,
      },
    });
    if (linked.user.emailVerifiedAt) return;

    const now = new Date();
    const becomesActive = linked.user.accountKind === 'LAYPERSON' || linked.user.accountReview?.status === 'APPROVED';
    const user = await db.user.update({
      where: { id: linked.userId },
      data: {
        emailVerifiedAt: now,
        ...(becomesActive ? { status: 'ACTIVE', statusChangedAt: now } : {}),
      },
    });
    await recordAuthEvent(
      {
        userId: user.id,
        oauthAccountId: linked.id,
        eventType: 'EMAIL_VERIFIED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { source: 'oauth', provider: normalized.provider },
      },
      db,
    );
    if (user.status !== linked.user.status)
      await enqueueIdentityEvent(db, user.id, 'account.state_changed', {
        previousStatus: linked.user.status,
        status: user.status,
        accountKind: user.accountKind,
        reviewStatus: linked.user.accountReview?.status,
      });
    await enqueueRabbitEvent(
      db,
      'identity.account.email-verified',
      { userId: user.id.toString(), status: user.status },
      { userId: user.id, correlationId: context.requestId },
    );
  });
}
function safeReturnUrl(value) {
  if (!value) return settings.api.frontendOAuthCallbackUrl;
  const url = new URL(value);
  if (!settings.api.frontendOrigins.includes(url.origin))
    throw errors.badRequest('RETURN_URL_INVALID', 'Недопустимый returnUrl');
  return value;
}
async function startOAuth(provider, mode, context) {
  const adapter = adapters[provider];
  if (!adapter?.enabled()) throw errors.unavailable('OAUTH_PROVIDER_DISABLED', 'Способ входа не настроен');
  if (
    mode === 'link' &&
    (await prisma.oAuthAccount.findUnique({
      where: { userId_provider: { userId: context.userId, provider: dbProvider[provider] } },
    }))
  )
    throw errors.conflict('OAUTH_PROVIDER_ALREADY_LINKED', 'Провайдер уже привязан');
  if (!(await store.ready())) throw errors.unavailable('OAUTH_STORE_UNAVAILABLE', 'OAuth временно недоступен');
  const state = randomToken(32),
    nonce = randomToken(24),
    verifier = randomToken(48);
  await store.set(
    `oauth:state:${state}`,
    {
      provider,
      mode,
      nonce,
      verifier,
      returnUrl: safeReturnUrl(context.returnUrl),
      userId: context.userId?.toString(),
    },
    settings.auth.oauthTtlSeconds,
  );
  return {
    authorizationUrl: adapter.buildAuthorizationUrl({ state, nonce, verifier, challenge: challenge(verifier) }),
  };
}
async function handleOAuthCallback(provider, query, context) {
  const state = await store.take(`oauth:state:${query.state}`);
  if (!state || state.provider !== provider) {
    await recordAuthEvent({
      eventType: 'OAUTH_LOGIN_FAILED',
      success: false,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
      metadata: { provider, reason: 'state_mismatch' },
    });
    throw errors.unauthorized('OAUTH_STATE_INVALID', 'OAuth state недействителен или истёк');
  }
  const adapter = adapters[provider];
  const providerToken = await adapter.exchangeCode(query.code, state.verifier, query);
  const normalized = adapter.normalizeProfile(await adapter.loadProfile(providerToken));
  if (state.mode === 'link') {
    const userId = BigInt(state.userId);
    const account = await prisma.$transaction(async (db) => {
      const linked = await db.oAuthAccount.create({
        data: {
          userId,
          provider: dbProvider[provider],
          providerSubject: normalized.subject,
          providerEmail: normalized.email,
          providerEmailVerified: normalized.emailVerified,
          profile: normalized.raw,
        },
      });
      await recordAuthEvent(
        {
          userId,
          actorUserId: userId,
          oauthAccountId: linked.id,
          eventType: 'OAUTH_ACCOUNT_LINKED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { provider },
        },
        db,
      );
      return linked;
    });
    const flowCode = randomToken(32);
    await store.set(
      `oauth:flow:${flowCode}`,
      { type: 'linked', userId: userId.toString(), provider },
      settings.auth.oauthTtlSeconds,
    );
    return { redirectUrl: appendFlow(state.returnUrl, flowCode), flowCode, account };
  }
  const linked = await prisma.oAuthAccount.findUnique({
    where: { provider_providerSubject: { provider: dbProvider[provider], providerSubject: normalized.subject } },
    include: { user: { include: { accountReview: true } } },
  });
  const flowCode = randomToken(32);
  if (linked) {
    await syncVerifiedProviderEmail(linked, { ...normalized, provider }, context);
    await store.set(
      `oauth:flow:${flowCode}`,
      { type: 'login', userId: linked.userId.toString(), oauthAccountId: linked.id.toString(), provider },
      settings.auth.oauthTtlSeconds,
    );
  } else
    await store.set(
      `oauth:flow:${flowCode}`,
      { type: 'onboarding', provider, profile: normalized },
      settings.auth.oauthTtlSeconds,
    );
  return { redirectUrl: appendFlow(state.returnUrl, flowCode), flowCode };
}
function appendFlow(returnUrl, flowCode) {
  const url = new URL(returnUrl);
  url.searchParams.set('flowCode', flowCode);
  return url.toString();
}
async function exchangeOAuthFlow(flowCode, input, context) {
  const flowKey = `oauth:flow:${flowCode}`;
  const pendingFlow = await store.get(flowKey);
  if (!pendingFlow) throw errors.unprocessable('OAUTH_FLOW_INVALID', 'OAuth flow недействителен или истёк');
  if (pendingFlow.type === 'onboarding') {
    throw errors.conflict(
      'OAUTH_REGISTRATION_REQUIRED',
      `Аккаунт ${providerLabel[pendingFlow.provider] ?? 'социальной сети'} ещё не зарегистрирован`,
    );
  }
  const flow = await store.take(flowKey);
  if (!flow) throw errors.unprocessable('OAUTH_FLOW_INVALID', 'OAuth flow недействителен или истёк');
  if (flow.type === 'linked') return { linked: true, provider: flow.provider };
  if (flow.type !== 'login') throw errors.unprocessable('OAUTH_FLOW_INVALID', 'OAuth flow недействителен или истёк');
  const user = await prisma.user.findUnique({ where: { id: BigInt(flow.userId) } });
  if (!user || user.status !== 'ACTIVE') throw errors.forbidden('USER_NOT_ALLOWED', 'Вход для аккаунта недоступен');
  const result = await prisma.$transaction(async (db) => {
    const now = new Date();
    const created = await createSession(db, user, 'OAUTH', { ...context, ...input }, BigInt(flow.oauthAccountId));
    await db.oAuthAccount.update({ where: { id: BigInt(flow.oauthAccountId) }, data: { lastLoginAt: now } });
    await db.user.update({ where: { id: user.id }, data: { lastLoginAt: now } });
    await recordAuthEvent(
      {
        userId: user.id,
        sessionId: created.session.id,
        oauthAccountId: BigInt(flow.oauthAccountId),
        eventType: 'OAUTH_LOGIN_SUCCESS',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { provider: flow.provider },
      },
      db,
    );
    return created;
  });
  return {
    ...(await issueAccess(user, result.session)),
    refreshToken: result.rawRefreshToken,
    user: { id: user.id, status: user.status, accountKind: user.accountKind },
  };
}
async function getOAuthRegistrationContext(flowCode) {
  const flow = await store.get(`oauth:flow:${flowCode}`);
  if (!flow || flow.type !== 'onboarding')
    throw errors.unprocessable('OAUTH_FLOW_INVALID', 'OAuth flow недействителен или истёк');
  const hasDisplayName = typeof flow.profile?.displayName === 'string' && Boolean(flow.profile.displayName.trim());
  const hasEmail = typeof flow.profile?.email === 'string' && Boolean(flow.profile.email.trim());
  return {
    provider: flow.provider,
    requiredFields: {
      displayName: !hasDisplayName,
      email: !hasEmail,
    },
  };
}
async function completeOAuthRegistration(flowCode, input, context) {
  const flow = await store.take(`oauth:flow:${flowCode}`);
  if (!flow || flow.type !== 'onboarding')
    throw errors.unprocessable('OAUTH_FLOW_INVALID', 'OAuth flow недействителен или истёк');
  const providerProfile = flow.profile;
  const providerEmail = typeof providerProfile.email === 'string' ? normalizeEmail(providerProfile.email) : '';
  const email = providerEmail || normalizeEmail(input.email ?? '');
  if (!email) throw errors.badRequest('EMAIL_REQUIRED', 'Провайдер не передал email; укажите email');
  const providerDisplayName = typeof providerProfile.displayName === 'string' ? providerProfile.displayName.trim() : '';
  const displayName = providerDisplayName || input.profile?.displayName?.trim();
  if (!displayName) throw errors.badRequest('DISPLAY_NAME_REQUIRED', 'Провайдер не передал имя; укажите его');
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw existingOAuthEmailError(flow.provider, Boolean(providerEmail));
  }
  const result = await prisma
    .$transaction(async (db) => {
      const baseRole = await db.role.findUnique({ where: { code: 'user' } });
      const verifiedAt = providerProfile.emailVerified ? new Date() : null;
      const status = verifiedAt && input.accountKind === 'LAYPERSON' ? 'ACTIVE' : 'PENDING';
      const validatedProfile = await validateProfile(db, input.accountKind, {
        ...(input.profile ?? {}),
        displayName,
      });
      const user = await db.user.create({
        data: {
          email,
          accountKind: input.accountKind,
          status,
          emailVerifiedAt: verifiedAt,
          profile: { create: validatedProfile },
          preferences: { create: {} },
          consents: {
            create: input.consents.map((item) => ({
              ...item,
              acceptedIp: context.ipAddress,
              userAgent: context.userAgent,
            })),
          },
          accountReview: { create: { status: input.accountKind === 'LAYPERSON' ? 'NOT_REQUIRED' : 'PENDING' } },
          oauthAccounts: {
            create: {
              provider: dbProvider[flow.provider],
              providerSubject: providerProfile.subject,
              providerEmail: providerProfile.email,
              providerEmailVerified: providerProfile.emailVerified,
              profile: providerProfile.raw,
            },
          },
          ...(baseRole ? { roleAssignments: { create: { roleId: baseRole.id } } } : {}),
        },
        include: { oauthAccounts: true },
      });
      if (!verifiedAt) {
        const { rawToken } = await replaceActionToken(
          db,
          user.id,
          'EMAIL_VERIFICATION',
          settings.auth.emailVerificationTtlSeconds,
          context,
        );
        await enqueue(db, 'mail.email-verification', {
          userId: user.id.toString(),
          email,
          token: rawToken,
          correlationId: context.requestId,
        });
        await recordAuthEvent(
          {
            userId: user.id,
            eventType: 'EMAIL_VERIFICATION_REQUESTED',
            ipAddress: context.ipAddress,
            userAgent: context.userAgent,
          },
          db,
        );
      }
      await recordAuthEvent(
        {
          userId: user.id,
          oauthAccountId: user.oauthAccounts[0].id,
          eventType: 'OAUTH_ACCOUNT_LINKED',
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: { provider: flow.provider },
        },
        db,
      );
      await enqueueRabbitEvent(
        db,
        'identity.account.created',
        { userId: user.id.toString(), status: user.status, accountKind: user.accountKind },
        { userId: user.id, correlationId: context.requestId },
      );
      if (verifiedAt)
        await enqueueRabbitEvent(
          db,
          'identity.account.email-verified',
          { userId: user.id.toString(), status: user.status },
          { userId: user.id, correlationId: context.requestId },
        );
      if (user.status !== 'ACTIVE') return { user };
      const created = await createSession(db, user, 'OAUTH', { ...context, ...input }, user.oauthAccounts[0].id);
      return { user, ...created };
    })
    .catch((err) => {
      const target = Array.isArray(err.meta?.target) ? err.meta.target : [err.meta?.target];
      const emailConflict = err.code === 'P2002' && target.some((item) => String(item).includes('email'));
      if (!emailConflict) throw err;
      throw existingOAuthEmailError(flow.provider, Boolean(providerEmail));
    });
  const user = { id: result.user.id, status: result.user.status, accountKind: result.user.accountKind };
  if (!result.session) return { user };
  return { ...(await issueAccess(result.user, result.session)), refreshToken: result.rawRefreshToken, user };
}
const listOAuthAccounts = (userId) =>
  prisma.oAuthAccount.findMany({
    where: { userId },
    select: {
      id: true,
      provider: true,
      providerEmail: true,
      providerEmailVerified: true,
      linkedAt: true,
      lastLoginAt: true,
    },
  });
async function unlinkOAuthAccount(userId, provider, context) {
  const account = await prisma.oAuthAccount.findUnique({
    where: { userId_provider: { userId, provider: dbProvider[provider] } },
  });
  if (!account) throw errors.notFound('OAUTH_ACCOUNT_NOT_FOUND', 'Привязка не найдена');
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { oauthAccounts: true } });
  if (!user.passwordHash && user.oauthAccounts.length <= 1)
    throw errors.unprocessable('LAST_LOGIN_METHOD', 'Нельзя удалить последний способ входа');
  await prisma.$transaction(async (db) => {
    await db.oAuthAccount.delete({ where: { id: account.id } });
    await recordAuthEvent(
      {
        userId,
        actorUserId: userId,
        eventType: 'OAUTH_ACCOUNT_UNLINKED',
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { provider },
      },
      db,
    );
  });
}
module.exports = {
  startOAuth,
  handleOAuthCallback,
  exchangeOAuthFlow,
  getOAuthRegistrationContext,
  completeOAuthRegistration,
  listOAuthAccounts,
  unlinkOAuthAccount,
};
