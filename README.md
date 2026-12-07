# Factory Floor Traffic & Bay Interlock System

A full-stack simulation and safety-interlock control system for factory floor intersections (`NS` Northâ€“South and `EW` Eastâ€“West lanes). The system enforces hardware-style safety guaranteesâ€”mutually exclusive green lights, mandatory `5s YELLOW -> 2s ALL_RED` clearance transitions, exact `command_id` controller ACK matching, per-junction serialization, SQLite transactional persistence, conservative crash recovery, and an interactive React operator console.

> **Scope Note:** This application is built for simulation and assessment verificationâ€”not for direct deployment on physical industrial PLC hardware.

---

## Key Features

- **Safety-First Signal Interlock:** Never permits simultaneous `NS` and `EW` `GREEN`. Enforces `5000ms YELLOW` followed by `2000ms ALL_RED` and requires both verified `ALL_RED` clearance and an exact matching controller `ACK` before any `GREEN` is confirmed.
- **Desired vs. Actual Signal Tracking:** Separately tracks engine intent (`desired_signal`) and controller-confirmed state (`actual_signal`).
- **Controller Fault & ACK Simulation:** Supports `AUTO_ACK`, `MANUAL_ACK`, `FORCE_NACK`, `OFFLINE`, and `DELAYED_ACK`. Enters `FAIL_SAFE` on `NACK`, `OFFLINE`, or `ACK_TIMEOUT` (default `3000ms`, configurable). Ignores late, duplicate, and mismatched `command_id` ACKs.
- **Idempotency & Telemetry Validation:** Validates payloads (`400`), deduplicates `event_id` across restarts via SQLite `processed_events`, ignores stale `sequence_no`, and prevents negative queue underflow (`Math.max(0, ...)` + SQLite `CHECK` constraints).
- **Deterministic Scheduling & Starvation Prevention:** Scores `NS` and `EW` deterministically using queue length, wait duration, and a starvation bonus after `20s`.
- **Emergency & Manual Override Arbitration:** Enforces priority hierarchy `FAIL_SAFE > EMERGENCY > MANUAL > AUTO` while always obeying safe `YELLOW -> ALL_RED` transitions.
- **Dynamic Multi-Junction Support:** Create and operate multiple independent junctions simultaneously.
- **Append-Only Audit Trail:** Persists immutable state-change and safety records filterable by `event_type`, `direction`, and `mode`.
- **React Operator Dashboard:** Live polling (`750ms`), visual intersection diagram, manual ACK/NACK controls, fault simulation, filterable audit table, and one-click 5-request concurrent stress testing.

---

## Technology Stack

- **Backend:** Node.js (ESM), Express `^5.3.0`, `cors`, Node.js built-in `node:sqlite` (`DatabaseSync`), Node.js built-in `node:test`
- **Database:** SQLite (local file with `WAL` mode, automatic schema initialization, `BEGIN IMMEDIATE` transactions)
- **Frontend:** React `^19.3.1`, Vite `^8.4.0`, `lucide-react`, custom responsive CSS

---

## Prerequisites

- **Node.js `v22.5+`** (verified with **Node.js `v24.18.0`**; required for built-in `node:sqlite`)
- **npm** (verified with `11.16.0`)
- **Git** (verified with `2.54.0`)

---

## Installation, Run, and Test Commands

### 1. Backend Setup & Run (Port `4000`)

```bash
cd backend
npm install
npm start
```

Optional environment variables:
- `PORT` (default: `4000`)
- `DB_PATH` (default: `backend/data/traffic.db`)
- `ACK_TIMEOUT_MS` (default: `3000`)
- `MIN_GREEN_DURATION_MS` (default: `5000`)
- `STARVATION_THRESHOLD_MS` (default: `20000`)
- `MANUAL_DEFAULT_DURATION_SEC` (default: `30`)

Run all backend unit, SQLite, and API integration tests:

```bash
cd backend
npm test
```

### 2. Frontend Setup & Run (Port `5173`)

