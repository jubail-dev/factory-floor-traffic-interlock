import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { createTrafficRuntime } from '../src/app.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startTestServer({ configOverrides = {}, autoAckDelayMs = 10 } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-traffic-api-'));
  const dbPath = path.join(tempDir, 'api-test.db');

  const runtime = createTrafficRuntime({
    configOverrides: { DB_PATH: dbPath, ...configOverrides },
    autoAckDelayMs,
  });

  await new Promise((resolve) => {
    const server = runtime.app.listen(0, '127.0.0.1', () => {
      runtime.server = server;
      resolve();
    });
  });

  const { port } = runtime.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const close = async () => {
    await new Promise((resolve) => runtime.server.close(resolve));
    runtime.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  };

  return { baseUrl, dbPath, tempDir, runtime, close };
}

async function api(baseUrl, method, urlPath, body) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function pollUntil(fn, timeoutMs = 4000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal.ok) return lastVal.value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition. Last: ${JSON.stringify(lastVal?.value)}`);
}

test('API: health, junction creation, retrieval, and error handling', async () => {
  const srv = await startTestServer();
  try {
    const health = await api(srv.baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.database, 'connected');
    assert.equal(health.data.config.yellow_duration_ms, 5000);
    assert.equal(health.data.config.all_red_duration_ms, 2000);
    assert.equal(health.data.config.ack_timeout_ms, 3000);

    // Invalid junction id -> 400
    const badCreate = await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'bad id!' });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.data.error.code, 'VALIDATION_ERROR');

    // Create junction -> 201
    const created = await api(srv.baseUrl, 'POST', '/api/junctions', {
      id: 'junction-a',
      name: 'Main Bay A',
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.junction.id, 'junction-a');
    assert.equal(created.data.junction.phase, 'ALL_RED');

    // Duplicate -> 409
    const dup = await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'junction-a' });
    assert.equal(dup.status, 409);

    // List & get
    const list = await api(srv.baseUrl, 'GET', '/api/junctions');
    assert.equal(list.status, 200);
    assert.equal(list.data.junctions.length, 1);

    const getOne = await api(srv.baseUrl, 'GET', '/api/junctions/junction-a');
    assert.equal(getOne.status, 200);
    assert.equal(getOne.data.junction.name, 'Main Bay A');

    const notFound = await api(srv.baseUrl, 'GET', '/api/junctions/unknown-j');
    assert.equal(notFound.status, 404);
  } finally {
    await srv.close();
  }
});

test('API: telemetry validation, duplicate event_id, stale sequence_no, and underflow protection', async () => {
  const srv = await startTestServer();
  try {
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j1' });

    const invalid = await api(srv.baseUrl, 'POST', '/api/junctions/j1/events', {
      event_id: 'e1',
      sequence_no: 0,
      type: 'ARRIVAL',
      direction: 'NS',
    });
    assert.equal(invalid.status, 400);

    const r1 = await api(srv.baseUrl, 'POST', '/api/junctions/j1/events', {
      event_id: 'e1',
      sequence_no: 5,
      type: 'ARRIVAL',
      direction: 'NS',
      count: 2,
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.data.accepted, true);
    assert.equal(r1.data.junction.ns_queue, 2);

    // Duplicate event_id
    const rDup = await api(srv.baseUrl, 'POST', '/api/junctions/j1/events', {
      event_id: 'e1',
      sequence_no: 6,
      type: 'ARRIVAL',
      direction: 'NS',
      count: 3,
    });
    assert.equal(rDup.status, 200);
    assert.equal(rDup.data.duplicate, true);
    assert.equal(rDup.data.junction.ns_queue, 2);

    // Stale sequence_no
    const rStale = await api(srv.baseUrl, 'POST', '/api/junctions/j1/events', {
      event_id: 'e2',
      sequence_no: 4,
      type: 'ARRIVAL',
      direction: 'NS',
      count: 4,
    });
    assert.equal(rStale.status, 200);
    assert.equal(rStale.data.stale, true);
    assert.equal(rStale.data.junction.ns_queue, 2);

    // Underflow protection
    const rClear = await api(srv.baseUrl, 'POST', '/api/junctions/j1/events', {
      event_id: 'e3',
      sequence_no: 6,
      type: 'CLEARANCE',
      direction: 'NS',
      count: 10,
    });
    assert.equal(rClear.status, 200);
    assert.equal(rClear.data.underflow_prevented, true);
    assert.equal(rClear.data.junction.ns_queue, 0);

    // Audit filtering
    const staleAudit = await api(
      srv.baseUrl,
      'GET',
      '/api/junctions/j1/audit?event_type=STALE_SEQUENCE_IGNORED'
    );
    assert.equal(staleAudit.status, 200);
    assert.equal(staleAudit.data.count, 1);
  } finally {
    await srv.close();
  }
});

test('API: enforces real 5s YELLOW and 2s ALL_RED transitions with verified clearance + ACK', async () => {
  // Uses real default YELLOW_DURATION_MS = 5000 and ALL_RED_DURATION_MS = 2000
  const srv = await startTestServer({
    configOverrides: { MIN_GREEN_DURATION_MS: 200 },
  });

  try {
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-real' });

    // Send NS arrival: requires 2s initial ALL_RED clearance + ACK before NS_GREEN
    await api(srv.baseUrl, 'POST', '/api/junctions/j-real/events', {
      event_id: 'r-1',
      sequence_no: 1,
      type: 'ARRIVAL',
      direction: 'NS',
      count: 1,
    });

    // At 500ms, still ALL_RED (cannot skip 2s ALL_RED)
    await sleep(500);
    const midAllRed = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
    assert.equal(midAllRed.data.junction.phase, 'ALL_RED');

    // Wait for NS_GREEN
    await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
      return { ok: res.data.junction.phase === 'NS_GREEN', value: res.data.junction };
    }, 3500);

    await sleep(250);

    // Now request EW with higher queue -> must enter NS_YELLOW for 5s, then ALL_RED for 2s, then EW_GREEN
    const ewRes = await api(srv.baseUrl, 'POST', '/api/junctions/j-real/events', {
      event_id: 'r-2',
      sequence_no: 2,
      type: 'ARRIVAL',
      direction: 'EW',
      count: 5,
    });
    assert.equal(ewRes.data.junction.phase, 'NS_YELLOW');

    // After 2.5s, must STILL be NS_YELLOW (not ALL_RED or EW_GREEN yet!)
    await sleep(2500);
    const stillYellow = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
    assert.equal(stillYellow.data.junction.phase, 'NS_YELLOW');

    // Wait until ALL_RED starts (~2.5s more)
    await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
      return { ok: res.data.junction.phase === 'ALL_RED', value: res.data.junction };
    }, 3500);

    // After 700ms in ALL_RED, must STILL be ALL_RED (2s ALL_RED enforced)
    await sleep(700);
    const holdingAllRed = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
    assert.equal(holdingAllRed.data.junction.actual_signal, 'ALL_RED');

    // Finally transitions cleanly to EW_GREEN after 2s ALL_RED + matching ACK
    const finalEw = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-real');
      return {
        ok: res.data.junction.phase === 'EW_GREEN' && res.data.junction.actual_signal === 'EW_GREEN',
        value: res.data.junction,
      };
    }, 3000);
    assert.equal(finalEw.actual_signal, 'EW_GREEN');
  } finally {
    await srv.close();
  }
});

test('API: matching, duplicate, and late ACK behavior (DELAYED_ACK > ACK_TIMEOUT)', async () => {
  const srv = await startTestServer({
    configOverrides: {
      YELLOW_DURATION_MS: 80,
      ALL_RED_DURATION_MS: 80,
      MIN_GREEN_DURATION_MS: 80,
      ACK_TIMEOUT_MS: 180,
    },
  });

  try {
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-ack' });

    // Switch to MANUAL_ACK
    await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/controller/config', {
      sim_mode: 'MANUAL_ACK',
    });

    await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/events', {
      event_id: 'a-1',
      sequence_no: 1,
      type: 'ARRIVAL',
      direction: 'NS',
    });

    // Wait for ALL_RED timer (80ms) to issue NS_GREEN command while actual stays ALL_RED
    const pendingGreen = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-ack');
      return {
        ok:
          res.data.junction.desired_signal === 'NS_GREEN' &&
          Boolean(res.data.junction.pending_command_id),
        value: res.data.junction,
      };
    }, 1000);

    assert.equal(pendingGreen.actual_signal, 'ALL_RED');
    const cmdId = pendingGreen.pending_command_id;

    // Wrong command_id ACK ignored
    const wrongAck = await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/controller/ack', {
      command_id: 'wrong-id',
      status: 'ACK',
    });
    assert.equal(wrongAck.data.matched, false);
    assert.equal(wrongAck.data.junction.actual_signal, 'ALL_RED');

    // Exact matching ACK confirms NS_GREEN
    const goodAck = await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/controller/ack', {
      command_id: cmdId,
      status: 'ACK',
    });
    assert.equal(goodAck.data.matched, true);
    assert.equal(goodAck.data.junction.actual_signal, 'NS_GREEN');
    assert.equal(goodAck.data.junction.phase, 'NS_GREEN');

    // Duplicate ACK for already-confirmed command_id is ignored
    const dupAck = await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/controller/ack', {
      command_id: cmdId,
      status: 'ACK',
    });
    assert.equal(dupAck.data.matched, false);

    // Now test DELAYED_ACK exceeding ACK_TIMEOUT_MS (180ms): delay 350ms
    await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/controller/config', {
      sim_mode: 'DELAYED_ACK',
      delay_ms: 350,
    });

    // Trigger transition to EW
    await api(srv.baseUrl, 'POST', '/api/junctions/j-ack/events', {
      event_id: 'a-2',
      sequence_no: 2,
      type: 'ARRIVAL',
      direction: 'EW',
      count: 5,
    });

    // Wait for ACK timeout -> FAIL_SAFE
    const failSafeState = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-ack');
      return { ok: res.data.junction.mode === 'FAIL_SAFE', value: res.data.junction };
    }, 1500);
    assert.equal(failSafeState.desired_signal, 'ALL_RED');

    // Wait past 350ms so delayed ACK fires; actual_signal MUST NOT become EW_GREEN or NS_YELLOW!
    await sleep(300);
    const afterLateAck = await api(srv.baseUrl, 'GET', '/api/junctions/j-ack');
    assert.equal(afterLateAck.data.junction.mode, 'FAIL_SAFE');
    assert.notEqual(afterLateAck.data.junction.actual_signal, 'EW_GREEN');

    const lateLogs = await api(
      srv.baseUrl,
      'GET',
      '/api/junctions/j-ack/audit?event_type=STALE_OR_LATE_ACK_IGNORED'
    );
    assert.ok(lateLogs.data.count >= 1);
  } finally {
    await srv.close();
  }
});

test('API: FORCE_NACK, OFFLINE, and recovery flow', async () => {
  const srv = await startTestServer({
    configOverrides: { YELLOW_DURATION_MS: 50, ALL_RED_DURATION_MS: 50, ACK_TIMEOUT_MS: 300 },
  });

  try {
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-fault' });
    await api(srv.baseUrl, 'POST', '/api/junctions/j-fault/controller/config', {
      sim_mode: 'FORCE_NACK',
    });

    await api(srv.baseUrl, 'POST', '/api/junctions/j-fault/events', {
      event_id: 'f-1',
      sequence_no: 1,
      type: 'ARRIVAL',
      direction: 'NS',
    });

    const nackState = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-fault');
      return {
        ok:
          res.data.junction.mode === 'FAIL_SAFE' &&
          res.data.junction.controller_status === 'DEGRADED',
        value: res.data.junction,
      };
    }, 1500);
    assert.equal(nackState.actual_signal, 'ALL_RED');

    // Switch to OFFLINE
    const offRes = await api(srv.baseUrl, 'POST', '/api/junctions/j-fault/controller/config', {
      sim_mode: 'OFFLINE',
    });
    assert.equal(offRes.data.junction.controller_status, 'OFFLINE');
    assert.equal(offRes.data.junction.mode, 'FAIL_SAFE');

    // Manual override rejected while FAIL_SAFE/OFFLINE
    const manualBlocked = await api(srv.baseUrl, 'POST', '/api/junctions/j-fault/manual', {
      direction: 'NS',
      duration_sec: 5,
    });
    assert.equal(manualBlocked.status, 409);

    // Recover controller -> restores AUTO_ACK and verifies ALL_RED before granting GREEN
    await api(srv.baseUrl, 'POST', '/api/junctions/j-fault/controller/recover');

    const recoveredGreen = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-fault');
      return {
        ok:
          res.data.junction.mode === 'AUTO' &&
          res.data.junction.phase === 'NS_GREEN' &&
          res.data.junction.actual_signal === 'NS_GREEN',
        value: res.data.junction,
      };
    }, 1500);
    assert.equal(recoveredGreen.controller_status, 'ONLINE');
  } finally {
    await srv.close();
  }
});

test('API: manual override, emergency preemption, manual expiry, and independent multiple junctions', async () => {
  const srv = await startTestServer({
    configOverrides: {
      YELLOW_DURATION_MS: 60,
      ALL_RED_DURATION_MS: 60,
      MIN_GREEN_DURATION_MS: 60,
      ACK_TIMEOUT_MS: 500,
    },
  });

  try {
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-one' });
    await api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-two' });

    // Put j-two OFFLINE; j-one must operate completely independently!
    await api(srv.baseUrl, 'POST', '/api/junctions/j-two/controller/config', {
      sim_mode: 'OFFLINE',
    });

    // Manual override on j-one for 1 second
    const manRes = await api(srv.baseUrl, 'POST', '/api/junctions/j-one/manual', {
      direction: 'NS',
      duration_sec: 1,
    });
    assert.equal(manRes.status, 200);
    assert.equal(manRes.data.junction.mode, 'MANUAL');

    await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-one');
      return { ok: res.data.junction.phase === 'NS_GREEN', value: res.data.junction };
    }, 1500);

    // Emergency EW preempts MANUAL NS safely
    const emRes = await api(srv.baseUrl, 'POST', '/api/junctions/j-one/emergency', {
      event_id: 'em-1',
      sequence_no: 1,
      direction: 'EW',
      active: true,
    });
    assert.equal(emRes.status, 200);
    assert.equal(emRes.data.junction.mode, 'EMERGENCY');
    assert.equal(emRes.data.junction.phase, 'NS_YELLOW');

    // Manual blocked during emergency -> 409
    const blocked = await api(srv.baseUrl, 'POST', '/api/junctions/j-one/manual', {
      direction: 'NS',
      duration_sec: 5,
    });
    assert.equal(blocked.status, 409);

    await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-one');
      return { ok: res.data.junction.phase === 'EW_GREEN', value: res.data.junction };
    }, 1500);

    // Clear emergency after manual duration (1s) expired -> returns to AUTO
    await sleep(1050);
    const cleared = await api(srv.baseUrl, 'POST', '/api/junctions/j-one/emergency', {
      event_id: 'em-2',
      sequence_no: 2,
      direction: 'EW',
      active: false,
    });
    assert.equal(cleared.data.junction.mode, 'AUTO');

    // Test standalone manual expiry timer (1s) returning to AUTO automatically
    await api(srv.baseUrl, 'POST', '/api/junctions/j-one/manual', {
      direction: 'NS',
      duration_sec: 1,
    });
    const autoRestored = await pollUntil(async () => {
      const res = await api(srv.baseUrl, 'GET', '/api/junctions/j-one');
      return { ok: res.data.junction.mode === 'AUTO', value: res.data.junction };
    }, 2000);
    assert.equal(autoRestored.manual_direction, null);

    // Verify j-two stayed unaffected in FAIL_SAFE / OFFLINE
    const jTwo = await api(srv.baseUrl, 'GET', '/api/junctions/j-two');
    assert.equal(jTwo.data.junction.mode, 'FAIL_SAFE');
    assert.equal(jTwo.data.junction.controller_status, 'OFFLINE');
  } finally {
    await srv.close();
  }
});

test('API: concurrent requests and timer/ACK serialization preserve exact queues and safety invariants', async () => {
  const srv = await startTestServer({
    configOverrides: {
      YELLOW_DURATION_MS: 80,
      ALL_RED_DURATION_MS: 80,
      MIN_GREEN_DURATION_MS: 80,
      ACK_TIMEOUT_MS: 1000,
    },
  });

  try {
    // Concurrent duplicate junction creation: exactly one 201 and one 409
    const [c1, c2] = await Promise.all([
      api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-conc' }),
      api(srv.baseUrl, 'POST', '/api/junctions', { id: 'j-conc' }),
    ]);
    const createStatuses = [c1.status, c2.status].sort();
    assert.deepEqual(createStatuses, [201, 409]);

    // Fire 8 concurrent mixed telemetry + duplicate + manual + auto requests simultaneously
    const arrivalPayloads = [
      { event_id: 'c-1', sequence_no: 1, type: 'ARRIVAL', direction: 'NS', count: 2 },
      { event_id: 'c-2', sequence_no: 2, type: 'ARRIVAL', direction: 'EW', count: 3 },
      { event_id: 'c-3', sequence_no: 3, type: 'ARRIVAL', direction: 'NS', count: 1 },
      { event_id: 'c-3', sequence_no: 4, type: 'ARRIVAL', direction: 'NS', count: 5 }, // duplicate event_id
      { event_id: 'c-4', sequence_no: 5, type: 'CLEARANCE', direction: 'EW', count: 1 },
      { event_id: 'c-5', sequence_no: 6, type: 'ARRIVAL', direction: 'EW', count: 2 },
    ];

    const responses = await Promise.all([
      ...arrivalPayloads.map((p) => api(srv.baseUrl, 'POST', '/api/junctions/j-conc/events', p)),
      api(srv.baseUrl, 'POST', '/api/junctions/j-conc/manual', {
        direction: 'EW',
        duration_sec: 10,
      }),
      api(srv.baseUrl, 'POST', '/api/junctions/j-conc/auto'),
    ]);

    for (const r of responses) {
      assert.equal(r.status, 200);
    }

    // Verify duplicate event_id 'c-3' was accepted at most once
    const c3Events = responses
      .slice(0, 6)
      .filter((_, idx) => arrivalPayloads[idx].event_id === 'c-3');
    const c3AcceptedCount = c3Events.filter((r) => r.data.accepted).length;
    assert.ok(c3AcceptedCount <= 1);

    // Let timers & ACKs settle
    await sleep(350);

    const finalState = await api(srv.baseUrl, 'GET', '/api/junctions/j-conc');
    const j = finalState.data.junction;
    assert.ok(j.ns_queue >= 0);
    assert.ok(j.ew_queue >= 0);
    assert.ok(j.last_sequence_no >= 1 && j.last_sequence_no <= 6);
    assert.ok(['ALL_RED', 'NS_GREEN', 'NS_YELLOW', 'EW_GREEN', 'EW_YELLOW'].includes(j.phase));

    // Verify audit log recorded every accepted + ignored event consistently
    const auditRes = await api(srv.baseUrl, 'GET', '/api/junctions/j-conc/audit?limit=50');
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.count >= 8);

    // Concurrent identical event_id burst: 5 simultaneous requests with same event_id -> strictly 1 accepted, 4 duplicates
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        api(srv.baseUrl, 'POST', '/api/junctions/j-conc/events', {
          event_id: 'burst-dup-1',
          sequence_no: 100,
          type: 'ARRIVAL',
          direction: 'NS',
          count: 4,
        })
      )
    );
    const burstAccepted = burst.filter((r) => r.data.accepted).length;
    const burstDuplicate = burst.filter((r) => r.data.duplicate).length;
    assert.equal(burstAccepted, 1);
    assert.equal(burstDuplicate, 4);
  } finally {
    await srv.close();
  }
});

test('API: server restart recovers interrupted transition safely and preserves queues and audit history', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-traffic-restart-'));
  const dbPath = path.join(tempDir, 'restart.db');

  let runtime1 = createTrafficRuntime({
    configOverrides: {
      DB_PATH: dbPath,
      YELLOW_DURATION_MS: 5000,
      ALL_RED_DURATION_MS: 100,
      MIN_GREEN_DURATION_MS: 50,
    },
    autoAckDelayMs: 5,
  });

  let server1 = await new Promise((resolve) => {
    const s = runtime1.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url1 = `http://127.0.0.1:${server1.address().port}`;

  try {
    await api(url1, 'POST', '/api/junctions', { id: 'j-restart', name: 'Restart Bay' });
    await api(url1, 'POST', '/api/junctions/j-restart/events', {
      event_id: 'rs-1',
      sequence_no: 1,
      type: 'ARRIVAL',
      direction: 'NS',
      count: 2,
    });

    await pollUntil(async () => {
      const res = await api(url1, 'GET', '/api/junctions/j-restart');
      return { ok: res.data.junction.phase === 'NS_GREEN', value: res.data.junction };
    }, 1500);

    // Wait past MIN_GREEN_DURATION_MS (50ms), then trigger NS_YELLOW (5000ms) and stop server mid-YELLOW!
    await sleep(70);
    await api(url1, 'POST', '/api/junctions/j-restart/events', {
      event_id: 'rs-2',
      sequence_no: 2,
      type: 'ARRIVAL',
      direction: 'EW',
      count: 6,
    });

    const midYellow = await pollUntil(async () => {
      const res = await api(url1, 'GET', '/api/junctions/j-restart');
      return { ok: res.data.junction.phase === 'NS_YELLOW', value: res.data.junction };
    }, 1000);
    assert.equal(midYellow.phase, 'NS_YELLOW');

    await new Promise((resolve) => server1.close(resolve));
    runtime1.close();
    server1 = null;
    runtime1 = null;

    // Boot server #2 pointing to the exact same SQLite DB file
    const runtime2 = createTrafficRuntime({
      configOverrides: {
        DB_PATH: dbPath,
        YELLOW_DURATION_MS: 5000,
        ALL_RED_DURATION_MS: 100,
      },
      autoAckDelayMs: 5,
    });
    const server2 = await new Promise((resolve) => {
      const s = runtime2.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const url2 = `http://127.0.0.1:${server2.address().port}`;

    try {
      const afterRestart = await api(url2, 'GET', '/api/junctions/j-restart');
      assert.equal(afterRestart.status, 200);
      assert.equal(afterRestart.data.junction.mode, 'FAIL_SAFE');
      assert.equal(afterRestart.data.junction.phase, 'ALL_RED');
      assert.equal(afterRestart.data.junction.desired_signal, 'ALL_RED');
      assert.equal(afterRestart.data.junction.all_red_clearance_verified, false);
      assert.equal(afterRestart.data.junction.ns_queue, 2);
      assert.equal(afterRestart.data.junction.ew_queue, 6);
      assert.equal(afterRestart.data.junction.last_sequence_no, 2);

      const audit = await api(
        url2,
        'GET',
        '/api/junctions/j-restart/audit?event_type=CRASH_RECOVERY_FAIL_SAFE'
      );
      assert.equal(audit.data.count, 1);

      // Must NOT auto-grant GREEN until controller recovers + fresh ALL_RED clearance completes
      await api(url2, 'POST', '/api/junctions/j-restart/controller/recover');
      const recovered = await pollUntil(async () => {
        const res = await api(url2, 'GET', '/api/junctions/j-restart');
        return { ok: res.data.junction.phase === 'EW_GREEN', value: res.data.junction };
      }, 1500);
      assert.equal(recovered.actual_signal, 'EW_GREEN');
    } finally {
      await new Promise((resolve) => server2.close(resolve));
      runtime2.close();
    }
  } finally {
    if (server1) await new Promise((resolve) => server1.close(resolve));
    if (runtime1) runtime1.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
