const express = require('express');
const { authenticateAccessToken, requireActiveUser } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const { errors } = require('../../errors/app-error');
const users = require('../../services/user-service');

const router = express.Router();

router.use(authenticateAccessToken, requireActiveUser);
router.get('/:userId/profile', async (req, res) => {
  if (!/^[1-9]\d*$/.test(req.params.userId)) throw errors.badRequest('VALIDATION_FAILED', 'Некорректный userId');
  const userId = BigInt(req.params.userId);
  res.json(success(req, await users.getPublicProfile(userId)));
});

module.exports = router;
