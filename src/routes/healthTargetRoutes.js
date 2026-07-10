const express = require('express');

const router = express.Router();
const authMiddleware = require('../utils/authMiddleware.js');
const {
  createTarget,
  getAllTargets,
  getTargetById,
  updateTarget,
  deleteTarget,
} = require('../controllers/healthTargetController.js');

router.use(authMiddleware);

router.post('/', createTarget);
router.get('/', getAllTargets);
router.get('/:id', getTargetById);
router.put('/:id', updateTarget);
router.delete('/:id', deleteTarget);

module.exports = router;
