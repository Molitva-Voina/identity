const express = require('express');
const validators = require('../validators');
const validate = require('../../middleware/validate-request');
const { authenticateAccessToken, requireActiveUser, requirePermission } = require('../../middleware/auth');
const { success } = require('../../utils/json');
const reviews = require('../../services/review-service');
const router = express.Router();
router.use(authenticateAccessToken, requireActiveUser, requirePermission('identity.users.review'));
router.get('/', validate(validators.reviews), async (req, res) => {
  const result = await reviews.listAccountReviews(req.validatedQuery);
  const { page, limit } = req.validatedQuery;
  res.json(
    success(req, result.items, { page, limit, total: result.total, totalPages: Math.ceil(result.total / limit) }),
  );
});
router.get('/:reviewId', validate(validators.reviewId), async (req, res) =>
  res.json(success(req, await reviews.getAccountReview(BigInt(req.validatedParams.reviewId)))),
);
router.post('/:reviewId/decision', validate(validators.reviewDecision), async (req, res) =>
  res.json(
    success(
      req,
      await reviews.decideAccountReview(
        req.auth.user.id,
        BigInt(req.validatedParams.reviewId),
        req.body.decision,
        req.body.reason,
      ),
    ),
  ),
);
module.exports = router;
