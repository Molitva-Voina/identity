const prisma = require('../src/api/models');
const settings = require('../src/config/settings');
const { normalizeEmail } = require('../src/utils/security');
const { replaceActionToken } = require('../src/services/auth-service');
const { enqueue, enqueueRabbitEvent } = require('../src/services/outbox-service');
const { recordAuthEvent } = require('../src/services/audit-service');

async function main() {
  if (!settings.db.url) throw new Error('DATABASE_URL is required');
  if (!process.env.BOOTSTRAP_ADMIN_EMAIL) throw new Error('BOOTSTRAP_ADMIN_EMAIL is required');
  const email = normalizeEmail(process.env.BOOTSTRAP_ADMIN_EMAIL);
  const displayName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || 'Administrator';
  const result = await prisma.$transaction(async (db) => {
    const [adminRole, userRole] = await Promise.all([
      db.role.findUnique({ where: { code: 'admin' } }),
      db.role.findUnique({ where: { code: 'user' } }),
    ]);
    if (!adminRole) throw new Error('Run prisma migrate deploy first');
    let user = await db.user.findUnique({ where: { email }, include: { roleAssignments: true } });
    const created = !user;
    if (created)
      user = await db.user.create({
        data: {
          email,
          status: 'PENDING',
          profile: { create: { displayName } },
          preferences: { create: {} },
          accountReview: { create: { status: 'NOT_REQUIRED' } },
          roleAssignments: { create: [{ roleId: adminRole.id }, ...(userRole ? [{ roleId: userRole.id }] : [])] },
        },
        include: { roleAssignments: true },
      });
    if (created) {
      await enqueueRabbitEvent(
        db,
        'identity.account.created',
        { userId: user.id.toString(), status: user.status, accountKind: user.accountKind },
        { userId: user.id },
      );
    }
    const hasAdmin = await db.userRole.findFirst({
      where: {
        userId: user.id,
        roleId: adminRole.id,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (!hasAdmin) {
      await db.userRole.create({ data: { userId: user.id, roleId: adminRole.id } });
      await recordAuthEvent(
        { userId: user.id, eventType: 'ROLE_GRANTED', metadata: { role: 'admin', source: 'bootstrap' } },
        db,
      );
    }
    if (!user.passwordHash) {
      const { rawToken } = await replaceActionToken(
        db,
        user.id,
        'ACCOUNT_INVITATION',
        settings.auth.invitationTtlSeconds,
        {},
      );
      await enqueue(db, 'mail.account-invitation', { userId: user.id.toString(), email, token: rawToken });
    }
    return user;
  });
  process.stdout.write(`Bootstrap administrator prepared: ${result.id}\n`);
}
main()
  .catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
