const express = require('express');

const router = express.Router();
const logger = require('../config/logger.js');
const { sendFlockAlert } = require('../utils/flockNotifier.js');
const { MAX_ERROR_LENGTH } = require('../config/constants.js');

/**
 * Strips ANSI/bash color codes from a string.
 */
function sanitizeAnsiCodes(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Parses the monitor.mjs webhook payload.
 * Returns { appName, errorMessage } or null if unparseable.
 */
function parseMonitorPayload(text) {
  const appMatch = text.match(/\*App:\*\s*([^\n]+)/);
  if (!appMatch) return null;

  const appName = appMatch[1].trim();

  const errorContentMatch = text.match(/```\n([\s\S]+)\n```/);
  const rawError = errorContentMatch
    ? errorContentMatch[1].substring(0, MAX_ERROR_LENGTH)
    : 'PM2_LOG_ERROR';

  const errorMessage = sanitizeAnsiCodes(rawError);

  return { appName, errorMessage };
}

// POST /api/v1/alerts/push
// Receives webhooks from monitor.mjs
router.post('/push', async (req, res) => {
  try {
    const { text } = req.body;

    // Validate at boundary — fail fast on bad input
    if (!text || typeof text !== 'string') {
      return res.status(400).send('Missing or invalid text field');
    }

    // Ignore heartbeat messages
    if (text.includes('HEARTBEAT: OK')) {
      logger.debug('Received monitor.mjs heartbeat');
      return res.status(200).send('Heartbeat acknowledged');
    }

    const parsed = parseMonitorPayload(text);
    if (!parsed) {
      logger.warn('Webhook received but could not parse App Name');
      return res.status(400).send('App name not found');
    }

    logger.error(
      `Agent Webhook Alert for ${parsed.appName}: ${parsed.errorMessage.substring(0, 50)}...`,
    );

    await sendFlockAlert(
      parsed.appName,
      `PM2 Crash/Error Log:\n${parsed.errorMessage}`,
    );

    res.status(200).send('Alert processed and forwarded');
  } catch (err) {
    logger.error(`Webhook processing error: ${err.message}`);
    res.status(500).send('Internal Server Error');
  }
});

module.exports = router;
