const { NodeSSH } = require('node-ssh');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../config/logger.js');
const { SSH_READY_TIMEOUT_MS, MAX_INCIDENT_LOGS_PER_APP } = require('../config/constants.js');

function validateInput(target) {
  const safeNameRegex = /^[a-zA-Z0-9_-]+$/;
  const safePathRegex = /^[/a-zA-Z0-9_\- ]+$/;

  if (!target.ssh) {
    throw new Error('SSH configuration is missing');
  }

  const { host, port, username, pm2AppName, sshCredential, projectPath } =
    target.ssh;

  if (!host) throw new Error('SSH host is required');
  if (!username) throw new Error('SSH username is required');
  if (!pm2AppName || !safeNameRegex.test(pm2AppName)) {
    throw new Error(`Invalid pm2AppName: ${pm2AppName}`);
  }
  if (sshCredential && !safeNameRegex.test(sshCredential)) {
    throw new Error(`Invalid sshCredential: ${sshCredential}`);
  }
  if (projectPath && !safePathRegex.test(projectPath)) {
    throw new Error(`Invalid projectPath: ${projectPath}`);
  }
  if (port && (typeof port !== 'number' || port < 1 || port > 65535)) {
    throw new Error(`Invalid port: ${port}`);
  }
}

function resolvePrivateKeyPath(sshCredential) {
  return path.join(os.homedir(), '.ssh', sshCredential);
}

function buildSourceProfile() {
  return 'source ~/.zshrc 2>/dev/null || source ~/.bashrc 2>/dev/null || true;';
}

async function collectDiagnostics(ssh, pm2AppName, incidentId) {
  const sourceProfile = buildSourceProfile();
  const commands = [
    'timeout 5 hostname',
    'timeout 5 date',
    'timeout 5 uptime',
    `${sourceProfile} timeout 5 pm2 status`,
    `${sourceProfile} timeout 5 pm2 describe ${pm2AppName}`,
    `${sourceProfile} timeout 10 pm2 logs ${pm2AppName} --lines 50 --nostream`,
    'timeout 5 ss -lntp',
    'timeout 5 free -m',
    'timeout 5 df -h',
    'timeout 5 top -bn1 | head -20',
    'timeout 5 ps aux --sort=-%mem | head -15',
    'timeout 5 dmesg | tail -30 2>/dev/null || echo "dmesg: permission denied"',
  ];

  let output = `=== Diagnostics for ${pm2AppName} (Incident: ${incidentId}) ===\n`;
  for (const cmd of commands) {
    try {
      const result = await ssh.execCommand(cmd);
      output += `\n--- $ ${cmd} ---\n${result.stdout}${result.stderr ? `\nSTDERR: ${result.stderr}` : ''}`;
    } catch (err) {
      output += `\n--- $ ${cmd} ---\nFAILED: ${err.message}`;
    }
  }
  return output;
}

function saveDiagnostics(pm2AppName, incidentId, content) {
  const incidentsDir = path.join(
    __dirname,
    '..',
    '..',
    'incidents',
    pm2AppName,
  );
  if (!fs.existsSync(incidentsDir)) {
    fs.mkdirSync(incidentsDir, { recursive: true });
  }

  // Cleanup old logs if limit is exceeded
  try {
    const files = fs.readdirSync(incidentsDir)
      .filter(f => f.endsWith('.log'))
      .map(f => ({
        name: f,
        path: path.join(incidentsDir, f),
        time: fs.statSync(path.join(incidentsDir, f)).mtime.getTime()
      }))
      .sort((a, b) => b.time - a.time); // newest first

    if (files.length >= MAX_INCIDENT_LOGS_PER_APP) {
      // keep only (limit - 1) so when we save the new one we hit exactly the limit
      const filesToDelete = files.slice(MAX_INCIDENT_LOGS_PER_APP - 1);
      for (const file of filesToDelete) {
        fs.unlinkSync(file.path);
        logger.debug({ event: 'incident_log.cleanup', deletedFile: file.name });
      }
    }
  } catch (err) {
    logger.warn({ event: 'incident_log.cleanup_failed', error: err.message });
  }

  const logPath = path.join(incidentsDir, `${incidentId}.log`);
  fs.writeFileSync(logPath, content);
  return logPath;
}

