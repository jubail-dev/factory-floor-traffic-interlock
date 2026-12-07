import { AlertTriangle, CheckCircle2, Clock, Cpu, ShieldAlert, Siren } from 'lucide-react';

/**
 * Defensive UI safety resolver:
 * Never permits both NS and EW to render GREEN simultaneously, even if
 * corrupted or conflicting state were ever observed. Forces safe RED on FAIL_SAFE.
 */
function resolveSafeVisualLights(junction) {
  if (!junction) {
    return { ns: 'RED', ew: 'RED', unsafeConflict: false, failSafe: false };
  }

  const isFailSafe =
    junction.mode === 'FAIL_SAFE' ||
    junction.mode === 'DEGRADED' ||
    junction.controller_status === 'OFFLINE' ||
    junction.controller_status === 'DEGRADED' ||
    junction.controller_status === 'FAIL_SAFE';

  const sig = junction.actual_signal;
  const isNsGreen = sig === 'NS_GREEN';
  const isEwGreen = sig === 'EW_GREEN';

  // Defensive guard: never allow simultaneous green in UI
  if (isNsGreen && isEwGreen) {
    return { ns: 'RED', ew: 'RED', unsafeConflict: true, failSafe: true };
  }

  if (isFailSafe && (isNsGreen || isEwGreen)) {
    return { ns: 'RED', ew: 'RED', unsafeConflict: true, failSafe: true };
  }

  let ns = 'RED';
  let ew = 'RED';

  if (sig === 'NS_GREEN') ns = 'GREEN';
  else if (sig === 'NS_YELLOW') ns = 'YELLOW';

  if (sig === 'EW_GREEN') ew = 'GREEN';
  else if (sig === 'EW_YELLOW') ew = 'YELLOW';

  // Final strict invariant check
  if (ns === 'GREEN' && ew === 'GREEN') {
    return { ns: 'RED', ew: 'RED', unsafeConflict: true, failSafe: true };
  }

  return { ns, ew, unsafeConflict: false, failSafe: isFailSafe };
}

function SignalBeacon({ label, light }) {
  return (
    <div className="beacon" data-light={light}>
      <span className="beacon-label">{label}</span>
      <div className="beacon-lights">
        <span className={`lamp red ${light === 'RED' ? 'active' : ''}`} />
        <span className={`lamp yellow ${light === 'YELLOW' ? 'active' : ''}`} />
        <span className={`lamp green ${light === 'GREEN' ? 'active' : ''}`} />
      </div>
      <span className="beacon-text">{light}</span>
    </div>
  );
}

