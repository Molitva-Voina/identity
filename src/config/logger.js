const pino = require('pino');
const pinoHttp = require('pino-http');
const settings = require('./settings');
const { normalizeRoute } = require('../utils/route-utils');

const logger = pino({
  level: settings.api.logger.level,
  base: {
    service: settings.api.serviceName,
    environment: settings.api.nodeEnv,
  },
  redact: {
    paths: settings.api.logger.paths,
    censor: settings.api.logger.censor,
  },
});

const responseLog = (req, res, value) => ({
  ...value,
  requestId: req.id,
  route: normalizeRoute(req),
  statusCode: res.statusCode,
});

const requestLogger = pinoHttp({
  logger,
  autoLogging: {
    ignore: (req) => ['/health', '/ready'].includes(req.url?.split('?')[0]),
  },
  genReqId: (req) => req.id,
  serializers: {
    req: (req) => ({ requestId: req.id, method: req.method }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  customSuccessObject: responseLog,
  customErrorObject: (req, res, _error, value) => responseLog(req, res, value),
});

module.exports = { logger, requestLogger };
