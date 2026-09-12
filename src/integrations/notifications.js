const settings = require('../config/settings');
const { signServiceToken } = require('../services/service-token-service');

const TOKEN_LINKS = {
  'mail.account-invitation': ['/accept-invitation', 'invitationUrl'],
  'mail.email-change': ['/confirm-email-change', 'confirmUrl'],
  'mail.email-verification': ['/verify-email', 'verificationUrl'],
  'mail.password-reset': ['/reset-password', 'resetUrl'],
};

function variablesFor(topic, payload) {
  const variables = Object.fromEntries(
    Object.entries(payload).filter(([name]) => !['correlationId', 'email', 'locale', 'token', 'userId'].includes(name)),
  );
  const tokenLink = TOKEN_LINKS[topic];
  if (tokenLink && payload.token) {
    const [path, variableName] = tokenLink;
    const link = new URL(path, settings.publicWebBaseUrl);
    link.searchParams.set('token', payload.token);
    variables[variableName] = link.toString();
  }
  return variables;
}

function createDeliveryRequest(topic, payload) {
  if (!topic.startsWith('mail.')) throw new Error(`Unsupported notification outbox topic: ${topic}`);
  return {
    channel: 'email',
    recipient: { email: payload.email },
    templateCode: `identity.${topic.slice(5)}`,
    locale: payload.locale ?? settings.notifications.defaultLocale,
    variables: variablesFor(topic, payload),
    requestedBy: settings.outboundServiceAuth.subject,
  };
}

async function deliver(outboxEvent, payload) {
  if (!settings.notifications.baseUrl) throw new Error('Notifications service is not configured');
  const token = signServiceToken({
    audience: settings.outboundServiceAuth.audiences.notifications,
    scopes: [settings.notifications.scope],
  });
  const response = await fetch(`${settings.notifications.baseUrl.replace(/\/+$/, '')}/internal/v1/deliveries`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': outboxEvent.eventId,
      'x-correlation-id': payload.correlationId ?? outboxEvent.eventId,
    },
    body: JSON.stringify(createDeliveryRequest(outboxEvent.topic, payload)),
    signal: AbortSignal.timeout(settings.notifications.timeoutMs),
  });
  if (![200, 202].includes(response.status)) {
    throw new Error(`Notifications service status ${response.status}`);
  }
}

module.exports = { createDeliveryRequest, deliver };
