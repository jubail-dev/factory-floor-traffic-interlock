import { CONTROLLER_SIM_MODES } from '../domain/constants.js';

/**
 * Simulated signal controller adapter.
 * Models asynchronous hardware feedback for AUTO_ACK, MANUAL_ACK,
 * FORCE_NACK, OFFLINE, and DELAYED_ACK without blocking the event loop.
 */
export class SimulatedControllerAdapter {
  constructor({ onAckCallback, autoAckDelayMs = 10 } = {}) {
    this.onAckCallback = onAckCallback;
    this.autoAckDelayMs = autoAckDelayMs;
    this.pendingTimers = new Map(); // junctionId -> Set<Timeout>
    this.disposed = false;
  }

  setAckHandler(onAckCallback) {
    this.onAckCallback = onAckCallback;
  }

  cancelForJunction(junctionId) {
    const set = this.pendingTimers.get(junctionId);
    if (!set) return;
    for (const timer of set) {
      clearTimeout(timer);
    }
    set.clear();
    this.pendingTimers.delete(junctionId);
  }

  dispose() {
    this.disposed = true;
    for (const junctionId of [...this.pendingTimers.keys()]) {
      this.cancelForJunction(junctionId);
    }
  }

  dispatch(junctionState, commandEffect) {
    if (this.disposed) return;

    const junctionId = junctionState.id;
    const simMode = junctionState.controller_sim_mode;
    const { command_id, target_signal } = commandEffect;

    if (simMode === CONTROLLER_SIM_MODES.MANUAL_ACK || simMode === CONTROLLER_SIM_MODES.OFFLINE) {
      // Wait for explicit API ACK/NACK or timeout
      return;
    }

    if (simMode === CONTROLLER_SIM_MODES.FORCE_NACK) {
      this.#scheduleCallback(junctionId, this.autoAckDelayMs, {
        command_id,
        status: 'NACK',
        signal: target_signal,
        reason: 'Simulated controller FORCE_NACK',
      });
      return;
    }

    if (simMode === CONTROLLER_SIM_MODES.DELAYED_ACK) {
      const delay = Math.max(0, Number(junctionState.controller_delay_ms) || 0);
      this.#scheduleCallback(junctionId, delay, {
        command_id,
        status: 'ACK',
        signal: target_signal,
      });
      return;
    }

    // Default: AUTO_ACK
    this.#scheduleCallback(junctionId, this.autoAckDelayMs, {
      command_id,
      status: 'ACK',
      signal: target_signal,
    });
  }

  #scheduleCallback(junctionId, delayMs, payload) {
    if (this.disposed || typeof this.onAckCallback !== 'function') {
      return;
    }

    let timerSet = this.pendingTimers.get(junctionId);
    if (!timerSet) {
      timerSet = new Set();
      this.pendingTimers.set(junctionId, timerSet);
    }

    const timer = setTimeout(() => {
      timerSet.delete(timer);
      if (timerSet.size === 0) {
        this.pendingTimers.delete(junctionId);
      }
      if (!this.disposed) {
        Promise.resolve(this.onAckCallback(junctionId, payload)).catch(() => {});
      }
    }, Math.max(0, delayMs));

    timerSet.add(timer);
  }
}
