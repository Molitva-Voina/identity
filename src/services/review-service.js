const { assertOtherUser } = require('./moderation-policy');
const prisma = require('../api/models');
const { errors } = require('../errors/app-error');
const { recordAuthEvent } = require('./audit-service');
const { enqueue, enqueueIdentityEvent } = require('./outbox-service');
const { validateProfile } = require('./profile-policy');

async function listAccountReviews(filters) {
  const where = {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.accountKind ? { user: { accountKind: filters.accountKind } } : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.accountReview.findMany({
      where,
      include: { user: { include: { profile: true } } },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
      orderBy: { submittedAt: 'asc' },
    }),
    prisma.accountReview.count({ where }),
  ]);
  return { items, total };
}
async function getAccountReview(reviewId) {
  const review = await prisma.accountReview.findUnique({
    where: { id: reviewId },
    include: {
      user: { include: { profile: { include: { diocese: true } } } },
      reviewedBy: { include: { profile: true } },
    },
  });
  if (!review) throw errors.notFound('ACCOUNT_REVIEW_NOT_FOUND', 'Проверка не найдена');
  return review;
}
async function decideAccountReview(actorId, reviewId, decision, reason) {
  const now = new Date();
  return prisma.$transaction(async (db) => {
    const review = await db.accountReview.findUnique({
      where: { id: reviewId },
      include: { user: { include: { profile: true } } },
    });
    if (!review) throw errors.notFound('ACCOUNT_REVIEW_NOT_FOUND', 'Проверка не найдена');
    assertOtherUser(actorId, review.userId);
    if (decision === 'APPROVE') {
      await validateProfile(db, review.user.accountKind, review.user.profile);
    }
    const status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const claimed = await db.accountReview.updateMany({
      where: { id: reviewId, status: 'PENDING' },
      data: { status, reviewedByUserId: actorId, reviewedAt: now, reason },
    });
    if (claimed.count !== 1) throw errors.conflict('REVIEW_ALREADY_DECIDED', 'Решение по проверке уже принято');
    const nextUserStatus = status === 'APPROVED' && review.user.emailVerifiedAt ? 'ACTIVE' : review.user.status;
    if (nextUserStatus !== review.user.status)
      await db.user.update({ where: { id: review.userId }, data: { status: nextUserStatus, statusChangedAt: now } });
    const eventType = status === 'APPROVED' ? 'ACCOUNT_REVIEW_APPROVED' : 'ACCOUNT_REVIEW_REJECTED';
    await recordAuthEvent({ userId: review.userId, actorUserId: actorId, eventType, metadata: { reason } }, db);
    await enqueueIdentityEvent(db, review.userId, 'account.state_changed', {
      previousStatus: review.user.status,
      status: nextUserStatus,
      accountKind: review.user.accountKind,
      reviewStatus: status,
    });
    await enqueue(db, 'mail.account-review-decision', {
      userId: review.userId.toString(),
      email: review.user.email,
      decision,
      reason,
    });
    return db.accountReview.findUnique({ where: { id: reviewId } });
  });
}
module.exports = { listAccountReviews, getAccountReview, decideAccountReview };