In a second terminal (while backend is running on port `4000`):

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Vite proxies `/api/*` requests to `http://127.0.0.1:4000` (configurable via `VITE_API_BASE_URL` for non-proxied deployments).

Frontend lint and production build:

```bash
cd frontend
npm run lint
npm run build
```

---

## API Endpoint Summary

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Backend health, SQLite check, and active timing config |
| `GET` | `/api/junctions` | List all junctions with current scheduling scores |
| `POST` | `/api/junctions` | Create a new dynamic junction (`id`, optional `name`) |
| `GET` | `/api/junctions/:id` | Get junction state, scores, and recent controller commands |
| `POST` | `/api/junctions/:id/events` | Submit `ARRIVAL` or `CLEARANCE` vehicle telemetry |
| `POST` | `/api/junctions/:id/emergency` | Activate or clear emergency preemption for `NS` or `EW` |
| `POST` | `/api/junctions/:id/manual` | Activate timed manual direction override |
| `POST` | `/api/junctions/:id/auto` | Cancel manual override and return to `AUTO` |
| `POST` | `/api/junctions/:id/controller/config` | Set controller sim mode (`AUTO_ACK`, `MANUAL_ACK`, `FORCE_NACK`, `OFFLINE`, `DELAYED_ACK`) |
| `POST` | `/api/junctions/:id/controller/ack` | Submit explicit `ACK` or `NACK` for a `command_id` |
| `POST` | `/api/junctions/:id/controller/recover` | Recover controller from `FAIL_SAFE` / `OFFLINE` via fresh `ALL_RED` check |
| `GET` | `/api/junctions/:id/audit` | Query append-only audit logs (`event_type`, `direction`, `mode`, `limit`) |

Full payload examples are available in [docs/api-reference.md](docs/api-reference.md) and [docs/postman_collection.json](docs/postman_collection.json).

---

## Architecture & Concurrency Strategy

The codebase strictly separates responsibilities into five layers:

1. **REST API (`backend/src/routes/`, `backend/src/app.js`):** Parses HTTP requests, delegates to `JunctionService`, and formats uniform JSON errors (`400`, `404`, `409`, `500`).
2. **Pure Domain Engine (`backend/src/domain/`):** Pure JavaScript functions (`constants.js`, `validator.js`, `scheduler.js`, `engine.js`, `recovery.js`) with zero Express, SQLite, or timer dependencies. Produces deterministic next states, audit records, and side-effect intents (`DISPATCH_COMMAND`, `SCHEDULE_PHASE_TIMER`, `SCHEDULE_ACK_TIMEOUT`, `SCHEDULE_MANUAL_EXPIRY`).
3. **SQLite Persistence Layer (`backend/src/db/`):** Auto-initializes 4 tables (`junctions`, `processed_events`, `controller_commands`, `audit_logs`) with `WAL` mode and `CHECK` constraints (`ns_queue >= 0`, `ew_queue >= 0`). Every state transition executes atomically inside `BEGIN IMMEDIATE ... COMMIT`.
4. **Simulated Controller Adapter (`backend/src/controller/controllerAdapter.js`):** Dispatches commands asynchronously using non-blocking timers according to the junction's simulation mode and routes callbacks back into the junction queue.
5. **Runtime Serialization & Dashboard (`backend/src/runtime/`, `frontend/`):**
   - `JunctionQueue` maintains a per-junction FIFO Promise chain (`Map<junctionId, Promise>`). Every API write, `setTimeout` timer callback, and controller `ACK`/`NACK` callback for a given `junctionId` passes through that junction's queueâ€”eliminating race conditions within a junction while letting different junctions execute independently.
   - `JunctionService` executes non-blocking timers guarded by `expected_phase`, `phase_started_at`, and `command_id` tokens so stale timers are safely ignored.

---

## Scheduling & State Machine

### Signal State Machine & Safety Gates

