import { useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpDown,
  CheckCircle2,
  Cpu,
  RotateCcw,
  ShieldAlert,
  Siren,
  WifiOff,
  Zap,
} from 'lucide-react';

export function ControlPanel({
  junction,
  busy,
  stressRunning,
  stressResult,
  onTelemetry,
  onEmergency,
  onManual,
  onReturnToAuto,
  onControllerConfig,
  onControllerAck,
  onControllerRecover,
  onRunStressTest,
}) {
  const [manualDir, setManualDir] = useState('NS');
  const [manualDuration, setManualDuration] = useState(30);
  const [simModeDraft, setSimModeDraft] = useState(null);
  const [delayDraft, setDelayDraft] = useState(null);
  const [customCmdDraft, setCustomCmdDraft] = useState(null);

  const simMode = simModeDraft ?? junction?.controller_sim_mode ?? 'AUTO_ACK';
  const delayMs = delayDraft ?? (junction?.controller_delay_ms || 3500);
  const customCmdId = customCmdDraft ?? (junction?.pending_command_id || '');

  const disabled = !junction || busy;
  const isManualAckMode = junction?.controller_sim_mode === 'MANUAL_ACK';

  return (
    <aside className="controls-column">
      {/* 1. Vehicle Telemetry */}
      <section className="card control-card">
        <h3>
          <ArrowUpDown size={17} /> Vehicle Telemetry (Arrival / Clearance)
        </h3>
        <div className="control-grid-2">
          <div className="lane-controls">
            <span className="lane-label">North–South (NS)</span>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => onTelemetry('ARRIVAL', 'NS', 1)}
              >
                +1 Arrival
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => onTelemetry('ARRIVAL', 'NS', 3)}
              >
                +3 Arrival
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={disabled}
                onClick={() => onTelemetry('CLEARANCE', 'NS', 1)}
              >
                -1 Clear
              </button>
            </div>
          </div>

          <div className="lane-controls">
            <span className="lane-label">East–West (EW)</span>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => onTelemetry('ARRIVAL', 'EW', 1)}
              >
                +1 Arrival
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={disabled}
                onClick={() => onTelemetry('ARRIVAL', 'EW', 3)}
              >
                +3 Arrival
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={disabled}
                onClick={() => onTelemetry('CLEARANCE', 'EW', 1)}
              >
                -1 Clear
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Emergency Preemption */}
      <section className="card control-card">
        <h3>
          <Siren size={17} /> Emergency Vehicle Preemption
        </h3>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled}
            onClick={() => onEmergency('NS', true)}
          >
            Emergency NS
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled}
            onClick={() => onEmergency('EW', true)}
          >
            Emergency EW
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled || !junction?.emergency_direction}
            onClick={() => onEmergency(junction?.emergency_direction || 'NS', false)}
          >
            Clear Emergency
          </button>
        </div>
      </section>

      {/* 3. Manual Override */}
      <section className="card control-card">
        <h3>
          <ArrowLeftRight size={17} /> Manual Direction Override
        </h3>
        <div className="inline-form">
          <select
            value={manualDir}
            onChange={(e) => setManualDir(e.target.value)}
            disabled={disabled}
            aria-label="Manual direction"
          >
            <option value="NS">NS Green</option>
            <option value="EW">EW Green</option>
          </select>
          <input
            type="number"
            min={1}
            max={3600}
            value={manualDuration}
            onChange={(e) => setManualDuration(Number(e.target.value) || 30)}
            disabled={disabled}
            aria-label="Manual duration seconds"
          />
          <span className="unit-text">sec</span>
          <button
            type="button"
            className="btn btn-warning"
            disabled={disabled}
            onClick={() => onManual(manualDir, manualDuration)}
          >
            Force Manual
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled || junction?.mode !== 'MANUAL'}
            onClick={onReturnToAuto}
          >
            <RotateCcw size={14} /> Return Auto
          </button>
        </div>
      </section>

      {/* 4. Controller Simulation & Faults */}
      <section className="card control-card">
        <h3>
          <Cpu size={17} /> Controller Simulation &amp; ACK Controls
        </h3>

        <div className="inline-form">
          <select
            value={simMode}
            onChange={(e) => setSimModeDraft(e.target.value)}
            disabled={disabled}
            aria-label="Controller simulation mode"
          >
            <option value="AUTO_ACK">AUTO_ACK (Normal)</option>
            <option value="MANUAL_ACK">MANUAL_ACK (Operator ACK/NACK)</option>
            <option value="FORCE_NACK">FORCE_NACK (Fault)</option>
            <option value="OFFLINE">OFFLINE (Disconnected)</option>
            <option value="DELAYED_ACK">DELAYED_ACK (Late / Timeout)</option>
          </select>

          {simMode === 'DELAYED_ACK' && (
            <>
              <input
                type="number"
                min={0}
                max={30000}
                step={100}
                value={delayMs}
                onChange={(e) => setDelayDraft(Number(e.target.value) || 0)}
                disabled={disabled}
                aria-label="Delay milliseconds"
              />
              <span className="unit-text">ms</span>
            </>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled}
            onClick={() => {
              onControllerConfig(simMode, delayMs);
              setSimModeDraft(null);
            }}
          >
            Apply Mode
          </button>
        </div>

        <div className="btn-row quick-faults">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled}
            onClick={() => onControllerConfig('OFFLINE', 0)}
          >
            <WifiOff size={14} /> Simulate Offline
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled}
            onClick={() => onControllerConfig('FORCE_NACK', 0)}
          >
            <ShieldAlert size={14} /> Simulate NACK
          </button>
          <button
            type="button"
            className="btn btn-success"
            disabled={disabled}
            onClick={onControllerRecover}
          >
            <CheckCircle2 size={14} /> Recover Controller
          </button>
        </div>

        {/* Pending Command ACK / NACK Box */}
        {(isManualAckMode || junction?.pending_command_id) && (
          <div className="manual-ack-box">
            <div className="manual-ack-header">
              <strong>Pending Command Control</strong>
              {junction?.pending_command_id ? (
                <span className="pending-pill">
                  <code>{junction.pending_command_id}</code> ({junction.pending_command_signal})
                </span>
              ) : (
                <span className="muted-text">No pending command right now</span>
              )}
            </div>
            <div className="inline-form">
              <input
                type="text"
                placeholder="command_id"
                value={customCmdId}
                onChange={(e) => setCustomCmdDraft(e.target.value)}
                disabled={disabled}
                aria-label="Command ID for manual ACK"
              />
              <button
                type="button"
                className="btn btn-success"
                disabled={disabled || !customCmdId.trim()}
                onClick={() => {
                  onControllerAck(customCmdId.trim(), 'ACK');
                  setCustomCmdDraft(null);
                }}
              >
                Send ACK
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={disabled || !customCmdId.trim()}
                onClick={() => {
                  onControllerAck(customCmdId.trim(), 'NACK');
                  setCustomCmdDraft(null);
                }}
              >
                Send NACK
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={disabled}
                onClick={() => onControllerAck('stale-cmd-9999', 'ACK')}
                title="Tests that mismatched or late command_id is safely ignored"
              >
                Send Stale ACK
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 5. One-Click Concurrent Stress Test */}
      <section className="card control-card">
        <h3>
          <Zap size={17} /> One-Click Concurrent Stress Test
        </h3>
        <p className="muted-text">
          Sends 5 rapid parallel API requests simultaneously (4 arrivals/clearances + 1 duplicate{' '}
          <code>event_id</code>) to verify per-junction serialization and idempotency.
        </p>
        <button
          type="button"
          className="btn btn-warning full-width"
          disabled={!junction || stressRunning}
          onClick={onRunStressTest}
        >
          <Zap size={16} />
          <span>{stressRunning ? 'Running 5 Concurrent Requests...' : 'Run Concurrent Stress Test (5 Requests)'}</span>
        </button>

        {stressResult && (
          <div className="stress-results">
            <div className="stress-summary">
              <span>Sent: <strong>{stressResult.total}</strong></span>
              <span>Accepted: <strong>{stressResult.accepted}</strong></span>
              <span>Duplicates: <strong>{stressResult.duplicates}</strong></span>
              <span>Stale Seq: <strong>{stressResult.stale}</strong></span>
              <span>Errors: <strong>{stressResult.errors}</strong></span>
            </div>
            <ul className="stress-list">
              {stressResult.items.map((item, idx) => (
                <li key={idx}>
                  <span>{item.label}</span>
                  <code>{item.outcome}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </aside>
  );
}
