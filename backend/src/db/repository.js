import { COMMAND_STATUS } from '../domain/constants.js';
import { createInitialJunctionState } from '../domain/engine.js';
import { recoverJunctionOnStartup } from '../domain/recovery.js';
import { DomainValidationError, validateJunctionCreate } from '../domain/validator.js';
import { runInTransaction } from './connection.js';

function rowToState(row) {
  if (!row) return null;
  return {
    ...row,
    all_red_clearance_verified: Boolean(row.all_red_clearance_verified),
  };
}

function parseAuditRow(row) {
  let details = null;
  if (row.details) {
    try {
      details = JSON.parse(row.details);
    } catch {
      details = row.details;
    }
  }
  return {
    ...row,
    details,
  };
}

export class TrafficRepository {
  constructor(db) {
    this.db = db;
  }

  getJunction(id) {
    const stmt = this.db.prepare('SELECT * FROM junctions WHERE id = ?');
    return rowToState(stmt.get(id));
  }

  listJunctions() {
    const stmt = this.db.prepare('SELECT * FROM junctions ORDER BY id ASC');
    return stmt.all().map(rowToState);
  }

  hasProcessedEvent(junctionId, eventId) {
    const stmt = this.db.prepare(
      'SELECT 1 FROM processed_events WHERE junction_id = ? AND event_id = ?'
    );
    return Boolean(stmt.get(junctionId, eventId));
  }

  getControllerCommand(commandId) {
    const stmt = this.db.prepare('SELECT * FROM controller_commands WHERE command_id = ?');
    return stmt.get(commandId) || null;
  }

  listControllerCommands(junctionId, limit = 50) {
    const stmt = this.db.prepare(
      'SELECT * FROM controller_commands WHERE junction_id = ? ORDER BY issued_at DESC, rowid DESC LIMIT ?'
    );
    return stmt.all(junctionId, limit);
  }

  queryAuditLogs(junctionId, { event_type, direction, mode, limit = 100 } = {}) {
    const clauses = ['junction_id = ?'];
    const params = [junctionId];

    if (event_type) {
      clauses.push('event_type = ?');
      params.push(event_type);
    }
    if (direction) {
      clauses.push('direction = ?');
      params.push(direction);
    }
    if (mode) {
      clauses.push('mode = ?');
      params.push(mode);
    }

    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    params.push(safeLimit);

    const sql = `
      SELECT * FROM audit_logs
      WHERE ${clauses.join(' AND ')}
      ORDER BY id DESC
      LIMIT ?
    `;
    return this.db.prepare(sql).all(...params).map(parseAuditRow);
  }

