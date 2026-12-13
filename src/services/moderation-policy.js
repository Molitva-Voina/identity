const { errors } = require('../errors/app-error');

function assertOtherUser(actorId, userId) {
  if (BigInt(actorId) === BigInt(userId))
    throw errors.forbidden(
      'SELF_MODERATION_FORBIDDEN',
      'Изменить ваш аккаунт в модерации может только другой сотрудник',
    );
}

module.exports = { assertOtherUser };
