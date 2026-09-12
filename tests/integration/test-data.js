const emailPrefixes = ['admin-', 'avatar-', 'clergy-', 'oauth-only-', 'identity-test-', 'reviewer-v2-', 'target-v2-'];

async function cleanupTestData(prisma) {
  const users = await prisma.user.findMany({
    where: {
      OR: emailPrefixes.map((prefix) => ({ email: { startsWith: prefix } })),
    },
    select: { id: true },
  });
  const userIds = users.map(({ id }) => id);

  if (userIds.length) {
    await prisma.$transaction([
      prisma.accountReview.deleteMany({
        where: {
          OR: [{ userId: { in: userIds } }, { reviewedByUserId: { in: userIds } }],
        },
      }),
      prisma.outboxEvent.deleteMany({ where: { userId: { in: userIds } } }),
      prisma.userConsent.deleteMany({ where: { userId: { in: userIds } } }),
      prisma.user.deleteMany({ where: { id: { in: userIds } } }),
    ]);
  }

  await prisma.role.deleteMany({ where: { code: { startsWith: 'test-role-' } } });
  await prisma.permission.deleteMany({ where: { code: { startsWith: 'test.permission.' } } });
}

module.exports = { cleanupTestData };
