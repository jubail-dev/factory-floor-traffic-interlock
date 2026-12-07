export const DIRECTIONS = Object.freeze({
  NS: 'NS',
  EW: 'EW',
});

export const PHASES = Object.freeze({
  ALL_RED: 'ALL_RED',
  NS_GREEN: 'NS_GREEN',
  NS_YELLOW: 'NS_YELLOW',
  EW_GREEN: 'EW_GREEN',
  EW_YELLOW: 'EW_YELLOW',
});

export const SIGNALS = Object.freeze({
  ALL_RED: 'ALL_RED',
  NS_GREEN: 'NS_GREEN',
  NS_YELLOW: 'NS_YELLOW',
  EW_GREEN: 'EW_GREEN',
  EW_YELLOW: 'EW_YELLOW',
});

export const MODES = Object.freeze({
  AUTO: 'AUTO',
  MANUAL: 'MANUAL',
  EMERGENCY: 'EMERGENCY',
  DEGRADED: 'DEGRADED',
  FAIL_SAFE: 'FAIL_SAFE',
});

export const CONTROLLER_STATUS = Object.freeze({
  ONLINE: 'ONLINE',
  OFFLINE: 'OFFLINE',
  DEGRADED: 'DEGRADED',
  FAIL_SAFE: 'FAIL_SAFE',
});

export const CONTROLLER_SIM_MODES = Object.freeze({
  AUTO_ACK: 'AUTO_ACK',
  MANUAL_ACK: 'MANUAL_ACK',
  FORCE_NACK: 'FORCE_NACK',
  OFFLINE: 'OFFLINE',
  DELAYED_ACK: 'DELAYED_ACK',
});

export const TELEMETRY_TYPES = Object.freeze({
  ARRIVAL: 'ARRIVAL',
  CLEARANCE: 'CLEARANCE',
});

export const COMMAND_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACKED: 'ACKED',
  NACKED: 'NACKED',
  TIMED_OUT: 'TIMED_OUT',
  SUPERSEDED: 'SUPERSEDED',
});

export function greenSignalFor(direction) {
  return direction === DIRECTIONS.NS ? SIGNALS.NS_GREEN : SIGNALS.EW_GREEN;
}

export function yellowSignalFor(direction) {
  return direction === DIRECTIONS.NS ? SIGNALS.NS_YELLOW : SIGNALS.EW_YELLOW;
}

export function oppositeDirection(direction) {
  return direction === DIRECTIONS.NS ? DIRECTIONS.EW : DIRECTIONS.NS;
}
