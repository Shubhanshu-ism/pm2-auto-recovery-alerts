// ⚠️ Phoenix must run as a single process (not PM2 cluster mode).
// FailureTracker state is in-memory and not shared across processes.
const axios = require('axios');
const HealthTarget = require('../models/HealthTarget.js');
const logger = require('../config/logger.js');
const { sendFlockAlert } = require('../utils/flockNotifier.js');
const { executeSSHRecovery } = require('../utils/sshRecovery.js');
const FailureTracker = require('../core/FailureTracker.js');
const {
  BOOT_DELAY_MS,
  POLL_INTERVAL_MS,
  JITTER_CEILING_MS,
  MAX_CONSECUTIVE_FAILURES,
  RECOVERY_POLL_INTERVAL_MS,
  RECOVERY_POLL_MAX_ATTEMPTS,
} = require('../config/constants.js');

const tracker = new FailureTracker();

async function recordRecovery(
  healthTarget,
  method,
  reason,
  startTime,
  incidentId,
) {
  const durationMs = Date.now() - startTime;
  const updateQuery = {
    lastRecoveryAt: new Date(),
    lastRecoveryMethod: method,
    lastRecoveryReason: reason,
    lastRecoveryDurationMs: durationMs,
    lastRecoveryId: incidentId,
  };

  if (method === 'ssh') {
    updateQuery.$inc = { sshRecoveryCount: 1 };
  }

  await HealthTarget.findByIdAndUpdate(healthTarget._id, updateQuery);
}

async function pingTarget(healthTarget) {
  return axios.get(healthTarget.url, {
    timeout: healthTarget.timeout,
    headers: { 'x-health-token': healthTarget.token },
  });
}

/**
 * Verifies that a restart actually worked by polling the health endpoint.
 * Not generic polling — specifically confirms recovery succeeded.
 */
async function verifyRecovery(healthTarget) {
  logger.info({
    event: 'recovery.verify_start',
    healthTarget: healthTarget.name,
  });
  let attempts = 0;

  while (attempts < RECOVERY_POLL_MAX_ATTEMPTS) {
    await new Promise(resolve => {
      setTimeout(resolve, RECOVERY_POLL_INTERVAL_MS);
    });
    attempts++;
    try {
      await pingTarget(healthTarget);
      return true;
    } catch (err) {
      logger.debug({
        event: 'recovery.verify_attempt',
        healthTarget: healthTarget.name,
        attempt: `${attempts}/${RECOVERY_POLL_MAX_ATTEMPTS}`,
        error: err.message,
      });
    }
  }
  return false;
}

/**
 * Converts an infrastructure-level axios error into a domain failure reason.
 * The distinction matters: "ECONNABORTED" is infrastructure, "Timeout after 5000ms" is domain.
 */
function toFailureReason(error, timeout) {
  if (error.code === 'ECONNABORTED') return `Timeout after ${timeout}ms`;
  if (error.response) return `HTTP ${error.response.status}`;
  if (error.request) return 'Unreachable';
  return error.message;
}

/**
 * Observes: pings the healthTarget and returns a structured health result.
 * Does NOT update state or trigger side effects.
 */
async function evaluateHealth(healthTarget) {
  try {
    await pingTarget(healthTarget);
    return { status: 'healthy' };
  } catch (error) {
    if (
      error.response &&
      error.response.status === 503 &&
      error.response.data
    ) {
      return { status: 'dependency_down', responseData: error.response.data };
    }
    return {
      status: 'down',
      error,
      failureReason: toFailureReason(error, healthTarget.timeout),
    };
  }
}

/**
 * Acts: updates failure state, sends alerts, and triggers recovery
 * based on the health evaluation result.
 */
async function processHealthResult(healthTarget, result) {
  const healthTargetId = healthTarget._id.toString();

  switch (result.status) {
    case 'healthy':
      await handleHealthy(healthTarget, healthTargetId);
      break;
    case 'dependency_down':
      await handleDependencyDown(
        healthTarget,
        healthTargetId,
        result.responseData,
      );
      break;
    case 'down':
      await handleTargetDown(
        healthTarget,
        healthTargetId,
        result.failureReason,
      );
      break;
  }
}

async function handleHealthy(healthTarget, healthTargetId) {
  if (tracker.getCount(healthTargetId) > 0) {
    logger.info({
      event: 'healthTarget.recovered_natively',
      healthTarget: healthTarget.name,
      priorFailures: tracker.getCount(healthTargetId),
    });
    await sendFlockAlert(
      healthTarget.name,
      '✅ RECOVERED! Service is back online naturally.',
    );
    tracker.reset(healthTargetId);
  } else {
    logger.info({
      event: 'healthTarget.healthy',
      healthTarget: healthTarget.name,
    });
  }
}

