import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.js';
import { CONTROLLER_STATUS, DIRECTIONS, MODES, PHASES, SIGNALS } from '../src/domain/constants.js';
import {
  applyAckTimeout,
  applyControllerAck,
  applyControllerOffline,
  applyControllerRecover,
  applyEmergencyEvent,
  applyManualExpiry,
  applyManualOverride,
  applyPhaseTimer,
  applyReturnToAuto,
  applyTelemetryEvent,
  createInitialJunctionState,
} from '../src/domain/engine.js';
import { recoverJunctionOnStartup } from '../src/domain/recovery.js';
import { computeDirectionScore } from '../src/domain/scheduler.js';
import { DomainValidationError } from '../src/domain/validator.js';

const TEST_CONFIG = loadConfig();

function verifyAndAckGreen(state, direction, startTime) {
  let t = startTime;
  // Wait 2s ALL_RED if needed
  const resTimer = applyPhaseTimer(state, {
    expectedPhase: PHASES.ALL_RED,
    phaseStartedAt: state.phase_started_at,
    now: t,
    config: TEST_CONFIG,
  });
  let current = resTimer.state;
  assert.equal(current.desired_signal, `${direction}_GREEN`);
  assert.equal(current.actual_signal, SIGNALS.ALL_RED);
  assert.equal(current.phase, PHASES.ALL_RED);

  const ackRes = applyControllerAck(
    current,
    { command_id: current.pending_command_id, status: 'ACK' },
    { now: t + 10, config: TEST_CONFIG }
  );
  assert.equal(ackRes.matched, true);
  assert.equal(ackRes.accepted, true);
  return ackRes.state;
}

test('default ACK_TIMEOUT_MS is configurable and defaults to 3000ms', () => {
  assert.equal(TEST_CONFIG.ACK_TIMEOUT_MS, 3000);
  const custom = loadConfig({ ACK_TIMEOUT_MS: 4500 });
  assert.equal(custom.ACK_TIMEOUT_MS, 4500);
});

test('telemetry validation rejects invalid payloads', () => {
  const s = createInitialJunctionState({ id: 'j1', name: 'J1', now: 1000 });

  assert.throws(
    () =>
      applyTelemetryEvent(
        s,
        { event_id: '', sequence_no: 1, type: 'ARRIVAL', direction: 'NS' },
        { now: 1000, config: TEST_CONFIG }
      ),
    DomainValidationError
  );

  assert.throws(
    () =>
      applyTelemetryEvent(
        s,
        { event_id: 'e1', sequence_no: 0, type: 'ARRIVAL', direction: 'NS' },
        { now: 1000, config: TEST_CONFIG }
      ),
    DomainValidationError
  );

  assert.throws(
    () =>
      applyTelemetryEvent(
        s,
        { event_id: 'e1', sequence_no: 1, type: 'ARRIVAL', direction: 'INVALID' },
        { now: 1000, config: TEST_CONFIG }
      ),
    DomainValidationError
  );

  assert.throws(
    () =>
      applyTelemetryEvent(
        s,
        { event_id: 'e1', sequence_no: 1, type: 'CLEARANCE', direction: 'NS', count: -2 },
        { now: 1000, config: TEST_CONFIG }
      ),
    DomainValidationError
  );
});

