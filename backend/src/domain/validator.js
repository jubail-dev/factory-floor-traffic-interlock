import { CONTROLLER_SIM_MODES, DIRECTIONS, SIGNALS, TELEMETRY_TYPES } from './constants.js';

export class DomainValidationError extends Error {
  constructor(message, code = 'VALIDATION_ERROR', statusCode = 400) {
    super(message);
    this.name = 'DomainValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const VALID_DIRECTIONS = new Set(Object.values(DIRECTIONS));
const VALID_TELEMETRY_TYPES = new Set(Object.values(TELEMETRY_TYPES));
const VALID_SIGNALS = new Set(Object.values(SIGNALS));
const VALID_SIM_MODES = new Set(Object.values(CONTROLLER_SIM_MODES));
const JUNCTION_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

function assertPlainObject(payload, label = 'Payload') {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new DomainValidationError(`${label} must be a JSON object.`);
  }
}

function assertNonEmptyString(value, fieldName, maxLen = 128) {
  if (typeof value !== 'string') {
    throw new DomainValidationError(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new DomainValidationError(`${fieldName} must be 1-${maxLen} non-whitespace characters.`);
  }
  return trimmed;
}

export function validateJunctionCreate(input) {
  assertPlainObject(input, 'Junction payload');
  const id = assertNonEmptyString(input.id, 'id', 64);
  if (!JUNCTION_ID_REGEX.test(id)) {
    throw new DomainValidationError(
      'id may only contain letters, numbers, hyphens (-), and underscores (_).'
    );
  }
  const name =
    input.name !== undefined && input.name !== null && String(input.name).trim() !== ''
      ? assertNonEmptyString(String(input.name), 'name', 100)
      : id;

  return { id, name };
}

export function validateTelemetryEvent(input) {
  assertPlainObject(input, 'Telemetry payload');

  const event_id = assertNonEmptyString(input.event_id, 'event_id', 128);

  if (!Number.isInteger(input.sequence_no) || input.sequence_no < 1) {
    throw new DomainValidationError('sequence_no must be an integer >= 1.');
  }

  if (!VALID_TELEMETRY_TYPES.has(input.type)) {
    throw new DomainValidationError('type must be ARRIVAL or CLEARANCE.');
  }

  if (!VALID_DIRECTIONS.has(input.direction)) {
    throw new DomainValidationError('direction must be NS or EW.');
  }

  let count = 1;
  if (input.count !== undefined) {
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > 100) {
      throw new DomainValidationError('count must be an integer between 1 and 100.');
    }
    count = input.count;
  }

  return {
    event_id,
    sequence_no: input.sequence_no,
    type: input.type,
    direction: input.direction,
    count,
  };
}

export function validateEmergencyEvent(input) {
  assertPlainObject(input, 'Emergency payload');

  const event_id = assertNonEmptyString(input.event_id, 'event_id', 128);

  if (!VALID_DIRECTIONS.has(input.direction)) {
    throw new DomainValidationError('direction must be NS or EW.');
  }

  if (typeof input.active !== 'boolean') {
    throw new DomainValidationError('active must be a boolean.');
  }

  let sequence_no = null;
  if (input.sequence_no !== undefined && input.sequence_no !== null) {
    if (!Number.isInteger(input.sequence_no) || input.sequence_no < 1) {
      throw new DomainValidationError('sequence_no must be an integer >= 1 when provided.');
    }
    sequence_no = input.sequence_no;
  }

  return {
    event_id,
    sequence_no,
    direction: input.direction,
    active: input.active,
  };
}

export function validateManualOverride(input, defaultDurationSec = 30) {
  assertPlainObject(input, 'Manual override payload');

  if (!VALID_DIRECTIONS.has(input.direction)) {
    throw new DomainValidationError('direction must be NS or EW.');
  }

  const rawDuration = input.duration_sec === undefined ? defaultDurationSec : input.duration_sec;
  if (!Number.isFinite(rawDuration) || rawDuration < 1 || rawDuration > 3600) {
    throw new DomainValidationError('duration_sec must be a number between 1 and 3600.');
  }

  const reason =
    input.reason !== undefined && input.reason !== null
      ? String(input.reason).trim().slice(0, 200)
      : 'Operator manual override';

  return {
    direction: input.direction,
    duration_sec: Math.round(rawDuration),
    reason,
  };
}

export function validateControllerAck(input) {
  assertPlainObject(input, 'Controller ACK payload');

  const command_id = assertNonEmptyString(input.command_id, 'command_id', 128);
  if (input.status !== 'ACK' && input.status !== 'NACK') {
    throw new DomainValidationError('status must be ACK or NACK.');
  }

  let signal = null;
  if (input.signal !== undefined && input.signal !== null) {
    if (!VALID_SIGNALS.has(input.signal)) {
      throw new DomainValidationError('signal must be a valid signal state.');
    }
    signal = input.signal;
  }

  const reason =
    input.reason !== undefined && input.reason !== null
      ? String(input.reason).trim().slice(0, 200)
      : null;

  return {
    command_id,
    status: input.status,
    signal,
    reason,
  };
}

export function validateControllerSimConfig(input) {
  assertPlainObject(input, 'Controller simulation config');

  if (!VALID_SIM_MODES.has(input.sim_mode)) {
    throw new DomainValidationError(
      'sim_mode must be one of AUTO_ACK, MANUAL_ACK, FORCE_NACK, OFFLINE, DELAYED_ACK.'
    );
  }

  let delay_ms = 0;
  if (input.delay_ms !== undefined) {
    if (!Number.isInteger(input.delay_ms) || input.delay_ms < 0 || input.delay_ms > 30000) {
      throw new DomainValidationError('delay_ms must be an integer between 0 and 30000.');
    }
    delay_ms = input.delay_ms;
  }

  return {
    sim_mode: input.sim_mode,
    delay_ms,
  };
}