async function checkPM2Status(ssh, pm2AppName, incidentId) {
  const sourceProfile = buildSourceProfile();
  try {
    const jlistRes = await ssh.execCommand(`${sourceProfile} pm2 jlist`);
    if (!jlistRes.stdout) {
      return { isInPM2: false, isErrored: false };
    }

    const processes = JSON.parse(jlistRes.stdout);
    const app = processes.find(p => p.name === pm2AppName);
    if (!app) {
      return { isInPM2: false, isErrored: false };
    }

    const isErrored = app.pm2_env && app.pm2_env.status === 'errored';
    return { isInPM2: true, isErrored };
  } catch (err) {
    logger.warn({
      event: 'ssh.pm2_status_failed',
      incidentId,
      error: err.message,
    });
    return { isInPM2: false, isErrored: false };
  }
}

async function executeSSHRecovery(target, incidentId) {
  const ssh = new NodeSSH();
  let logPath = null;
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
    } = target.ssh;
    const sourceProfile = buildSourceProfile();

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
    try {
      await ssh.connect(connectConfig);
      logger.info({ event: 'ssh.connected', incidentId });
    } catch (err) {
      return { success: false, stage: currentStage, reason: err.message };
    }

    currentStage = 'pm2_status';
    logger.info({ event: 'ssh.pm2_status', incidentId });
    const { isInPM2, isErrored } = await checkPM2Status(
      ssh,
      pm2AppName,
      incidentId,
    );

    if (isErrored) {
      return {
        success: false,
        stage: currentStage,
        reason: 'Application is in pm2 errored state (crash loop)',
      };
    }

    currentStage = 'restart';
    let cmdToRun;
    let recoveryType;

    if (isInPM2) {
      if (!target.ssh.restartCommand) {
        return {
          success: false,
          stage: currentStage,
          reason: 'restartCommand not configured',
          diagnosticsPath: logPath,
        };
      }
      logger.info({
        event: 'ssh.restart',
        incidentId,
        pm2AppName,
        type: 'RESTART',
      });
      cmdToRun = target.ssh.restartCommand;
      recoveryType = 'RESTART';
    } else {
      if (!target.ssh.startCommand) {
        return {
          success: false,
          stage: currentStage,
          reason: 'startCommand not configured',
          diagnosticsPath: logPath,
        };
      }
      logger.info({
        event: 'ssh.start',
        incidentId,
        pm2AppName,
        type: 'START',
      });
      cmdToRun = target.ssh.startCommand;
      recoveryType = 'START';
    }

    const execCmd = projectPath
      ? `${sourceProfile} cd "${projectPath}" && ${cmdToRun}`
      : `${sourceProfile} ${cmdToRun}`;

    const restartRes = await ssh.execCommand(execCmd);
    logger.info({
      event: 'ssh.exec_result',
      incidentId,
      code: restartRes.code,
      stdout: restartRes.stdout,
      stderr: restartRes.stderr,
    });

    if (restartRes.code !== 0) {
      return {
        success: false,
        stage: currentStage,
        reason: `Exit code ${restartRes.code}: ${restartRes.stderr}`,
        diagnosticsPath: logPath,
      };
    }

    currentStage = 'disconnect';
    logger.info({ event: 'ssh.disconnect', incidentId });

    return {
      success: true,
      stage: 'success',
      recoveryType,
      diagnosticsPath: logPath,
    };
  } catch (err) {
    return {
      success: false,
      stage: currentStage,
      reason: err.message,
      diagnosticsPath: logPath,
    };
  } finally {
    ssh.dispose();
  }
}

module.exports = {
  executeSSHRecovery,
  validateInput,
};
