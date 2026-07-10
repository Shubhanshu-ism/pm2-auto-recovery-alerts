require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const logger = require('./config/logger.js');
const { logIncomingRequests } = require('./utils/requestLogger.js');
const globalErrorCatcher = require('./utils/errorHandler.js');
const { startHealthPoller } = require('./cron/healthPoller.js');
const { DEFAULT_PORT } = require('./config/constants.js');
const connectDB = require('./config/db.js');
const healthTargetRoutes = require('./routes/healthTargetRoutes.js');

process.on('uncaughtException', err => {
  logger.error('Uncaught Exception', err);
  process.exit(1);
});

process.on('unhandledRejection', err => {
  logger.error('Unhandled Rejection', err);
  process.exit(1);
});

const app = express();

app.use(helmet());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(logIncomingRequests);

app.get('/health', (req, res) =>
  res.status(200).json({
    message: 'API is working',
    status: 200,
    error: false,
    data: {},
  }),
);

app.use('/api/targets', healthTargetRoutes);

app.use(globalErrorCatcher);

module.exports = app;

const start = async () => {
  try {
    await connectDB();

    startHealthPoller();

    const PORT = process.env.PORT || DEFAULT_PORT;
    const server = app.listen(PORT, () => {
      logger.info(`Phoenix Simple Engine running on port ${PORT}`);
    });

    // Graceful shutdown — close both HTTP and DB connections
    process.on('SIGTERM', async () => {
      logger.info('SIGTERM received');
      await mongoose.connection.close();
      logger.info('MongoDB connection closed');
      server.close(() => {
        logger.info('HTTP server closed');
        process.exit(0);
      });
    });
  } catch (error) {
    logger.error('Failed to start application', error);
    process.exit(1);
  }
};

if (require.main === module) {
  start();
}
