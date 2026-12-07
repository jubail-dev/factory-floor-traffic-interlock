import { useState } from 'react';
import { Filter, RefreshCw, Terminal } from 'lucide-react';

const EVENT_TYPE_OPTIONS = [
  '',
  'JUNCTION_CREATED',
  'VEHICLE_ARRIVAL',
  'VEHICLE_CLEARANCE',
  'DUPLICATE_EVENT_IGNORED',
  'STALE_SEQUENCE_IGNORED',
  'PHASE_TRANSITION_YELLOW',
  'PHASE_TRANSITION_ALL_RED',
  'GREEN_COMMAND_ISSUED',
  'CONTROLLER_ACK',
  'CONTROLLER_ACK_GREEN_CONFIRMED',
  'STALE_OR_LATE_ACK_IGNORED',
  'CONTROLLER_NACK',
  'CONTROLLER_ACK_TIMEOUT',
  'CONTROLLER_OFFLINE',
  'CONTROLLER_RECOVERED',
  'FAIL_SAFE_ENTERED',
  'EMERGENCY_ACTIVATED',
  'EMERGENCY_CLEARED',
  'MANUAL_OVERRIDE_ACTIVATED',
  'MANUAL_OVERRIDE_EXPIRED',
  'RETURN_TO_AUTO',
  'CRASH_RECOVERY_FAIL_SAFE',
];

export function AuditLogPanel({ junctionId, logs, filters, onFiltersChange, onRefresh, busy }) {
  const [localFilters, setLocalFilters] = useState(filters);

  const applyFilters = (next) => {
    setLocalFilters(next);
    onFiltersChange(next);
  };

  const resetFilters = () => {
    const empty = { event_type: '', direction: '', mode: '' };
    setLocalFilters(empty);
    onFiltersChange(empty);
  };

  return (
    <section className="card audit-section">
      <div className="section-header">
        <h3>
          <Terminal size={18} /> Append-Only Audit History{' '}
          {junctionId ? <span className="muted-tag">({logs.length} shown)</span> : null}
        </h3>

        <div className="audit-filters">
          <Filter size={15} className="muted-icon" />
          <select
            value={localFilters.event_type}
            onChange={(e) => applyFilters({ ...localFilters, event_type: e.target.value })}
            aria-label="Filter by event type"
          >
            <option value="">All Event Types</option>
            {EVENT_TYPE_OPTIONS.filter(Boolean).map((evt) => (
              <option key={evt} value={evt}>
                {evt}
              </option>
            ))}
          </select>

          <select
            value={localFilters.direction}
            onChange={(e) => applyFilters({ ...localFilters, direction: e.target.value })}
            aria-label="Filter by direction"
          >
            <option value="">All Directions</option>
            <option value="NS">NS</option>
            <option value="EW">EW</option>
            <option value="ALL">ALL</option>
          </select>

          <select
            value={localFilters.mode}
            onChange={(e) => applyFilters({ ...localFilters, mode: e.target.value })}
            aria-label="Filter by mode"
          >
            <option value="">All Modes</option>
            <option value="AUTO">AUTO</option>
            <option value="MANUAL">MANUAL</option>
            <option value="EMERGENCY">EMERGENCY</option>
            <option value="FAIL_SAFE">FAIL_SAFE</option>
            <option value="DEGRADED">DEGRADED</option>
          </select>

          <button type="button" className="btn btn-secondary" onClick={resetFilters}>
            Reset
          </button>
          <button type="button" className="btn btn-secondary" onClick={onRefresh} disabled={busy}>
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="table-wrap audit-table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Time</th>
              <th>Event Type</th>
              <th>Dir</th>
              <th>Mode</th>
              <th>Phase (Prev → New)</th>
              <th>Desired / Actual</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty-cell">
                  No audit records match the current filter.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr key={log.id}>
                  <td>{log.id}</td>
                  <td>{new Date(log.created_at).toLocaleTimeString()}</td>
                  <td>
                    <code className="evt-code">{log.event_type}</code>
                  </td>
                  <td>{log.direction || '—'}</td>
                  <td>
                    <span className={`mode-pill mode-${log.mode}`}>{log.mode}</span>
                  </td>
                  <td>
                    {log.previous_phase || '—'} → <strong>{log.new_phase || '—'}</strong>
                  </td>
                  <td>
                    {log.desired_signal} / <strong>{log.actual_signal}</strong>
                  </td>
                  <td className="details-cell">
                    {log.details ? <code>{JSON.stringify(log.details)}</code> : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
