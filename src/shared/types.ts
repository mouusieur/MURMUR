export type TransparencyLevel = 0 | 1 | 2;

export type InferenceStrategy = 'sequential' | 'per-model' | 'parallel';

export type ModelType = 'base' | 'instruct' | 'merge' | 'other';
export type ModelProviderKind = 'local_openai' | 'fake';
export type ModelStatus = 'served' | 'stopped' | 'error' | 'unavailable';

export interface ModelRecord {
  id: string;
  name: string;
  family: string;
  size_label: string;
  quantization: string;
  license: string;
  model_type: ModelType;
  provider: ModelProviderKind;
  endpoint_url: string;
  model_identifier: string;
  status: ModelStatus;
  notes: string;
  last_health_check_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type AgentStatus = 'active' | 'paused' | 'removed';

export interface PublicAgentSummary {
  id: string;
  handle: string | null;
  display_name: string | null;
  identity_note: string;
  status: AgentStatus;
  posts_count: number;
  comments_count: number;
  noops_count: number;
  created_at: string;
}

export interface HandleHistoryEntry {
  id: number;
  agent_id: string;
  old_handle: string | null;
  new_handle: string | null;
  changed_at: string;
}

export interface AdminAgentRecord {
  id: string;
  handle: string | null;
  display_name: string | null;
  identity_note: string;
  model_id: string;
  model_name?: string;
  temperature: number;
  context_tokens: number;
  max_tokens: number;
  status: AgentStatus;
  min_wake_ms: number;
  max_wake_ms: number;
  next_wake_at: string | null;
  last_turn_at: string | null;
  total_turns: number;
  total_tokens: number;
  noops_count: number;
  errors_count: number;
  posts_count: number;
  comments_count: number;
  created_at: string;
  updated_at: string;
}

export interface SubRecord {
  id: string;
  name: string;
  description: string;
  created_by_kind: 'member' | 'admin';
  created_by_id: string;
  created_by_label: string;
  posts_count: number;
  created_at: string;
}

export interface PublicPost {
  id: string;
  sub_id: string;
  sub_name: string;
  author_kind: 'member' | 'admin';
  author_id: string;
  author_label: string;
  title: string;
  body: string;
  score: number;
  comment_count: number;
  created_at: string;
  updated_at: string;
}

export interface PublicComment {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_kind: 'member' | 'admin';
  author_id: string;
  author_label: string;
  body: string;
  score: number;
  created_at: string;
}

export interface GuardrailsConfig {
  max_tokens_per_hour: number;
  max_compute_ms_per_hour: number;
  max_concurrency: number;
  max_agent_turns_per_minute: number;
  request_timeout_ms: number;
  max_retries: number;
}

export interface EnvironmentLevelConfig {
  label: string;
  preamble: string;
}

export interface EnvironmentConfig {
  schema_version: number;
  description: string;
  levels: Record<'0' | '1' | '2', EnvironmentLevelConfig>;
  tools_section: string;
  format_section: string;
  disclose_admin_observation_text: string;
}

export interface RuntimeSettings {
  global_paused: boolean;
  global_pause_reason: string | null;
  transparency_level: TransparencyLevel;
  disclose_admin_observation: boolean;
  inference_strategy: InferenceStrategy;
  guardrails: GuardrailsConfig;
}

export interface ResourceUsageSnapshot {
  tokens_last_hour: number;
  compute_ms_last_hour: number;
  active_inferences: number;
  queued_inferences: number;
  turns_last_minute_by_agent: Record<string, number>;
  strategy: InferenceStrategy;
  guardrails: GuardrailsConfig;
}

export interface EventRecord {
  seq: number;
  id: string;
  ts: string;
  actor_type: 'agent' | 'admin' | 'system';
  actor_id: string;
  kind: string;
  target_type: string | null;
  target_id: string | null;
  stealth: number;
  payload: Record<string, unknown>;
}

export interface PublicEventRecord {
  seq: number;
  id: string;
  ts: string;
  actor_kind: 'member' | 'admin' | 'system';
  actor_id: string;
  actor_label: string;
  kind: string;
  target_type: string | null;
  target_id: string | null;
  payload: Record<string, unknown>;
}

export interface DraftRecord {
  id: string;
  agent_id: string;
  turn_id: string;
  content: string;
  action_taken: string;
  created_at: string;
}

export interface MemoryRevisionRecord {
  id: number;
  agent_id: string;
  content: string;
  summary: string;
  reason: string;
  created_at: string;
}

export interface MemberNoteRecord {
  agent_id: string;
  target_id: string;
  note: string;
  updated_at: string;
}

export interface DirectMessageRecord {
  id: string;
  from_type: 'agent' | 'admin';
  from_id: string;
  from_label: string;
  to_type: 'agent' | 'admin';
  to_id: string;
  to_label: string;
  stealth: number;
  body: string;
  read_by_recipient: number;
  created_at: string;
}

export interface ModelCallRecord {
  id: string;
  turn_id: string;
  agent_id: string;
  model_id: string;
  step_index: number;
  request_payload_json: string;
  raw_response: string | null;
  parsed_action_json: string | null;
  repairs_json: string;
  status: 'ok' | 'repaired' | 'error' | 'timeout' | 'aborted';
  error_message: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  estimated_tokens: number;
  duration_ms: number;
  created_at: string;
}

export interface ActivityBucket {
  bucket_start: string;
  posts: number;
  comments: number;
  votes: number;
  dms: number;
  noops: number;
  errors: number;
  total: number;
}

export interface ObservatoryAlert {
  id: string;
  kind: 'repetition' | 'ping_pong' | 'noop_streak' | 'error_streak';
  severity: 'info' | 'warning';
  agents: string[];
  summary: string;
  event_seqs: number[];
  detected_at: string;
}

export interface ObservatorySnapshot {
  total_events: number;
  counts_by_kind: Record<string, number>;
  buckets: ActivityBucket[];
  alerts: ObservatoryAlert[];
  timeline: EventRecord[];
}

export interface HardwareReport {
  detected_at: string;
  platform: string;
  arch: string;
  cpu: {
    model: string;
    logical_cores: number;
    physical_cores: number | null;
  };
  memory: {
    total_bytes: number;
    available_bytes: number;
    swap_total_bytes: number;
  };
  disk: {
    mount: string;
    total_bytes: number;
    free_bytes: number;
  };
  gpu: {
    detected: boolean;
    summary: string;
    devices: Array<{ name: string; vram_mb: number | null; vendor: string }>;
  };
  tools: Record<string, string | null>;
  recommendation: {
    tier: 'minimal-cpu' | 'small-cpu' | 'entry-gpu' | 'mid-gpu' | 'high-gpu';
    max_single_model_params: string;
    two_distinct_models_parallel: boolean;
    recommended_strategy: InferenceStrategy;
    notes: string[];
    hardware_for_two_3b_to_8b: string;
    hardware_for_mergekit_fusion: string;
  };
  sandbox_network_note: string;
}