  createJunction(rawInput, now = Date.now()) {
    const { id, name } = validateJunctionCreate(rawInput);

    return runInTransaction(this.db, () => {
      const existing = this.getJunction(id);
      if (existing) {
        throw new DomainValidationError(`Junction "${id}" already exists.`, 'JUNCTION_EXISTS', 409);
      }

      const initialState = createInitialJunctionState({ id, name, now });
      this.#insertJunction(initialState);
      this.#appendAudit({
        junction_id: id,
        event_type: 'JUNCTION_CREATED',
        direction: 'ALL',
        mode: initialState.mode,
        previous_phase: null,
        new_phase: initialState.phase,
        desired_signal: initialState.desired_signal,
        actual_signal: initialState.actual_signal,
        details: { name: initialState.name },
        created_at: now,
      });

      return initialState;
    });
  }

  /**
   * Executes a domain transition inside an atomic SQLite IMMEDIATE transaction:
   * reads current state, runs callback(state, helpers), saves state, records processed event,
   * updates controller commands, and appends immutable audit logs.
   */
  applyStateTransition(junctionId, workFn) {
    return runInTransaction(this.db, () => {
      const currentState = this.getJunction(junctionId);
      if (!currentState) {
        throw new DomainValidationError(
          `Junction "${junctionId}" not found.`,
          'JUNCTION_NOT_FOUND',
          404
        );
      }

      const result = workFn(currentState, {
        hasProcessedEvent: (eventId) => this.hasProcessedEvent(junctionId, eventId),
      });

      this.#updateJunction(result.state);

      if (result.recordProcessedEvent) {
        this.#insertProcessedEvent(result.recordProcessedEvent);
      }

      if (Array.isArray(result.effects)) {
        this.#persistCommandEffects(junctionId, result.effects);
      }

      if (Array.isArray(result.auditEntries)) {
        for (const entry of result.auditEntries) {
          this.#appendAudit(entry);
        }
      }

      return result;
    });
  }

  /**
   * Runs conservative crash recovery across all persisted junctions on startup.
   */
  recoverAllJunctions(now = Date.now(), config) {
    return runInTransaction(this.db, () => {
      const all = this.listJunctions();
      const recovered = [];

      for (const state of all) {
        const result = recoverJunctionOnStartup(state, { now, config });
        this.#updateJunction(result.state);
        this.#persistCommandEffects(state.id, result.effects);
        for (const entry of result.auditEntries) {
          this.#appendAudit(entry);
        }
        recovered.push(result);
      }

      return recovered;
    });
  }

  #insertJunction(s) {
    this.db
      .prepare(
        `INSERT INTO junctions (
          id, name, phase, desired_signal, actual_signal, mode,
          ns_queue, ew_queue, ns_wait_since, ew_wait_since,
          phase_started_at, all_red_started_at, all_red_clearance_verified,
          green_direction, last_green_direction, target_direction,
          emergency_direction, manual_direction, manual_expires_at,
          last_sequence_no, controller_status, controller_sim_mode,
          controller_delay_ms, command_seq, pending_command_id,
          pending_command_signal, pending_command_sent_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?
        )`
      )
      .run(
        s.id,
        s.name,
        s.phase,
        s.desired_signal,
        s.actual_signal,
        s.mode,
        s.ns_queue,
        s.ew_queue,
        s.ns_wait_since,
        s.ew_wait_since,
        s.phase_started_at,
        s.all_red_started_at,
        s.all_red_clearance_verified ? 1 : 0,
        s.green_direction,
        s.last_green_direction,
        s.target_direction,
        s.emergency_direction,
        s.manual_direction,
        s.manual_expires_at,
        s.last_sequence_no,
        s.controller_status,
        s.controller_sim_mode,
        s.controller_delay_ms,
        s.command_seq,
        s.pending_command_id,
        s.pending_command_signal,
        s.pending_command_sent_at,
        s.updated_at
      );
  }

  #updateJunction(s) {
    this.db
      .prepare(
        `UPDATE junctions SET
          name = ?, phase = ?, desired_signal = ?, actual_signal = ?, mode = ?,
          ns_queue = ?, ew_queue = ?, ns_wait_since = ?, ew_wait_since = ?,
          phase_started_at = ?, all_red_started_at = ?, all_red_clearance_verified = ?,
          green_direction = ?, last_green_direction = ?, target_direction = ?,
          emergency_direction = ?, manual_direction = ?, manual_expires_at = ?,
          last_sequence_no = ?, controller_status = ?, controller_sim_mode = ?,
          controller_delay_ms = ?, command_seq = ?, pending_command_id = ?,
          pending_command_signal = ?, pending_command_sent_at = ?, updated_at = ?
        WHERE id = ?`
      )
      .run(
        s.name,
        s.phase,
        s.desired_signal,
        s.actual_signal,
        s.mode,
        s.ns_queue,
        s.ew_queue,
        s.ns_wait_since,
        s.ew_wait_since,
        s.phase_started_at,
        s.all_red_started_at,
        s.all_red_clearance_verified ? 1 : 0,
        s.green_direction,
        s.last_green_direction,
        s.target_direction,
        s.emergency_direction,
        s.manual_direction,
        s.manual_expires_at,
        s.last_sequence_no,
        s.controller_status,
        s.controller_sim_mode,
        s.controller_delay_ms,
        s.command_seq,
        s.pending_command_id,
        s.pending_command_signal,
        s.pending_command_sent_at,
        s.updated_at,
        s.id
      );
  }

  #insertProcessedEvent(evt) {
    this.db
      .prepare(
        `INSERT INTO processed_events (junction_id, event_id, sequence_no, event_type, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(evt.junction_id, evt.event_id, evt.sequence_no, evt.event_type, evt.created_at);
  }

  #persistCommandEffects(junctionId, effects) {
    for (const effect of effects) {
      if (effect.type === 'SUPERSEDE_PENDING_COMMANDS') {
        this.db
          .prepare(
            `UPDATE controller_commands
             SET status = ?, resolved_at = ?, detail = ?
             WHERE junction_id = ? AND status = ?`
          )
          .run(
            COMMAND_STATUS.SUPERSEDED,
            effect.resolved_at,
            effect.reason || 'Superseded',
            junctionId,
            COMMAND_STATUS.PENDING
          );
      } else if (effect.type === 'DISPATCH_COMMAND') {
        if (effect.previous_pending_command_id) {
          this.db
            .prepare(
              `UPDATE controller_commands
               SET status = ?, resolved_at = ?, detail = ?
               WHERE command_id = ? AND status = ?`
            )
            .run(
              COMMAND_STATUS.SUPERSEDED,
              effect.issued_at,
              `Superseded by ${effect.command_id}`,
              effect.previous_pending_command_id,
              COMMAND_STATUS.PENDING
            );
        }
        this.db
          .prepare(
            `INSERT INTO controller_commands (command_id, junction_id, target_signal, status, issued_at, resolved_at, detail)
             VALUES (?, ?, ?, ?, ?, NULL, ?)`
          )
          .run(
            effect.command_id,
            junctionId,
            effect.target_signal,
            COMMAND_STATUS.PENDING,
            effect.issued_at,
            effect.reason || null
          );
      } else if (effect.type === 'RESOLVE_COMMAND') {
        this.db
          .prepare(
            `UPDATE controller_commands
             SET status = ?, resolved_at = ?, detail = ?
             WHERE command_id = ?`
          )
          .run(effect.status, effect.resolved_at, effect.detail || null, effect.command_id);
      }
    }
  }

  #appendAudit(entry) {
    this.db
      .prepare(
        `INSERT INTO audit_logs (
          junction_id, event_type, direction, mode, previous_phase, new_phase,
          desired_signal, actual_signal, details, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.junction_id,
        entry.event_type,
        entry.direction ?? null,
        entry.mode,
        entry.previous_phase ?? null,
        entry.new_phase ?? null,
        entry.desired_signal ?? null,
        entry.actual_signal ?? null,
        entry.details ? JSON.stringify(entry.details) : null,
        entry.created_at
      );
  }
}
