const { errors } = require('../errors/app-error');
const { normalizeProfileInput } = require('../utils/security');
const { moderateUserText } = require('../utils/user-text');

const REQUIRED_FIELDS = Object.freeze({
  LAYPERSON: ['displayName'],
  CLERGY: ['displayName', 'dioceseId', 'churchName', 'churchAddress', 'supervisorName', 'supervisorPhone'],
  CHURCH: ['dioceseId', 'churchName', 'churchAddress', 'supervisorName'],
});

const FIELD_LABELS = Object.freeze({
  displayName: 'имя',
  dioceseId: 'епархия',
  churchName: 'название храма / монастыря',
  churchAddress: 'адрес храма / монастыря',
  supervisorName: 'имя настоятеля',
  supervisorPhone: 'телефон настоятеля',
});

const EDITABLE_FIELDS = Object.freeze([
  'displayName',
  'phone',
  'address',
  'dioceseId',
  'churchName',
  'churchAddress',
  'supervisorName',
  'supervisorPhone',
  'socialLinks',
]);

const missing = (value) => value == null || (typeof value === 'string' && value.trim().length < 2);
const normalizePhone = (value) => {
  if (value == null || value === '') return value;
  return String(value).replace(/\D/g, '');
};

function prepareProfile(accountKind, input) {
  const editable = Object.fromEntries(
    EDITABLE_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(input ?? {}, field)).map((field) => [
      field,
      input[field],
    ]),
  );
  const normalized = normalizeProfileInput({
    ...editable,
    ...(Object.prototype.hasOwnProperty.call(editable, 'dioceseId') && String(editable.dioceseId) === '0'
      ? { dioceseId: null }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(input ?? {}, 'phone') ? { phone: normalizePhone(input.phone) } : {}),
    ...(Object.prototype.hasOwnProperty.call(input ?? {}, 'supervisorPhone')
      ? { supervisorPhone: normalizePhone(input.supervisorPhone) }
      : {}),
  });
  for (const field of ['displayName', 'address', 'churchName', 'churchAddress', 'supervisorName']) {
    if (typeof normalized[field] === 'string') normalized[field] = moderateUserText(normalized[field], field);
  }
  if (accountKind === 'CHURCH' && missing(normalized.displayName) && !missing(normalized.churchName)) {
    normalized.displayName = normalized.churchName.trim();
  }
  return normalized;
}

function assertComplete(accountKind, profile) {
  const details = (REQUIRED_FIELDS[accountKind] ?? []).flatMap((field) => {
    if (field === 'dioceseId') {
      return profile.dioceseId == null ? [{ path: `body.profile.${field}`, message: 'Епархия не выбрана' }] : [];
    }
    if (field === 'supervisorPhone') {
      return String(profile.supervisorPhone ?? '').replace(/\D/g, '').length < 11
        ? [{ path: `body.profile.${field}`, message: 'Телефон настоятеля должен содержать не менее 11 цифр' }]
        : [];
    }
    return missing(profile[field])
      ? [{ path: `body.profile.${field}`, message: `Не указано поле «${FIELD_LABELS[field]}»` }]
      : [];
  });
  if (details.length) {
    throw errors.badRequest('VALIDATION_FAILED', 'Запрос не прошёл проверку', details);
  }
}

async function assertActiveDiocese(db, accountKind, profile) {
  if (!['CLERGY', 'CHURCH'].includes(accountKind)) return;
  const diocese = await db.diocese.findFirst({
    where: { id: profile.dioceseId, isActive: true },
    select: { id: true },
  });
  if (!diocese) {
    throw errors.badRequest('VALIDATION_FAILED', 'Запрос не прошёл проверку', [
      { path: 'body.profile.dioceseId', message: 'Выбрана несуществующая или неактивная епархия' },
    ]);
  }
}

async function validateProfile(db, accountKind, input) {
  const profile = prepareProfile(accountKind, input);
  assertComplete(accountKind, profile);
  await assertActiveDiocese(db, accountKind, profile);
  return profile;
}

module.exports = {
  REQUIRED_FIELDS,
  prepareProfile,
  assertComplete,
  assertActiveDiocese,
  validateProfile,
};
