import {
  CONTROLLER_SIM_MODES,
  CONTROLLER_STATUS,
  DIRECTIONS,
  MODES,
  PHASES,
  SIGNALS,
  TELEMETRY_TYPES,
  greenSignalFor,
  yellowSignalFor,
} from './constants.js';
import { chooseNextDirection } from './scheduler.js';
import {
  DomainValidationError,
  validateControllerAck,
  validateControllerSimConfig,
  validateEmergencyEvent,
  validateManualOverride,
  validateTelemetryEvent,
} from './validator.js';

export function createInitialJunctionState({ id, name, now }) {
  return {
    id,
    name: name || id,
    phase: PHASES.ALL_RED,
    desired_signal: SIGNALS.ALL_RED,
    actual_signal: SIGNALS.ALL_RED,
    mode: MODES.AUTO,
    ns_queue: 0,
    ew_queue: 0,
    ns_wait_since: null,
    ew_wait_since: null,
    phase_started_at: now,
    all_red_started_at: now,
    all_red_clearance_verified: false,
    green_direction: null,
    last_green_direction: null,
    target_direction: null,
    emergency_direction: null,
    manual_direction: null,
    manual_expires_at: null,
    last_sequence_no: 0,
    controller_status: CONTROLLER_STATUS.ONLINE,
    controller_sim_mode: CONTROLLER_SIM_MODES.AUTO_ACK,
    controller_delay_ms: 0,
    command_seq: 0,
    pending_command_id: null,
    pending_command_signal: null,
    pending_command_sent_at: null,
    updated_at: now,
  };
}

function cloneState(state) {
  return { ...state };
}

function makeAudit(state, event_type, direction, details, now, prevPhase = state.phase) {
  return {
    junction_id: state.id,
    event_type,
    direction: direction ?? null,
    mode: state.mode,
    previous_phase: prevPhase,
    new_phase: state.phase,
    desired_signal: state.desired_signal,
    actual_signal: state.actual_signal,
    details,
    created_at: now,
  };
}

function issueControllerCommand(state, targetSignal, now, effects, reason) {
  const previousCommandId = state.pending_command_id;
  state.command_seq += 1;
  const commandId = `${state.id}-cmd-${state.command_seq}`;

  state.desired_signal = targetSignal;
  state.pending_command_id = commandId;
  state.pending_command_signal = targetSignal;
  state.pending_command_sent_at = now;

  effects.push({
    type: 'DISPATCH_COMMAND',
    command_id: commandId,
    target_signal: targetSignal,
    previous_pending_command_id: previousCommandId,
    issued_at: now,
    reason,
  });

  effects.push({
    type: 'SCHEDULE_ACK_TIMEOUT',
    command_id: commandId,
    issued_at: now,
  });

  return commandId;
}

function enterFailSafe(state, { now, controllerStatus, eventType, reason, auditEntries, effects }) {
  const prevPhase = state.phase;
  const hadPending = state.pending_command_id;

  state.mode = MODES.FAIL_SAFE;
  state.controller_status = controllerStatus;
  state.desired_signal = SIGNALS.ALL_RED;
  state.all_red_clearance_verified = false;
  state.target_direction = null;
  state.green_direction = null;

  if (state.actual_signal === SIGNALS.ALL_RED) {
    state.phase = PHASES.ALL_RED;
    state.phase_started_at = now;
    state.all_red_started_at = now;
  }

  state.pending_command_id = null;
  state.pending_command_signal = null;
  state.pending_command_sent_at = null;

  if (hadPending) {
    effects.push({
      type: 'SUPERSEDE_PENDING_COMMANDS',
      reason,
      resolved_at: now,
    });
  }

  effects.push({
    type: 'CANCEL_PHASE_TIMERS',
  });

  // If controller is DEGRADED (e.g. NACK/timeout) rather than OFFLINE, and actual_signal isn't ALL_RED yet,
  // record desired ALL_RED; recovery requires explicit recover + verified ALL_RED ACK.
  auditEntries.push(
    makeAudit(
      state,
      eventType,
      'ALL',
      { reason, previous_pending_command_id: hadPending },
      now,
      prevPhase
    )
  );
  auditEntries.push(
    makeAudit(
      state,
      'FAIL_SAFE_ENTERED',
      'ALL',
      { reason, controller_status: state.controller_status },
      now,
      prevPhase
    )
  );
}