async function handleDependencyDown(
  healthTarget,
  healthTargetId,
  responseData,
) {
  if (tracker.getCount(healthTargetId) === 0) {
    logger.error({
      event: 'healthTarget.dependency_down',
      healthTarget: healthTarget.name,
      details: responseData,
    });
    await sendFlockAlert(
      healthTarget.name,
      `⚠️ **Dependency Issue**:\nNode is alive but returned 503.\nDetails: ${JSON.stringify(responseData.data || responseData)}`,
    );
  }
  // App is alive — don't escalate
  tracker.reset(healthTargetId);
}

async function handleTargetDown(healthTarget, healthTargetId, failureReason) {
  const count = tracker.increment(healthTargetId);
  logger.error({
    event: 'healthTarget.down',
    healthTarget: healthTarget.name,
    failureCount: count,
    reason: failureReason,
  });

  if (tracker.isFirstFailure(healthTargetId)) {
    await sendFlockAlert(
      healthTarget.name,
      `⚠️ **Failure Detected**\nError: ${failureReason}`,
    );
  }

  const sshThreshold = healthTarget.ssh?.sshFailureThreshold;
  if (
    sshThreshold !== undefined &&
    tracker.shouldRecover(healthTargetId, sshThreshold)
  ) {
    await attemptSSHRecovery(healthTarget, healthTargetId, failureReason);
  }
}

async function attemptSSHRecovery(healthTarget, healthTargetId, failureReason) {
  if (!healthTarget.ssh?.enabled) {
    await sendFlockAlert(
      healthTarget.name,
      '❌ **SSH Recovery Disabled**\nManual intervention required immediately!',
    );
    return;
  }

  const incidentId = tracker.startRecovery(healthTargetId);

  try {
    const startTime = Date.now();
    await sendFlockAlert(
      healthTarget.name,
      `🔧 **Escalating to SSH Recovery**\nIncident ID: ${incidentId}`,
    );

    const result = await executeSSHRecovery(healthTarget, incidentId);

    if (!result.success) {
      await sendFlockAlert(
        healthTarget.name,
        `❌ **SSH Recovery Aborted**\nStage: ${result.stage}\nReason: ${result.reason}\nDiagnostics: ${result.diagnosticsPath || 'None'}`,
      );
      return;
    }

    const recovered = await verifyRecovery(healthTarget);
    if (recovered) {
      await recordRecovery(
        healthTarget,
        'ssh',
        failureReason,
        startTime,
        incidentId,
      );
      tracker.reset(healthTargetId);
      await sendFlockAlert(
        healthTarget.name,
        `✅ **SSH Recovery Successful!**\nRecovery Type: ${result.recoveryType}\nIncident: ${incidentId}\nTime taken: ${Date.now() - startTime}ms\nDiagnostics: ${result.diagnosticsPath}`,
      );
    } else {
      await sendFlockAlert(
        healthTarget.name,
        `❌ **SSH Recovery Failed**\nStage: verify\nReason: PM2 restarted but app didn't recover.\nDiagnostics: ${result.diagnosticsPath}`,
      );
    }
  } finally {
    tracker.endRecovery(healthTargetId);
  }
}

function startHealthPoller() {
  logger.info({ event: 'poller.init' });

  setTimeout(async () => {
    logger.info({ event: 'poller.boot_complete' });

    while (true) {
      try {
        const jitterMs = Math.floor(Math.random() * JITTER_CEILING_MS);
        await new Promise(resolve => {
          setTimeout(resolve, jitterMs);
        });

        logger.info({ event: 'poller.cycle_start' });

        const healthTargets = await HealthTarget.find({ isActive: true }).sort({
          priority: -1,
          sequence: 1,
        });

        logger.info({
          event: 'poller.targets_fetched',
          count: healthTargets.length,
        });

        // Cleanup state for healthTargets that were deleted from the database
        tracker.cleanup(healthTargets.map(t => t._id.toString()));
        for (const healthTarget of healthTargets) {
          const healthTargetId = healthTarget._id.toString();

          if (tracker.getCount(healthTargetId) >= MAX_CONSECUTIVE_FAILURES) {
            logger.info({
              event: 'healthTarget.skipped',
              healthTarget: healthTarget.name,
              reason: `max consecutive failures reached (${MAX_CONSECUTIVE_FAILURES})`,
            });
            continue;
          }

          if (tracker.isRecovering(healthTargetId)) {
            logger.info({
              event: 'healthTarget.skipped',
              healthTarget: healthTarget.name,
              reason: 'recovery in progress',
            });
            continue;
          }

          const result = await evaluateHealth(healthTarget);
          await processHealthResult(healthTarget, result);
        }
      } catch (dbError) {
        logger.error({ event: 'poller.db_error', error: dbError.message });
      }

      // Wait before the next cycle starts
      await new Promise(resolve => {
        setTimeout(resolve, POLL_INTERVAL_MS);
      });
    }
  }, BOOT_DELAY_MS);
}

module.exports = { startHealthPoller };
