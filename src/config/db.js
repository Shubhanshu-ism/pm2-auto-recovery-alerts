const mongoose = require('mongoose');
const logger = require('./logger');

const connectDB = async () => {
  try {
    const mongoURI = process.env.MONGODB_URI || 'mongodb://localhost:27017/phoenix';
    await mongoose.connect(mongoURI);
    logger.info('MongoDB connected successfully for Phoenix');
  } catch (error) {
    logger.error('Error connecting to MongoDB', error);
    process.exit(1);
  }
};

module.exports = connectDB;
