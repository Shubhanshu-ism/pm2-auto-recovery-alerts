const axios = require('axios');
const logger = require('../../config/logger.js');

async function sendSlackAlert(serviceName, errorMessage) {
  const slackWebhook = process.env.SLACK_WEBHOOK_URL;
  logger.info(`[Alert] ${serviceName}: ${errorMessage}`);

  if (!slackWebhook) {
    logger.warn('[Slack] Webhook URL not set. Alert only logged locally.');
    return { sent: false };
  }

  const isSuccess = errorMessage.includes('✅');
  const isWarning = errorMessage.includes('⚠️') || errorMessage.includes('🔧');

  let icon = '🔴';
  if (isSuccess) icon = '🟢';
  else if (isWarning) icon = '🟡';

  const payload = {
    text: `${icon} *${serviceName}*\n${errorMessage}`,
  };

  try {
    await axios.post(slackWebhook, payload);
    return { sent: true };
  } catch (err) {
    logger.error('[Slack] Failed to send alert', {
      error: err.message,
      service: serviceName,
    });
    return { sent: false };
  }
}

module.exports = { sendSlackAlert };
