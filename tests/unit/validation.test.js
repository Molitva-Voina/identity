const test = require('node:test');
const assert = require('node:assert/strict');
const validators = require('../../src/api/validators');
test('registration rejects weak passwords and unknown fields are stripped', () => {
  const weak = validators.register.validate({
    body: {
      email: 'a@example.org',
      password: 'short',
      passwordConfirmation: 'short',
      accountKind: 'LAYPERSON',
      profile: { displayName: 'Ан' },
      consents: [{ documentCode: 'terms', documentVersion: '1' }],
    },
    params: {},
    query: {},
  });
  assert.ok(weak.error);
  const valid = validators.login.validate(
    { body: { email: 'A@Example.org', password: '1234567890', unexpected: true }, params: {}, query: {} },
    { stripUnknown: true },
  );
  assert.equal(valid.error, undefined);
  assert.equal(valid.value.body.unexpected, undefined);
  const spacedEmail = validators.register.validate({
    body: {
      email: '  TESTL@TEST.COM  ',
      password: '1234567890',
      passwordConfirmation: '1234567890',
      accountKind: 'LAYPERSON',
      profile: { displayName: 'Ан' },
      consents: [{ documentCode: 'terms', documentVersion: '1' }],
    },
    params: {},
    query: {},
  });
  assert.equal(spacedEmail.error, undefined);
  assert.equal(spacedEmail.value.body.email, 'TESTL@TEST.COM');
});

test('registration enforces the PHP profile matrix for every legacy account kind', () => {
  const base = {
    email: 'legacy@example.org',
    password: '1234567890',
    passwordConfirmation: '1234567890',
    consents: [{ documentCode: 'terms', documentVersion: '1' }],
  };
  const validate = (body) => validators.register.validate({ body, params: {}, query: {} });

  assert.equal(validate({ ...base, accountKind: 'LAYPERSON', profile: { displayName: 'Мирянин' } }).error, undefined);
  assert.ok(validate({ ...base, accountKind: 'LAYPERSON', profile: {} }).error);
  assert.ok(
    validate({
      ...base,
      passwordConfirmation: 'другой-пароль',
      accountKind: 'LAYPERSON',
      profile: {
        displayName: 'Мирянин',
      },
    }).error,
  );

  const clergy = {
    displayName: 'Священнослужитель',
    dioceseId: '13',
    churchName: 'Храм',
    churchAddress: 'Адрес храма',
    supervisorName: 'Имя настоятеля',
    supervisorPhone: '+7 (999) 111-22-33',
  };
  assert.equal(validate({ ...base, accountKind: 'CLERGY', profile: clergy }).error, undefined);
  for (const field of Object.keys(clergy)) {
    const profile = { ...clergy };
    delete profile[field];
    assert.ok(validate({ ...base, accountKind: 'CLERGY', profile }).error, `CLERGY requires ${field}`);
  }

  const church = {
    dioceseId: '13',
    churchName: 'Храм',
    churchAddress: 'Адрес храма',
    supervisorName: 'Имя настоятеля',
  };
  assert.equal(validate({ ...base, accountKind: 'CHURCH', profile: church }).error, undefined);
  for (const field of Object.keys(church)) {
    const profile = { ...church };
    delete profile[field];
    assert.ok(validate({ ...base, accountKind: 'CHURCH', profile }).error, `CHURCH requires ${field}`);
  }
});

test('OAuth registration accepts provider-supplied profile fields', () => {
  const result = validators.oauthComplete.validate({
    body: {
      flowToken: 'one-time-flow-token',
      accountKind: 'LAYPERSON',
      consents: [{ documentCode: 'terms', documentVersion: '1' }],
    },
    params: {},
    query: {},
  });

  assert.equal(result.error, undefined);
  assert.deepEqual(result.value.body.profile, {});
});

test('OAuth clergy and church registration enforce the PHP profile matrix', () => {
  const base = {
    flowToken: 'oauth-flow',
    consents: [{ documentCode: 'terms', documentVersion: '1' }],
  };
  const validate = (body) => validators.oauthComplete.validate({ body, params: {}, query: {} });
  assert.ok(validate({ ...base, accountKind: 'CLERGY', profile: {} }).error);
  assert.equal(
    validate({
      ...base,
      accountKind: 'CLERGY',
      profile: {
        dioceseId: '13',
        churchName: 'Храм Покрова',
        churchAddress: 'Москва',
        supervisorName: 'Отец Иоанн',
        supervisorPhone: '+7 999 111-22-33',
      },
    }).error,
    undefined,
  );
  assert.ok(validate({ ...base, accountKind: 'CHURCH', profile: { churchName: 'Храм' } }).error);
});

test('OAuth registration context requires a flow token', () => {
  const missing = validators.oauthRegistrationContext.validate({ body: {}, params: {}, query: {} });
  const valid = validators.oauthRegistrationContext.validate({
    body: { flowToken: 'one-time-flow-token' },
    params: {},
    query: {},
  });

  assert.ok(missing.error);
  assert.equal(valid.error, undefined);
});
