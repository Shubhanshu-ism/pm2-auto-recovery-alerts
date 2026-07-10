const logger = require('../config/logger.js');

const globalErrorCatcher = (err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const status = err.status || 'error';

  if (statusCode === 500) {
    logger.error(`[Unhandled Error] ${err.message}`, {
      stack: err.stack,
      requestId: req.id,
    });
  } else {
    logger.warn(`[Operational Error] ${err.message}`, { requestId: req.id });
  }

  res.status(statusCode).json({
    success: false,
    status,
    message: err.message || 'Internal Server Error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
};

module.exports = globalErrorCatcher;
