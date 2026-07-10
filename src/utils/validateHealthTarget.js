const path = require('path');

function validateHealthTarget(data) {
  if (!data || typeof data !== 'object') {
    return { ok: false, message: 'Invalid payload' };
  }

  if (typeof data.name !== 'string' || !data.name.trim()) {
    return { ok: false, message: 'name is required' };
  }
  if (typeof data.url !== 'string' || !data.url.trim()) {
    return { ok: false, message: 'url is required' };
  }
  if (!data.url.startsWith('http://') && !data.url.startsWith('https://')) {
    return { ok: false, message: 'url must start with http:// or https://' };
  }
  if (typeof data.token !== 'string' || !data.token.trim()) {
    return { ok: false, message: 'token is required' };
  }

  if (data.ssh && data.ssh.enabled === true) {
    const { ssh } = data;
    if (typeof ssh.host !== 'string' || !ssh.host.trim()) {
      return { ok: false, message: 'ssh.host is required when ssh is enabled' };
    }
    if (typeof ssh.username !== 'string' || !ssh.username.trim()) {
      return {
        ok: false,
        message: 'ssh.username is required when ssh is enabled',
      };
    }
    if (typeof ssh.pm2AppName !== 'string' || !ssh.pm2AppName.trim()) {
      return {
        ok: false,
        message: 'ssh.pm2AppName is required when ssh is enabled',
      };
    }
    if (!/^[a-zA-Z0-9_-]+$/.test(ssh.pm2AppName)) {
      return { ok: false, message: 'Invalid ssh.pm2AppName' };
    }

    if (!ssh.sshCredential && !ssh.sshPassword) {
      return {
        ok: false,
        message: 'sshCredential or sshPassword is required when ssh is enabled',
      };
    }

    if (ssh.sshCredential) {
      if (typeof ssh.sshCredential !== 'string') {
        return { ok: false, message: 'sshCredential must be a string' };
      }
      const val = ssh.sshCredential;
      if (path.basename(val) !== val || val === '.' || val === '..') {
        return { ok: false, message: 'Invalid sshCredential path' };
      }
    }
  }

  return { ok: true, data };
}

module.exports = { validateHealthTarget };
