import {
  applyAckTimeout,
  applyControllerAck,
  applyControllerRecover,
  applyControllerSimConfig,
  applyEmergencyEvent,
  applyManualExpiry,
  applyManualOverride,
  applyPhaseTimer,
  applyReturnToAuto,
  applyTelemetryEvent,
} from '../domain/engine.js';
import { computeSchedulingSnapshot } from '../domain/scheduler.js';
import { validateJunctionCreate } from '../domain/validator.js';

export class JunctionService {
  constructor({ repository, queue, controllerAdapter, config }) {
    this.repository = repository;
    this.queue = queue;
    this.controllerAdapter = controllerAdapter;
    this.config = config;
    this.phaseTimers = new Map();
    this.ackTimeoutTimers = new Map();
    this.manualExpiryTimers = new Map();
    this.disposed = false;

    this.controllerAdapter.setAckHandler((junctionId, payload) =>
      this.submitControllerAck(junctionId, payload)
    );
  }

  recoverOnStartup() {
    const now = Date.now();
    const recovered = this.repository.recoverAllJunctions(now, this.config);
    for (const item of recovered) {
      if (item.effects?.length) {
        this.#applySideEffects(item.state, item.effects);
      }
    }
    return recovered;
  }

  listJunctions() {
    const now = Date.now();
    return this.repository.listJunctions().map((junction) => ({
      ...junction,
      scores: computeSchedulingSnapshot(junction, now, this.config),
    }));
  }

  getJunctionDetails(junctionId) {
    const junction = this.repository.getJunction(junctionId);
    if (!junction) {
      return null;
    }
    const now = Date.now();
    return {
      junction,
      scores: computeSchedulingSnapshot(junction, now, this.config),
      commands: this.repository.listControllerCommands(junctionId, 20),
    };
  }

  queryAuditLogs(junctionId, filters) {
    const junction = this.repository.getJunction(junctionId);
    if (!junction) {
      return null;
    }
    return this.repository.queryAuditLogs(junctionId, filters);
  }

  async createJunction(rawInput) {
    const { id } = validateJunctionCreate(rawInput);
    return this.queue.enqueue(id, () => {
      const junction = this.repository.createJunction(rawInput, Date.now());
      return {
        junction,
        scores: computeSchedulingSnapshot(junction, Date.now(), this.config),
      };
    });
  }

  async submitTelemetry(junctionId, rawEvent) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      const result = this.repository.applyStateTransition(
        junctionId,
        (state, { hasProcessedEvent }) =>
          applyTelemetryEvent(state, rawEvent, {
            now,
            isDuplicateEvent:
              typeof rawEvent?.event_id === 'string' &&
              hasProcessedEvent(rawEvent.event_id.trim()),
            config: this.config,
          })
      );

      this.#applySideEffects(result.state, result.effects);

