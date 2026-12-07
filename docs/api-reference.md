# API Reference — Factory Floor Traffic & Bay Interlock System

**Base URL:** `http://localhost:4000`

All error responses follow a consistent JSON structure:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable error description."
  }
}
```

Common error codes: `VALIDATION_ERROR` (`400`), `INVALID_JSON` (`400`), `JUNCTION_NOT_FOUND` (`404`), `ROUTE_NOT_FOUND` (`404`), `JUNCTION_EXISTS` (`409`), `EMERGENCY_CONFLICT` (`409`), `CONTROLLER_FAULT_CONFLICT` (`409`), `FAIL_SAFE_ACTIVE` (`409`), `INTERNAL_ERROR` (`500`).

---

## 1. Health Check

### `GET /api/health`
Verifies backend server health, SQLite connectivity, and active timing configuration.

**Status Codes:** `200 OK`, `500 Internal Server Error`

**Sample Response (`200`):**
```json
{
  "status": "ok",
  "database": "connected",
  "timestamp": 1796580000000,
  "uptime_ms": 14250,
  "config": {
    "yellow_duration_ms": 5000,
    "all_red_duration_ms": 2000,
    "min_green_duration_ms": 5000,
    "ack_timeout_ms": 3000,
    "starvation_threshold_ms": 20000
  }
}
```

---

## 2. List Junctions

### `GET /api/junctions`
Returns all persisted junctions ordered by `id`, enriched with deterministic scheduling `scores`.

**Status Codes:** `200 OK`

**Sample Response (`200`):**
```json
{
  "junctions": [
    {
      "id": "bay-1",
      "name": "Main Factory Bay 1",
      "phase": "ALL_RED",
      "desired_signal": "ALL_RED",
      "actual_signal": "ALL_RED",
      "mode": "AUTO",
      "ns_queue": 0,
      "ew_queue": 0,
      "controller_status": "ONLINE",
      "controller_sim_mode": "AUTO_ACK",
      "last_sequence_no": 0,
      "pending_command_id": null,
      "scores": {
        "ns": { "direction": "NS", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 },
        "ew": { "direction": "EW", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 }
      }
    }
  ]
}
```

---

## 3. Create Junction

### `POST /api/junctions`
Creates a new dynamic junction initialized safely in `ALL_RED` / `AUTO`.

**Request Body:**
```json
{
  "id": "bay-1",
  "name": "Main Factory Bay 1"
}
```
- `id` (required): `1–64` characters matching `^[a-zA-Z0-9_-]{1,64}$`
- `name` (optional): `1–100` characters (defaults to `id`)

**Status Codes:** `201 Created`, `400 Bad Request`, `409 Conflict`

**Sample Response (`201`):**
```json
{
  "junction": {
    "id": "bay-1",
    "name": "Main Factory Bay 1",
    "phase": "ALL_RED",
    "desired_signal": "ALL_RED",
    "actual_signal": "ALL_RED",
    "mode": "AUTO",
    "ns_queue": 0,
    "ew_queue": 0,
    "all_red_clearance_verified": false,
    "last_sequence_no": 0,
    "controller_status": "ONLINE",
    "controller_sim_mode": "AUTO_ACK",
    "pending_command_id": null
  },
  "scores": {
    "ns": { "direction": "NS", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 },
    "ew": { "direction": "EW", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 }
  }
}
```

---

## 4. Get Junction Details

### `GET /api/junctions/:id`
Returns full junction state, scheduling `scores`, and the 20 most recent `commands`.

**Status Codes:** `200 OK`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "junction": {
    "id": "bay-1",
    "name": "Main Factory Bay 1",
    "phase": "NS_GREEN",
    "desired_signal": "NS_GREEN",
    "actual_signal": "NS_GREEN",
    "mode": "AUTO",
    "ns_queue": 3,
    "ew_queue": 0,
    "all_red_clearance_verified": false,
    "green_direction": "NS",
    "last_green_direction": "NS",
    "target_direction": null,
    "emergency_direction": null,
    "manual_direction": null,
    "manual_expires_at": null,
    "last_sequence_no": 1,
    "controller_status": "ONLINE",
    "controller_sim_mode": "AUTO_ACK",
    "controller_delay_ms": 0,
    "command_seq": 1,
    "pending_command_id": null,
    "pending_command_signal": null,
    "pending_command_sent_at": null
  },
  "scores": {
    "ns": { "direction": "NS", "queue": 3, "waitMs": 0, "waitSec": 0, "starved": false, "score": 30 },
    "ew": { "direction": "EW", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 }
  },
  "commands": [
    {
      "command_id": "bay-1-cmd-1",
      "junction_id": "bay-1",
      "target_signal": "NS_GREEN",
      "status": "ACKED",
      "issued_at": 1796580005000,
      "resolved_at": 1796580005012,
      "detail": "Confirmed NS_GREEN"
    }
  ]
}
```

