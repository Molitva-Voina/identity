class AppError extends Error {
  constructor(statusCode, code, message, details = []) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
const errors = {
  badRequest: (code = 'VALIDATION_FAILED', message = 'Некорректный запрос', details) =>
    new AppError(400, code, message, details),
  unauthorized: (code = 'AUTH_REQUIRED', message = 'Требуется авторизация') => new AppError(401, code, message),
  forbidden: (code = 'ACCESS_DENIED', message = 'Недостаточно прав') => new AppError(403, code, message),
  notFound: (code = 'RESOURCE_NOT_FOUND', message = 'Ресурс не найден') => new AppError(404, code, message),
  conflict: (code = 'RESOURCE_CONFLICT', message = 'Конфликт состояния') => new AppError(409, code, message),
  emailAlreadyRegistered: (message = 'На этот email уже зарегистрирован аккаунт') =>
    new AppError(409, 'EMAIL_ALREADY_REGISTERED', message),
  gone: (code = 'RESOURCE_EXPIRED', message = 'Ресурс больше недоступен') => new AppError(410, code, message),
  tooLarge: (code = 'PAYLOAD_TOO_LARGE', message = 'Размер файла превышает лимит') => new AppError(413, code, message),
  unsupportedMedia: (code = 'MEDIA_TYPE_UNSUPPORTED', message = 'Тип файла не поддерживается') =>
    new AppError(415, code, message),
  unprocessable: (code = 'STATE_TRANSITION_INVALID', message = 'Операция недоступна в текущем состоянии') =>
    new AppError(422, code, message),
  tooMany: () => new AppError(429, 'RATE_LIMIT_EXCEEDED', 'Слишком много запросов'),
  unavailable: (code = 'DEPENDENCY_UNAVAILABLE', message = 'Сервис временно недоступен') =>
    new AppError(503, code, message),
};
module.exports = { AppError, errors };
