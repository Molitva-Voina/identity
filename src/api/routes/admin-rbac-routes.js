const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const rbac = require('../../services/rbac-service');
const { errors } = require('../../errors/app-error');
const router = express.Router();
router.use(authenticateAccessToken, requireActiveUser, requirePermission('identity.roles.manage'));
router.get('/roles', async (req, res) =>
  res.json(
    success(
      req,
      await prisma.role.findMany({
        include: { _count: { select: { assignments: true, permissions: true } } },
        orderBy: { code: 'asc' },
      }),
    ),
  ),
);
router.post('/roles', validate(validators.roleCreate), async (req, res) =>
  res.status(201).json(success(req, await rbac.createRole(req.auth.user.id, req.body))),
);
router.get('/roles/:roleId', validate(validators.roleId), async (req, res) => {
  const role = await prisma.role.findUnique({
    where: { id: BigInt(req.validatedParams.roleId) },
    include: { permissions: { include: { permission: true } } },
  });
  if (!role) throw errors.notFound('ROLE_NOT_FOUND', 'Роль не найдена');
  res.json(success(req, role));
});
router.patch('/roles/:roleId', validate(validators.rolePatch), async (req, res) =>
  res.json(success(req, await rbac.updateRole(req.auth.user.id, BigInt(req.validatedParams.roleId), req.body))),
);
router.delete('/roles/:roleId', validate(validators.roleId), async (req, res) => {
  await rbac.disableRole(req.auth.user.id, BigInt(req.validatedParams.roleId));
  res.status(204).end();
});
router.put('/roles/:roleId/permissions', validate(validators.rolePermissions), async (req, res) =>
  res.json(
    success(
      req,
      await rbac.replaceRolePermissions(
        req.auth.user.id,
        BigInt(req.validatedParams.roleId),
        req.body.permissionIds.map((value) => BigInt(value)),
      ),
    ),
  ),
);
router.get('/permissions', async (req, res) =>
  res.json(success(req, await prisma.permission.findMany({ orderBy: { code: 'asc' } }))),
);
router.post('/permissions', validate(validators.permissionCreate), async (req, res) =>
  res.status(201).json(success(req, await rbac.createPermission(req.auth.user.id, req.body))),
);
router.patch('/permissions/:permissionId', validate(validators.permissionPatch), async (req, res) =>
  res.json(
    success(req, await rbac.updatePermission(req.auth.user.id, BigInt(req.validatedParams.permissionId), req.body)),
  ),
);
router.get('/users/:userId/roles', validate(validators.userId), async (req, res) =>
  res.json(
    success(
      req,
      await prisma.userRole.findMany({
        where: { userId: BigInt(req.validatedParams.userId) },
        include: { role: true, grantedBy: { include: { profile: true } }, revokedBy: { include: { profile: true } } },
        orderBy: { grantedAt: 'desc' },
      }),
    ),
  ),
);
router.post('/users/:userId/roles', validate(validators.grantRole), async (req, res) =>
  res
    .status(201)
    .json(
      success(
        req,
        await rbac.grantRole(
          req.auth.user.id,
          BigInt(req.validatedParams.userId),
          BigInt(req.body.roleId),
          req.body.expiresAt,
        ),
      ),
    ),
);
router.delete('/users/:userId/roles/:roleId', validate(validators.revokeRole), async (req, res) =>
  res.json(
    success(
      req,
      await rbac.revokeRole(
        req.auth.user.id,
        BigInt(req.validatedParams.userId),
        BigInt(req.validatedParams.roleId),
        req.body.reason,
      ),
    ),
  ),
);
module.exports = router;
