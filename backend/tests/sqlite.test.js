import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { TrafficRepository } from '../src/db/repository.js';
import { initializeSchema } from '../src/db/schema.js';
import { COMMAND_STATUS, MODES, PHASES, SIGNALS } from '../src/domain/constants.js';
import {
  applyControllerAck,
  applyPhaseTimer,
  applyTelemetryEvent,
} from '../src/domain/engine.js';
import { DomainValidationError } from '../src/domain/validator.js';

const CONFIG = loadConfig();

test('SQLite schema auto-initializes and persists junctions, deduplicated events, commands, audit logs, and recovery across restart', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-traffic-sqlite-'));
  const dbPath = path.join(tempDir, 'test.db');

  try {
    // Session 1: Create DB, junction, apply events, begin transition
    let db = openDatabase(dbPath);
    initializeSchema(db);
    let repo = new TrafficRepository(db);

    const created = repo.createJunction({ id: 'bay-1', name: 'Bay 1' }, 1000);
    assert.equal(created.id, 'bay-1');
    assert.equal(created.phase, PHASES.ALL_RED);

    // Duplicate junction rejected
    assert.throws(
      () => repo.createJunction({ id: 'bay-1', name: 'Dup' }, 1001),
      (err) => err instanceof DomainValidationError && err.statusCode === 409
    );

    // Arrival persisted transactionally
    const arrival = repo.applyStateTransition('bay-1', (state, { hasProcessedEvent }) =>
      applyTelemetryEvent(
        state,
        { event_id: 'evt-100', sequence_no: 1, type: 'ARRIVAL', direction: 'NS', count: 3 },
        { now: 1500, isDuplicateEvent: hasProcessedEvent('evt-100'), config: CONFIG }
      )
    );
    assert.equal(arrival.state.ns_queue, 3);

    // Trigger GREEN command (desired=NS_GREEN, actual=ALL_RED, pending_command_id set)
    const greenReq = repo.applyStateTransition('bay-1', (state) =>
      applyPhaseTimer(state, {
        expectedPhase: PHASES.ALL_RED,
        phaseStartedAt: state.phase_started_at,
        now: 3500,
        config: CONFIG,
      })
    );
    assert.equal(greenReq.state.desired_signal, SIGNALS.NS_GREEN);
    assert.equal(greenReq.state.actual_signal, SIGNALS.ALL_RED);
    const pendingCmdId = greenReq.state.pending_command_id;
    assert.ok(pendingCmdId);

    const cmdRow = repo.getControllerCommand(pendingCmdId);
    assert.equal(cmdRow.status, COMMAND_STATUS.PENDING);

    // Close DB to simulate server crash/restart mid-transition!
    db.close();

    // Session 2: Reopen same SQLite file and run crash recovery
    db = openDatabase(dbPath);
    initializeSchema(db);
    repo = new TrafficRepository(db);

    const recovered = repo.recoverAllJunctions(10000);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].recoveredToFailSafe, true);

    const reloaded = repo.getJunction('bay-1');
    assert.equal(reloaded.mode, MODES.FAIL_SAFE);
    assert.equal(reloaded.phase, PHASES.ALL_RED);
    assert.equal(reloaded.desired_signal, SIGNALS.ALL_RED);
    assert.equal(reloaded.ns_queue, 3);
    assert.equal(reloaded.last_sequence_no, 1);
    assert.equal(reloaded.pending_command_id, null);

    // Pending command marked SUPERSEDED
    const oldCmd = repo.getControllerCommand(pendingCmdId);
    assert.equal(oldCmd.status, COMMAND_STATUS.SUPERSEDED);

    // Deduplication persists across restart
    const dupAfterRestart = repo.applyStateTransition('bay-1', (state, { hasProcessedEvent }) =>
      applyTelemetryEvent(
        state,
        { event_id: 'evt-100', sequence_no: 2, type: 'ARRIVAL', direction: 'NS', count: 5 },
        { now: 11000, isDuplicateEvent: hasProcessedEvent('evt-100'), config: CONFIG }
      )
    );
    assert.equal(dupAfterRestart.duplicate, true);
    assert.equal(dupAfterRestart.state.ns_queue, 3);

    // Late ACK for pre-crash command ignored after restart
    const lateAck = repo.applyStateTransition('bay-1', (state) =>
      applyControllerAck(
        state,
        { command_id: pendingCmdId, status: 'ACK' },
        { now: 12000, config: CONFIG }
      )
    );
    assert.equal(lateAck.matched, false);
    assert.equal(lateAck.state.actual_signal, SIGNALS.ALL_RED);

    // Audit log filtering works and preserves append-only history
    const allLogs = repo.queryAuditLogs('bay-1');
    assert.ok(allLogs.length >= 5);
    const recoveryLogs = repo.queryAuditLogs('bay-1', { event_type: 'CRASH_RECOVERY_FAIL_SAFE' });
    assert.equal(recoveryLogs.length, 1);
    const nsLogs = repo.queryAuditLogs('bay-1', { direction: 'NS' });
    assert.ok(nsLogs.length >= 2);

    // DB-level CHECK constraint prevents negative queue even on raw SQL attempt
    assert.throws(() => {
      db.prepare('UPDATE junctions SET ns_queue = -1 WHERE id = ?').run('bay-1');
    });

    db.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