      return {
        accepted: result.accepted,
        duplicate: result.duplicate,
        stale: result.stale,
        underflow_prevented: result.underflowPrevented,
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async submitEmergency(junctionId, rawEvent) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      const result = this.repository.applyStateTransition(
        junctionId,
        (state, { hasProcessedEvent }) =>
          applyEmergencyEvent(state, rawEvent, {
            now,
            isDuplicateEvent:
              typeof rawEvent?.event_id === 'string' &&
              hasProcessedEvent(rawEvent.event_id.trim()),
            config: this.config,
          })
      );

      this.#applySideEffects(result.state, result.effects);

      return {
        accepted: result.accepted,
        duplicate: result.duplicate,
        stale: result.stale,
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async activateManualOverride(junctionId, rawInput) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      const result = this.repository.applyStateTransition(junctionId, (state) =>
        applyManualOverride(state, rawInput, { now, config: this.config })
      );

      this.#applySideEffects(result.state, result.effects);

      return {
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async returnToAuto(junctionId) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      const result = this.repository.applyStateTransition(junctionId, (state) =>
        applyReturnToAuto(state, { now, config: this.config })
      );

      this.#clearTimer(this.manualExpiryTimers, junctionId);
      this.#applySideEffects(result.state, result.effects);

      return {
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async updateControllerConfig(junctionId, rawConfig) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      const result = this.repository.applyStateTransition(junctionId, (state) =>
        applyControllerSimConfig(state, rawConfig, { now })
      );

      if (result.effects.some((e) => e.type === 'SUPERSEDE_PENDING_COMMANDS')) {
        this.controllerAdapter.cancelForJunction(junctionId);
        this.#clearTimer(this.ackTimeoutTimers, junctionId);
      }
      this.#applySideEffects(result.state, result.effects);

      return {
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async submitControllerAck(junctionId, rawAck) {
    return this.queue.enqueue(junctionId, () => {
      if (this.disposed) return null;
      const now = Date.now();
      const result = this.repository.applyStateTransition(junctionId, (state) =>
        applyControllerAck(state, rawAck, { now, config: this.config })
      );

      this.#applySideEffects(result.state, result.effects);

      return {
        matched: result.matched,
        accepted: Boolean(result.accepted),
        nack: Boolean(result.nack),
        reason: result.reason || null,
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  async recoverController(junctionId) {
    return this.queue.enqueue(junctionId, () => {
      const now = Date.now();
      this.controllerAdapter.cancelForJunction(junctionId);
      this.#clearTimer(this.ackTimeoutTimers, junctionId);
      this.#clearTimer(this.phaseTimers, junctionId);

      const result = this.repository.applyStateTransition(junctionId, (state) =>
        applyControllerRecover(state, { now, config: this.config })
      );

      this.#applySideEffects(result.state, result.effects);

      return {
        junction: result.state,
        scores: computeSchedulingSnapshot(result.state, now, this.config),
      };
    });
  }

  shutdown() {
    this.disposed = true;
    this.controllerAdapter.dispose();
    for (const timer of this.phaseTimers.values()) clearTimeout(timer);
    for (const timer of this.ackTimeoutTimers.values()) clearTimeout(timer);
    for (const timer of this.manualExpiryTimers.values()) clearTimeout(timer);
    this.phaseTimers.clear();
    this.ackTimeoutTimers.clear();
    this.manualExpiryTimers.clear();
  }

  #applySideEffects(state, effects = []) {
    if (this.disposed) return;
    const junctionId = state.id;

    for (const effect of effects) {
      if (effect.type === 'CANCEL_PHASE_TIMERS') {
        this.#clearTimer(this.phaseTimers, junctionId);
      } else if (effect.type === 'RESOLVE_COMMAND' || effect.type === 'SUPERSEDE_PENDING_COMMANDS') {
        this.#clearTimer(this.ackTimeoutTimers, junctionId);
        if (effect.type === 'SUPERSEDE_PENDING_COMMANDS') {
          this.controllerAdapter.cancelForJunction(junctionId);
        }
      } else if (effect.type === 'SCHEDULE_PHASE_TIMER') {
        this.#clearTimer(this.phaseTimers, junctionId);
        const timer = setTimeout(() => {
          this.phaseTimers.delete(junctionId);
          if (!this.disposed) {
            this.queue
              .enqueue(junctionId, () =>
                this.#handlePhaseTimer(junctionId, effect.expected_phase, effect.phase_started_at)
              )
              .catch(() => {});
          }
        }, Math.max(1, effect.delay_ms));
        this.phaseTimers.set(junctionId, timer);
      } else if (effect.type === 'SCHEDULE_ACK_TIMEOUT') {
        this.#clearTimer(this.ackTimeoutTimers, junctionId);
        const timer = setTimeout(() => {
          this.ackTimeoutTimers.delete(junctionId);
          if (!this.disposed) {
            this.queue
              .enqueue(junctionId, () => this.#handleAckTimeout(junctionId, effect.command_id))
              .catch(() => {});
          }
        }, Math.max(1, this.config.ACK_TIMEOUT_MS));
        this.ackTimeoutTimers.set(junctionId, timer);
      } else if (effect.type === 'SCHEDULE_MANUAL_EXPIRY') {
        this.#clearTimer(this.manualExpiryTimers, junctionId);
        const timer = setTimeout(() => {
          this.manualExpiryTimers.delete(junctionId);
          if (!this.disposed) {
            this.queue
              .enqueue(junctionId, () => this.#handleManualExpiry(junctionId))
              .catch(() => {});
          }
        }, Math.max(1, effect.delay_ms));
        this.manualExpiryTimers.set(junctionId, timer);
      } else if (effect.type === 'DISPATCH_COMMAND') {
        this.controllerAdapter.dispatch(state, effect);
      }
    }
  }

  #handlePhaseTimer(junctionId, expectedPhase, phaseStartedAt) {
    if (this.disposed) return;
    const now = Date.now();
    const result = this.repository.applyStateTransition(junctionId, (state) =>
      applyPhaseTimer(state, {
        expectedPhase,
        phaseStartedAt,
        now,
        config: this.config,
      })
    );
    if (!result.ignored) {
      this.#applySideEffects(result.state, result.effects);
    }
  }

  #handleAckTimeout(junctionId, commandId) {
    if (this.disposed) return;
    const now = Date.now();
    const result = this.repository.applyStateTransition(junctionId, (state) =>
      applyAckTimeout(state, commandId, { now })
    );
    if (!result.ignored) {
      this.#applySideEffects(result.state, result.effects);
    }
  }

  #handleManualExpiry(junctionId) {
    if (this.disposed) return;
    const now = Date.now();
    const result = this.repository.applyStateTransition(junctionId, (state) =>
      applyManualExpiry(state, { now, config: this.config })
    );
    this.#applySideEffects(result.state, result.effects);
  }

  #clearTimer(map, junctionId) {
    const existing = map.get(junctionId);
    if (existing) {
      clearTimeout(existing);
      map.delete(junctionId);
    }
  }
}
