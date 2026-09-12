const fs = require('node:fs/promises');
const path = require('node:path');
const prisma = require('../src/api/models');
const objectStore = require('../src/integrations/object-store');
const { normalizeAvatar } = require('../src/services/avatar-service');

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function directoryEntries(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function discover(root) {
  const candidates = new Map();
  const add = (userId, rank, filePath) => {
    const list = candidates.get(userId) ?? [];
    list.push({ rank, filePath });
    candidates.set(userId, list);
  };
  const usersDirectory = path.join(root, 'uploads', 'users');
  for (const entry of await directoryEntries(usersDirectory)) {
    if (entry.isFile()) {
      const match = /^(\d+)\.jpg$/i.exec(entry.name);
      if (match) add(match[1], 1, path.join(usersDirectory, entry.name));
    } else if (entry.isDirectory() && /^\d+$/.test(entry.name)) {
      const nested = path.join(usersDirectory, entry.name, 'avatar.jpg');
      if (await exists(nested)) add(entry.name, 2, nested);
    }
  }
  const photosDirectory = path.join(root, 'uploads', 'photos');
  for (const entry of await directoryEntries(photosDirectory)) {
    const match = entry.isFile() ? /^(\d+)\.jpg$/i.exec(entry.name) : null;
    if (match) add(match[1], 3, path.join(photosDirectory, entry.name));
  }
  for (const list of candidates.values()) list.sort((left, right) => left.rank - right.rank);
  return candidates;
}

async function migrateOne(userIdText, files, dryRun) {
  const userId = BigInt(userIdText);
  const selected = files[0];
  const base = {
    userId: userIdText,
    source: selected.filePath,
    conflicts: files.slice(1).map((item) => item.filePath),
  };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { profile: { select: { avatarStorageKey: true } } },
  });
  if (!user?.profile) return { ...base, status: 'user_not_found' };
  const key = `avatars/${userIdText}/legacy.webp`;
  if (user.profile.avatarStorageKey === key) return { ...base, status: 'already_migrated' };
  if (user.profile.avatarStorageKey) return { ...base, status: 'existing_avatar' };
  let normalized;
  try {
    normalized = await normalizeAvatar(await fs.readFile(selected.filePath));
  } catch (error) {
    return { ...base, status: 'corrupted', errorCode: error.code ?? 'AVATAR_IMAGE_INVALID' };
  }
  if (dryRun) return { ...base, status: 'would_migrate', finalStorageKey: key };
  await objectStore.putCanonical(key, normalized.output, {
    'avatar-user-id': userIdText,
    'migration-source': 'legacy-php',
  });
  const changed = await prisma.userProfile.updateMany({
    where: { userId, avatarStorageKey: null },
    data: { avatarStorageKey: key },
  });
  if (!changed.count) return { ...base, status: 'existing_avatar' };
  return { ...base, status: 'migrated', finalStorageKey: key };
}

async function main() {
  const source = path.resolve(option('source', process.env.LEGACY_UPLOADS_ROOT ?? '.'));
  const reportPath = path.resolve(option('report', 'avatar-migration-report.json'));
  const dryRun = process.argv.includes('--dry-run');
  if (!objectStore.configured() && !dryRun) throw new Error('S3 configuration is required');
  const candidates = await discover(source);
  const records = [];
  const ids = [...candidates.keys()].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
  for (const userId of ids) records.push(await migrateOne(userId, candidates.get(userId), dryRun));
  const totals = {};
  for (const record of records) totals[record.status] = (totals[record.status] ?? 0) + 1;
  const report = { source, dryRun, totals, records };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'w' });
  console.log(JSON.stringify({ report: reportPath, totals }));
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

module.exports = { discover, migrateOne };