---

## 5. Submit Vehicle Telemetry (`ARRIVAL` / `CLEARANCE`)

### `POST /api/junctions/:id/events`
Processes an `ARRIVAL` or `CLEARANCE` event with `event_id` deduplication, `sequence_no` staleness protection, and queue underflow protection.

**Request Body:**
```json
{
  "event_id": "evt-1001",
  "sequence_no": 1,
  "type": "ARRIVAL",
  "direction": "NS",
  "count": 3
}
```
- `event_id` (required): non-empty string (`1–128` chars)
- `sequence_no` (required): integer `>= 1`
- `type` (required): `"ARRIVAL"` or `"CLEARANCE"`
- `direction` (required): `"NS"` or `"EW"`
- `count` (optional, default `1`): integer `1–100`

**Status Codes:** `200 OK`, `400 Bad Request`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "accepted": true,
  "duplicate": false,
  "stale": false,
  "underflow_prevented": false,
  "junction": {
    "id": "bay-1",
    "phase": "ALL_RED",
    "desired_signal": "ALL_RED",
    "actual_signal": "ALL_RED",
    "ns_queue": 3,
    "ew_queue": 0,
    "last_sequence_no": 1
  },
  "scores": {
    "ns": { "direction": "NS", "queue": 3, "waitMs": 0, "waitSec": 0, "starved": false, "score": 30 },
    "ew": { "direction": "EW", "queue": 0, "waitMs": 0, "waitSec": 0, "starved": false, "score": 0 }
  }
}
```

---

## 6. Emergency Preemption

### `POST /api/junctions/:id/emergency`
Activates or clears emergency vehicle preemption for `NS` or `EW`. Preempts `AUTO` and `MANUAL` modes while still obeying safe `5s YELLOW -> 2s ALL_RED` clearance.

**Request Body:**
```json
{
  "event_id": "emg-2001",
  "sequence_no": 2,
  "direction": "EW",
  "active": true
}
```
- `event_id` (required): non-empty string (`1–128` chars)
- `sequence_no` (optional): integer `>= 1`
- `direction` (required): `"NS"` or `"EW"`
- `active` (required): boolean

**Status Codes:** `200 OK`, `400 Bad Request`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "accepted": true,
  "duplicate": false,
  "stale": false,
  "junction": {
    "id": "bay-1",
    "phase": "NS_YELLOW",
    "desired_signal": "NS_YELLOW",
    "actual_signal": "NS_GREEN",
    "mode": "EMERGENCY",
    "emergency_direction": "EW",
    "target_direction": "EW"
  },
  "scores": { "...": "..." }
}
```

---

## 7. Manual Direction Override

### `POST /api/junctions/:id/manual`
Forces a direction green for `duration_sec` seconds (subject to safety transitions). Rejected with `409` if `EMERGENCY` or `FAIL_SAFE` is active.

**Request Body:**
```json
{
  "direction": "EW",
  "duration_sec": 30,
  "reason": "Forklift convoy transfer"
}
```
- `direction` (required): `"NS"` or `"EW"`
- `duration_sec` (optional, default `30`): number `1–3600`
- `reason` (optional): string up to `200` chars

**Status Codes:** `200 OK`, `400 Bad Request`, `404 Not Found`, `409 Conflict`

**Sample Response (`200`):**
```json
{
  "junction": {
    "id": "bay-1",
    "mode": "MANUAL",
    "manual_direction": "EW",
    "manual_expires_at": 1796580030000
  },
  "scores": { "...": "..." }
}
```

---

## 8. Return to Automatic Mode

### `POST /api/junctions/:id/auto`
Clears any active manual override and returns to `AUTO` mode (or `EMERGENCY` if emergency is still active). Rejected with `409` if in `FAIL_SAFE` or `DEGRADED`.

**Request Body:** `{}` (empty JSON object)

**Status Codes:** `200 OK`, `404 Not Found`, `409 Conflict`

**Sample Response (`200`):**
```json
{
  "junction": {
    "id": "bay-1",
    "mode": "AUTO",
    "manual_direction": null,
    "manual_expires_at": null
  },
  "scores": { "...": "..." }
}
```

---

## 9. Configure Controller Simulation Mode

### `POST /api/junctions/:id/controller/config`
Configures the simulated hardware controller behavior for testing normal operation and faults. Setting `OFFLINE` immediately enters `FAIL_SAFE`.

