const axios = require('axios');
const logger = require('../../config/logger.js');

async function sendTelegramAlert(serviceName, errorMessage) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  logger.info(`[Alert] ${serviceName}: ${errorMessage}`);

  if (!botToken || !chatId) {
    logger.warn(
      '[Telegram] Bot Token or Chat ID not set. Alert only logged locally.',
    );
    return { sent: false };
  }

  const isSuccess = errorMessage.includes('✅');
  const isWarning = errorMessage.includes('⚠️') || errorMessage.includes('🔧');

  let icon = '🔴';
  if (isSuccess) icon = '🟢';
  else if (isWarning) icon = '🟡';

  // Telegram uses 'Markdown' parse_mode for basic formatting like *bold*
  const payload = {
    chat_id: chatId,
    text: `${icon} *${serviceName}*\n${errorMessage}`,
    parse_mode: 'Markdown',
  };

  try {
    await axios.post(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      payload,
    );
    return { sent: true };
  } catch (err) {
    logger.error('[Telegram] Failed to send alert', {
      error: err.message,
      service: serviceName,
    });
    return { sent: false };
  }
}

module.exports = { sendTelegramAlert };
