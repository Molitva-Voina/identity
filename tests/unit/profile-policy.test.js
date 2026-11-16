const test = require('node:test');
const assert = require('node:assert/strict');
const { validateProfile } = require('../../src/services/profile-policy');

const activeDb = {
  diocese: {
    findFirst: async ({ where }) => (where.id === 13n && where.isActive ? { id: 13n } : null),
  },
};

test('church profile derives its technical display name and requires an active diocese', async () => {
  const profile = await validateProfile(activeDb, 'CHURCH', {
    dioceseId: '13',
    churchName: ' Храм Покрова ',
    churchAddress: 'Москва',
    supervisorName: 'Настоятель',
  });
  assert.equal(profile.dioceseId, 13n);
  assert.equal(profile.displayName, 'Храм Покрова');

  await assert.rejects(
    validateProfile(activeDb, 'CHURCH', {
      dioceseId: '99',
      churchName: 'Храм',
      churchAddress: 'Москва',
      supervisorName: 'Настоятель',
    }),
    (error) => error.code === 'VALIDATION_FAILED' && error.details[0].path === 'body.profile.dioceseId',
  );
});

test('clergy profile follows the PHP required fields and normalizes the rector phone', async () => {
  const profile = await validateProfile(activeDb, 'CLERGY', {
    displayName: 'Отец Иоанн',
    dioceseId: '13',
    churchName: 'Храм',
    churchAddress: 'Москва',
    supervisorName: 'Настоятель',
    supervisorPhone: '+7 (999) 111-22-33',
  });
  assert.equal(profile.supervisorPhone, '79991112233');

  await assert.rejects(
    validateProfile(activeDb, 'CLERGY', {
      displayName: 'Отец Иоанн',
      dioceseId: '13',
      churchName: 'Храм',
      churchAddress: 'Москва',
      supervisorName: 'Настоятель',
      supervisorPhone: '123',
    }),
    (error) => error.code === 'VALIDATION_FAILED',
  );
});

test('layperson profile does not require or query a diocese', async () => {
  const db = { diocese: { findFirst: async () => assert.fail('diocese lookup is not expected') } };
  assert.deepEqual(await validateProfile(db, 'LAYPERSON', { displayName: 'Мирянин' }), {
    displayName: 'Мирянин',
  });
});
