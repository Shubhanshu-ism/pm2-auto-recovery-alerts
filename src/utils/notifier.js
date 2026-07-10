const logger = require('../config/logger.js');
const { sendFlockAlert } = require('./notifiers/flock.js');
const { sendSlackAlert } = require('./notifiers/slack.js');
const { sendTelegramAlert } = require('./notifiers/telegram.js');

async function sendAlert(serviceName, errorMessage) {
  const provider = (process.env.NOTIFICATION_PROVIDER || 'flock').toLowerCase();

  switch (provider) {
    case 'flock':
      return sendFlockAlert(serviceName, errorMessage);
    case 'slack':
      return sendSlackAlert(serviceName, errorMessage);
    case 'telegram':
      return sendTelegramAlert(serviceName, errorMessage);
    case 'none':
      logger.info(
        `[Alert suppressed by none provider] ${serviceName}: ${errorMessage}`,
      );
      return { sent: false };
    default:
      logger.warn(
        `[Notifier] Unknown provider '${provider}'. Falling back to log only.`,
      );
      logger.info(`[Alert] ${serviceName}: ${errorMessage}`);
      return { sent: false };
  }
}

module.exports = { sendAlert };
