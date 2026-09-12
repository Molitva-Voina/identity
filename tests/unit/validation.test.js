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
});
