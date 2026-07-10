const HealthTarget = require('../models/HealthTarget.js');
const { validateHealthTarget } = require('../utils/validateHealthTarget.js');
const logger = require('../config/logger.js');

function stripPassword(doc) {
  const obj = doc.toObject ? doc.toObject() : doc;
  if (obj.ssh && obj.ssh.sshPassword) {
    delete obj.ssh.sshPassword;
  }
  return obj;
}

exports.createTarget = async (req, res) => {
  try {
    const { ok, message } = validateHealthTarget(req.body);
    if (!ok) {
      return res.status(400).json({ success: false, message });
    }

    const target = await HealthTarget.create(req.body);
    res.status(201).json({ success: true, data: stripPassword(target) });
  } catch (err) {
    logger.error('createTarget error', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};

exports.getAllTargets = async (req, res) => {
  try {
    const targets = await HealthTarget.find({}).sort({
      priority: -1,
      sequence: 1,
    });
    res.json({ success: true, data: targets.map(stripPassword) });
  } catch (err) {
    logger.error('getAllTargets error', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};

exports.getTargetById = async (req, res) => {
  try {
    if (!req.params.id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: 'Invalid ObjectId' });
    }
    const target = await HealthTarget.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Not found' });
    }
    res.json({ success: true, data: stripPassword(target) });
  } catch (err) {
    logger.error('getTargetById error', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};

exports.updateTarget = async (req, res) => {
  try {
    if (!req.params.id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: 'Invalid ObjectId' });
    }

    const { ok, message, data } = validateHealthTarget(req.body);
    if (!ok) {
      return res.status(400).json({ success: false, message });
    }

    const target = await HealthTarget.findById(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Not found' });
    }

    // Assign config fields (do not blindly assign telemetry fields like lastRecoveryAt)
    const editableFields = [
      'name',
      'url',
      'token',
      'timeout',
      'priority',
      'sequence',
      'isActive',
      'ssh',
    ];
    for (const key of editableFields) {
      if (data[key] !== undefined) {
        target[key] = data[key];
      }
    }

    await target.save();
    res.json({ success: true, data: stripPassword(target) });
  } catch (err) {
    logger.error('updateTarget error', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};

exports.deleteTarget = async (req, res) => {
  try {
    if (!req.params.id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: 'Invalid ObjectId' });
    }
    const target = await HealthTarget.findByIdAndDelete(req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Not found' });
    }
    res.json({ success: true, message: 'Deleted successfully' });
  } catch (err) {
    logger.error('deleteTarget error', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
};
