require('./load-env');

const bool = (value, fallback = false) => (value == null ? fallback : /^(1|true|yes)$/i.test(value));

const list = (value, fallback = []) =>
  value
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : fallback;

const int = (value, fallback, min = 0) => {
  const parsed = Number.parseInt(value ?? fallback, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`Invalid numeric configuration: ${value}`);
  }
  return parsed;
};

const pem = (value) => value?.replace(/\\n/g, '\n');

const sameSite = (value, fallback = 'lax') => {
  const normalized = String(value ?? fallback)
    .trim()
    .toLowerCase();
  if (!['lax', 'strict', 'none'].includes(normalized)) {
    throw new Error(`Invalid COOKIE_SAME_SITE: ${value}`);
  }
  return normalized;
};

const baseUrls = {
  identity: process.env.IDENTITY_BASE_URL,
  content: process.env.CONTENT_BASE_URL,
  community: process.env.COMMUNITY_BASE_URL,
  prayer: process.env.PRAYER_BASE_URL,
};

const settings = {
  features: {
    oauth: bool(process.env.FEATURE_OAUTH_ENABLED, true),
  },
  deployment: {
    docker: bool(process.env.DOCKER),
    dockerRaw: process.env.DOCKER,
  },
  api: {
    port: int(process.env.API_PORT, 3000, 1),
    serviceName: process.env.API_SERVICE_NAME ?? 'identity',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    trustProxy: bool(process.env.TRUST_PROXY),
    corsOrigins: list(process.env.CORS_ORIGINS, ['http://localhost:3000']),
    frontendOrigins: list(process.env.FRONTEND_ORIGINS, ['http://localhost:3000']),
    frontendOAuthCallbackUrl: process.env.FRONTEND_OAUTH_CALLBACK_URL ?? 'http://localhost:3000/oauth/callback',
    logger: {
      level: process.env.API_LOGGER_LEVEL ?? 'info',
      paths: process.env.API_LOGGER_PATH?.split('|') ?? [
        'password',
        'passwordHash',
        'token',
        'accessToken',
        'refreshToken',
        'authorization',
        'req.headers.authorization',
        'req.headers.cookie',
        'req.body.password',
        'req.body.token',
        'res.headers["set-cookie"]',
        '*.clientSecret',
        '*.url',
        'avatarUrl',
        'uploadUrl',
        'resetUrl',
        'verificationUrl',
        'req.query.code',
        'req.body.code',
        '*.cookie',
      ],
      censor: process.env.API_LOGGER_CENSOR ?? '[REDACTED]',
    },
  },
  db: {
    url: process.env.DATABASE_URL,
  },
  serviceBaseUrls: baseUrls,
  auth: {
    bcryptCost: int(process.env.BCRYPT_COST, 12, 12),
    accessTtlSeconds: int(process.env.ACCESS_TOKEN_TTL_SECONDS, 900, 60),
    idleTtlSeconds: int(process.env.SESSION_IDLE_TTL_SECONDS, 30 * 86400, 60),
    absoluteTtlSeconds: int(process.env.SESSION_ABSOLUTE_TTL_SECONDS, 90 * 86400, 60),
    emailVerificationTtlSeconds: int(process.env.EMAIL_VERIFICATION_TTL_SECONDS, 86400, 60),
    passwordResetTtlSeconds: int(process.env.PASSWORD_RESET_TTL_SECONDS, 1800, 60),
    emailChangeTtlSeconds: int(process.env.EMAIL_CHANGE_TTL_SECONDS, 1800, 60),
    invitationTtlSeconds: int(process.env.ACCOUNT_INVITATION_TTL_SECONDS, 86400, 60),
    oauthTtlSeconds: int(process.env.OAUTH_STATE_TTL_SECONDS, 600, 60),
    issuer: process.env.JWT_ISSUER ?? 'identity',
    audience: process.env.JWT_AUDIENCE ?? 'molitva-api',
    keyId: process.env.JWT_KEY_ID ?? 'identity-dev-1',
    privateKey: pem(process.env.JWT_PRIVATE_KEY),
    publicKey: pem(process.env.JWT_PUBLIC_KEY),
    publicKeys: process.env.JWT_PUBLIC_KEYS_JSON ? JSON.parse(process.env.JWT_PUBLIC_KEYS_JSON) : {},
    refreshCookieName: process.env.REFRESH_COOKIE_NAME ?? 'identity_refresh',
    cookieSecure: bool(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production'),
    cookieSameSite: sameSite(process.env.COOKIE_SAME_SITE),
    cookieDomain: process.env.COOKIE_DOMAIN,
  },
  redis: {
    url: process.env.REDIS_URL,
    required: bool(process.env.REDIS_REQUIRED, process.env.NODE_ENV === 'production'),
  },
  serviceAuth: {
    issuer: process.env.SERVICE_JWT_ISSUER ?? 'molitva-services',
    audience: process.env.SERVICE_JWT_AUDIENCE ?? 'identity-internal',
    keyId: process.env.SERVICE_JWT_KEY_ID ?? 'services-key-1',
    publicKey: pem(process.env.SERVICE_JWT_PUBLIC_KEY),
    publicKeys: process.env.SERVICE_JWT_PUBLIC_KEYS_JSON ? JSON.parse(process.env.SERVICE_JWT_PUBLIC_KEYS_JSON) : {},
    sharedSecret: process.env.SERVICE_AUTH_SECRET,
    maxTtlSeconds: Math.min(int(process.env.SERVICE_JWT_MAX_TTL_SECONDS, 300, 1), 300),
  },
  outboundServiceAuth: {
    issuer: process.env.SERVICE_JWT_ISSUER ?? 'molitva-services',
    subject: process.env.IDENTITY_SERVICE_SUBJECT ?? 'identity',
    keyId: process.env.IDENTITY_SERVICE_KEY_ID,
    privateKey: pem(process.env.IDENTITY_SERVICE_PRIVATE_KEY),
    publicKey: pem(process.env.IDENTITY_SERVICE_PUBLIC_KEY),
    ttlSeconds: int(process.env.SERVICE_JWT_TTL_SECONDS, 120, 1),
    audiences: {
      community: process.env.COMMUNITY_SERVICE_AUDIENCE ?? 'community-internal',
      notifications: process.env.NOTIFICATIONS_SERVICE_AUDIENCE ?? 'notifications-internal',
    },
  },
  metrics: {
    monitoringToken: process.env.METRICS_BEARER_TOKEN,
  },
  identityEvents: {
    replayWindowSeconds: int(process.env.IDENTITY_EVENT_REPLAY_WINDOW_SECONDS, 300, 1),
    leaseSeconds: int(process.env.IDENTITY_EVENT_LEASE_SECONDS, 300, 10),
    maxAttempts: int(process.env.IDENTITY_EVENT_MAX_ATTEMPTS, 12, 1),
    sinks: {
      prayer: {
        enabled: bool(process.env.IDENTITY_EVENT_PRAYER_ENABLED),
        baseUrl: baseUrls.prayer,
        path: '/internal/v1/identity/events',
        secret: process.env.PRAYER_IDENTITY_EVENTS_HMAC_SECRET,
      },
      community: {
        enabled: bool(process.env.IDENTITY_EVENT_COMMUNITY_ENABLED),
        baseUrl: baseUrls.community,
        path: '/internal/v1/events/identity',
        auth: 'service-jwt',
      },
    },
  },
  notifications: {
    baseUrl: process.env.NOTIFICATIONS_BASE_URL,
    scope: process.env.NOTIFICATIONS_DELIVER_SCOPE ?? 'notifications:deliver',
    defaultLocale: process.env.NOTIFICATIONS_DEFAULT_LOCALE ?? 'ru',
    timeoutMs: int(process.env.NOTIFICATIONS_TIMEOUT_MS, 10000, 1000),
  },
  outbox: {
    encryptionKey: process.env.OUTBOX_ENCRYPTION_KEY,
  },
  rabbitmq: {
    url: process.env.RABBITMQ_URL,
    passwordFile: process.env.RABBITMQ_PASSWORD_FILE,
    tlsCaFile: process.env.RABBITMQ_TLS_CA_FILE,
    tlsCertFile: process.env.RABBITMQ_TLS_CERT_FILE,
    tlsKeyFile: process.env.RABBITMQ_TLS_KEY_FILE,
    tlsServername: process.env.RABBITMQ_TLS_SERVERNAME,
    exchange: process.env.RABBITMQ_EXCHANGE ?? 'molitva.events',
    reconnectMinMs: int(process.env.RABBITMQ_RECONNECT_MIN_MS, 1000, 100),
    reconnectMaxMs: int(process.env.RABBITMQ_RECONNECT_MAX_MS, 30000, 1000),
    maxMessageBytes: int(process.env.RABBITMQ_MAX_MESSAGE_BYTES, 262144, 1024),
  },
  s3: {
    internalEndpoint: process.env.IDENTITY_S3_INTERNAL_ENDPOINT,
    publicEndpoint:
      process.env.IDENTITY_S3_PUBLIC_ENDPOINT ??
      (process.env.NODE_ENV === 'production' ? undefined : process.env.IDENTITY_S3_INTERNAL_ENDPOINT),
    region: process.env.IDENTITY_S3_REGION ?? 'us-east-1',
    bucket: process.env.IDENTITY_S3_BUCKET ?? 'identity',
    accessKeyId: process.env.IDENTITY_S3_ACCESS_KEY,
    secretAccessKey: process.env.IDENTITY_S3_SECRET_KEY,
    forcePathStyle: bool(process.env.IDENTITY_S3_FORCE_PATH_STYLE, true),
    uploadUrlTtlSeconds: Math.min(int(process.env.IDENTITY_S3_UPLOAD_TTL_SECONDS, 600, 60), 600),
    downloadUrlTtlSeconds: Math.min(int(process.env.IDENTITY_S3_DOWNLOAD_URL_TTL_SECONDS, 300, 60), 3600),
  },
  avatar: {
    maxBytes: int(process.env.AVATAR_MAX_BYTES, 10 * 1024 * 1024, 1),
    maxWidth: int(process.env.AVATAR_MAX_WIDTH, 8192, 1),
    maxHeight: int(process.env.AVATAR_MAX_HEIGHT, 8192, 1),
    maxPixels: int(process.env.AVATAR_MAX_PIXELS, 40_000_000, 1),
    outputMaxSize: int(process.env.AVATAR_OUTPUT_MAX_SIZE, 1024, 1),
    stagingRetentionHours: int(process.env.AVATAR_STAGING_RETENTION_HOURS, 24, 1),
    auditRetentionDays: int(process.env.AVATAR_UPLOAD_AUDIT_RETENTION_DAYS, 30, 1),
    allowedContentTypes: list(process.env.AVATAR_ALLOWED_CONTENT_TYPES, ['image/jpeg', 'image/png', 'image/webp']),
  },
  publicWebBaseUrl: process.env.PUBLIC_WEB_BASE_URL ?? 'http://localhost:3000',
  oauth: {
    vk: {
      clientId: process.env.VK_CLIENT_ID,
      clientSecret: process.env.VK_CLIENT_SECRET,
      redirectUri: process.env.VK_REDIRECT_URI,
    },
    yandex: {
      clientId: process.env.YANDEX_CLIENT_ID,
      clientSecret: process.env.YANDEX_CLIENT_SECRET,
      redirectUri: process.env.YANDEX_REDIRECT_URI,
    },
  },
  jobs: {
    enabled: bool(process.env.JOBS_ENABLED, process.env.NODE_ENV !== 'test'),
    intervalMs: int(process.env.JOBS_INTERVAL_MS, 60000, 1000),
  },
};

module.exports = settings;
