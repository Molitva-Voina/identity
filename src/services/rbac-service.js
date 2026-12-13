const { assertOtherUser } = require('./moderation-policy');
const prisma = require('../api/models');
const { errors } = require('../errors/app-error');
const { enqueueIdentityEvent } = require('./outbox-service');

async function getAuthorizationContext(userId, db = prisma) {
  const now = new Date();
  const assignments = await db.userRole.findMany({
    where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], role: { isActive: true } },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  const user = await db.user.findUnique({ where: { id: userId }, select: { authorizationVersion: true } });
  return {
    roles: [...new Set(assignments.map((item) => item.role.code))],
    permissions: [...new Set(assignments.flatMap((item) => item.role.permissions.map((link) => link.permission.code)))],
    authorizationVersion: user?.authorizationVersion,
  };
}
async function emitPermissionsChanged(db, userIds, reason) {
  for (const userId of [...new Set(userIds.map(String))].map(BigInt))
    await enqueueIdentityEvent(db, userId, 'account.permissions_changed', { reason });
}
async function assertAdminWillRemain(db, excludedUserId) {
  const now = new Date();
  const count = await db.userRole.count({
    where: {
      userId: { not: excludedUserId },
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      user: { status: 'ACTIVE' },
      role: { code: 'admin', isActive: true },
    },
  });
  if (count === 0)
    throw errors.unprocessable('LAST_ADMIN_REQUIRED', 'Нельзя удалить полномочия последнего активного администратора');
}
async function createRole(actorId, input) {
  return prisma.$transaction(async (db) => {
    const role = await db.role.create({ data: { ...input, isSystem: false } });
    await record(db, actorId, 'ROLE_CREATED', { roleId: role.id.toString(), code: role.code });
    return role;
  });
}
async function updateRole(actorId, roleId, input) {
  return prisma.$transaction(async (db) => {
    const role = await db.role.findUnique({ where: { id: roleId } });
    if (!role) throw errors.notFound('ROLE_NOT_FOUND', 'Роль не найдена');
    if (role.isSystem && input.isActive === false)
      throw errors.unprocessable('SYSTEM_ROLE_IMMUTABLE', 'Системную роль нельзя деактивировать');
    const activityChanged = typeof input.isActive === 'boolean' && role.isActive !== input.isActive;
    const assignments = activityChanged
      ? await db.userRole.findMany({
          where: { roleId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
          select: { userId: true },
        })
      : [];
    for (const assignment of assignments) assertOtherUser(actorId, assignment.userId);
    const updated = await db.role.update({ where: { id: roleId }, data: input });
    await record(db, actorId, input.isActive === false ? 'ROLE_DISABLED' : 'ROLE_UPDATED', {
      roleId: roleId.toString(),
      fields: Object.keys(input),
    });
    if (assignments.length)
      await emitPermissionsChanged(
        db,
        assignments.map((item) => item.userId),
        'role_activity_changed',
      );
    return updated;
  });
}
async function disableRole(actorId, roleId) {
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  if (!role) throw errors.notFound('ROLE_NOT_FOUND', 'Роль не найдена');
  if (role.isSystem) throw errors.unprocessable('SYSTEM_ROLE_IMMUTABLE', 'Системную роль нельзя удалить');
  return updateRole(actorId, roleId, { isActive: false });
}
async function replaceRolePermissions(actorId, roleId, permissionIds) {
  return prisma.$transaction(async (db) => {
    const role = await db.role.findUnique({ where: { id: roleId } });
    if (!role) throw errors.notFound('ROLE_NOT_FOUND', 'Роль не найдена');
    const permissions = await db.permission.findMany({ where: { id: { in: permissionIds } }, select: { code: true } });
    if (
      role.code === 'landing_editor' ||
      permissions.some((permission) => permission.code === 'content.landing.manage')
    )
      throw errors.forbidden(
        'LANDING_ROLE_RESERVED',
        'Право на лендинг назначается через системную роль редактора лендинга',
      );
    if (permissions.length !== permissionIds.length)
      throw errors.badRequest('PERMISSION_NOT_FOUND', 'Одно или несколько разрешений не найдены');
    const assignments = await db.userRole.findMany({
      where: { roleId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: { userId: true },
    });
    for (const assignment of assignments) assertOtherUser(actorId, assignment.userId);
    await db.rolePermission.deleteMany({ where: { roleId } });
    if (permissionIds.length)
      await db.rolePermission.createMany({ data: permissionIds.map((permissionId) => ({ roleId, permissionId })) });
    await record(db, actorId, 'ROLE_PERMISSION_CHANGED', {
      roleId: roleId.toString(),
      permissionIds: permissionIds.map(String),
    });
    await emitPermissionsChanged(
      db,
      assignments.map((item) => item.userId),
      'role_permission_set_changed',
    );
    return db.role.findUnique({ where: { id: roleId }, include: { permissions: { include: { permission: true } } } });
  });
}
async function grantRole(actorId, userId, roleId, expiresAt) {
  assertOtherUser(actorId, userId);
  return prisma.$transaction(async (db) => {
    const [user, role] = await Promise.all([
      db.user.findUnique({ where: { id: userId } }),
      db.role.findUnique({ where: { id: roleId } }),
    ]);
    if (!user || !role?.isActive) throw errors.notFound('ROLE_OR_USER_NOT_FOUND', 'Пользователь или роль не найдены');
    const now = new Date();
    await db.userRole.updateMany({
      where: { userId, roleId, revokedAt: null, expiresAt: { lte: now } },
      data: { revokedAt: now, revokeReason: 'expired' },
    });
    const assignment = await db.userRole.create({ data: { userId, roleId, grantedByUserId: actorId, expiresAt } });
    await record(db, actorId, 'ROLE_GRANTED', { userId: userId.toString(), roleId: roleId.toString() }, userId);
    await emitPermissionsChanged(db, [userId], 'role_granted');
    return assignment;
  });
}
async function revokeRole(actorId, userId, roleId, reason) {
  assertOtherUser(actorId, userId);
  return prisma.$transaction(async (db) => {
    const role = await db.role.findUnique({ where: { id: roleId } });
    const assignment = await db.userRole.findFirst({
      where: { userId, roleId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (!assignment) throw errors.notFound('ROLE_ASSIGNMENT_NOT_FOUND', 'Активное назначение не найдено');
    if (role?.code === 'admin') await assertAdminWillRemain(db, userId);
    const updated = await db.userRole.update({
      where: { id: assignment.id },
      data: { revokedAt: new Date(), revokedByUserId: actorId, revokeReason: reason },
    });
    await record(db, actorId, 'ROLE_REVOKED', { userId: userId.toString(), roleId: roleId.toString(), reason }, userId);
    await emitPermissionsChanged(db, [userId], 'role_revoked');
    return updated;
  });
}
async function record(db, actorId, eventType, metadata, userId) {
  return db.authEvent.create({ data: { actorUserId: actorId, userId, eventType, metadata } });
}
async function createPermission(actorId, input) {
  return prisma.$transaction(async (db) => {
    const permission = await db.permission.create({ data: input });
    await record(db, actorId, 'ROLE_PERMISSION_CHANGED', {
      action: 'permission_created',
      permissionId: permission.id.toString(),
      code: permission.code,
    });
    return permission;
  });
}
async function updatePermission(actorId, permissionId, input) {
  return prisma.$transaction(async (db) => {
    const permission = await db.permission.update({ where: { id: permissionId }, data: input });
    await record(db, actorId, 'ROLE_PERMISSION_CHANGED', {
      action: 'permission_updated',
      permissionId: permission.id.toString(),
      fields: Object.keys(input),
    });
    return permission;
  });
}

module.exports = {
  getAuthorizationContext,
  assertAdminWillRemain,
  createRole,
  updateRole,
  disableRole,
  replaceRolePermissions,
  grantRole,
  revokeRole,
  createPermission,
  updatePermission,
};