test('duplicate event_id, stale sequence_no, and negative queue underflow protection', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });

  // Arrival #1
  const r1 = applyTelemetryEvent(
    state,
    { event_id: 'evt-1', sequence_no: 2, type: 'ARRIVAL', direction: 'NS', count: 2 },
    { now: 100, isDuplicateEvent: false, config: TEST_CONFIG }
  );
  assert.equal(r1.accepted, true);
  assert.equal(r1.state.ns_queue, 2);
  state = r1.state;

  // Duplicate event_id
  const rDup = applyTelemetryEvent(
    state,
    { event_id: 'evt-1', sequence_no: 3, type: 'ARRIVAL', direction: 'NS', count: 5 },
    { now: 200, isDuplicateEvent: true, config: TEST_CONFIG }
  );
  assert.equal(rDup.accepted, false);
  assert.equal(rDup.duplicate, true);
  assert.equal(rDup.state.ns_queue, 2);
  assert.equal(rDup.auditEntries[0].event_type, 'DUPLICATE_EVENT_IGNORED');

  // Stale sequence_no (<= 2)
  const rStale = applyTelemetryEvent(
    state,
    { event_id: 'evt-2', sequence_no: 2, type: 'ARRIVAL', direction: 'NS', count: 5 },
    { now: 300, isDuplicateEvent: false, config: TEST_CONFIG }
  );
  assert.equal(rStale.accepted, false);
  assert.equal(rStale.stale, true);
  assert.equal(rStale.state.ns_queue, 2);
  assert.equal(rStale.auditEntries[0].event_type, 'STALE_SEQUENCE_IGNORED');

  // Clearance larger than current queue never goes negative
  const rClear = applyTelemetryEvent(
    state,
    { event_id: 'evt-3', sequence_no: 3, type: 'CLEARANCE', direction: 'NS', count: 10 },
    { now: 400, isDuplicateEvent: false, config: TEST_CONFIG }
  );
  assert.equal(rClear.accepted, true);
  assert.equal(rClear.underflowPrevented, true);
  assert.equal(rClear.state.ns_queue, 0);
});

