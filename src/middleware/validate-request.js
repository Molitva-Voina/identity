const { errors } = require('../errors/app-error');
module.exports =
  (schema, options = {}) =>
  (req, _res, next) => {
    const { value, error } = schema.validate(
      { body: req.body, params: req.params, query: req.query },
      { abortEarly: false, stripUnknown: true, convert: true },
    );
    if (error)
      return next(
        errors.badRequest(
          options.code ?? 'VALIDATION_FAILED',
          options.message ?? 'Запрос не прошёл проверку',
          error.details.map((item) => ({ path: item.path.join('.'), message: item.message })),
        ),
      );
    req.body = value.body ?? {};
    req.validatedParams = value.params ?? {};
    req.validatedQuery = value.query ?? {};
    next();
  };
