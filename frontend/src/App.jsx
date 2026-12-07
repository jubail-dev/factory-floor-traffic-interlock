import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { apiClient } from './api/client.js';
import { AuditLogPanel } from './components/AuditLogPanel.jsx';
import { ControlPanel } from './components/ControlPanel.jsx';
import { IntersectionView } from './components/IntersectionView.jsx';
import { JunctionBar } from './components/JunctionBar.jsx';

const POLL_INTERVAL_MS = 750;

export function App() {
  const [health, setHealth] = useState(null);
  const [junctions, setJunctions] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditFilters, setAuditFilters] = useState({
    event_type: '',
    direction: '',
    mode: '',
  });
  const [pollingEnabled, setPollingEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [stressRunning, setStressRunning] = useState(false);
  const [stressResult, setStressResult] = useState(null);
  const [polledAt, setPolledAt] = useState(0);
  const [banner, setBanner] = useState(null); // { type: 'success' | 'error', text: string }

  const seqCounterRef = useRef({});
  const pollInFlightRef = useRef(false);

  const nextSequenceFor = useCallback(
    (junctionId, currentLastSeq = 0) => {
      const prev = seqCounterRef.current[junctionId] || 0;
      const next = Math.max(prev, currentLastSeq) + 1;
      seqCounterRef.current[junctionId] = next;
      return next;
    },
    []
  );

  const makeEventId = (prefix) =>
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const refreshData = useCallback(
    async (targetId = selectedId, filters = auditFilters) => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const [healthRes, listRes] = await Promise.all([
          apiClient.getHealth(),
          apiClient.listJunctions(),
        ]);
        setHealth(healthRes);
        setPolledAt(healthRes.timestamp || Date.now());
        const list = listRes.junctions || [];
        setJunctions(list);

        const activeId =
          targetId && list.some((j) => j.id === targetId)
            ? targetId
            : list[0]?.id || '';

        if (activeId !== selectedId) {
          setSelectedId(activeId);
        }

        if (activeId) {
          const [detailRes, auditRes] = await Promise.all([
            apiClient.getJunctionDetails(activeId),
            apiClient.queryAuditLogs(activeId, { ...filters, limit: 80 }),
          ]);
          setDetails(detailRes);
          setAuditLogs(auditRes.logs || []);
        } else {
          setDetails(null);
          setAuditLogs([]);
        }
      } catch (err) {
        setHealth(null);
        setBanner({ type: 'error', text: `${err.code || 'ERROR'}: ${err.message}` });
      } finally {
        pollInFlightRef.current = false;
      }
    },
    [selectedId, auditFilters]
  );

  useEffect(() => {
    const initialTimer = setTimeout(() => {
      refreshData();
    }, 0);
    return () => clearTimeout(initialTimer);
  }, [refreshData]);

  useEffect(() => {
    if (!pollingEnabled) return undefined;
    const id = setInterval(() => {
      refreshData();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [pollingEnabled, refreshData]);

  const runAction = async (successMessage, actionFn, targetIdAfter) => {
    setBusy(true);
    try {
      const result = await actionFn();
      if (successMessage) {
        setBanner({ type: 'success', text: successMessage });
      }
      await refreshData(targetIdAfter ?? selectedId, auditFilters);
      return result;
    } catch (err) {
      setBanner({ type: 'error', text: `${err.code || 'ERROR'}: ${err.message}` });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleCreateJunction = async (payload) => {
    const res = await runAction(
      `Junction "${payload.id}" created.`,
      () => apiClient.createJunction(payload),
      payload.id
    );
    if (res?.junction?.id) {
      setSelectedId(res.junction.id);
      setStressResult(null);
      return true;
    }
    return false;
  };

  const handleSelectJunction = (id) => {
    setSelectedId(id);
    setStressResult(null);
    refreshData(id, auditFilters);
  };

  const handleTelemetry = (type, direction, count) => {
    if (!details?.junction) return;
    const jId = details.junction.id;
    const seq = nextSequenceFor(jId, details.junction.last_sequence_no);
    runAction(
      `${type} (${direction} x${count}) processed.`,
      () =>
        apiClient.submitTelemetry(jId, {
          event_id: makeEventId('tel'),
          sequence_no: seq,
          type,
          direction,
          count,
        })
    );
  };

  const handleEmergency = (direction, active) => {
    if (!details?.junction) return;
    const jId = details.junction.id;
    const seq = nextSequenceFor(jId, details.junction.last_sequence_no);
    runAction(
      active ? `Emergency activated on ${direction}.` : `Emergency cleared.`,
      () =>
        apiClient.submitEmergency(jId, {
          event_id: makeEventId('emg'),
          sequence_no: seq,
          direction,
          active,
        })
    );
  };

  const handleManual = (direction, duration_sec) => {
    if (!details?.junction) return;
    const jId = details.junction.id;
    runAction(`Manual override requested for ${direction} (${duration_sec}s).`, () =>
      apiClient.activateManual(jId, {
        direction,
        duration_sec,
        reason: 'Operator Dashboard override',
      })
    );
  };

  const handleReturnToAuto = () => {
    if (!details?.junction) return;
    runAction('Returned to AUTO mode.', () => apiClient.returnToAuto(details.junction.id));
  };

  const handleControllerConfig = (sim_mode, delay_ms) => {
    if (!details?.junction) return;
    runAction(`Controller mode set to ${sim_mode}.`, () =>
      apiClient.updateControllerConfig(details.junction.id, { sim_mode, delay_ms })
    );
  };

  const handleControllerAck = (command_id, status) => {
    if (!details?.junction) return;
    runAction(null, async () => {
      const res = await apiClient.submitControllerAck(details.junction.id, {
        command_id,
        status,
      });
      if (!res.matched) {
        setBanner({
          type: 'error',
          text: `Ignored (${res.reason || 'UNMATCHED'}): actual_signal remained ${res.junction.actual_signal}`,
        });
      } else {
        setBanner({
          type: 'success',
          text: `Controller ${status} matched ${command_id}; actual_signal is now ${res.junction.actual_signal}.`,
        });
      }
      return res;
    });
  };

  const handleControllerRecover = () => {
    if (!details?.junction) return;
    runAction(
      'Controller recovery initiated; verifying ALL_RED clearance before granting GREEN.',
      () => apiClient.recoverController(details.junction.id)
    );
  };

  const handleRunStressTest = async () => {
    if (!details?.junction) return;
    const jId = details.junction.id;
    const baseSeq = Math.max(seqCounterRef.current[jId] || 0, details.junction.last_sequence_no);
    seqCounterRef.current[jId] = baseSeq + 5;

    const dupEventId = makeEventId('stress-dup');
    const requests = [
      {
        label: 'Req 1: NS Arrival (+2)',
        body: {
          event_id: makeEventId('stress'),
          sequence_no: baseSeq + 1,
          type: 'ARRIVAL',
          direction: 'NS',
          count: 2,
        },
      },
      {
        label: 'Req 2: EW Arrival (+2)',
        body: {
          event_id: dupEventId,
          sequence_no: baseSeq + 2,
          type: 'ARRIVAL',
          direction: 'EW',
          count: 2,
        },
      },
      {
        label: 'Req 3: Duplicate event_id (EW +5)',
        body: {
          event_id: dupEventId,
          sequence_no: baseSeq + 3,
          type: 'ARRIVAL',
          direction: 'EW',
          count: 5,
        },
      },
      {
        label: 'Req 4: NS Clearance (-1)',
        body: {
          event_id: makeEventId('stress'),
          sequence_no: baseSeq + 4,
          type: 'CLEARANCE',
          direction: 'NS',
          count: 1,
        },
      },
      {
        label: 'Req 5: EW Arrival (+1)',
        body: {
          event_id: makeEventId('stress'),
          sequence_no: baseSeq + 5,
          type: 'ARRIVAL',
          direction: 'EW',
          count: 1,
        },
      },
    ];

    setStressRunning(true);
    try {
      const settled = await Promise.all(
        requests.map(async (req) => {
          try {
            const res = await apiClient.submitTelemetry(jId, req.body);
            const outcome = res.duplicate
              ? 'DUPLICATE_IGNORED'
              : res.stale
                ? 'STALE_SEQUENCE_IGNORED'
                : 'ACCEPTED';
            return { label: req.label, outcome, ok: true };
          } catch (err) {
            return { label: req.label, outcome: `ERROR (${err.message})`, ok: false };
          }
        })
      );

      const summary = {
        total: settled.length,
        accepted: settled.filter((s) => s.outcome === 'ACCEPTED').length,
        duplicates: settled.filter((s) => s.outcome === 'DUPLICATE_IGNORED').length,
        stale: settled.filter((s) => s.outcome === 'STALE_SEQUENCE_IGNORED').length,
        errors: settled.filter((s) => !s.ok).length,
        items: settled,
      };
      setStressResult(summary);
      setBanner({
        type: 'success',
        text: `Stress test finished: ${summary.accepted} accepted, ${summary.duplicates} duplicate(s) ignored, ${summary.stale} stale, ${summary.errors} error(s).`,
      });
      await refreshData(jId, auditFilters);
    } finally {
      setStressRunning(false);
    }
  };

  const handleFiltersChange = (nextFilters) => {
    setAuditFilters(nextFilters);
    if (selectedId) {
      refreshData(selectedId, nextFilters);
    }
  };

  return (
    <div className="app-shell">
      <JunctionBar
        health={health}
        junctions={junctions}
        selectedId={selectedId}
        onSelectJunction={handleSelectJunction}
        onCreateJunction={handleCreateJunction}
        onRefresh={() => refreshData(selectedId, auditFilters)}
        pollingEnabled={pollingEnabled}
        onTogglePolling={() => setPollingEnabled((v) => !v)}
        busy={busy}
      />

      {banner && (
        <div className={`toast-banner toast-${banner.type}`} role="status">
          <div className="toast-content">
            {banner.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {junctions.length === 0 ? (
        <main className="main-empty">
          <section className="card empty-state">
            <h2>Welcome to the Factory Traffic Control Console</h2>
            <p>
              No junctions exist in the SQLite database yet. Create one above or click below to
              initialize <code>bay-1</code>.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => handleCreateJunction({ id: 'bay-1', name: 'Main Factory Bay 1' })}
            >
              Create Default Junction (bay-1)
            </button>
          </section>
        </main>
      ) : (
        <main className="dashboard-grid">
          <div className="left-column">
            <IntersectionView
              junction={details?.junction}
              scores={details?.scores}
              commands={details?.commands}
              now={polledAt}
            />
            <AuditLogPanel
              junctionId={selectedId}
              logs={auditLogs}
              filters={auditFilters}
              onFiltersChange={handleFiltersChange}
              onRefresh={() => refreshData(selectedId, auditFilters)}
              busy={busy}
            />
          </div>

          <ControlPanel
            key={details?.junction?.id || 'none'}
            junction={details?.junction}
            busy={busy}
            stressRunning={stressRunning}
            stressResult={stressResult}
            onTelemetry={handleTelemetry}
            onEmergency={handleEmergency}
            onManual={handleManual}
            onReturnToAuto={handleReturnToAuto}
            onControllerConfig={handleControllerConfig}
            onControllerAck={handleControllerAck}
            onControllerRecover={handleControllerRecover}
            onRunStressTest={handleRunStressTest}
          />
        </main>
      )}
    </div>
  );
}

export default App;