test('safe transition enforces 5s YELLOW -> 2s ALL_RED -> verified clearance + matching ACK before GREEN', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });

  // Arrival on NS at t=100 -> wait until ALL_RED >= 2000ms before GREEN
  state = applyTelemetryEvent(
    state,
    { event_id: 'e1', sequence_no: 1, type: 'ARRIVAL', direction: 'NS', count: 2 },
    { now: 100, config: TEST_CONFIG }
  ).state;
  assert.equal(state.desired_signal, SIGNALS.ALL_RED);
  assert.equal(state.actual_signal, SIGNALS.ALL_RED);

  // Even at t=1999ms, GREEN cannot be requested
  const tooEarly = applyPhaseTimer(state, {
    expectedPhase: PHASES.ALL_RED,
    phaseStartedAt: state.phase_started_at,
    now: 1999,
    config: TEST_CONFIG,
  });
  assert.equal(tooEarly.state.desired_signal, SIGNALS.ALL_RED);

  // At t=2000ms, ALL_RED verified -> desired becomes NS_GREEN, actual stays ALL_RED until ACK
  state = verifyAndAckGreen(state, DIRECTIONS.NS, 2000);
  assert.equal(state.phase, PHASES.NS_GREEN);
  assert.equal(state.actual_signal, SIGNALS.NS_GREEN);

  // EW gets larger queue at t=7000 (after min green 5000ms) -> starts NS_YELLOW
  state = applyTelemetryEvent(
    state,
    { event_id: 'e2', sequence_no: 2, type: 'ARRIVAL', direction: 'EW', count: 5 },
    { now: 7500, config: TEST_CONFIG }
  ).state;
  assert.equal(state.phase, PHASES.NS_YELLOW);
  assert.equal(state.desired_signal, SIGNALS.NS_YELLOW);
  assert.ok(state.pending_command_id);

  // ACK NS_YELLOW
  state = applyControllerAck(
    state,
    { command_id: state.pending_command_id, status: 'ACK' },
    { now: 7550, config: TEST_CONFIG }
  ).state;
  assert.equal(state.actual_signal, SIGNALS.NS_YELLOW);

  // Yellow cannot finish before 5000ms (t=12499)
  const yellowEarly = applyPhaseTimer(state, {
    expectedPhase: PHASES.NS_YELLOW,
    phaseStartedAt: state.phase_started_at,
    now: 12499,
    config: TEST_CONFIG,
  });
  assert.equal(yellowEarly.ignored, true);
  assert.equal(yellowEarly.state.phase, PHASES.NS_YELLOW);

  // At t=12500 (5000ms elapsed) -> enters ALL_RED, issues ALL_RED command
  state = applyPhaseTimer(state, {
    expectedPhase: PHASES.NS_YELLOW,
    phaseStartedAt: state.phase_started_at,
    now: 12500,
    config: TEST_CONFIG,
  }).state;
  assert.equal(state.phase, PHASES.ALL_RED);
  assert.equal(state.desired_signal, SIGNALS.ALL_RED);
  const allRedCmdId = state.pending_command_id;
  assert.ok(allRedCmdId);

  // Even after 2000ms (t=14500), if ALL_RED ACK has NOT arrived, EW_GREEN MUST NOT be issued!
  const unackedAllRed = applyPhaseTimer(state, {
    expectedPhase: PHASES.ALL_RED,
    phaseStartedAt: state.phase_started_at,
    now: 14500,
    config: TEST_CONFIG,
  }).state;
  assert.equal(unackedAllRed.desired_signal, SIGNALS.ALL_RED);
  assert.equal(unackedAllRed.all_red_clearance_verified, false);

  // Now controller ACKs ALL_RED at t=14600 -> clearance verified -> EW_GREEN command issued, actual_signal still ALL_RED
  state = applyControllerAck(
    unackedAllRed,
    { command_id: allRedCmdId, status: 'ACK' },
    { now: 14600, config: TEST_CONFIG }
  ).state;
  assert.equal(state.all_red_clearance_verified, true);
  assert.equal(state.desired_signal, SIGNALS.EW_GREEN);
  assert.equal(state.actual_signal, SIGNALS.ALL_RED);
  assert.equal(state.phase, PHASES.ALL_RED);

  // Matching ACK for EW_GREEN confirms EW_GREEN
  const ewCmdId = state.pending_command_id;
  state = applyControllerAck(
    state,
    { command_id: ewCmdId, status: 'ACK' },
    { now: 14650, config: TEST_CONFIG }
  ).state;
  assert.equal(state.actual_signal, SIGNALS.EW_GREEN);
  assert.equal(state.phase, PHASES.EW_GREEN);

  // Duplicate ACK for already-ACKed command_id is ignored safely
  const dupAck = applyControllerAck(
    state,
    { command_id: ewCmdId, status: 'ACK' },
    { now: 14660, config: TEST_CONFIG }
  );
  assert.equal(dupAck.matched, false);
  assert.equal(dupAck.auditEntries[0].event_type, 'STALE_OR_LATE_ACK_IGNORED');
});

test('command_id matching ignores late, duplicate, and mismatched ACKs', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });
  state = applyTelemetryEvent(
    state,
    { event_id: 'e1', sequence_no: 1, type: 'ARRIVAL', direction: 'NS', count: 1 },
    { now: 100, config: TEST_CONFIG }
  ).state;

  // Trigger EW_GREEN / NS_GREEN command at t=2000
  state = applyPhaseTimer(state, {
    expectedPhase: PHASES.ALL_RED,
    phaseStartedAt: state.phase_started_at,
    now: 2000,
    config: TEST_CONFIG,
  }).state;
  const greenCmdId = state.pending_command_id;
  assert.equal(state.desired_signal, SIGNALS.NS_GREEN);

  // Wrong command_id ACK is ignored
  const wrongAck = applyControllerAck(
    state,
    { command_id: 'wrong-cmd-999', status: 'ACK' },
    { now: 2050, config: TEST_CONFIG }
  );
  assert.equal(wrongAck.matched, false);
  assert.equal(wrongAck.state.actual_signal, SIGNALS.ALL_RED);

  // Timeout occurs at t=5000 (3000ms ACK timeout) -> enters FAIL_SAFE
  const timedOut = applyAckTimeout(wrongAck.state, greenCmdId, { now: 5000 });
  assert.equal(timedOut.ignored, false);
  assert.equal(timedOut.state.mode, MODES.FAIL_SAFE);
  assert.equal(timedOut.state.desired_signal, SIGNALS.ALL_RED);

  // Late ACK arrives for greenCmdId after timeout -> MUST NOT change actual_signal!
  const lateAck = applyControllerAck(
    timedOut.state,
    { command_id: greenCmdId, status: 'ACK' },
    { now: 5500, config: TEST_CONFIG }
  );
  assert.equal(lateAck.matched, false);
  assert.equal(lateAck.state.actual_signal, SIGNALS.ALL_RED);
  assert.equal(lateAck.state.mode, MODES.FAIL_SAFE);
  assert.equal(lateAck.auditEntries[0].event_type, 'STALE_OR_LATE_ACK_IGNORED');
});