function expireManualIfNeeded(state, now, auditEntries) {
  if (
    state.manual_direction !== null &&
    state.manual_expires_at !== null &&
    now >= state.manual_expires_at
  ) {
    const expiredDir = state.manual_direction;
    state.manual_direction = null;
    state.manual_expires_at = null;
    if (state.mode === MODES.MANUAL) {
      state.mode = state.emergency_direction ? MODES.EMERGENCY : MODES.AUTO;
    }
    auditEntries.push(
      makeAudit(
        state,
        'MANUAL_OVERRIDE_EXPIRED',
        expiredDir,
        { expired_at: now },
        now,
        state.phase
      )
    );
  }
}

function startYellowTransition(state, fromDir, toDir, now, config, auditEntries, effects, reason) {
  const prevPhase = state.phase;
  const yellow = yellowSignalFor(fromDir);

  state.phase = yellow;
  state.green_direction = null;
  state.target_direction = toDir;
  state.all_red_clearance_verified = false;
  state.phase_started_at = now;

  // Reset wait timer for the outgoing green direction if vehicles are still queued
  if (fromDir === DIRECTIONS.NS) {
    state.ns_wait_since = state.ns_queue > 0 ? now : null;
  } else {
    state.ew_wait_since = state.ew_queue > 0 ? now : null;
  }

  issueControllerCommand(state, yellow, now, effects, reason);

  effects.push({
    type: 'SCHEDULE_PHASE_TIMER',
    expected_phase: yellow,
    phase_started_at: now,
    delay_ms: config.YELLOW_DURATION_MS,
  });

  auditEntries.push(
    makeAudit(
      state,
      'PHASE_TRANSITION_YELLOW',
      fromDir,
      { from: prevPhase, to: yellow, target_direction: toDir, reason },
      now,
      prevPhase
    )
  );
}

function scheduleNextAutoCheckIfNeeded(state, now, config, effects) {
  if (state.mode !== MODES.AUTO) {
    return;
  }
  if (state.phase !== PHASES.NS_GREEN && state.phase !== PHASES.EW_GREEN) {
    return;
  }
  const oppositeQueue = state.phase === PHASES.NS_GREEN ? state.ew_queue : state.ns_queue;
  if (oppositeQueue <= 0) {
    return;
  }
  const minGreenAt = state.phase_started_at + config.MIN_GREEN_DURATION_MS;
  const oppositeWaitSince =
    state.phase === PHASES.NS_GREEN ? state.ew_wait_since : state.ns_wait_since;
  const starvationAt =
    oppositeWaitSince !== null ? oppositeWaitSince + config.STARVATION_THRESHOLD_MS : null;

  let nextEvalAt = null;
  if (now < minGreenAt) {
    nextEvalAt = minGreenAt;
  } else if (starvationAt !== null && now < starvationAt) {
    nextEvalAt = starvationAt;
  }

  if (nextEvalAt !== null) {
    effects.push({
      type: 'SCHEDULE_PHASE_TIMER',
      expected_phase: state.phase,
      phase_started_at: state.phase_started_at,
      delay_ms: Math.max(10, nextEvalAt - now),
    });
  }
}