export function IntersectionView({ junction, scores, commands, now }) {
  if (!junction) {
    return (
      <section className="card empty-state">
        <h2>No Junction Selected</h2>
        <p>Create a junction (for example, <code>bay-1</code>) in the top bar to begin monitoring.</p>
      </section>
    );
  }

  const lights = resolveSafeVisualLights(junction);
  const signalMismatch = junction.desired_signal !== junction.actual_signal;
  const referenceNow = now || junction.updated_at || 0;
  const manualRemainingSec =
    junction.manual_expires_at && junction.mode === 'MANUAL'
      ? Math.max(0, Math.ceil((junction.manual_expires_at - referenceNow) / 1000))
      : null;

  return (
    <section className="card intersection-section">
      <div className="section-header">
        <div>
          <h2>
            {junction.name} <span className="muted-tag">({junction.id})</span>
          </h2>
          <p className="muted-text">
            Last seq: <strong>{junction.last_sequence_no}</strong> • Clearance Verified:{' '}
            <strong>{junction.all_red_clearance_verified ? 'YES' : 'NO'}</strong>
          </p>
        </div>

        <div className="badge-row">
          <span className={`mode-badge mode-${junction.mode}`}>
            {junction.mode === 'EMERGENCY' && <Siren size={14} />}
            {junction.mode === 'FAIL_SAFE' && <ShieldAlert size={14} />}
            <span>MODE: {junction.mode}</span>
          </span>
          <span className={`ctrl-badge ctrl-${junction.controller_status}`}>
            <Cpu size={14} />
            <span>CTRL: {junction.controller_status} ({junction.controller_sim_mode})</span>
          </span>
        </div>
      </div>

      {lights.failSafe && (
        <div className="failsafe-banner" role="alert">
          <ShieldAlert size={20} />
          <div>
            <strong>FAIL_SAFE INTERLOCK ACTIVE</strong> —{' '}
            {lights.unsafeConflict
              ? 'Unsafe or conflicting signal reported; visual interface locked to safe ALL_RED.'
              : `Controller status is ${junction.controller_status}. No new GREEN allowed until recovered and ALL_RED clearance is verified.`}
          </div>
        </div>
      )}

      {junction.emergency_direction && (
        <div className="emergency-banner" role="status">
          <Siren size={18} />
          <span>
            EMERGENCY PREEMPTION ACTIVE for <strong>{junction.emergency_direction}</strong> lane
            (follows safe YELLOW → ALL_RED clearance).
          </span>
        </div>
      )}

      {/* Desired vs Actual Signal Comparison */}
      <div className="signal-compare-grid">
        <div className="signal-box">
          <span className="signal-box-label">Desired Signal (Engine Intent)</span>
          <strong className={`signal-value sig-${junction.desired_signal}`}>
            {junction.desired_signal}
          </strong>
        </div>

        <div className="signal-box" data-mismatch={signalMismatch}>
          <span className="signal-box-label">
            Actual Signal (Controller Confirmed)
            {signalMismatch ? ' — AWAITING ACK' : ' — IN SYNC'}
          </span>
          <strong className={`signal-value sig-${junction.actual_signal}`}>
            {junction.actual_signal}
          </strong>
        </div>

        <div className="signal-box">
          <span className="signal-box-label">Current Phase</span>
          <strong className={`signal-value sig-${junction.phase}`}>{junction.phase}</strong>
        </div>

        <div className="signal-box">
          <span className="signal-box-label">Pending Command</span>
          {junction.pending_command_id ? (
            <div className="pending-cmd-info">
              <code>{junction.pending_command_id}</code>
              <span>→ {junction.pending_command_signal}</span>
            </div>
          ) : (
            <span className="muted-text">None (idle)</span>
          )}
        </div>
      </div>

      {/* Visual NS / EW Intersection Diagram */}
      <div className="intersection-diagram">
        <div className="arm arm-north">
          <SignalBeacon label="NORTH (NS)" light={lights.ns} />
          <div className="lane-queue">
            <span>NS Queue</span>
            <strong>{junction.ns_queue}</strong>
          </div>
        </div>

        <div className="middle-row">
          <div className="arm arm-west">
            <SignalBeacon label="WEST (EW)" light={lights.ew} />
            <div className="lane-queue">
              <span>EW Queue</span>
              <strong>{junction.ew_queue}</strong>
            </div>
          </div>

          <div className="intersection-core" data-failsafe={lights.failSafe}>
            <div className="core-phase">{junction.phase}</div>
            <div className="core-sub">
              {lights.failSafe
                ? 'SAFE LOCK: ALL_RED'
                : signalMismatch
                  ? `Desired: ${junction.desired_signal}`
                  : 'Interlock Verified'}
            </div>
            {manualRemainingSec !== null && (
              <div className="core-timer">
                <Clock size={12} /> Manual expires in {manualRemainingSec}s
              </div>
            )}
          </div>

          <div className="arm arm-east">
            <SignalBeacon label="EAST (EW)" light={lights.ew} />
            <div className="lane-queue">
              <span>EW Queue</span>
              <strong>{junction.ew_queue}</strong>
            </div>
          </div>
        </div>

        <div className="arm arm-south">
          <SignalBeacon label="SOUTH (NS)" light={lights.ns} />
          <div className="lane-queue">
            <span>NS Queue</span>
            <strong>{junction.ns_queue}</strong>
          </div>
        </div>
      </div>

      {/* Deterministic Scheduler Scores */}
      {scores && (
        <div className="scores-grid">
          <div className="score-card">
            <div className="score-title">NS Scheduling Metrics</div>
            <div className="score-metrics">
              <span>Queue: <strong>{scores.ns.queue}</strong></span>
              <span>Wait: <strong>{scores.ns.waitSec.toFixed(1)}s</strong></span>
              <span>Score: <strong>{scores.ns.score}</strong></span>
              <span className={scores.ns.starved ? 'starved-tag' : ''}>
                {scores.ns.starved ? (
                  <>
                    <AlertTriangle size={13} /> STARVED
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={13} /> Normal
                  </>
                )}
              </span>
            </div>
          </div>

          <div className="score-card">
            <div className="score-title">EW Scheduling Metrics</div>
            <div className="score-metrics">
              <span>Queue: <strong>{scores.ew.queue}</strong></span>
              <span>Wait: <strong>{scores.ew.waitSec.toFixed(1)}s</strong></span>
              <span>Score: <strong>{scores.ew.score}</strong></span>
              <span className={scores.ew.starved ? 'starved-tag' : ''}>
                {scores.ew.starved ? (
                  <>
                    <AlertTriangle size={13} /> STARVED
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={13} /> Normal
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Recent Controller Commands */}
      {Array.isArray(commands) && commands.length > 0 && (
        <div className="commands-mini">
          <h3>Recent Controller Commands</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Command ID</th>
                  <th>Target</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {commands.slice(0, 6).map((cmd) => (
                  <tr key={cmd.command_id}>
                    <td><code>{cmd.command_id}</code></td>
                    <td>{cmd.target_signal}</td>
                    <td>
                      <span className={`cmd-status cmd-${cmd.status}`}>{cmd.status}</span>
                    </td>
                    <td>{cmd.detail || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
