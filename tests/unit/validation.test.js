const test = require('node:test');
const assert = require('node:assert/strict');
const validators = require('../../src/api/validators');
test('registration rejects weak passwords and unknown fields are stripped', () => {
  const weak = validators.register.validate({
    body: {
      email: 'a@example.org',
      password: 'short',
      accountKind: 'LAYPERSON',
      profile: { displayName: 'A' },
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
      accountKind: 'LAYPERSON',
      profile: { displayName: 'A' },
      consents: [{ documentCode: 'terms', documentVersion: '1' }],
    },
    params: {},
    query: {},
  });
  assert.equal(spacedEmail.error, undefined);
  assert.equal(spacedEmail.value.body.email, 'TESTL@TEST.COM');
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
