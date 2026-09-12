const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://unused:unused@localhost:5432/unused';

const { discover } = require('../../scripts/migrate-legacy-avatars');

test('legacy avatar discovery is deterministic and honors the documented path priority', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'identity-avatar-migration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'uploads', 'users', '42'), { recursive: true });
  await fs.mkdir(path.join(root, 'uploads', 'photos'), { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(root, 'uploads', 'users', '42.jpg'), 'primary'),
    fs.writeFile(path.join(root, 'uploads', 'users', '42', 'avatar.jpg'), 'nested'),
    fs.writeFile(path.join(root, 'uploads', 'photos', '42.jpg'), 'fallback'),
  ]);
  const result = await discover(root);
  assert.equal(path.basename(result.get('42')[0].filePath), '42.jpg');
  assert.deepEqual(
    result.get('42').map((item) => item.rank),
    [1, 2, 3],
  );
});