- Allowed phases: `ALL_RED`, `NS_GREEN`, `NS_YELLOW`, `EW_GREEN`, `EW_YELLOW`.
- Direct `NS_GREEN <-> EW_GREEN` transitions are impossible. Every switch passes through:
  1. `NS_GREEN` -> `NS_YELLOW` (`5000ms` minimum) -> `ALL_RED`
  2. `ALL_RED` (`2000ms` minimum) + `actual_signal === 'ALL_RED'` confirmed + `pending_command_id === null` -> sets `all_red_clearance_verified = true` and issues `EW_GREEN` command (`desired_signal = 'EW_GREEN'`, `phase` remains `ALL_RED`).
  3. Exact matching `command_id` `ACK` received while `ONLINE` and not `FAIL_SAFE` -> updates `actual_signal = 'EW_GREEN'` and `phase = 'EW_GREEN'`.
- **Priority Hierarchy:** `FAIL_SAFE / SAFETY INTERLOCK > EMERGENCY > MANUAL > AUTO`.
- **ACK Fault Handling:** Any `NACK`, `OFFLINE`, or `ACK_TIMEOUT` (`3000ms` default) clears pending green requests, forces `mode = 'FAIL_SAFE'`, sets `desired_signal = 'ALL_RED'`, and blocks all new `GREEN` transitions until explicit recovery (`/controller/recover`) + fresh `ALL_RED` verification.

### Deterministic Scoring Formula

Implemented in `backend/src/domain/scheduler.js`:

```text
If queue <= 0:
  score = 0

If queue > 0:
  waitMs  = isCurrentlyGreen ? 0 : max(0, now - wait_since)
  waitSec = waitMs / 1000
  starved = (!isCurrentlyGreen) && (waitMs >= STARVATION_THRESHOLD_MS)   // default 20000ms

  score = (queue * 10) + (waitSec * 2) + (starved ? 1000 : 0)
```

- While `GREEN` in `AUTO` mode, a direction holds green for at least `MIN_GREEN_DURATION_MS` (`5000ms`) unless preempted by `EMERGENCY`, `MANUAL`, or fault.
- After `MIN_GREEN_DURATION_MS`, if the opposite lane is `starved` (and current is not), or has a strictly higher `score`, or current queue is empty while opposite has traffic, a safe `YELLOW -> ALL_RED` switch starts.
- Exact score ties from `ALL_RED` break deterministically by alternating away from `last_green_direction` (default `NS`).

---

## Crash Recovery Protocol

Implemented in `backend/src/domain/recovery.js` and invoked automatically on server startup via `TrafficRepository.recoverAllJunctions` before the HTTP server accepts requests:

1. **Interrupted Transitions -> Conservative `FAIL_SAFE`:** If a junction crashed during `NS_YELLOW` or `EW_YELLOW`, had a `pending_command_id`, had `desired_signal !== actual_signal`, or was in `ALL_RED` with `desired_signal` requesting `GREEN`, recovery:
   - Marks pending `controller_commands` as `SUPERSEDED`.
   - Sets `phase = 'ALL_RED'`, `desired_signal = 'ALL_RED'`, `mode = 'FAIL_SAFE'`, `controller_status = 'DEGRADED'` (if previously `ONLINE`), and `all_red_clearance_verified = false`.
   - Logs `CRASH_RECOVERY_FAIL_SAFE` to `audit_logs`.
   - Never auto-resumes an interrupted `GREEN` transition; operator recovery (`/controller/recover`) + fresh `ALL_RED` ACK + `2s` clearance is required.
2. **Steady `GREEN` on Restart:** Drops conservatively to `phase = 'ALL_RED'`, `desired_signal = 'ALL_RED'`, `all_red_clearance_verified = false`, dispatches a fresh `ALL_RED` verification command, and schedules the `2000ms` `ALL_RED` clearance timer (`CRASH_RECOVERY_CONSERVATIVE_ALL_RED`).
3. **Steady `ALL_RED` / Existing `FAIL_SAFE`:** Resets `all_red_started_at = now` and `all_red_clearance_verified = false` so a fresh `2s` clearance window applies (`CRASH_RECOVERY_VERIFIED_ALL_RED`).
4. **Preserved State:** `ns_queue`, `ew_queue`, wait timestamps, `last_sequence_no`, `processed_events`, and `audit_logs` remain intact across restarts.

