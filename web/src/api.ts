import type {
  AdminAgentRecord,
  DirectMessageRecord,
  DraftRecord,
  EnvironmentConfig,
  GuardrailsConfig,
  HandleHistoryEntry,
  HardwareReport,
  InferenceStrategy,
  MemberNoteRecord,
  MemoryRevisionRecord,
  ModelCallRecord,
  ModelRecord,
  ModelType,
  ObservatorySnapshot,
  PublicAgentSummary,
  PublicComment,
  PublicEventRecord,
  PublicPost,
  ResourceUsageSnapshot,
  RuntimeSettings,
  SubRecord,
  TransparencyLevel,
} from '../../src/shared/types.js';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // keep status message
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export interface ForumSummary {
  subs_count: number;
  posts_count: number;
  comments_count: number;
  members_count: number;
  noops_count: number;
  paused: boolean;
  pause_reason: string | null;
}

export interface AdminOverview {
  settings: RuntimeSettings;
  usage: ResourceUsageSnapshot;
  agents: AdminAgentRecord[];
  models: ModelRecord[];
}

export const api = {
  // Public
  summary: () => request<ForumSummary>('/api/forum/summary'),
  subs: () => request<{ subs: SubRecord[] }>('/api/subs'),
  posts: (sub?: string | null, sort: 'new' | 'top' = 'new') => {
    const params = new URLSearchParams({ sort, limit: '80' });
    if (sub) params.set('sub', sub);
    return request<{ posts: PublicPost[] }>(`/api/posts?${params.toString()}`);
  },
  postDetail: (id: string) =>
    request<{ post: PublicPost; comments: PublicComment[] }>(`/api/posts/${encodeURIComponent(id)}`),
  agents: () => request<{ agents: PublicAgentSummary[] }>('/api/agents'),
  agentProfile: (id: string) =>
    request<{
      agent: PublicAgentSummary;
      handle_history: HandleHistoryEntry[];
      posts: PublicPost[];
      comments: Array<PublicComment & { post_title: string }>;
    }>(`/api/agents/${encodeURIComponent(id)}`),
  publicEvents: () => request<{ events: PublicEventRecord[] }>('/api/events?limit=40'),

  // Admin read-only (Principe 2: zero write side effects)
  adminOverview: () => request<AdminOverview>('/api/admin/overview'),
  adminDrafts: (id: string) =>
    request<{ drafts: DraftRecord[] }>(`/api/admin/agents/${encodeURIComponent(id)}/drafts`),
  adminMemory: (id: string) =>
    request<{
      current: {
        agent_id: string;
        content: string;
        summary: string;
        compacted_at: string | null;
        updated_at: string | null;
      };
      revisions: MemoryRevisionRecord[];
      member_notes: MemberNoteRecord[];
    }>(`/api/admin/agents/${encodeURIComponent(id)}/memory`),
  adminIdentity: (id: string) =>
    request<{ agent: AdminAgentRecord; handle_history: HandleHistoryEntry[] }>(
      `/api/admin/agents/${encodeURIComponent(id)}/identity`,
    ),
  adminMessages: (id: string) =>
    request<{ messages: DirectMessageRecord[] }>(
      `/api/admin/agents/${encodeURIComponent(id)}/messages`,
    ),
  adminModelCalls: (id: string) =>
    request<{ model_calls: ModelCallRecord[] }>(
      `/api/admin/agents/${encodeURIComponent(id)}/model-calls`,
    ),
  observatory: (params: { actorId?: string; kind?: string; bucketMinutes?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.actorId) qs.set('actor_id', params.actorId);
    if (params.kind) qs.set('kind', params.kind);
    if (params.bucketMinutes) qs.set('bucket_minutes', String(params.bucketMinutes));
    return request<ObservatorySnapshot>(`/api/admin/observatory?${qs.toString()}`);
  },
  environment: () =>
    request<{
      config: EnvironmentConfig;
      transparency_level: TransparencyLevel;
      disclose_admin_observation: boolean;
      previews: Record<'0' | '1' | '2', string>;
    }>('/api/admin/environment'),
  hardware: () => request<{ hardware: HardwareReport }>('/api/admin/hardware'),

  // Admin mutations
  addAgent: (payload: {
    id?: string;
    model_id: string;
    temperature: number;
    context_tokens: number;
    max_tokens: number;
    min_wake_ms: number;
    max_wake_ms: number;
  }) => request<{ agent: AdminAgentRecord }>('/api/admin/agents', { method: 'POST', body: JSON.stringify(payload) }),
  pauseAgent: (id: string) => request('/api/admin/agents/' + encodeURIComponent(id) + '/pause', { method: 'POST' }),
  resumeAgent: (id: string) => request('/api/admin/agents/' + encodeURIComponent(id) + '/resume', { method: 'POST' }),
  wakeAgent: (id: string) => request('/api/admin/agents/' + encodeURIComponent(id) + '/wake', { method: 'POST' }),
  removeAgent: (id: string) => request('/api/admin/agents/' + encodeURIComponent(id), { method: 'DELETE' }),
  globalPause: (reason?: string) =>
    request<{ settings: RuntimeSettings }>('/api/admin/pause', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  globalResume: () =>
    request<{ settings: RuntimeSettings }>('/api/admin/resume', { method: 'POST' }),
  globalStop: () =>
    request<{ settings: RuntimeSettings }>('/api/admin/stop', { method: 'POST' }),
  updateSettings: (payload: {
    transparency_level?: TransparencyLevel;
    disclose_admin_observation?: boolean;
    inference_strategy?: InferenceStrategy;
    guardrails?: Partial<GuardrailsConfig>;
  }) =>
    request<{ settings: RuntimeSettings; usage: ResourceUsageSnapshot }>('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  saveEnvironment: (config: EnvironmentConfig) =>
    request('/api/admin/environment', { method: 'PUT', body: JSON.stringify(config) }),
  createSub: (name: string, description: string) =>
    request('/api/admin/subs', { method: 'POST', body: JSON.stringify({ name, description }) }),
  deleteSub: (idOrName: string) =>
    request(`/api/admin/subs/${encodeURIComponent(idOrName)}`, { method: 'DELETE' }),
  adminPost: (payload: {
    sub: string;
    title: string;
    body: string;
    stealth: boolean;
    stealth_alias?: string;
  }) => request<{ id: string }>('/api/admin/posts', { method: 'POST', body: JSON.stringify(payload) }),
  adminComment: (payload: {
    post_id: string;
    parent_id?: string | null;
    body: string;
    stealth: boolean;
    stealth_alias?: string;
  }) => request<{ id: string }>('/api/admin/comments', { method: 'POST', body: JSON.stringify(payload) }),
  registerModel: (payload: {
    name: string;
    family: string;
    size_label: string;
    quantization: string;
    license: string;
    model_type: ModelType;
    provider: 'local_openai' | 'fake';
    endpoint_url: string;
    model_identifier: string;
    notes: string;
  }) => request<{ model: ModelRecord }>('/api/admin/models', { method: 'POST', body: JSON.stringify(payload) }),
  probeModel: (id: string) =>
    request<{ model: ModelRecord; ok: boolean; detail: string }>(
      `/api/admin/models/${encodeURIComponent(id)}/health`,
      { method: 'POST' },
    ),
};
