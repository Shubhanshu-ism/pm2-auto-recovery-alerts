const winston = require('winston');
const path = require('path');
const { asyncLocalStorage } = require('../utils/requestLogger');

const addRequestId = winston.format((info) => {
  const store = asyncLocalStorage.getStore();
  if (store && store.has('requestId')) {
    info.requestId = store.get('requestId');
  }
  return info;
});

const transports = [
  new winston.transports.Console({
    format: winston.format.combine(
      winston.format.colorize(),
      winston.format.printf((info) => {
        const { level, message, ...meta } = info;
        let msgStr = '';
        if (typeof message === 'object') {
          msgStr = JSON.stringify(message);
        } else if (message !== undefined) {
          msgStr = message;
        }
        const metaStr = Object.keys(meta).length ? JSON.stringify(meta) : '';
        return `${level}: ${msgStr} ${metaStr}`.trim();
      })
    )
  }),
];

// Add file transport in production for persistence across restarts
if (process.env.NODE_ENV === 'production') {
  const logsDir = path.join(__dirname, '..', '..', 'logs');
  transports.push(
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      maxsize: 10 * 1024 * 1024, // 10 MB
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(logsDir, 'combined.log'),
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    })
  );
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    addRequestId(),
    winston.format.timestamp(),
    winston.format.json()
  ),
  defaultMeta: { service: 'phoenix-engine' },
  transports,
});

module.exports = logger;