test('NACK and OFFLINE enter FAIL_SAFE and recovery requires fresh ALL_RED verification', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });
  state = applyTelemetryEvent(
    state,
    { event_id: 'e1', sequence_no: 1, type: 'ARRIVAL', direction: 'EW', count: 2 },
    { now: 100, config: TEST_CONFIG }
  ).state;

  // Request EW_GREEN at t=2000
  state = applyPhaseTimer(state, {
    expectedPhase: PHASES.ALL_RED,
    phaseStartedAt: state.phase_started_at,
    now: 2000,
    config: TEST_CONFIG,
  }).state;

  // Controller responds with NACK
  const nackRes = applyControllerAck(
    state,
    { command_id: state.pending_command_id, status: 'NACK', reason: 'Relay stuck' },
    { now: 2100, config: TEST_CONFIG }
  );
  assert.equal(nackRes.nack, true);
  assert.equal(nackRes.state.mode, MODES.FAIL_SAFE);
  assert.equal(nackRes.state.controller_status, CONTROLLER_STATUS.DEGRADED);
  assert.equal(nackRes.state.actual_signal, SIGNALS.ALL_RED);

  // Offline also enforces FAIL_SAFE
  const offRes = applyControllerOffline(nackRes.state, { now: 2200 });
  assert.equal(offRes.state.controller_status, CONTROLLER_STATUS.OFFLINE);
  assert.equal(offRes.state.mode, MODES.FAIL_SAFE);

  // Recover -> issues ALL_RED verification command; must wait 2s + ALL_RED ACK before GREEN
  const recRes = applyControllerRecover(offRes.state, { now: 3000, config: TEST_CONFIG });
  assert.equal(recRes.state.controller_status, CONTROLLER_STATUS.ONLINE);
  assert.equal(recRes.state.mode, MODES.AUTO);
  assert.equal(recRes.state.desired_signal, SIGNALS.ALL_RED);
  assert.equal(recRes.state.all_red_clearance_verified, false);

  const ackAllRed = applyControllerAck(
    recRes.state,
    { command_id: recRes.state.pending_command_id, status: 'ACK' },
    { now: 3050, config: TEST_CONFIG }
  ).state;
  assert.equal(ackAllRed.desired_signal, SIGNALS.ALL_RED); // 2s not elapsed yet

  const greenReady = verifyAndAckGreen(ackAllRed, DIRECTIONS.EW, 5000);
  assert.equal(greenReady.phase, PHASES.EW_GREEN);
  assert.equal(greenReady.actual_signal, SIGNALS.EW_GREEN);
});