function evaluateProgress(state, now, config, auditEntries, effects) {
  expireManualIfNeeded(state, now, auditEntries);

  if (
    state.mode === MODES.FAIL_SAFE ||
    state.mode === MODES.DEGRADED ||
    state.controller_status !== CONTROLLER_STATUS.ONLINE
  ) {
    return;
  }

  // Case 1: Currently GREEN
  if (state.phase === PHASES.NS_GREEN || state.phase === PHASES.EW_GREEN) {
    const currentDir = state.phase === PHASES.NS_GREEN ? DIRECTIONS.NS : DIRECTIONS.EW;
    const decision = chooseNextDirection(state, now, config);

    if (decision.nextDirection && decision.nextDirection !== currentDir) {
      startYellowTransition(
        state,
        currentDir,
        decision.nextDirection,
        now,
        config,
        auditEntries,
        effects,
        decision.reason
      );
      return;
    }

    scheduleNextAutoCheckIfNeeded(state, now, config, effects);
    return;
  }

  // Case 2: Currently YELLOW (waiting for 5s YELLOW timer; only target_direction may update)
  if (state.phase === PHASES.NS_YELLOW || state.phase === PHASES.EW_YELLOW) {
    if (state.emergency_direction) {
      state.target_direction = state.emergency_direction;
    } else if (state.mode === MODES.MANUAL && state.manual_direction) {
      state.target_direction = state.manual_direction;
    }
    return;
  }

  // Case 3: Currently ALL_RED
  if (state.phase === PHASES.ALL_RED) {
    // If already requesting a GREEN signal and waiting for ACK
    if (
      state.desired_signal === SIGNALS.NS_GREEN ||
      state.desired_signal === SIGNALS.EW_GREEN
    ) {
      const requestedDir =
        state.desired_signal === SIGNALS.NS_GREEN ? DIRECTIONS.NS : DIRECTIONS.EW;
      // If emergency arrives for opposite direction while GREEN ACK is still pending, abort safely!
      if (state.emergency_direction && state.emergency_direction !== requestedDir) {
        state.all_red_clearance_verified = false;
        state.all_red_started_at = now;
        state.target_direction = state.emergency_direction;
        issueControllerCommand(
          state,
          SIGNALS.ALL_RED,
          now,
          effects,
          'EMERGENCY_ABORTED_PENDING_GREEN'
        );
        effects.push({
          type: 'SCHEDULE_PHASE_TIMER',
          expected_phase: PHASES.ALL_RED,
          phase_started_at: state.phase_started_at,
          delay_ms: config.ALL_RED_DURATION_MS,
        });
        auditEntries.push(
          makeAudit(
            state,
            'PENDING_GREEN_ABORTED_FOR_EMERGENCY',
            state.emergency_direction,
            { aborted_desired_signal: state.desired_signal },
            now,
            PHASES.ALL_RED
          )
        );
      }
      return;
    }

    // desired_signal === ALL_RED
    const allRedElapsed = now - state.all_red_started_at >= config.ALL_RED_DURATION_MS;
    const actualIsAllRed = state.actual_signal === SIGNALS.ALL_RED;
    const noPendingCommand = state.pending_command_id === null;

    if (allRedElapsed && actualIsAllRed && noPendingCommand) {
      state.all_red_clearance_verified = true;

      const decision = chooseNextDirection(state, now, config);
      const nextDir = decision.nextDirection || state.target_direction;

      // Only request GREEN if emergency/manual OR there is waiting traffic
      const hasWaitingTraffic =
        nextDir === DIRECTIONS.NS
          ? state.ns_queue > 0
          : nextDir === DIRECTIONS.EW
            ? state.ew_queue > 0
            : false;

      const shouldGrantGreen =
        nextDir &&
        (state.emergency_direction === nextDir ||
          (state.mode === MODES.MANUAL && state.manual_direction === nextDir) ||
          hasWaitingTraffic);

      if (shouldGrantGreen) {
        const targetSignal = greenSignalFor(nextDir);
        state.target_direction = nextDir;
        issueControllerCommand(state, targetSignal, now, effects, decision.reason);
        auditEntries.push(
          makeAudit(
            state,
            'GREEN_COMMAND_ISSUED',
            nextDir,
            {
              target_signal: targetSignal,
              reason: decision.reason,
              all_red_clearance_verified: true,
            },
            now,
            PHASES.ALL_RED
          )
        );
      }
    } else if (!allRedElapsed) {
      const remaining = Math.max(10, state.all_red_started_at + config.ALL_RED_DURATION_MS - now);
      effects.push({
        type: 'SCHEDULE_PHASE_TIMER',
        expected_phase: PHASES.ALL_RED,
        phase_started_at: state.phase_started_at,
        delay_ms: remaining,
      });
    }
  }
}

