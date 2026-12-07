import { CONTROLLER_STATUS, MODES, PHASES, SIGNALS } from './constants.js';

/**
 * Conservative crash recovery on server startup:
 * - Never resume an interrupted GREEN transition without fresh safety verification.
 * - Interrupted transitions (YELLOW, pending commands, desired != actual, or ALL_RED requesting GREEN)
 *   recover into FAIL_SAFE + ALL_RED and require fresh controller recovery + verified ALL_RED clearance.
 * - Steady GREEN states recover safely to ALL_RED requiring fresh 2s ALL_RED clearance before re-granting GREEN.
 * - Queues, sequence numbers, and audit history remain preserved.
 */
export function recoverJunctionOnStartup(currentState, { now, config = { ALL_RED_DURATION_MS: 2000 } }) {
  const state = { ...currentState };
  state.updated_at = now;
  const prevPhase = state.phase;
  const effects = [];
  const auditEntries = [];

  const isInterruptedTransition =
    state.phase === PHASES.NS_YELLOW ||
    state.phase === PHASES.EW_YELLOW ||
    state.pending_command_id !== null ||
    state.desired_signal !== state.actual_signal ||
    (state.phase === PHASES.ALL_RED &&
      (state.desired_signal === SIGNALS.NS_GREEN || state.desired_signal === SIGNALS.EW_GREEN));

  if (isInterruptedTransition) {
    if (state.pending_command_id) {
      effects.push({
        type: 'SUPERSEDE_PENDING_COMMANDS',
        reason: 'Interrupted by server restart during pending controller command',
        resolved_at: now,
      });
    }

    state.phase = PHASES.ALL_RED;
    state.desired_signal = SIGNALS.ALL_RED;
    state.mode = MODES.FAIL_SAFE;
    if (state.controller_status === CONTROLLER_STATUS.ONLINE) {
      state.controller_status = CONTROLLER_STATUS.DEGRADED;
    }
    state.phase_started_at = now;
    state.all_red_started_at = now;
    state.all_red_clearance_verified = false;
    state.green_direction = null;
    state.target_direction = null;
    state.pending_command_id = null;
    state.pending_command_signal = null;
    state.pending_command_sent_at = null;

    auditEntries.push({
      junction_id: state.id,
      event_type: 'CRASH_RECOVERY_FAIL_SAFE',
      direction: 'ALL',
      mode: state.mode,
      previous_phase: prevPhase,
      new_phase: state.phase,
      desired_signal: state.desired_signal,
      actual_signal: state.actual_signal,
      details: {
        reason: 'Interrupted transition detected on startup; entered conservative FAIL_SAFE',
      },
      created_at: now,
    });

    return { state, recoveredToFailSafe: true, auditEntries, effects };
  }

  // Steady non-ALL_RED (e.g. steady GREEN before restart): conservatively drop to ALL_RED and require fresh clearance
  if (state.phase === PHASES.NS_GREEN || state.phase === PHASES.EW_GREEN) {
    state.phase = PHASES.ALL_RED;
    state.desired_signal = SIGNALS.ALL_RED;
    state.phase_started_at = now;
    state.all_red_started_at = now;
    state.all_red_clearance_verified = false;
    state.green_direction = null;
    state.target_direction = null;
    state.command_seq += 1;
    const commandId = `${state.id}-cmd-${state.command_seq}`;
    state.pending_command_id = commandId;
    state.pending_command_signal = SIGNALS.ALL_RED;
    state.pending_command_sent_at = now;

    effects.push({
      type: 'DISPATCH_COMMAND',
      command_id: commandId,
      target_signal: SIGNALS.ALL_RED,
      previous_pending_command_id: null,
      issued_at: now,
      reason: 'STARTUP_CONSERVATIVE_ALL_RED',
    });

    effects.push({
      type: 'SCHEDULE_ACK_TIMEOUT',
      command_id: commandId,
      issued_at: now,
    });

    effects.push({
      type: 'SCHEDULE_PHASE_TIMER',
      expected_phase: PHASES.ALL_RED,
      phase_started_at: now,
      delay_ms: config.ALL_RED_DURATION_MS,
    });

    auditEntries.push({
      junction_id: state.id,
      event_type: 'CRASH_RECOVERY_CONSERVATIVE_ALL_RED',
      direction: 'ALL',
      mode: state.mode,
      previous_phase: prevPhase,
      new_phase: state.phase,
      desired_signal: state.desired_signal,
      actual_signal: state.actual_signal,
      details: {
        reason: 'Active GREEN on restart reset to ALL_RED requiring fresh safety verification',
        command_id: commandId,
      },
      created_at: now,
    });

    return { state, recoveredToFailSafe: false, auditEntries, effects };
  }

  // Already in steady ALL_RED (or already FAIL_SAFE): require fresh 2s clearance window
  state.all_red_started_at = now;
  state.all_red_clearance_verified = false;

  auditEntries.push({
    junction_id: state.id,
    event_type: 'CRASH_RECOVERY_VERIFIED_ALL_RED',
    direction: 'ALL',
    mode: state.mode,
    previous_phase: prevPhase,
    new_phase: state.phase,
    desired_signal: state.desired_signal,
    actual_signal: state.actual_signal,
    details: { reason: 'Junction resumed safely in ALL_RED' },
    created_at: now,
  });

  return { state, recoveredToFailSafe: false, auditEntries, effects };
}
