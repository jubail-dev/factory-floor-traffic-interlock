import { useState } from 'react';
import { Activity, Pause, Play, Plus, RefreshCw } from 'lucide-react';

export function JunctionBar({
  health,
  junctions,
  selectedId,
  onSelectJunction,
  onCreateJunction,
  onRefresh,
  pollingEnabled,
  onTogglePolling,
  busy,
}) {
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!newId.trim()) return;
    const created = await onCreateJunction({
      id: newId.trim(),
      name: newName.trim() || newId.trim(),
    });
    if (created) {
      setNewId('');
      setNewName('');
    }
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <Activity size={22} className="brand-icon" />
          <div>
            <h1>Factory Traffic &amp; Bay Interlock Console</h1>
            <p className="subtitle">
              Real-time Safety Interlock • 5s Yellow → 2s All-Red → Verified ACK
            </p>
          </div>
        </div>
        <div className="health-pill" data-ok={health?.status === 'ok'}>
          <span className="dot" />
          <span>
            {health?.status === 'ok'
              ? `Backend & SQLite OK (ACK timeout ${health.config?.ack_timeout_ms ?? 3000}ms)`
              : 'Backend Disconnected'}
          </span>
        </div>
      </div>

      <div className="topbar-controls">
        <div className="junction-select-group">
          <label htmlFor="junction-select">Active Junction</label>
          <select
            id="junction-select"
            value={selectedId || ''}
            onChange={(e) => onSelectJunction(e.target.value)}
            disabled={junctions.length === 0}
          >
            {junctions.length === 0 ? (
              <option value="">No junctions yet</option>
            ) : (
              junctions.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name} ({j.id}) — {j.phase} [{j.mode}]
                </option>
              ))
            )}
          </select>
        </div>

        <form className="create-junction-form" onSubmit={handleSubmit}>
          <input
            type="text"
            placeholder="New ID (e.g. bay-2)"
            value={newId}
            onChange={(e) => setNewId(e.target.value)}
            disabled={busy}
            aria-label="New junction ID"
          />
          <input
            type="text"
            placeholder="Name (optional)"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            disabled={busy}
            aria-label="New junction name"
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !newId.trim()}>
            <Plus size={16} />
            <span>Create</span>
          </button>
        </form>

        <div className="polling-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onTogglePolling}
            title={pollingEnabled ? 'Pause live polling' : 'Resume live polling'}
          >
            {pollingEnabled ? <Pause size={15} /> : <Play size={15} />}
            <span>{pollingEnabled ? 'Polling ON' : 'Polling PAUSED'}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onRefresh}
            disabled={busy}
            title="Refresh now"
          >
            <RefreshCw size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>
    </header>
  );
}
