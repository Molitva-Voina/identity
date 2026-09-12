const fs = require('node:fs');

function requiredFile(name, file) {
  if (!file) throw new Error(`${name} is required for AMQPS`);
  try {
    return fs.readFileSync(file);
  } catch (error) {
    throw new Error(`${name} cannot be read: ${error.code ?? error.message}`);
  }
}

function rabbitMqConnection(settings, connectionName) {
  const parsed = new URL(settings.url);
  if (settings.passwordFile) {
    const password = requiredFile('RABBITMQ_PASSWORD_FILE', settings.passwordFile).toString('utf8').trim();
    if (!password) throw new Error('RABBITMQ_PASSWORD_FILE must not be empty');
    parsed.password = password;
  }
  const options = { clientProperties: { connection_name: connectionName } };
  if (parsed.protocol === 'amqps:') {
    options.ca = [requiredFile('RABBITMQ_TLS_CA_FILE', settings.tlsCaFile)];
    options.cert = requiredFile('RABBITMQ_TLS_CERT_FILE', settings.tlsCertFile);
    options.key = requiredFile('RABBITMQ_TLS_KEY_FILE', settings.tlsKeyFile);
    options.servername = settings.tlsServername ?? parsed.hostname;
    options.rejectUnauthorized = true;
  }
  return { url: parsed.toString(), options };
}

module.exports = { rabbitMqConnection };
