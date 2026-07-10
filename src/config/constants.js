/**
 * Centralized application constants.
 * Single Source of Truth — no magic numbers scattered across files.
 */

// Server
const DEFAULT_PORT = 3000;

// Health Poller
const BOOT_DELAY_MS = 5_000;
const POLL_INTERVAL_MS = 30_000;
const JITTER_CEILING_MS = 5_000;
const MAX_CONSECUTIVE_FAILURES = 10;

// Recovery Polling (after SSH restart, poll until healthy)
const RECOVERY_POLL_INTERVAL_MS = 5_000;
const RECOVERY_POLL_MAX_ATTEMPTS = 12;

// SSH
const SSH_READY_TIMEOUT_MS = 10_000;
const MAX_INCIDENT_LOGS_PER_APP = 10;

// Webhook
const MAX_ERROR_LENGTH = 500;

module.exports = {
  DEFAULT_PORT,
  BOOT_DELAY_MS,
  POLL_INTERVAL_MS,
  JITTER_CEILING_MS,
  MAX_CONSECUTIVE_FAILURES,
  MAX_INCIDENT_LOGS_PER_APP,
  RECOVERY_POLL_INTERVAL_MS,
  RECOVERY_POLL_MAX_ATTEMPTS,
  SSH_READY_TIMEOUT_MS,
  MAX_ERROR_LENGTH,
};
