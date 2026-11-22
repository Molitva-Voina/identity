const { errors } = require('../errors/app-error');

const PROFANITY = /(?:^|[^а-яёa-z])(?:бля(?:д|т)|еб(?:а|у|л|н)|ёб|хуй|хуе|пизд|мудак|мраз)(?:[^а-яёa-z]|$)/iu;
const LINK = /(?:https?:\/\/|www\.|(?:[a-z0-9а-яё-]+\.)+(?:ru|рф|com|net|org|io|me|online|site|рф))(?:[^\s<]*)/giu;

function moderateUserText(value, field = 'text') {
  if (typeof value !== 'string') return value;
  if (PROFANITY.test(value)) {
    throw errors.badRequest('PROFANITY_FORBIDDEN', 'Нецензурная лексика запрещена', [
      { path: `body.profile.${field}`, message: 'Удалите нецензурную лексику' },
    ]);
  }
  return value.replace(LINK, '[ССЫЛКИ ЗАПРЕЩЕНЫ]');
}

module.exports = { moderateUserText };
