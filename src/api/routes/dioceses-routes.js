const express = require('express');
const prisma = require('../models');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const publicRouter = express.Router();
publicRouter.get('/', async (req, res) =>
  res.json(success(req, await prisma.diocese.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }))),
);
const adminRouter = express.Router();
adminRouter.use(authenticateAccessToken, requireActiveUser);
adminRouter.get('/', requirePermission('identity.users.read'), async (req, res) =>
  res.json(success(req, await prisma.diocese.findMany({ orderBy: { name: 'asc' } }))),
);
adminRouter.post(
  '/',
  requirePermission('identity.users.update'),
  validate(validators.dioceseCreate),
  async (req, res) => res.status(201).json(success(req, await prisma.diocese.create({ data: req.body }))),
);
adminRouter.patch(
  '/:dioceseId',
  requirePermission('identity.users.update'),
  validate(validators.diocesePatch),
  async (req, res) =>
    res.json(
      success(
        req,
        await prisma.diocese.update({ where: { id: BigInt(req.validatedParams.dioceseId) }, data: req.body }),
      ),
    ),
);
module.exports = { publicRouter, adminRouter };
