/**
 * Owns failure counting and recovery locking for monitored healthTargets.
 * Uses Map keyed by healthTargetId — names change, IDs don't.
 *
 * ⚠️ In-memory only. Phoenix must run as a single process.
 */
class FailureTracker {
  constructor() {
    this._failures = new Map(); // healthTargetId → count
    this._recovering = new Map(); // healthTargetId → { startedAt, incidentId }
  }

  increment(healthTargetId) {
    const count = (this._failures.get(healthTargetId) || 0) + 1;
    this._failures.set(healthTargetId, count);
    return count;
  }

  reset(healthTargetId) {
    this._failures.delete(healthTargetId);
  }

  getCount(healthTargetId) {
    return this._failures.get(healthTargetId) || 0;
  }

  isFirstFailure(healthTargetId) {
    return this.getCount(healthTargetId) === 1;
  }

  shouldRecover(healthTargetId, threshold) {
    return this.getCount(healthTargetId) >= threshold;
  }

  isRecovering(healthTargetId) {
    return this._recovering.has(healthTargetId);
  }

  startRecovery(healthTargetId) {
    const incidentId = this._generateIncidentId();
    this._recovering.set(healthTargetId, { startedAt: Date.now(), incidentId });
    return incidentId;
  }

  endRecovery(healthTargetId) {
    this._recovering.delete(healthTargetId);
  }

  _generateIncidentId(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `INC-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  /**
   * Remove state for healthTargets that no longer exist in the database.
   * Call after fetching active healthTargets to prevent unbounded growth.
   */
  cleanup(activeTargetIds) {
    const activeSet = new Set(activeTargetIds);
    for (const id of this._failures.keys()) {
      if (!activeSet.has(id)) this._failures.delete(id);
    }
    for (const id of this._recovering.keys()) {
      if (!activeSet.has(id)) this._recovering.delete(id);
    }
  }
}

module.exports = FailureTracker;
