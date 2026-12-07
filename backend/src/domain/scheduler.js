import { CONTROLLER_STATUS, DIRECTIONS, MODES, PHASES } from './constants.js';

export function computeDirectionScore(state, direction, now, config) {
  const queue = direction === DIRECTIONS.NS ? state.ns_queue : state.ew_queue;
  const waitSince = direction === DIRECTIONS.NS ? state.ns_wait_since : state.ew_wait_since;
  const isCurrentlyGreen =
    (direction === DIRECTIONS.NS && state.phase === PHASES.NS_GREEN) ||
    (direction === DIRECTIONS.EW && state.phase === PHASES.EW_GREEN);

  if (queue <= 0) {
    return {
      direction,
      queue: 0,
      waitMs: 0,
      waitSec: 0,
      starved: false,
      score: 0,
    };
  }

  const waitMs =
    !isCurrentlyGreen && waitSince !== null && waitSince !== undefined
      ? Math.max(0, now - waitSince)
      : 0;
  const waitSec = waitMs / 1000;
  const starved = !isCurrentlyGreen && waitMs >= config.STARVATION_THRESHOLD_MS;

  const score =
    queue * config.SCORING.queueWeight +
    waitSec * config.SCORING.waitWeightPerSec +
    (starved ? config.SCORING.starvationBonus : 0);

  return {
    direction,
    queue,
    waitMs,
    waitSec,
    starved,
    score: Number(score.toFixed(3)),
  };
}

export function computeSchedulingSnapshot(state, now, config) {
  const ns = computeDirectionScore(state, DIRECTIONS.NS, now, config);
  const ew = computeDirectionScore(state, DIRECTIONS.EW, now, config);
  return { ns, ew };
}

export function chooseNextDirection(state, now, config) {
  const scores = computeSchedulingSnapshot(state, now, config);

  // Priority 1: Safety / Fault interlock always blocks green
  if (
    state.mode === MODES.FAIL_SAFE ||
    state.mode === MODES.DEGRADED ||
    state.controller_status !== CONTROLLER_STATUS.ONLINE
  ) {
    return { nextDirection: null, reason: 'SAFETY_OR_FAULT_INTERLOCK', scores };
  }

  // Priority 2: Emergency preemption
  if (state.emergency_direction) {
    return { nextDirection: state.emergency_direction, reason: 'EMERGENCY_PRIORITY', scores };
  }

  // Priority 3: Active Manual override
  if (
    state.mode === MODES.MANUAL &&
    state.manual_direction &&
    state.manual_expires_at !== null &&
    now < state.manual_expires_at
  ) {
    return { nextDirection: state.manual_direction, reason: 'MANUAL_OVERRIDE', scores };
  }

  // Priority 4: Deterministic AUTO scheduling
  const currentGreen =
    state.phase === PHASES.NS_GREEN
      ? DIRECTIONS.NS
      : state.phase === PHASES.EW_GREEN
        ? DIRECTIONS.EW
        : null;

  if (scores.ns.queue === 0 && scores.ew.queue === 0) {
    return { nextDirection: currentGreen, reason: 'NO_WAITING_TRAFFIC', scores };
  }

  if (currentGreen === DIRECTIONS.NS) {
    const minGreenElapsed = now - state.phase_started_at >= config.MIN_GREEN_DURATION_MS;
    if (scores.ew.queue === 0) {
      return { nextDirection: DIRECTIONS.NS, reason: 'ONLY_NS_WAITING', scores };
    }
    if (!minGreenElapsed) {
      return { nextDirection: DIRECTIONS.NS, reason: 'MIN_GREEN_ACTIVE', scores };
    }
    if (scores.ew.starved && !scores.ns.starved) {
      return { nextDirection: DIRECTIONS.EW, reason: 'EW_STARVATION_PREEMPTION', scores };
    }
    if (scores.ns.queue === 0 && scores.ew.queue > 0) {
      return { nextDirection: DIRECTIONS.EW, reason: 'NS_EMPTY_SWITCH_EW', scores };
    }
    if (scores.ew.score > scores.ns.score) {
      return { nextDirection: DIRECTIONS.EW, reason: 'HIGHER_SCORE_EW', scores };
    }
    return { nextDirection: DIRECTIONS.NS, reason: 'KEEP_NS_GREEN', scores };
  }

  if (currentGreen === DIRECTIONS.EW) {
    const minGreenElapsed = now - state.phase_started_at >= config.MIN_GREEN_DURATION_MS;
    if (scores.ns.queue === 0) {
      return { nextDirection: DIRECTIONS.EW, reason: 'ONLY_EW_WAITING', scores };
    }
    if (!minGreenElapsed) {
      return { nextDirection: DIRECTIONS.EW, reason: 'MIN_GREEN_ACTIVE', scores };
    }
    if (scores.ns.starved && !scores.ew.starved) {
      return { nextDirection: DIRECTIONS.NS, reason: 'NS_STARVATION_PREEMPTION', scores };
    }
    if (scores.ew.queue === 0 && scores.ns.queue > 0) {
      return { nextDirection: DIRECTIONS.NS, reason: 'EW_EMPTY_SWITCH_NS', scores };
    }
    if (scores.ns.score > scores.ew.score) {
      return { nextDirection: DIRECTIONS.NS, reason: 'HIGHER_SCORE_NS', scores };
    }
    return { nextDirection: DIRECTIONS.EW, reason: 'KEEP_EW_GREEN', scores };
  }

  // Currently ALL_RED (or transitioning): pick highest score deterministically
  if (scores.ns.score > scores.ew.score) {
    return { nextDirection: DIRECTIONS.NS, reason: 'HIGHER_SCORE_NS', scores };
  }
  if (scores.ew.score > scores.ns.score) {
    return { nextDirection: DIRECTIONS.EW, reason: 'HIGHER_SCORE_EW', scores };
  }

  // Deterministic tie-breaker: alternate from last_green_direction, default NS
  const tieDirection =
    state.last_green_direction === DIRECTIONS.NS ? DIRECTIONS.EW : DIRECTIONS.NS;
  return { nextDirection: tieDirection, reason: 'DETERMINISTIC_TIE_BREAKER', scores };
}