export function applyTelemetryEvent(currentState, rawEvent, { now, isDuplicateEvent = false, config }) {
  const event = validateTelemetryEvent(rawEvent);
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (isDuplicateEvent) {
    auditEntries.push(
      makeAudit(
        state,
        'DUPLICATE_EVENT_IGNORED',
        event.direction,
        { event_id: event.event_id, sequence_no: event.sequence_no, type: event.type },
        now
      )
    );
    return {
      state,
      accepted: false,
      duplicate: true,
      stale: false,
      underflowPrevented: false,
      auditEntries,
      effects,
    };
  }

  if (event.sequence_no <= state.last_sequence_no) {
    auditEntries.push(
      makeAudit(
        state,
        'STALE_SEQUENCE_IGNORED',
        event.direction,
        {
          event_id: event.event_id,
          incoming_sequence_no: event.sequence_no,
          last_sequence_no: state.last_sequence_no,
        },
        now
      )
    );
    return {
      state,
      accepted: false,
      duplicate: false,
      stale: true,
      underflowPrevented: false,
      auditEntries,
      effects,
    };
  }

  state.last_sequence_no = event.sequence_no;
  let underflowPrevented = false;

  if (event.type === TELEMETRY_TYPES.ARRIVAL) {
    if (event.direction === DIRECTIONS.NS) {
      if (state.ns_queue === 0) {
        state.ns_wait_since = now;
      }
      state.ns_queue += event.count;
    } else {
      if (state.ew_queue === 0) {
        state.ew_wait_since = now;
      }
      state.ew_queue += event.count;
    }

    auditEntries.push(
      makeAudit(
        state,
        'VEHICLE_ARRIVAL',
        event.direction,
        {
          event_id: event.event_id,
          sequence_no: event.sequence_no,
          count: event.count,
          ns_queue: state.ns_queue,
          ew_queue: state.ew_queue,
        },
        now
      )
    );
  } else {
    // CLEARANCE with strict underflow protection (queue never < 0)
    if (event.direction === DIRECTIONS.NS) {
      if (state.ns_queue < event.count) {
        underflowPrevented = true;
      }
      state.ns_queue = Math.max(0, state.ns_queue - event.count);
      if (state.ns_queue === 0) {
        state.ns_wait_since = null;
      }
    } else {
      if (state.ew_queue < event.count) {
        underflowPrevented = true;
      }
      state.ew_queue = Math.max(0, state.ew_queue - event.count);
      if (state.ew_queue === 0) {
        state.ew_wait_since = null;
      }
    }

    auditEntries.push(
      makeAudit(
        state,
        'VEHICLE_CLEARANCE',
        event.direction,
        {
          event_id: event.event_id,
          sequence_no: event.sequence_no,
          requested_count: event.count,
          underflow_prevented: underflowPrevented,
          ns_queue: state.ns_queue,
          ew_queue: state.ew_queue,
        },
        now
      )
    );
  }

  evaluateProgress(state, now, config, auditEntries, effects);

  return {
    state,
    accepted: true,
    duplicate: false,
    stale: false,
    underflowPrevented,
    recordProcessedEvent: {
      junction_id: state.id,
      event_id: event.event_id,
      sequence_no: event.sequence_no,
      event_type: event.type,
      created_at: now,
    },
    auditEntries,
    effects,
  };
}

export function applyEmergencyEvent(currentState, rawEvent, { now, isDuplicateEvent = false, config }) {
  const event = validateEmergencyEvent(rawEvent);
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (isDuplicateEvent) {
    auditEntries.push(
      makeAudit(state, 'DUPLICATE_EVENT_IGNORED', event.direction, { event_id: event.event_id }, now)
    );
    return { state, accepted: false, duplicate: true, stale: false, auditEntries, effects };
  }

  if (event.sequence_no !== null) {
    if (event.sequence_no <= state.last_sequence_no) {
      auditEntries.push(
        makeAudit(
          state,
          'STALE_SEQUENCE_IGNORED',
          event.direction,
          {
            event_id: event.event_id,
            incoming_sequence_no: event.sequence_no,
            last_sequence_no: state.last_sequence_no,
          },
          now
        )
      );
      return { state, accepted: false, duplicate: false, stale: true, auditEntries, effects };
    }
    state.last_sequence_no = event.sequence_no;
  }

  if (event.active) {
    state.emergency_direction = event.direction;
    if (
      state.mode !== MODES.FAIL_SAFE &&
      state.mode !== MODES.DEGRADED &&
      state.controller_status === CONTROLLER_STATUS.ONLINE
    ) {
      state.mode = MODES.EMERGENCY;
    }
    auditEntries.push(
      makeAudit(
        state,
        'EMERGENCY_ACTIVATED',
        event.direction,
        { event_id: event.event_id },
        now
      )
    );
  } else {
    state.emergency_direction = null;
    if (state.mode === MODES.EMERGENCY) {
      expireManualIfNeeded(state, now, auditEntries);
      state.mode = state.manual_direction ? MODES.MANUAL : MODES.AUTO;
    }
    auditEntries.push(
      makeAudit(
        state,
        'EMERGENCY_CLEARED',
        event.direction,
        { event_id: event.event_id, restored_mode: state.mode },
        now
      )
    );
  }

  evaluateProgress(state, now, config, auditEntries, effects);

  return {
    state,
    accepted: true,
    duplicate: false,
    stale: false,
    recordProcessedEvent: {
      junction_id: state.id,
      event_id: event.event_id,
      sequence_no: event.sequence_no,
      event_type: event.active ? 'EMERGENCY_ON' : 'EMERGENCY_OFF',
      created_at: now,
    },
    auditEntries,
    effects,
  };
}

