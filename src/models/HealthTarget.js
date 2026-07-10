const mongoose = require('mongoose');

const healthTargetSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    url: { type: String, required: true },
    token: { type: String, required: true },
    timeout: { type: Number, default: 5000 },
    priority: { type: Number, default: 10 },
    sequence: { type: Number, default: 1 },
    isActive: { type: Boolean, default: true },
    ssh: {
      enabled: { type: Boolean, default: false },
      host: String,
      port: { type: Number, default: 22 },
      username: String,
      sshCredential: String,
      sshPassword: String,
      pm2AppName: String,
      projectPath: String,
      startCommand: String,
      restartCommand: String,
      sshFailureThreshold: { type: Number, default: 3 },
    },

    // Runtime State & Telemetry (V1)
    lastRecoveryAt: { type: Date, default: null },
    lastRecoveryMethod: {
      type: String,
      enum: ['webhook', 'ssh', null],
      default: null,
    },
    lastRecoveryReason: { type: String, default: null },
    lastRecoveryDurationMs: { type: Number, default: null },
    lastRecoveryId: { type: String, default: null },
    sshRecoveryCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

const HealthTarget = mongoose.model('HealthTarget', healthTargetSchema);

module.exports = HealthTarget;
