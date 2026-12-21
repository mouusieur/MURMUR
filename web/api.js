const JSON_HEADERS = { 'Content-Type': 'application/json' };

function adminToken() {
  try {
    return localStorage.getItem('murmur.token') || '';
  } catch {
    return '';
  }
}

async function j(url, options = {}, retried = false) {
  const opts = { ...options };
  if (url.startsWith('/api/admin') || url.startsWith('/api/models')) {
    const token = adminToken();
    if (token) opts.headers = { ...(opts.headers || {}), 'X-Murmur-Admin': token };
  }
  const res = await fetch(url, opts);
  if (res.status === 401 && !retried) {
    const entered = typeof prompt === 'function' ? prompt('Ce monde est protégé : jeton admin (MURMUR_ADMIN_TOKEN) ?') : null;
    if (entered) {
      try {
        localStorage.setItem('murmur.token', entered.trim());
      } catch {
        /* ignore */
      }
      return j(url, options, true);
    }
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const post = (url, body) => j(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body || {}) });

export const api = {
  world: (admin = false) => j(`/api/world${admin ? '?admin=1' : ''}`),
  feed: (sub, sort, admin) => j(`/api/feed?sub=${encodeURIComponent(sub || '')}&sort=${sort || 'hot'}${admin ? '&admin=1' : ''}`),
  post: (id) => j(`/api/posts/${encodeURIComponent(id)}`),
  sub: (name, sort) => j(`/api/subs/${encodeURIComponent(name)}?sort=${sort || 'hot'}`),
  agent: (id) => j(`/api/agents/${encodeURIComponent(id)}`),
  threads: () => j('/api/threads'),
  events: (since) => j(`/api/events?since=${since || 0}`),
  models: () => j('/api/admin/models'),
  drafts: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    return j(`/api/admin/drafts?${q}`);
  },
  human: {
    post: (body) => post('/api/human/post', body),
    comment: (body) => post('/api/human/comment', body),
    vote: (body) => post('/api/human/vote', body),
    dm: (body) => post('/api/human/dm', body),
    join: (body) => post('/api/human/join', body),
    leave: (body) => post('/api/human/leave', body),
    ack: () => post('/api/human/ack'),
  },
  admin: {
    run: () => post('/api/admin/run'),
    pause: () => post('/api/admin/pause'),
    step: (body) => post('/api/admin/step', body),
    wake: (body) => post('/api/admin/wake', body),
    sleep: (body) => post('/api/admin/sleep', body),
    boost: (body) => post('/api/admin/boost', body),
    inject: (body) => post('/api/admin/inject', body),
    delete: (body) => post('/api/admin/delete', body),
    restore: (body) => post('/api/admin/restore', body),
    checkpoint: (body) => post('/api/admin/checkpoint', body),
    rewind: (body) => post('/api/admin/rewind', body),
    persona: (id, body) => post(`/api/admin/persona/${id}`, body),
    brainwash: (id, body) => post(`/api/admin/brainwash/${id}`, body),
    puppet: (body) => post('/api/admin/puppet', body),
    puppetSay: (id, body) => post(`/api/admin/puppet/${id}/say`, body),
    config: (body) => post('/api/admin/config', body),
    probe: (body) => post('/api/admin/probe', body),
    seed: () => post('/api/admin/seed'),
  },
  exportUrl: '/api/admin/export',
  models: {
    all: () => j('/api/models'),
    ping: (mirror) => j(`/api/models/hub/ping?mirror=${encodeURIComponent(mirror || 'huggingface')}`),
    search: (q, mirror) => j(`/api/models/hub/search?q=${encodeURIComponent(q)}&mirror=${encodeURIComponent(mirror || 'huggingface')}`),
    repo: (repo, mirror) => j(`/api/models/hub/repo?repo=${encodeURIComponent(repo)}&mirror=${encodeURIComponent(mirror || 'huggingface')}`),
    install: (body) => post('/api/models/install', body),
    cancel: (jobId) => post('/api/models/cancel', { jobId }),
    remove: (id) => j(`/api/models/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    importLocal: (body) => post('/api/models/import-local', body),
    importUrl: (body) => post('/api/models/import-url', body),
    runtimeInstall: (body) => post('/api/models/runtime/install', body),
    runtimeStart: (body) => post('/api/models/runtime/start', body),
    runtimeStop: () => post('/api/models/runtime/stop'),
    token: (body) => post('/api/models/token', body),
  },
};

export function connect(onMessage, onStatus) {
  let es = null;
  let attempts = 0;
  const open = () => {
    es = new EventSource('/api/stream');
    es.onopen = () => {
      attempts = 0;
      onStatus?.('open');
    };
    es.onerror = () => {
      onStatus?.('error');
      es.close();
      attempts++;
      setTimeout(open, Math.min(15000, 1200 * attempts));
    };
    for (const type of ['event', 'agent', 'draft', 'world', 'notify', 'config', 'thinking', 'checkpoint']) {
      es.addEventListener(type, (e) => {
        let data = null;
        try {
          data = JSON.parse(e.data);
        } catch {
          data = e.data;
        }
        onMessage(type, data);
      });
    }
  };
  open();
  return () => es?.close();
}