export function applyManualOverride(currentState, rawInput, { now, config }) {
  const input = validateManualOverride(rawInput, config.MANUAL_DEFAULT_DURATION_SEC);
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (
    state.mode === MODES.FAIL_SAFE ||
    state.mode === MODES.DEGRADED ||
    state.controller_status !== CONTROLLER_STATUS.ONLINE
  ) {
    throw new DomainValidationError(
      'Cannot activate manual override while junction is in FAIL_SAFE or controller is not ONLINE.',
      'CONTROLLER_FAULT_CONFLICT',
      409
    );
  }

  if (state.emergency_direction) {
    throw new DomainValidationError(
      'Cannot activate manual override while emergency preemption is active.',
      'EMERGENCY_CONFLICT',
      409
    );
  }

  state.mode = MODES.MANUAL;
  state.manual_direction = input.direction;
  state.manual_expires_at = now + input.duration_sec * 1000;

  effects.push({
    type: 'SCHEDULE_MANUAL_EXPIRY',
    expires_at: state.manual_expires_at,
    delay_ms: input.duration_sec * 1000,
  });

  auditEntries.push(
    makeAudit(
      state,
      'MANUAL_OVERRIDE_ACTIVATED',
      input.direction,
      { duration_sec: input.duration_sec, expires_at: state.manual_expires_at, reason: input.reason },
      now
    )
  );

  evaluateProgress(state, now, config, auditEntries, effects);

  return { state, auditEntries, effects };
}

export function applyReturnToAuto(currentState, { now, config }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (state.mode === MODES.FAIL_SAFE || state.mode === MODES.DEGRADED) {
    throw new DomainValidationError(
      'Cannot return to AUTO while in FAIL_SAFE; recover the controller first.',
      'FAIL_SAFE_ACTIVE',
      409
    );
  }

  state.manual_direction = null;
  state.manual_expires_at = null;
  if (!state.emergency_direction) {
    state.mode = MODES.AUTO;
  }

  auditEntries.push(
    makeAudit(state, 'RETURN_TO_AUTO', 'ALL', { new_mode: state.mode }, now)
  );

  evaluateProgress(state, now, config, auditEntries, effects);
  return { state, auditEntries, effects };
}

export function applyManualExpiry(currentState, { now, config }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  expireManualIfNeeded(state, now, auditEntries);
  evaluateProgress(state, now, config, auditEntries, effects);
  return { state, auditEntries, effects };
}

export function applyPhaseTimer(currentState, { expectedPhase, phaseStartedAt, now, config }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (
    state.mode === MODES.FAIL_SAFE ||
    state.mode === MODES.DEGRADED ||
    state.controller_status !== CONTROLLER_STATUS.ONLINE
  ) {
    return { state, ignored: true, auditEntries, effects };
  }

  // Guard against stale timers from superseded phases
  if (expectedPhase && state.phase !== expectedPhase) {
    return { state, ignored: true, auditEntries, effects };
  }
  if (phaseStartedAt !== undefined && state.phase_started_at !== phaseStartedAt) {
    return { state, ignored: true, auditEntries, effects };
  }

  // YELLOW -> ALL_RED after 5000ms
  if (state.phase === PHASES.NS_YELLOW || state.phase === PHASES.EW_YELLOW) {
    if (now - state.phase_started_at < config.YELLOW_DURATION_MS) {
      return { state, ignored: true, auditEntries, effects };
    }

    const prevPhase = state.phase;
    state.phase = PHASES.ALL_RED;
    state.phase_started_at = now;
    state.all_red_started_at = now;
    state.all_red_clearance_verified = false;

    issueControllerCommand(state, SIGNALS.ALL_RED, now, effects, 'YELLOW_COMPLETED_ENTER_ALL_RED');

    effects.push({
      type: 'SCHEDULE_PHASE_TIMER',
      expected_phase: PHASES.ALL_RED,
      phase_started_at: now,
      delay_ms: config.ALL_RED_DURATION_MS,
    });

    auditEntries.push(
      makeAudit(
        state,
        'PHASE_TRANSITION_ALL_RED',
        'ALL',
        { from: prevPhase, to: PHASES.ALL_RED },
        now,
        prevPhase
      )
    );
    return { state, ignored: false, auditEntries, effects };
  }

  // ALL_RED timer completed or GREEN re-evaluation timer completed
  evaluateProgress(state, now, config, auditEntries, effects);
  return { state, ignored: false, auditEntries, effects };
}

