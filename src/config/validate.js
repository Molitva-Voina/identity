const { createPrivateKey, createPublicKey } = require('node:crypto');
const settings = require('./settings');
const isPlaceholder = (value) => /^(change[-_]?me|postgres)([-_].*)?$/i.test(String(value ?? ''));
const isDockerDnsName = (value) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(value);

function isSafeHttpBaseUrl(value) {
  try {
    const parsed = new URL(value);
    return (
      ['http:', 'https:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function validateOAuth(missing) {
  for (const [name, provider] of Object.entries(settings.oauth)) {
    const values = [provider.clientId, provider.clientSecret, provider.redirectUri];
    if (values.some(Boolean) && !values.every(Boolean)) {
      missing.push(`${name.toUpperCase()} OAuth configuration`);
    }
  }
}

function validateBaseUrls(missing) {
  for (const [name, value] of Object.entries(settings.serviceBaseUrls)) {
    if (value && !isSafeHttpBaseUrl(value)) {
      missing.push(`${name.toUpperCase()}_BASE_URL must be a safe HTTP(S) base URL`);
    }
  }

  for (const [name, value] of [
    ['NOTIFICATIONS_BASE_URL', settings.notifications.baseUrl],
    ['IDENTITY_S3_INTERNAL_ENDPOINT', settings.s3.internalEndpoint],
    ['IDENTITY_S3_PUBLIC_ENDPOINT', settings.s3.publicEndpoint],
    ['PUBLIC_WEB_BASE_URL', settings.publicWebBaseUrl],
  ]) {
    if (value && !isSafeHttpBaseUrl(value)) {
      missing.push(`${name} must be a safe HTTP(S) base URL`);
    }
  }
}

function validateOutboundServiceAuth(missing, audiences = []) {
  const outbound = settings.outboundServiceAuth;
  if (!outbound.privateKey) missing.push('IDENTITY_SERVICE_PRIVATE_KEY');
  if (!outbound.publicKey) missing.push('IDENTITY_SERVICE_PUBLIC_KEY');
  if (!outbound.keyId) missing.push('IDENTITY_SERVICE_KEY_ID');
  if (!outbound.issuer) missing.push('SERVICE_JWT_ISSUER');
  if (!outbound.subject) missing.push('IDENTITY_SERVICE_SUBJECT');
  for (const audience of audiences) {
    if (!outbound.audiences[audience]) missing.push(`${audience.toUpperCase()}_SERVICE_AUDIENCE`);
  }
  if (outbound.ttlSeconds > 300) missing.push('SERVICE_JWT_TTL_SECONDS<=300');

  if (outbound.privateKey && outbound.publicKey) {
    try {
      const derived = createPublicKey(createPrivateKey(outbound.privateKey)).export({ format: 'jwk' });
      const configured = createPublicKey(outbound.publicKey).export({ format: 'jwk' });
      if (derived.n !== configured.n || derived.e !== configured.e) {
        missing.push('IDENTITY_SERVICE_PRIVATE_KEY/PUBLIC_KEY mismatch');
      }
    } catch {
      missing.push('IDENTITY_SERVICE_PRIVATE_KEY/PUBLIC_KEY must be valid RSA PEM');
    }
  }
}

function validateRabbitMq(missing) {
  if (!settings.rabbitmq.url) {
    missing.push('RABBITMQ_URL');
    return;
  }
  try {
    const parsed = new URL(settings.rabbitmq.url);
    if (parsed.protocol !== 'amqps:') missing.push('RABBITMQ_URL must use amqps in production');
    if (!parsed.username) missing.push('RABBITMQ_URL must include a service username');
    if (parsed.password) missing.push('RABBITMQ_URL must not contain a password in production');
    if (!settings.rabbitmq.passwordFile) missing.push('RABBITMQ_PASSWORD_FILE');
    if (parsed.username === 'guest') {
      missing.push('RABBITMQ_URL must not use guest or default credentials');
    }
    for (const [name, value] of [
      ['RABBITMQ_TLS_CA_FILE', settings.rabbitmq.tlsCaFile],
      ['RABBITMQ_TLS_CERT_FILE', settings.rabbitmq.tlsCertFile],
      ['RABBITMQ_TLS_KEY_FILE', settings.rabbitmq.tlsKeyFile],
    ]) {
      if (!value) missing.push(name);
    }
  } catch {
    missing.push('RABBITMQ_URL must be a valid AMQP URL');
  }
}

function validateDeploymentUrl(missing, name, value, { publicUrl = false } = {}) {
  if (!value) return;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    missing.push(`${name} must be an absolute URL`);
    return;
  }
  if (publicUrl || !settings.deployment.docker) {
    if (parsed.protocol !== 'https:') missing.push(`${name} must use https`);
    if (['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
      missing.push(`${name} must not use localhost in production`);
    }
    return;
  }
  if (parsed.protocol !== 'http:') missing.push(`${name} must use http when DOCKER=true`);
  if (!isDockerDnsName(parsed.hostname)) missing.push(`${name} must use a Docker DNS service name when DOCKER=true`);
}

function validateProduction(missing) {
  if (!settings.features.oauth) missing.push('FEATURE_OAUTH_ENABLED=true');
  if (!/^(true|false)$/i.test(String(settings.deployment.dockerRaw ?? ''))) {
    missing.push('DOCKER must be explicitly true or false');
  }
  if (!settings.auth.privateKey) missing.push('JWT_PRIVATE_KEY');
  if (!settings.auth.publicKey) missing.push('JWT_PUBLIC_KEY');
  if (!settings.redis.url) missing.push('REDIS_URL');
  if (!settings.outbox.encryptionKey || settings.outbox.encryptionKey.length < 32) {
    missing.push('OUTBOX_ENCRYPTION_KEY (min 32 chars)');
  }
  if (!settings.notifications.baseUrl) missing.push('NOTIFICATIONS_BASE_URL');
  if (!settings.s3.internalEndpoint) missing.push('IDENTITY_S3_INTERNAL_ENDPOINT');
  if (!settings.s3.publicEndpoint) missing.push('IDENTITY_S3_PUBLIC_ENDPOINT');
  if (!settings.s3.region) missing.push('IDENTITY_S3_REGION');
  if (!settings.s3.bucket) missing.push('IDENTITY_S3_BUCKET');
  if (!settings.s3.accessKeyId) missing.push('IDENTITY_S3_ACCESS_KEY');
  if (!settings.s3.secretAccessKey) missing.push('IDENTITY_S3_SECRET_KEY');
  for (const [name, value] of [
    ['OUTBOX_ENCRYPTION_KEY', settings.outbox.encryptionKey],
    ['IDENTITY_S3_ACCESS_KEY', settings.s3.accessKeyId],
    ['IDENTITY_S3_SECRET_KEY', settings.s3.secretAccessKey],
    ['METRICS_BEARER_TOKEN', settings.metrics.monitoringToken],
  ]) {
    if (isPlaceholder(value)) missing.push(`${name} must not use a default value`);
  }
  if (['identity-service', 'minioadmin'].includes(String(settings.s3.accessKeyId ?? '').toLowerCase())) {
    missing.push('IDENTITY_S3_ACCESS_KEY must not use standard development credentials');
  }
  if (String(settings.s3.bucket ?? '').toLowerCase() === 'public') {
    missing.push('IDENTITY_S3_BUCKET must be private and service-specific');
  }
  const databasePassword = (() => {
    try {
      return decodeURIComponent(new URL(settings.db.url).password);
    } catch {
      return '';
    }
  })();
  if (['change-me', 'change_me', 'postgres'].includes(databasePassword)) {
    missing.push('DATABASE_URL must not contain a default password');
  }
  for (const [name, endpoint] of [
    ['IDENTITY_S3_INTERNAL_ENDPOINT', settings.s3.internalEndpoint],
    ['IDENTITY_S3_PUBLIC_ENDPOINT', settings.s3.publicEndpoint],
    ['NOTIFICATIONS_BASE_URL', settings.notifications.baseUrl],
  ]) {
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(endpoint ?? '')) {
      missing.push(`${name} must not use localhost in production`);
    }
  }
  validateDeploymentUrl(missing, 'IDENTITY_S3_INTERNAL_ENDPOINT', settings.s3.internalEndpoint);
  validateDeploymentUrl(missing, 'IDENTITY_S3_PUBLIC_ENDPOINT', settings.s3.publicEndpoint, { publicUrl: true });
  validateDeploymentUrl(missing, 'PUBLIC_WEB_BASE_URL', settings.publicWebBaseUrl, { publicUrl: true });
  validateDeploymentUrl(missing, 'NOTIFICATIONS_BASE_URL', settings.notifications.baseUrl);
  for (const [name, value] of Object.entries(settings.serviceBaseUrls)) {
    validateDeploymentUrl(missing, `${name.toUpperCase()}_BASE_URL`, value);
  }
  if (!settings.serviceAuth.publicKey && !Object.keys(settings.serviceAuth.publicKeys).length) {
    missing.push('SERVICE_JWT_PUBLIC_KEY or SERVICE_JWT_PUBLIC_KEYS_JSON');
  }
  if (settings.serviceAuth.sharedSecret) {
    missing.push('SERVICE_AUTH_SECRET must be unset in production');
  }
  if (Number(process.env.SERVICE_JWT_MAX_TTL_SECONDS ?? 300) > 300) {
    missing.push('SERVICE_JWT_MAX_TTL_SECONDS<=300');
  }
  if (!settings.metrics.monitoringToken) missing.push('METRICS_BEARER_TOKEN');
  validateRabbitMq(missing);
  validateOutboundServiceAuth(missing, ['notifications']);

  for (const [name, sink] of Object.entries(settings.identityEvents.sinks)) {
    const flagName = `IDENTITY_EVENT_${name.toUpperCase()}_ENABLED`;
    if (process.env[flagName] == null) missing.push(`${flagName} must be explicit`);
    if (name === 'prayer' && sink.enabled) {
      if (!sink.baseUrl) missing.push('PRAYER_BASE_URL');
      if (!sink.secret || sink.secret.length < 32) {
        missing.push('PRAYER identity event HMAC secret (min 32 chars)');
      }
    }
    if (name === 'community' && sink.enabled) {
      if (!sink.baseUrl) missing.push('COMMUNITY_BASE_URL');
      validateOutboundServiceAuth(missing, ['community']);
    }
  }

  if (!settings.auth.cookieSecure) missing.push('COOKIE_SECURE=true');
  if (settings.auth.cookieSameSite === 'none' && !settings.auth.cookieSecure) {
    missing.push('COOKIE_SECURE=true when COOKIE_SAME_SITE=none');
  }
  for (const [name, provider] of Object.entries(settings.oauth)) {
    if (![provider.clientId, provider.clientSecret, provider.redirectUri].every(Boolean)) {
      missing.push(`${name.toUpperCase()} OAuth configuration`);
    }
  }
}

function validateConfiguration() {
  const missing = [];
  if (!settings.db.url) missing.push('DATABASE_URL');
  validateOAuth(missing);
  validateBaseUrls(missing);

  if (settings.api.nodeEnv === 'production') {
    validateProduction(missing);
  }

  if (missing.length) {
    throw new Error(`Missing or invalid configuration: ${missing.join(', ')}`);
  }
}

module.exports = { isSafeHttpBaseUrl, validateConfiguration };