---

## Assumptions / Questions / Requirement Issues

1. **Original PDF vs. Guide File:** The workspace contained `assessment.md` (the assessment summary guide) rather than the original assessment PDF. Exact endpoint URLs, JSON property names, and default constants were designed cleanly to satisfy every rule described in `assessment.md`.
2. **Configurable Threshold Defaults:** `assessment.md` specifies `5s YELLOW` and `2s ALL_RED`, while `MIN_GREEN_DURATION_MS` (`5000ms`), `ACK_TIMEOUT_MS` (`3000ms`), `STARVATION_THRESHOLD_MS` (`20000ms`), and scoring weights (`10`, `2`, `1000`) are configurable defaults documented here.
3. **Clearance Underflow Policy:** When a valid `CLEARANCE` event specifies a count larger than the current queue, the engine clamps the queue at `0` (`Math.max(0, queue - count)`), records `underflow_prevented: true` in both the API response and `audit_logs`, and enforces `CHECK (ns_queue >= 0)` / `CHECK (ew_queue >= 0)` in SQLite. Invalid payloads (`count <= 0`) are rejected with `400`.
4. **Single-Process Deployment:** The `JunctionQueue` Promise mutex serializes per-junction operations within a single Node.js process (consistent with local SQLite file persistence). Multi-process horizontal scaling would require an external distributed lock and shared database.
5. **No Authentication:** Omitted intentionally as `assessment.md` specifies a local simulation console without multi-user auth requirements.

---

## Implementation Status & Next Steps

### Implemented & Verified
- **Automated Tests:** 18/18 tests passed, covering domain logic, SQLite persistence, API integration, concurrency, and recovery.
- Pure domain engine (`constants`, `validator`, `scheduler`, `engine`, `recovery`) with automated domain logic coverage.
- `node:sqlite` persistence layer with automatic schema initialization, `BEGIN IMMEDIATE` transactions, `event_id` deduplication, `controller_commands` tracking, and append-only `audit_logs` (verified by SQLite persistence test).
- Per-junction `JunctionQueue` FIFO serialization, non-blocking timers, `SimulatedControllerAdapter` (`AUTO_ACK`, `MANUAL_ACK`, `FORCE_NACK`, `OFFLINE`, `DELAYED_ACK`), and all 12 Express REST API endpoints (covered by the automated test suite).
- React + Vite operator dashboard with live polling, junction creation/switching, desired vs. actual signal display, emergency/manual/fault/ACK controls, 1-click 5-request concurrent stress test, and filterable audit history (verified with `oxlint`, `vite build`, and live browser testing).
- API documentation (`docs/api-reference.md`), Postman collection (`docs/postman_collection.json`), and `.gitignore`.

### Partially Implemented / Simulation-Only Scope
- **Controller Hardware I/O:** Simulated in-process via `SimulatedControllerAdapter` (`AUTO_ACK`, `MANUAL_ACK`, `FORCE_NACK`, `OFFLINE`, `DELAYED_ACK`); no physical serial/Modbus/GPIO PLC driver.
- **Polling Instead of WebSockets/SSE:** Dashboard uses `750ms` HTTP polling as planned for simplicity and reliability.

### Not Implemented
- User authentication / RBAC.
- Multi-node distributed locking.

### Next Steps
- Create a GitHub repository, push the committed codebase (excluding `node_modules` and runtime `.db` files), and submit the repository link.
- Optional future enhancement: add WebSocket/SSE push updates and role-based operator authentication if moving beyond local simulation.

---

## AI / Tool Usage

This project was developed with assistance from the **Antigravity AI coding assistant**:
- Used to analyze `assessment.md`, design the separated 5-layer architecture, implement backend domain/DB/runtime/API modules and React dashboard components, write automated tests, and draft API/README documentation.
- All code was verified locally via Node.js `node --test` (`18/18` passing tests), `oxlint`, `vite build`, and live browser verification against the running Express + SQLite backend.

