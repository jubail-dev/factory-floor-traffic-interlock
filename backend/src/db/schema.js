export function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS junctions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phase TEXT NOT NULL,
      desired_signal TEXT NOT NULL,
      actual_signal TEXT NOT NULL,
      mode TEXT NOT NULL,
      ns_queue INTEGER NOT NULL DEFAULT 0 CHECK (ns_queue >= 0),
      ew_queue INTEGER NOT NULL DEFAULT 0 CHECK (ew_queue >= 0),
      ns_wait_since INTEGER,
      ew_wait_since INTEGER,
      phase_started_at INTEGER NOT NULL,
      all_red_started_at INTEGER NOT NULL,
      all_red_clearance_verified INTEGER NOT NULL DEFAULT 0 CHECK (all_red_clearance_verified IN (0, 1)),
      green_direction TEXT,
      last_green_direction TEXT,
      target_direction TEXT,
      emergency_direction TEXT,
      manual_direction TEXT,
      manual_expires_at INTEGER,
      last_sequence_no INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence_no >= 0),
      controller_status TEXT NOT NULL,
      controller_sim_mode TEXT NOT NULL DEFAULT 'AUTO_ACK',
      controller_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (controller_delay_ms >= 0),
      command_seq INTEGER NOT NULL DEFAULT 0 CHECK (command_seq >= 0),
      pending_command_id TEXT,
      pending_command_signal TEXT,
      pending_command_sent_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS processed_events (
      junction_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      sequence_no INTEGER,
      event_type TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (junction_id, event_id),
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS controller_commands (
      command_id TEXT PRIMARY KEY,
      junction_id TEXT NOT NULL,
      target_signal TEXT NOT NULL,
      status TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      resolved_at INTEGER,
      detail TEXT,
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_controller_commands_junction_status
      ON controller_commands (junction_id, status);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      junction_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      direction TEXT,
      mode TEXT NOT NULL,
      previous_phase TEXT,
      new_phase TEXT,
      desired_signal TEXT,
      actual_signal TEXT,
      details TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_junction_created
      ON audit_logs (junction_id, id DESC);

    CREATE INDEX IF NOT EXISTS idx_audit_logs_filters
      ON audit_logs (junction_id, event_type, direction, mode);
  `);
}
