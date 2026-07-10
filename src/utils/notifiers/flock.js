const axios = require('axios');
const logger = require('../../config/logger.js');

/**
 * Escapes characters for valid XML (FlockML).
 * Prevents crash logs with stack traces (e.g. <anonymous>) from breaking the XML parser.
 */
function escapeXML(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Converts internal basic Markdown (**, \n) into rich FlockML.
 */
function formatFlockML(errorMessage) {
  let safeText = escapeXML(errorMessage);

  // Replace Markdown bold with FlockML strong
  safeText = safeText.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  // Replace newlines with breaks
  safeText = safeText.replace(/\n/g, '<br/>');

  return `<flockml>${safeText}</flockml>`;
}

/**
 * Sends an alert to Flock via webhook using rich FlockML attachments.
 * Returns { sent: boolean } so callers know if the alert was delivered.
 */
async function sendFlockAlert(serviceName, errorMessage) {
  const flockWebhook = process.env.FLOCK_WEBHOOK_URL;

  logger.info(`[Alert] ${serviceName}: ${errorMessage}`);

  if (!flockWebhook) {
    logger.warn('[Flock] Webhook URL not set. Alert only logged locally.');
    return { sent: false };
  }

  const isSuccess = errorMessage.includes('✅');
  const isWarning = errorMessage.includes('⚠️') || errorMessage.includes('🔧');

  let statusText = 'Critical Alert';
  let color = '#d50000'; // Red
  let icon = '🔴';

  if (isSuccess) {
    statusText = 'System Recovered';
    color = '#00c853'; // Green
    icon = '🟢';
  } else if (isWarning) {
    statusText = 'System Warning';
    color = '#ffb300'; // Orange
    icon = '🟡';
  }

  const payload = {
    text: `${icon} *[${statusText}]*`, // Flock supports *italics* or simple text for the main body
    notification: `${icon} ${statusText}: ${serviceName}`, // Explicit push notification text
    attachments: [
      {
        title: serviceName,
        color: color,
        views: {
          flockml: formatFlockML(errorMessage),
        },
      },
    ],
  };

  try {
    await axios.post(flockWebhook, payload);
    return { sent: true };
  } catch (err) {
    logger.error('[Flock] Failed to send alert', {
      error: err.message,
      service: serviceName,
    });
    return { sent: false };
  }
}

module.exports = { sendFlockAlert };