**Request Body:**
```json
{
  "sim_mode": "DELAYED_ACK",
  "delay_ms": 3500
}
```
- `sim_mode` (required): `"AUTO_ACK"` | `"MANUAL_ACK"` | `"FORCE_NACK"` | `"OFFLINE"` | `"DELAYED_ACK"`
- `delay_ms` (optional, default `0`): integer `0–30000` (used for `DELAYED_ACK`)

**Status Codes:** `200 OK`, `400 Bad Request`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "junction": {
    "id": "bay-1",
    "controller_sim_mode": "DELAYED_ACK",
    "controller_delay_ms": 3500
  },
  "scores": { "...": "..." }
}
```

---

## 10. Submit Controller ACK / NACK

### `POST /api/junctions/:id/controller/ack`
Delivers an explicit controller `ACK` or `NACK` for a command. Must match `pending_command_id` exactly; late, duplicate, or mismatched `command_id` payloads are safely ignored (`matched: false`) without modifying `actual_signal`.

**Request Body:**
```json
{
  "command_id": "bay-1-cmd-1",
  "status": "ACK",
  "signal": "NS_GREEN"
}
```
- `command_id` (required): non-empty string (`1–128` chars)
- `status` (required): `"ACK"` or `"NACK"`
- `signal` (optional): `"ALL_RED"` | `"NS_GREEN"` | `"NS_YELLOW"` | `"EW_GREEN"` | `"EW_YELLOW"`
- `reason` (optional): string up to `200` chars

**Status Codes:** `200 OK`, `400 Bad Request`, `404 Not Found`

**Sample Response (`200` — matched ACK):**
```json
{
  "matched": true,
  "accepted": true,
  "nack": false,
  "reason": null,
  "junction": {
    "id": "bay-1",
    "phase": "NS_GREEN",
    "desired_signal": "NS_GREEN",
    "actual_signal": "NS_GREEN",
    "pending_command_id": null
  },
  "scores": { "...": "..." }
}
```

**Sample Response (`200` — late or mismatched ACK ignored):**
```json
{
  "matched": false,
  "accepted": false,
  "nack": false,
  "reason": "STALE_OR_UNMATCHED_COMMAND_ID",
  "junction": {
    "id": "bay-1",
    "actual_signal": "ALL_RED"
  },
  "scores": { "...": "..." }
}
```

---

## 11. Recover Controller from Fault / Fail-Safe

### `POST /api/junctions/:id/controller/recover`
Brings the controller back `ONLINE`, clears `FAIL_SAFE` into `AUTO` (or `EMERGENCY` if active), forces `ALL_RED`, issues a fresh `ALL_RED` verification command, and requires `2000ms` `ALL_RED` + matching `ACK` before granting any new `GREEN`.

**Request Body:** `{}` (empty JSON object)

**Status Codes:** `200 OK`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "junction": {
    "id": "bay-1",
    "mode": "AUTO",
    "phase": "ALL_RED",
    "desired_signal": "ALL_RED",
    "controller_status": "ONLINE",
    "all_red_clearance_verified": false,
    "pending_command_id": "bay-1-cmd-4",
    "pending_command_signal": "ALL_RED"
  },
  "scores": { "...": "..." }
}
```

---

## 12. Query Audit History

### `GET /api/junctions/:id/audit`
Returns append-only audit log entries ordered newest-first (`id DESC`).

**Query Parameters (all optional):**
- `event_type` — e.g. `VEHICLE_ARRIVAL`, `DUPLICATE_EVENT_IGNORED`, `FAIL_SAFE_ENTERED`, `CRASH_RECOVERY_FAIL_SAFE`
- `direction` — `NS`, `EW`, or `ALL`
- `mode` — `AUTO`, `MANUAL`, `EMERGENCY`, `FAIL_SAFE`, or `DEGRADED`
- `limit` — integer `1–500` (default `100`)

**Status Codes:** `200 OK`, `404 Not Found`

**Sample Response (`200`):**
```json
{
  "junction_id": "bay-1",
  "count": 1,
  "logs": [
    {
      "id": 12,
      "junction_id": "bay-1",
      "event_type": "DUPLICATE_EVENT_IGNORED",
      "direction": "NS",
      "mode": "AUTO",
      "previous_phase": "NS_GREEN",
      "new_phase": "NS_GREEN",
      "desired_signal": "NS_GREEN",
      "actual_signal": "NS_GREEN",
      "details": {
        "event_id": "evt-1001",
        "sequence_no": 2,
        "type": "ARRIVAL"
      },
      "created_at": 1796580015000
    }
  ]
}
```