export function applyControllerAck(currentState, rawAck, { now, config }) {
  const ack = validateControllerAck(rawAck);
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  // Strict command_id matching: Late, duplicate, or stale ACKs must NEVER change actual_signal
  if (!state.pending_command_id || ack.command_id !== state.pending_command_id) {
    auditEntries.push(
      makeAudit(
        state,
        'STALE_OR_LATE_ACK_IGNORED',
        'ALL',
        {
          incoming_command_id: ack.command_id,
          incoming_status: ack.status,
          expected_pending_command_id: state.pending_command_id,
        },
        now
      )
    );
    return {
      state,
      matched: false,
      reason: 'STALE_OR_UNMATCHED_COMMAND_ID',
      auditEntries,
      effects,
    };
  }

  const matchedSignal = state.pending_command_signal;
  if (ack.signal && ack.signal !== matchedSignal) {
    auditEntries.push(
      makeAudit(
        state,
        'ACK_SIGNAL_MISMATCH_IGNORED',
        'ALL',
        {
          command_id: ack.command_id,
          expected_signal: matchedSignal,
          reported_signal: ack.signal,
        },
        now
      )
    );
    return {
      state,
      matched: false,
      reason: 'SIGNAL_MISMATCH',
      auditEntries,
      effects,
    };
  }

  if (ack.status === 'NACK') {
    effects.push({
      type: 'RESOLVE_COMMAND',
      command_id: ack.command_id,
      status: 'NACKED',
      resolved_at: now,
      detail: ack.reason || 'Controller returned NACK',
    });

    enterFailSafe(state, {
      now,
      controllerStatus: CONTROLLER_STATUS.DEGRADED,
      eventType: 'CONTROLLER_NACK',
      reason: ack.reason || `NACK received for command ${ack.command_id}`,
      auditEntries,
      effects,
    });

    return {
      state,
      matched: true,
      accepted: false,
      nack: true,
      auditEntries,
      effects,
    };
  }

  // Exact matching ACK!
  effects.push({
    type: 'RESOLVE_COMMAND',
    command_id: ack.command_id,
    status: 'ACKED',
    resolved_at: now,
    detail: `Confirmed ${matchedSignal}`,
  });

  state.pending_command_id = null;
  state.pending_command_signal = null;
  state.pending_command_sent_at = null;

  // Safety guard: never allow GREEN if FAIL_SAFE/DEGRADED, controller not ONLINE, or ALL_RED clearance not verified
  if (matchedSignal === SIGNALS.NS_GREEN || matchedSignal === SIGNALS.EW_GREEN) {
    const safetyReady =
      state.all_red_clearance_verified === true &&
      state.phase === PHASES.ALL_RED &&
      state.mode !== MODES.FAIL_SAFE &&
      state.mode !== MODES.DEGRADED &&
      state.controller_status === CONTROLLER_STATUS.ONLINE;

    if (!safetyReady) {
      enterFailSafe(state, {
        now,
        controllerStatus: CONTROLLER_STATUS.DEGRADED,
        eventType: 'SAFETY_INTERLOCK_VIOLATION_BLOCKED',
        reason: 'Refused GREEN ACK without verified ALL_RED clearance and ONLINE healthy mode',
        auditEntries,
        effects,
      });
      return { state, matched: true, accepted: false, auditEntries, effects };
    }

    const prevPhase = state.phase;
    const dir = matchedSignal === SIGNALS.NS_GREEN ? DIRECTIONS.NS : DIRECTIONS.EW;
    state.actual_signal = matchedSignal;
    state.phase = matchedSignal;
    state.green_direction = dir;
    state.last_green_direction = dir;
    state.target_direction = null;
    state.phase_started_at = now;
    state.all_red_clearance_verified = false; // Consumed by entering GREEN

    auditEntries.push(
      makeAudit(
        state,
        'CONTROLLER_ACK_GREEN_CONFIRMED',
        dir,
        { command_id: ack.command_id, confirmed_signal: matchedSignal },
        now,
        prevPhase
      )
    );

    evaluateProgress(state, now, config, auditEntries, effects);
    return { state, matched: true, accepted: true, auditEntries, effects };
  }

  // ACK for ALL_RED or YELLOW
  state.actual_signal = matchedSignal;
  auditEntries.push(
    makeAudit(
      state,
      'CONTROLLER_ACK',
      'ALL',
      { command_id: ack.command_id, confirmed_signal: matchedSignal },
      now
    )
  );

  evaluateProgress(state, now, config, auditEntries, effects);
  return { state, matched: true, accepted: true, auditEntries, effects };
}

