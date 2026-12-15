const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../../src/api/models');
const { communityFounders } = require('../../src/api/validators');
const { searchCommunityFounders } = require('../../src/services/user-service');

test('founder lookup accepts only a bounded search term and numeric continuation', () => {
  const check = (query) => communityFounders.validate({ query });
  assert.equal(check({ q: '  Храм  ', after: '28' }).value.query.q, 'Храм');
  for (const query of [{}, { q: '   ' }, { q: 'а'.repeat(101) }, { q: 'а', after: '-1' }]) {
    assert.ok(check(query).error);
  }
});

test('founder pages contain only the matching public name and id of active religious accounts', async (t) => {
  const original = prisma.user.findMany;
  t.after(() => { prisma.user.findMany = original; });
  prisma.user.findMany = async ({ where, orderBy, take, select }) => {
    assert.equal(where.id.gt, 10n);
    assert.equal(where.status, 'ACTIVE');
    assert.deepEqual(where.accountKind.in, ['CLERGY', 'CHURCH']);
    const contains = { contains: 'покров', mode: 'insensitive' };
    assert.deepEqual(where.profile.is.OR, [{ displayName: contains }, { churchName: contains }]);
    assert.deepEqual(select, { id: true, accountKind: true, profile: { select: { displayName: true, churchName: true } } });
    assert.deepEqual(orderBy, { id: 'asc' });
    assert.equal(take, 201);
    return Array.from({ length: take }, (_, i) => ({
      id: BigInt(11 + i),
      accountKind: i ? 'CLERGY' : 'CHURCH',
      profile: { displayName: i === 2 ? 'Отец Иван' : i ? 'Отец Покровский' : 'Приход', churchName: 'Храм Покрова' },
    }));
  };
  const page = await searchCommunityFounders({ q: 'покров', after: '10' });
  assert.equal(page.items.length, 200);
  assert.equal(page.nextCursor, '210');
  assert.deepEqual(page.items[0], { id: '11', name: 'Храм Покрова' });
  assert.deepEqual(page.items[1], { id: '12', name: 'Отец Покровский' });
  assert.deepEqual(page.items[2], { id: '13', name: 'Отец Иван (Храм Покрова)' });
});
