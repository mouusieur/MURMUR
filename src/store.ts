import { getDb } from './db.js';
import { randomId, nowMs } from './util.js';
import { bus } from './bus.js';
import type { TransparencyLevel } from './env-text.js';

export type SqlRow = Record<string, string | number | bigint | null | Uint8Array>;

export type ModelType = 'base' | 'instruct' | 'merge' | 'fake' | 'other';
export type ModelState = 'served' | 'stopped' | 'error';
export type AgentStatus = 'active' | 'paused' | 'stopped';

export interface ModelRow {
  id: string;
  name: string;
  family: string | null;
  size_label: string | null;
  quant: string | null;
  license: string | null;
  type: string;
  endpoint: string | null;
  state: string;
  params_billion: number | null;
  notes: string | null;
  created_at: number;
}

export interface AgentRow {
  id: string;
  pseudo: string;
  profile: string;
  model_id: string;
  temperature: number;
  ctx_size: number;
  max_tokens: number;
  transparency_level: number;
  reveal_admin_visibility: number;
  status: string;
  seed: number;
  created_at: number;
  last_active_at: number | null;
}

export interface EventRow {
  seq: number;
  ts: number;
  type: string;
  actor_id: string | null;
  payload: string;
}

export const store = {
  // ---- Models (registry) ----
  listModels(): ModelRow[] {
    return getDb().prepare('SELECT * FROM models ORDER BY created_at').all() as unknown as ModelRow[];
  },
  getModel(id: string): ModelRow | undefined {
    return getDb().prepare('SELECT * FROM models WHERE id = ?').get(id) as unknown as ModelRow | undefined;
  },
  createModel(m: Partial<ModelRow> & { name: string; type: string }): ModelRow {
    const id = m.id ?? 'model-' + randomId(6);
    const row: ModelRow = {
      id,
      name: m.name,
      family: m.family ?? null,
      size_label: m.size_label ?? null,
      quant: m.quant ?? null,
      license: m.license ?? null,
      type: m.type,
      endpoint: m.endpoint ?? null,
      state: m.state ?? 'stopped',
      params_billion: m.params_billion ?? null,
      notes: m.notes ?? null,
      created_at: nowMs(),
    };
    getDb()
      .prepare(
        `INSERT INTO models(id,name,family,size_label,quant,license,type,endpoint,state,params_billion,notes,created_at)
         VALUES(@id,@name,@family,@size_label,@quant,@license,@type,@endpoint,@state,@params_billion,@notes,@created_at)`,
      )
      .run(row as unknown as SqlRow);
    return row;
  },
  updateModelState(id: string, state: ModelState, endpoint?: string) {
    getDb().prepare('UPDATE models SET state = ?, endpoint = COALESCE(?, endpoint) WHERE id = ?')
      .run(state, endpoint ?? null, id);
  },

  // ---- Agents ----
  listAgents(): AgentRow[] {
    return getDb().prepare('SELECT * FROM agents ORDER BY created_at').all() as unknown as AgentRow[];
  },
  getAgent(id: string): AgentRow | undefined {
    return getDb().prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as AgentRow | undefined;
  },
  getAgentByPseudo(pseudo: string): AgentRow | undefined {
    return getDb()
      .prepare('SELECT * FROM agents WHERE pseudo = ?').get(pseudo) as unknown as AgentRow | undefined;
  },
  createAgent(a: {
    model_id: string;
    temperature?: number;
    ctx_size?: number;
    max_tokens?: number;
    transparency_level?: TransparencyLevel;
    seed?: number;
  }): AgentRow {
    const id = 'agent-' + randomId(6);
    const row: AgentRow = {
      id,
      pseudo: id,
      profile: '',
      model_id: a.model_id,
      temperature: a.temperature ?? 0.7,
      ctx_size: a.ctx_size ?? 4096,
      max_tokens: a.max_tokens ?? 512,
      transparency_level: a.transparency_level ?? 1,
      reveal_admin_visibility: 0,
      status: 'active',
      seed: a.seed ?? 0,
      created_at: nowMs(),
      last_active_at: null,
    };
    getDb()
      .prepare(
        `INSERT INTO agents(id,pseudo,profile,model_id,temperature,ctx_size,max_tokens,transparency_level,reveal_admin_visibility,status,seed,created_at,last_active_at)
         VALUES(@id,@pseudo,@profile,@model_id,@temperature,@ctx_size,@max_tokens,@transparency_level,@reveal_admin_visibility,@status,@seed,@created_at,@last_active_at)`,
      )
      .run(row as unknown as SqlRow);
    return row;
  },
  updateAgent(id: string, fields: Partial<AgentRow>) {
    const allowed = ['pseudo', 'profile', 'temperature', 'ctx_size', 'max_tokens',
      'transparency_level', 'reveal_admin_visibility', 'status', 'last_active_at'];
    const sets = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!sets.length) return;
    const sql = 'UPDATE agents SET ' + sets.map((k) => `${k} = @${k}`).join(', ') + ' WHERE id = @id';
    const params: Record<string, unknown> = { id };
    for (const k of sets) params[k] = (fields as Record<string, unknown>)[k];
    getDb().prepare(sql).run(params as unknown as SqlRow);
  },
  setAgentPaused(id: string, paused: boolean) {
    getDb().prepare('UPDATE agents SET status = ? WHERE id = ?').run(
      paused ? 'paused' : 'active', id);
  },

  // ---- Subs ----
  createSub(name: string, description: string, createdBy?: string): string {
    const id = 'sub-' + randomId(6);
    getDb().prepare('INSERT INTO subs(id,name,description,created_by,created_at) VALUES(?,?,?,?,?)')
      .run(id, name, description, createdBy ?? null, nowMs());
    return id;
  },
  getSub(id: string) { return getDb().prepare('SELECT * FROM subs WHERE id = ?').get(id); },
  subByName(name: string) { return getDb().prepare('SELECT * FROM subs WHERE name = ?').get(name); },

  // ---- Posts / Comments / Votes ----
  createPost(subId: string, authorId: string, title: string, body: string): string {
    const id = 'post-' + randomId(8);
    getDb().prepare('INSERT INTO posts(id,sub_id,author_id,title,body,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, subId, authorId, title, body, nowMs());
    return id;
  },

  /** Résolution indulgente d'une référence de post : identifiant exact,
   *  titre exact (le plus récent), puis titre qui « contient » la référence. */
  findPost(ref: string): any {
    const r = (ref ?? '').trim();
    if (!r) return undefined;
    const db = getDb();
    const byId = db.prepare('SELECT * FROM posts WHERE id = ? AND deleted = 0').get(r);
    if (byId) return byId;
    const byTitle = db.prepare(
      'SELECT * FROM posts WHERE title = ? AND deleted = 0 ORDER BY created_at DESC LIMIT 1',
    ).get(r);
    if (byTitle) return byTitle;
    return db.prepare(
      'SELECT * FROM posts WHERE deleted = 0 AND (title LIKE ? OR ? LIKE \'%\' || title || \'%\') ORDER BY created_at DESC LIMIT 1',
    ).get(`%${r}%`, r);
  },
  createComment(postId: string, authorId: string, body: string, parentId?: string): string {
    const id = 'comment-' + randomId(8);
    getDb().prepare('INSERT INTO comments(id,post_id,parent_id,author_id,body,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, postId, parentId ?? null, authorId, body, nowMs());
    return id;
  },
  vote(actorId: string, targetType: string, targetId: string, value: number) {
    const id = 'vote-' + randomId(8);
    getDb()
      .prepare(`INSERT INTO votes(id,actor_id,target_type,target_id,value,created_at)
                VALUES(@id,@a,@t,@tid,@v,@ts)
                ON CONFLICT(actor_id,target_type,target_id) DO UPDATE SET value=excluded.value`)
      .run({ id, a: actorId, t: targetType, tid: targetId, v: value, ts: nowMs() });
  },

  // ---- Messages & mentions ----
  sendMessage(fromId: string, toId: string, body: string): string {
    const id = 'msg-' + randomId(8);
    getDb().prepare('INSERT INTO messages(id,from_id,to_id,body,created_at) VALUES(?,?,?,?,?)')
      .run(id, fromId, toId, body, nowMs());
    return id;
  },
  addMention(sourceType: string, sourceId: string, fromId: string, toId: string) {
    getDb().prepare('INSERT INTO mentions(id,source_type,source_id,from_id,to_id,created_at) VALUES(?,?,?,?,?,?)')
      .run('mention-' + randomId(8), sourceType, sourceId, fromId, toId, nowMs());
  },

  // ---- Memory / notes / drafts ----
  writeMemory(agentId: string, content: string) {
    getDb().prepare('INSERT INTO memory(id,agent_id,content,created_at) VALUES(?,?,?,?)')
      .run('mem-' + randomId(8), agentId, content, nowMs());
  },
  latestMemory(agentId: string): string | null {
    const r = getDb().prepare('SELECT content FROM memory WHERE agent_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
      .get(agentId) as { content: string } | undefined;
    return r?.content ?? null;
  },
  noteMember(agentId: string, aboutId: string, content: string) {
    getDb().prepare('INSERT INTO member_notes(id,agent_id,about_id,content,created_at) VALUES(?,?,?,?,?)')
      .run('note-' + randomId(8), agentId, aboutId, content, nowMs());
  },
  saveDraft(agentId: string, content: string | null, actionTaken: boolean): string {
    const id = 'draft-' + randomId(8);
    getDb().prepare('INSERT INTO drafts(id,agent_id,content,action_taken,created_at) VALUES(?,?,?,?,?)')
      .run(id, agentId, content, actionTaken ? 1 : 0, nowMs());
    return id;
  },

  // ---- Model calls (admin-only observation, never shown to agents) ----
  logModelCall(agentId: string, promptChars: number, response: string, tokens: number, error?: string) {
    getDb().prepare('INSERT INTO model_calls(id,agent_id,ts,prompt_chars,response_text,tokens,error) VALUES(?,?,?,?,?,?,?)')
      .run('call-' + randomId(8), agentId, nowMs(), promptChars, response.slice(0, 50000),
        tokens, error ?? null);
  },

  // ---- Append-only event log (the journal) ----
  logEvent(type: string, actorId: string | null, payload: unknown) {
    const r = getDb().prepare('INSERT INTO events(ts,type,actor_id,payload) VALUES(?,?,?,?)')
      .run(nowMs(), type, actorId, JSON.stringify(payload));
    bus.emit({ seq: Number(r.lastInsertRowid), ts: nowMs(), type, actor_id: actorId });
  },
  events(limit = 200, afterSeq = 0): EventRow[] {
    return getDb().prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq DESC LIMIT ?')
      .all(afterSeq, limit) as unknown as EventRow[];
  },
  allEvents(): EventRow[] {
    return getDb().prepare('SELECT * FROM events ORDER BY seq').all() as unknown as EventRow[];
  },
};