export function applyAckTimeout(currentState, commandId, { now }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  if (!state.pending_command_id || state.pending_command_id !== commandId) {
    return { state, ignored: true, auditEntries, effects };
  }

  effects.push({
    type: 'RESOLVE_COMMAND',
    command_id: commandId,
    status: 'TIMED_OUT',
    resolved_at: now,
    detail: 'Controller ACK timed out',
  });

  enterFailSafe(state, {
    now,
    controllerStatus: CONTROLLER_STATUS.DEGRADED,
    eventType: 'CONTROLLER_ACK_TIMEOUT',
    reason: `ACK timeout for command ${commandId}`,
    auditEntries,
    effects,
  });

  return { state, ignored: false, auditEntries, effects };
}

export function applyControllerOffline(currentState, { now, reason = 'Controller went OFFLINE' }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  state.controller_sim_mode = CONTROLLER_SIM_MODES.OFFLINE;

  enterFailSafe(state, {
    now,
    controllerStatus: CONTROLLER_STATUS.OFFLINE,
    eventType: 'CONTROLLER_OFFLINE',
    reason,
    auditEntries,
    effects,
  });

  return { state, auditEntries, effects };
}

export function applyControllerRecover(currentState, { now, config }) {
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  const prevPhase = state.phase;
  state.controller_status = CONTROLLER_STATUS.ONLINE;
  if (state.controller_sim_mode === CONTROLLER_SIM_MODES.OFFLINE) {
    state.controller_sim_mode = CONTROLLER_SIM_MODES.AUTO_ACK;
  }

  state.phase = PHASES.ALL_RED;
  state.phase_started_at = now;
  state.all_red_started_at = now;
  state.all_red_clearance_verified = false;
  state.green_direction = null;
  state.target_direction = null;
  state.manual_direction = null;
  state.manual_expires_at = null;
  state.mode = state.emergency_direction ? MODES.EMERGENCY : MODES.AUTO;

  // Must confirm ALL_RED with controller + wait 2s before any new GREEN
  issueControllerCommand(state, SIGNALS.ALL_RED, now, effects, 'CONTROLLER_RECOVERY_VERIFY_ALL_RED');

  effects.push({
    type: 'SCHEDULE_PHASE_TIMER',
    expected_phase: PHASES.ALL_RED,
    phase_started_at: now,
    delay_ms: config.ALL_RED_DURATION_MS,
  });

  auditEntries.push(
    makeAudit(
      state,
      'CONTROLLER_RECOVERED',
      'ALL',
      { restored_mode: state.mode },
      now,
      prevPhase
    )
  );

  return { state, auditEntries, effects };
}

export function applyControllerSimConfig(currentState, rawSimConfig, { now }) {
  const cfg = validateControllerSimConfig(rawSimConfig);
  const state = cloneState(currentState);
  state.updated_at = now;
  const auditEntries = [];
  const effects = [];

  state.controller_sim_mode = cfg.sim_mode;
  state.controller_delay_ms = cfg.delay_ms;

  if (cfg.sim_mode === CONTROLLER_SIM_MODES.OFFLINE) {
    enterFailSafe(state, {
      now,
      controllerStatus: CONTROLLER_STATUS.OFFLINE,
      eventType: 'CONTROLLER_OFFLINE',
      reason: 'Controller simulation set to OFFLINE',
      auditEntries,
      effects,
    });
  } else {
    auditEntries.push(
      makeAudit(
        state,
        'CONTROLLER_SIM_CONFIG_UPDATED',
        'ALL',
        { sim_mode: cfg.sim_mode, delay_ms: cfg.delay_ms },
        now
      )
    );
  }

  return { state, auditEntries, effects };
}
