const crypto = require('crypto');

function authMiddleware(req, res, next) {
  const envKey = process.env.API_KEY;
  if (!envKey) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const clientKey = req.headers['x-api-key'];
  if (!clientKey || typeof clientKey !== 'string') {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const envKeyBuffer = Buffer.from(envKey, 'utf8');
  const clientKeyBuffer = Buffer.from(clientKey, 'utf8');

  // Prevent timingSafeEqual from throwing if lengths differ
  if (envKeyBuffer.length !== clientKeyBuffer.length) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  if (!crypto.timingSafeEqual(envKeyBuffer, clientKeyBuffer)) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  next();
}

module.exports = authMiddleware;
