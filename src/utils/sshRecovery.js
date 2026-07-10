const { NodeSSH } = require('node-ssh');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../config/logger.js');
const { SSH_READY_TIMEOUT_MS } = require('../config/constants.js');

const SOURCE_PROFILE =
  'source ~/.zshrc 2>/dev/null || source ~/.bashrc 2>/dev/null || true;';

const SAFE_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;
const SAFE_PATH_REGEX = /^[/a-zA-Z0-9_\- ]+$/;
const PM2_APP_NOT_FOUND_REGEX =
  /(not found|doesn't exist|process or namespace)/i;

function validateInput(target) {
  if (!target.ssh) {
    throw new Error('SSH configuration is missing');
  }

  const { host, port, username, pm2AppName, sshCredential, projectPath } =
    target.ssh;

  if (!host) throw new Error('SSH host is required');
  if (!username) throw new Error('SSH username is required');
  if (!pm2AppName || !SAFE_NAME_REGEX.test(pm2AppName)) {
    throw new Error(`Invalid pm2AppName: ${pm2AppName}`);
  }
  if (sshCredential && !SAFE_NAME_REGEX.test(sshCredential)) {
    throw new Error(`Invalid sshCredential: ${sshCredential}`);
  }
  if (projectPath && !SAFE_PATH_REGEX.test(projectPath)) {
    throw new Error(`Invalid projectPath: ${projectPath}`);
  }
  if (port && (typeof port !== 'number' || port < 1 || port > 65535)) {
    throw new Error(`Invalid port: ${port}`);
  }
}

function resolvePrivateKeyPath(sshCredential) {
  const baseDir = process.env.SSH_KEYS_DIR || path.join(os.homedir(), '.ssh');
  return path.join(baseDir, sshCredential);
}

async function checkPM2Status(ssh, pm2AppName, incidentId) {
  try {
    const { stdout = '', stderr = '' } = await ssh.execCommand(
      `${SOURCE_PROFILE} pm2 describe ${pm2AppName}`,
    );

    const output = (stdout + stderr).trim();
    const appNotFound = PM2_APP_NOT_FOUND_REGEX.test(output);

    if (!output || appNotFound) {
      return {
        isAppManagedByPM2: false,
        isAppErrored: false,
      };
    }

    return {
      isAppManagedByPM2: true,
      isAppErrored: /status\s*[:│]?\s*errored/i.test(output),
    };
  } catch (err) {
    logger.warn({
      event: 'ssh.pm2_status_failed',
      incidentId,
      error: err.message,
    });

    return {
      isAppManagedByPM2: false,
      isAppErrored: false,
    };
  }
}

async function executeSSHRecovery(target, incidentId) {
  const ssh = new NodeSSH();
  let currentStage = 'validation';

  try {
    logger.info({ event: 'ssh.validate', incidentId });
    validateInput(target);

    const {
      host,
      port,
      username,
      sshCredential,
      sshPassword,
      pm2AppName,
      projectPath,
      startCommand,
      restartCommand,
    } = target.ssh;

    logger.info({
      event: 'ssh.config',
      incidentId,
      host,
      port,
      username,
      auth: sshPassword ? 'password' : 'privateKey',
      pm2AppName,
      projectPath,
    });

    const connectConfig = {
      host,
      port,
      username,
      readyTimeout: SSH_READY_TIMEOUT_MS,
    };

    if (sshPassword) {
      connectConfig.password = sshPassword;
    } else {
      const privateKeyPath = resolvePrivateKeyPath(sshCredential);
      if (!fs.existsSync(privateKeyPath)) {
        return {
          success: false,
          stage: currentStage,
          reason: `SSH Key not found at ${privateKeyPath}`,
        };
      }
      connectConfig.privateKeyPath = privateKeyPath;
    }

    currentStage = 'ssh_connect';
    logger.info({ event: 'ssh.connect', incidentId, host, port });
    await ssh.connect(connectConfig);
    logger.info({ event: 'ssh.connected', incidentId });

    currentStage = 'pm2_status';
    logger.info({ event: 'ssh.pm2_status', incidentId });
    const { isAppManagedByPM2, isAppErrored } = await checkPM2Status(
      ssh,
      pm2AppName,
      incidentId,
    );

    if (isAppErrored) {
      return {
        success: false,
        stage: currentStage,
        reason: 'Application is in pm2 errored state (crash loop)',
      };
    }

    currentStage = 'restart';

    const cmdToRun = isAppManagedByPM2 ? restartCommand : startCommand;
    const recoveryType = isAppManagedByPM2 ? 'RESTART' : 'START';

    if (!cmdToRun) {
      return {
        success: false,
        stage: currentStage,
        reason: `${recoveryType.toLowerCase()}Command not configured`,
      };
    }

    logger.info({
      event: isAppManagedByPM2 ? 'ssh.restart' : 'ssh.start',
      incidentId,
      pm2AppName,
      type: recoveryType,
    });

    const execCmd = projectPath
      ? `${SOURCE_PROFILE} cd "${projectPath}" && ${cmdToRun}`
      : `${SOURCE_PROFILE} ${cmdToRun}`;

    const restartRes = await ssh.execCommand(execCmd);
    logger.info({
      event: 'ssh.exec_result',
      incidentId,
      code: restartRes.code,
      stdout: restartRes.stdout?.slice(0, 1000),
      stderr: restartRes.stderr?.slice(0, 1000),
    });

    if (restartRes.code !== 0) {
      return {
        success: false,
        stage: currentStage,
        reason: `Exit code ${restartRes.code}: ${restartRes.stderr?.slice(0, 500)}`,
      };
    }

    currentStage = 'disconnect';
    logger.info({ event: 'ssh.disconnect', incidentId });

    return {
      success: true,
      stage: 'success',
      recoveryType,
    };
  } catch (err) {
    return {
      success: false,
      stage: currentStage,
      reason: err.message,
    };
  } finally {
    ssh.dispose();
  }
}

module.exports = {
  executeSSHRecovery,
  validateInput,
};