test('deterministic scoring and starvation prevention preempt busy lane', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });
  state = applyTelemetryEvent(
    state,
    { event_id: 'e1', sequence_no: 1, type: 'ARRIVAL', direction: 'NS', count: 10 },
    { now: 100, config: TEST_CONFIG }
  ).state;
  state = verifyAndAckGreen(state, DIRECTIONS.NS, 2000);

  // Single car arrives on EW at t=2100
  state = applyTelemetryEvent(
    state,
    { event_id: 'e2', sequence_no: 2, type: 'ARRIVAL', direction: 'EW', count: 1 },
    { now: 2100, config: TEST_CONFIG }
  ).state;

  // At t=8000 (min green passed, EW waiting only 5.9s), NS score is much higher -> stays NS_GREEN
  const earlyScore = computeDirectionScore(state, DIRECTIONS.EW, 8000, TEST_CONFIG);
  assert.equal(earlyScore.starved, false);
  const keepNs = applyPhaseTimer(state, {
    expectedPhase: PHASES.NS_GREEN,
    phaseStartedAt: state.phase_started_at,
    now: 8000,
    config: TEST_CONFIG,
  }).state;
  assert.equal(keepNs.phase, PHASES.NS_GREEN);

  // At t=22100 (EW waited 20000ms >= STARVATION_THRESHOLD_MS), starvation bonus forces safe switch to NS_YELLOW
  const starvedScore = computeDirectionScore(keepNs, DIRECTIONS.EW, 22100, TEST_CONFIG);
  assert.equal(starvedScore.starved, true);
  const switchYellow = applyPhaseTimer(keepNs, {
    expectedPhase: PHASES.NS_GREEN,
    phaseStartedAt: keepNs.phase_started_at,
    now: 22100,
    config: TEST_CONFIG,
  }).state;
  assert.equal(switchYellow.phase, PHASES.NS_YELLOW);
  assert.equal(switchYellow.target_direction, DIRECTIONS.EW);
});

test('emergency preempts manual mode safely via YELLOW -> ALL_RED and manual expires cleanly', () => {
  let state = createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 });

  // Activate manual NS for 10s at t=2000
  state = applyManualOverride(
    state,
    { direction: 'NS', duration_sec: 10 },
    { now: 2000, config: TEST_CONFIG }
  ).state;
  assert.equal(state.mode, MODES.MANUAL);
  assert.equal(state.desired_signal, SIGNALS.NS_GREEN);

  state = applyControllerAck(
    state,
    { command_id: state.pending_command_id, status: 'ACK' },
    { now: 2050, config: TEST_CONFIG }
  ).state;
  assert.equal(state.phase, PHASES.NS_GREEN);

  // Emergency on EW arrives during manual NS -> transitions through NS_YELLOW (never jumps straight to EW_GREEN)
  state = applyEmergencyEvent(
    state,
    { event_id: 'em-1', sequence_no: 1, direction: 'EW', active: true },
    { now: 3000, config: TEST_CONFIG }
  ).state;
  assert.equal(state.mode, MODES.EMERGENCY);
  assert.equal(state.phase, PHASES.NS_YELLOW);
  assert.equal(state.target_direction, DIRECTIONS.EW);

  // Manual override during emergency must be rejected (409)
  assert.throws(
    () =>
      applyManualOverride(state, { direction: 'NS', duration_sec: 10 }, { now: 3100, config: TEST_CONFIG }),
    (err) => err instanceof DomainValidationError && err.statusCode === 409
  );

  // Manual expiry check after 12000ms clears manual fields safely
  state = applyControllerAck(
    state,
    { command_id: state.pending_command_id, status: 'ACK' },
    { now: 3050, config: TEST_CONFIG }
  ).state;
  state = applyPhaseTimer(state, {
    expectedPhase: PHASES.NS_YELLOW,
    phaseStartedAt: state.phase_started_at,
    now: 8000,
    config: TEST_CONFIG,
  }).state;
  state = applyControllerAck(
    state,
    { command_id: state.pending_command_id, status: 'ACK' },
    { now: 8050, config: TEST_CONFIG }
  ).state;
  state = verifyAndAckGreen(state, DIRECTIONS.EW, 10000);
  assert.equal(state.phase, PHASES.EW_GREEN);

  // Clear emergency at t=13000 (manual expired at 12000, so should restore AUTO)
  state = applyEmergencyEvent(
    state,
    { event_id: 'em-2', sequence_no: 2, direction: 'EW', active: false },
    { now: 13000, config: TEST_CONFIG }
  ).state;
  assert.equal(state.mode, MODES.AUTO);
  assert.equal(state.manual_direction, null);

  // Test standalone manual expiry + return to auto
  state = applyManualOverride(
    state,
    { direction: 'EW', duration_sec: 5 },
    { now: 14000, config: TEST_CONFIG }
  ).state;
  assert.equal(state.mode, MODES.MANUAL);
  const expired = applyManualExpiry(state, { now: 19000, config: TEST_CONFIG }).state;
  assert.equal(expired.mode, MODES.AUTO);

  const manualAgain = applyManualOverride(
    expired,
    { direction: 'EW', duration_sec: 20 },
    { now: 19500, config: TEST_CONFIG }
  ).state;
  const returned = applyReturnToAuto(manualAgain, { now: 20000, config: TEST_CONFIG }).state;
  assert.equal(returned.mode, MODES.AUTO);
  assert.equal(returned.manual_direction, null);
});

