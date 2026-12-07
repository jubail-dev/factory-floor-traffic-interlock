const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK_ERROR', payload = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function request(path, options = {}) {
  const url = `${API_BASE}${path}`;
  const hasBody = options.body !== undefined;

  let response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET',
      headers: hasBody ? { 'Content-Type': 'application/json', ...options.headers } : options.headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    throw new ApiError(err.message || 'Unable to reach backend API.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const errMsg =
      data?.error?.message || `Request failed with status ${response.status}`;
    const errCode = data?.error?.code || `HTTP_${response.status}`;
    throw new ApiError(errMsg, {
      status: response.status,
      code: errCode,
      payload: data,
    });
  }

  return data;
}

export const apiClient = {
  getHealth() {
    return request('/api/health');
  },

  listJunctions() {
    return request('/api/junctions');
  },

  createJunction(payload) {
    return request('/api/junctions', { method: 'POST', body: payload });
  },

  getJunctionDetails(junctionId) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}`);
  },

  submitTelemetry(junctionId, payload) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/events`, {
      method: 'POST',
      body: payload,
    });
  },

  submitEmergency(junctionId, payload) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/emergency`, {
      method: 'POST',
      body: payload,
    });
  },

  activateManual(junctionId, payload) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/manual`, {
      method: 'POST',
      body: payload,
    });
  },

  returnToAuto(junctionId) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/auto`, {
      method: 'POST',
      body: {},
    });
  },

  updateControllerConfig(junctionId, payload) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/controller/config`, {
      method: 'POST',
      body: payload,
    });
  },

  submitControllerAck(junctionId, payload) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/controller/ack`, {
      method: 'POST',
      body: payload,
    });
  },

  recoverController(junctionId) {
    return request(`/api/junctions/${encodeURIComponent(junctionId)}/controller/recover`, {
      method: 'POST',
      body: {},
    });
  },

  queryAuditLogs(junctionId, filters = {}) {
    const params = new URLSearchParams();
    if (filters.event_type) params.set('event_type', filters.event_type);
    if (filters.direction) params.set('direction', filters.direction);
    if (filters.mode) params.set('mode', filters.mode);
    if (filters.limit) params.set('limit', String(filters.limit));
    const qs = params.toString();
    return request(
      `/api/junctions/${encodeURIComponent(junctionId)}/audit${qs ? `?${qs}` : ''}`
    );
  },
};