test('conservative crash recovery never resumes interrupted GREEN transition without fresh verification', () => {
  // Case 1: Crashed mid-YELLOW
  const midYellow = {
    ...createInitialJunctionState({ id: 'j1', name: 'J1', now: 0 }),
    phase: PHASES.NS_YELLOW,
    desired_signal: SIGNALS.NS_YELLOW,
    actual_signal: SIGNALS.NS_YELLOW,
    ns_queue: 4,
    ew_queue: 3,
    last_sequence_no: 12,
    command_seq: 3,
    pending_command_id: 'j1-cmd-3',
    pending_command_signal: SIGNALS.NS_YELLOW,
  };

  const rec1 = recoverJunctionOnStartup(midYellow, { now: 50000 });
  assert.equal(rec1.recoveredToFailSafe, true);
  assert.equal(rec1.state.mode, MODES.FAIL_SAFE);
  assert.equal(rec1.state.phase, PHASES.ALL_RED);
  assert.equal(rec1.state.desired_signal, SIGNALS.ALL_RED);
  assert.equal(rec1.state.all_red_clearance_verified, false);
  assert.equal(rec1.state.pending_command_id, null);
  assert.equal(rec1.state.ns_queue, 4);
  assert.equal(rec1.state.ew_queue, 3);
  assert.equal(rec1.state.last_sequence_no, 12);

  // Case 2: Crashed in ALL_RED while GREEN command was pending ACK
  const pendingGreen = {
    ...createInitialJunctionState({ id: 'j2', name: 'J2', now: 0 }),
    phase: PHASES.ALL_RED,
    desired_signal: SIGNALS.EW_GREEN,
    actual_signal: SIGNALS.ALL_RED,
    command_seq: 5,
    pending_command_id: 'j2-cmd-5',
    pending_command_signal: SIGNALS.EW_GREEN,
  };
  const rec2 = recoverJunctionOnStartup(pendingGreen, { now: 60000 });
  assert.equal(rec2.recoveredToFailSafe, true);
  assert.equal(rec2.state.mode, MODES.FAIL_SAFE);
  assert.equal(rec2.state.desired_signal, SIGNALS.ALL_RED);
  assert.equal(rec2.state.all_red_clearance_verified, false);

  // Case 3: Crashed while steady NS_GREEN -> drops to ALL_RED requiring fresh ALL_RED verification
  const steadyGreen = {
    ...createInitialJunctionState({ id: 'j3', name: 'J3', now: 0 }),
    phase: PHASES.NS_GREEN,
    desired_signal: SIGNALS.NS_GREEN,
    actual_signal: SIGNALS.NS_GREEN,
    green_direction: DIRECTIONS.NS,
  };
  const rec3 = recoverJunctionOnStartup(steadyGreen, { now: 70000 });
  assert.equal(rec3.state.phase, PHASES.ALL_RED);
  assert.equal(rec3.state.desired_signal, SIGNALS.ALL_RED);
  assert.equal(rec3.state.all_red_clearance_verified, false);
  assert.ok(rec3.state.pending_command_id);
});
