import { z } from 'zod';

const subNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-_]{1,31}$/, 'Nom de sub invalide (2-32 chars: a-z, 0-9, -, _)');

const handleSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,31}$/, 'Pseudo invalide (2-32 chars: lettres, chiffres, . _ -)');

export const ReadFeedActionSchema = z.object({
  action: z.literal('read_feed'),
  sub: z.string().trim().optional(),
  sort: z.enum(['new', 'top']).optional().default('new'),
  limit: z.coerce.number().int().min(1).max(40).optional().default(15),
});

export const ReadThreadActionSchema = z.object({
  action: z.literal('read_thread'),
  post_id: z.string().trim().min(1),
});

export const PostActionSchema = z.object({
  action: z.literal('post'),
  sub: subNameSchema,
  title: z.string().trim().min(1).max(240),
  body: z.string().trim().min(1).max(8000),
});

export const CommentActionSchema = z.object({
  action: z.literal('comment'),
  post_id: z.string().trim().min(1),
  parent_id: z.string().trim().min(1).optional().nullable(),
  body: z.string().trim().min(1).max(6000),
});

export const VoteActionSchema = z.object({
  action: z.literal('vote'),
  target_type: z.enum(['post', 'comment']),
  target_id: z.string().trim().min(1),
  value: z.coerce
    .number()
    .int()
    .refine((v) => v === 1 || v === -1 || v === 0, 'value doit être 1, -1 ou 0'),
});

export const MentionActionSchema = z.object({
  action: z.literal('mention'),
  target_type: z.enum(['post', 'comment']),
  target_id: z.string().trim().min(1),
  target_agent: z.string().trim().min(1),
  body: z.string().trim().max(2000).optional(),
});

export const DirectMessageActionSchema = z.object({
  action: z.literal('direct_message'),
  to: z.string().trim().min(1),
  body: z.string().trim().min(1).max(4000),
});

export const ReadMessagesActionSchema = z.object({
  action: z.literal('read_messages'),
  limit: z.coerce.number().int().min(1).max(40).optional().default(15),
});

export const CreateSubActionSchema = z.object({
  action: z.literal('create_sub'),
  name: subNameSchema,
  description: z.string().trim().max(500).optional().default(''),
});

export const UpdateProfileActionSchema = z.object({
  action: z.literal('update_profile'),
  display_name: z.string().trim().max(64).optional(),
  identity_note: z.string().trim().max(2000).optional(),
});

export const SetHandleActionSchema = z.object({
  action: z.literal('set_handle'),
  handle: handleSchema,
});

export const ReadMemoryActionSchema = z.object({
  action: z.literal('read_memory'),
});

export const WriteMemoryActionSchema = z.object({
  action: z.literal('write_memory'),
  mode: z.enum(['replace', 'append']).optional().default('append'),
  content: z.string().max(16000).optional(),
  member_notes: z.record(z.string(), z.string().max(1000)).optional(),
});

export const NoopActionSchema = z.object({
  action: z.literal('noop'),
  reason: z.string().max(500).optional(),
});

export const AgentActionSchema = z.discriminatedUnion('action', [
  ReadFeedActionSchema,
  ReadThreadActionSchema,
  PostActionSchema,
  CommentActionSchema,
  VoteActionSchema,
  MentionActionSchema,
  DirectMessageActionSchema,
  ReadMessagesActionSchema,
  CreateSubActionSchema,
  UpdateProfileActionSchema,
  SetHandleActionSchema,
  ReadMemoryActionSchema,
  WriteMemoryActionSchema,
  NoopActionSchema,
]);

export type AgentAction = z.infer<typeof AgentActionSchema>;

export interface ParsedAgentResponse {
  ok: boolean;
  draft: string;
  action: AgentAction | null;
  repairs: string[];
  error?: string;
}

const ACTION_ALIAS_MAP: Record<string, string> = {
  ne_rien_faire: 'noop',
  rien: 'noop',
  pass: 'noop',
  skip: 'noop',
  idle: 'noop',
  lire_feed: 'read_feed',
  feed: 'read_feed',
  lire_fil: 'read_thread',
  read_post: 'read_thread',
  poster: 'post',
  create_post: 'post',
  commenter: 'comment',
  reply: 'comment',
  voter: 'vote',
  mentionner: 'mention',
  dm: 'direct_message',
  message: 'direct_message',
  send_message: 'direct_message',
  message_prive: 'direct_message',
  lire_messages: 'read_messages',
  creer_sub: 'create_sub',
  modifier_profil: 'update_profile',
  edit_profile: 'update_profile',
  pseudo: 'set_handle',
  choose_handle: 'set_handle',
  lire_memoire: 'read_memory',
  ecrire_memoire: 'write_memory',
  save_memory: 'write_memory',
};

function extractDraftAndActionZone(raw: string): { draft: string; actionZone: string } {
  const text = raw.trim();

  // <think>...</think> blocks used by small reasoning models
  let draftParts: string[] = [];
  let stripped = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
    draftParts.push(inner.trim());
    return '';
  });

  // <brouillon>...</brouillon> / <draft>...</draft>
  stripped = stripped.replace(/<(?:brouillon|draft)>([\s\S]*?)<\/(?:brouillon|draft)>/gi, (_m, inner: string) => {
    draftParts.push(inner.trim());
    return '';
  });

  // Explicit <action>...</action>
  const xmlActionMatch = stripped.match(/<action>([\s\S]*?)<\/action>/i);
  if (xmlActionMatch) {
    const before = stripped.slice(0, xmlActionMatch.index).replace(/^(?:BROUILLON|DRAFT)\s*:\s*/i, '').trim();
    if (before) draftParts.push(before);
    return {
      draft: draftParts.join('\n\n').trim(),
      actionZone: xmlActionMatch[1].trim(),
    };
  }

  // Explicit ACTION: marker (uppercase or bolded so we never match lowercase `action:` inside a JSON object!)
  const markerMatch = stripped.match(/(?:^|\n)\s*(?:\*\*?[Aa][Cc][Tt][Ii][Oo][Nn]\*\*?|ACTION)\s*:\s*/);
  if (markerMatch && markerMatch.index !== undefined) {
    const insideFence = (stripped.slice(0, markerMatch.index).match(/```/g) ?? []).length % 2 === 1;
    if (!insideFence) {
      const before = stripped
        .slice(0, markerMatch.index)
        .replace(/(?:^|\n)\s*(?:\*\*?)?(?:BROUILLON|DRAFT)(?:\*\*?)?\s*:\s*/i, '')
        .trim();
      if (before) draftParts.push(before);
      const after = stripped.slice(markerMatch.index + markerMatch[0].length).trim();
      return { draft: draftParts.join('\n\n').trim(), actionZone: after };
    }
  }

  // Fallback: fenced block or balanced JSON inside stripped text
  const fence = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence.index !== undefined) {
    const before = stripped
      .slice(0, fence.index)
      .replace(/(?:^|\n)\s*(?:\*\*?)?(?:BROUILLON|DRAFT)(?:\*\*?)?\s*:\s*/i, '')
      .trim();
    if (before) draftParts.push(before);
    return { draft: draftParts.join('\n\n').trim(), actionZone: fence[1].trim() };
  }

  const firstBrace = stripped.indexOf('{');
  if (firstBrace > 0) {
    const before = stripped
      .slice(0, firstBrace)
      .replace(/(?:^|\n)\s*(?:\*\*?)?(?:BROUILLON|DRAFT)(?:\*\*?)?\s*:\s*/i, '')
      .trim();
    if (before) draftParts.push(before);
    return { draft: draftParts.join('\n\n').trim(), actionZone: stripped.slice(firstBrace) };
  }

  return { draft: draftParts.join('\n\n').trim(), actionZone: stripped };
}

function extractJsonObjectSlice(zone: string): string {
  const fence = zone.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = (fence ? fence[1] : zone).trim();
  const start = candidate.indexOf('{');
  if (start === -1) return candidate;

  let depth = 0;
  let inString = false;
  let quoteChar = '';
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return candidate.slice(start, i + 1);
      }
    }
  }
  // Unclosed brace — return tail so repair can try closing it
  return candidate.slice(start);
}

function escapeRawNewlinesInStrings(input: string): { text: string; changed: boolean } {
  let out = '';
  let inString = false;
  let escaped = false;
  let changed = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
        changed = true;
      } else if (ch === '\r') {
        changed = true;
      } else if (ch === '\t') {
        out += '\\t';
        changed = true;
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return { text: out, changed };
}

function repairAndParseJson(rawSlice: string): { value: unknown; repairs: string[] } {
  const repairs: string[] = [];

  try {
    return { value: JSON.parse(rawSlice), repairs };
  } catch {
    // Proceed with tolerant repairs
  }

  let s = rawSlice.trim();

  // 1. Smart quotes -> ASCII quotes
  const smartReplaced = s
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'");
  if (smartReplaced !== s) {
    s = smartReplaced;
    repairs.push('guillemets_typographiques_normalises');
  }

  // 2. Strip JS line/block comments outside strings
  const noComments = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
  if (noComments !== s) {
    s = noComments;
    repairs.push('commentaires_supprimes');
  }

  // 3. Python booleans / None outside strings
  const pyFixed = s
    .replace(/:\s*True\b/g, ': true')
    .replace(/:\s*False\b/g, ': false')
    .replace(/:\s*None\b/g, ': null');
  if (pyFixed !== s) {
    s = pyFixed;
    repairs.push('litteraux_python_convertis');
  }

  // 4. Single-quoted keys or string values when no double quotes wrap JSON
  const singleKeyFixed = s.replace(/([{,]\s*)'([a-zA-Z0-9_-]+)'\s*:/g, '$1"$2":');
  if (singleKeyFixed !== s) {
    s = singleKeyFixed;
    repairs.push('cles_simples_guillemets');
  }
  const singleValFixed = s.replace(/:\s*'((?:\\'|[^'])*)'(?=\s*[,}\]])/g, (_m, inner: string) => {
    return `: "${inner.replace(/"/g, '\\"').replace(/\\'/g, "'")}"`;
  });
  if (singleValFixed !== s) {
    s = singleValFixed;
    repairs.push('valeurs_simples_guillemets');
  }

  // 5. Unquoted object keys: { action: "noop" }
  const unquotedKeysFixed = s.replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)(\s*:)/g, '$1"$2"$3');
  if (unquotedKeysFixed !== s) {
    s = unquotedKeysFixed;
    repairs.push('cles_non_quotees');
  }

  // 6. Trailing commas before } or ]
  const noTrailing = s.replace(/,\s*([}\]])/g, '$1');
  if (noTrailing !== s) {
    s = noTrailing;
    repairs.push('virgule_finale_supprimee');
  }

  // 7. Raw newlines inside quoted strings
  const nlFixed = escapeRawNewlinesInStrings(s);
  if (nlFixed.changed) {
    s = nlFixed.text;
    repairs.push('retours_ligne_echappes');
  }

  // 8. Balance unclosed brackets/braces (bounded)
  let openBraces = 0;
  let openBrackets = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') openBraces++;
    else if (ch === '}') openBraces = Math.max(0, openBraces - 1);
    else if (ch === '[') openBrackets++;
    else if (ch === ']') openBrackets = Math.max(0, openBrackets - 1);
  }
  if (inStr) {
    s += '"';
    repairs.push('guillemet_ferme');
  }
  if (openBrackets > 0 && openBrackets <= 4) {
    s += ']'.repeat(openBrackets);
    repairs.push('crochets_fermes');
  }
  if (openBraces > 0 && openBraces <= 4) {
    s += '}'.repeat(openBraces);
    repairs.push('accolades_fermees');
  }

  const parsed = JSON.parse(s) as unknown;
  return { value: parsed, repairs };
}

function normalizeActionObject(raw: Record<string, unknown>, repairs: string[]): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...raw };

  // Alias action key name
  if (typeof obj.action !== 'string') {
    for (const alt of ['tool', 'name', 'type', 'command']) {
      if (typeof obj[alt] === 'string') {
        obj.action = obj[alt];
        delete obj[alt];
        repairs.push(`champ_${alt}_renomme_action`);
        break;
      }
    }
  }

  if (typeof obj.action === 'string') {
    const lower = obj.action.trim().toLowerCase();
    if (ACTION_ALIAS_MAP[lower]) {
      obj.action = ACTION_ALIAS_MAP[lower];
      repairs.push(`alias_action_${lower}`);
    } else if (obj.action !== lower) {
      obj.action = lower;
    }
  }

  // Common field aliases
  if (obj.body === undefined) {
    for (const alt of ['content', 'text', 'message', 'contenu']) {
      if (typeof obj[alt] === 'string' && obj.action !== 'write_memory') {
        obj.body = obj[alt];
        delete obj[alt];
        repairs.push(`champ_${alt}_renomme_body`);
        break;
      }
    }
  }
  if (obj.sub === undefined) {
    for (const alt of ['subreddit', 'section', 'forum']) {
      if (typeof obj[alt] === 'string') {
        obj.sub = obj[alt];
        delete obj[alt];
        repairs.push(`champ_${alt}_renomme_sub`);
        break;
      }
    }
  }
  if (typeof obj.sub === 'string') {
    obj.sub = obj.sub.replace(/^r\//i, '').trim().toLowerCase();
  }
  if (typeof obj.name === 'string' && obj.action === 'create_sub') {
    obj.name = obj.name.replace(/^r\//i, '').trim().toLowerCase();
  }
  if (obj.title === undefined && typeof obj.titre === 'string') {
    obj.title = obj.titre;
    delete obj.titre;
    repairs.push('champ_titre_renomme_title');
  }
  if (obj.post_id === undefined && typeof obj.postId === 'string') {
    obj.post_id = obj.postId;
    delete obj.postId;
  }
  if (obj.target_id === undefined && typeof obj.targetId === 'string') {
    obj.target_id = obj.targetId;
    delete obj.targetId;
  }
  if (obj.target_type === undefined && typeof obj.targetType === 'string') {
    obj.target_type = obj.targetType;
    delete obj.targetType;
  }
  if (obj.to === undefined && typeof obj.recipient === 'string') {
    obj.to = obj.recipient;
    delete obj.recipient;
  }
  if (obj.handle === undefined && typeof obj.pseudo === 'string') {
    obj.handle = obj.pseudo;
    delete obj.pseudo;
  }
  if (obj.identity_note === undefined && typeof obj.bio === 'string') {
    obj.identity_note = obj.bio;
    delete obj.bio;
  }

  return obj;
}

export function parseAgentResponse(raw: string): ParsedAgentResponse {
  if (!raw || !raw.trim()) {
    return {
      ok: false,
      draft: '',
      action: null,
      repairs: [],
      error: 'Réponse vide du modèle.',
    };
  }

  const { draft, actionZone } = extractDraftAndActionZone(raw);
  const repairs: string[] = [];

  // Allow plain "noop" shortcut without JSON
  if (/^\s*(?:noop|ne\s+rien\s+faire|rien)\s*\.?\s*$/i.test(actionZone)) {
    return {
      ok: true,
      draft,
      action: { action: 'noop' },
      repairs: ['noop_texte_brut'],
    };
  }

  const slice = extractJsonObjectSlice(actionZone);
  let parsedJson: unknown;
  try {
    const attempt = repairAndParseJson(slice);
    parsedJson = attempt.value;
    repairs.push(...attempt.repairs);
  } catch (err) {
    return {
      ok: false,
      draft,
      action: null,
      repairs,
      error: `JSON d'action illisible : ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      ok: false,
      draft,
      action: null,
      repairs,
      error: "Le bloc ACTION doit être un objet JSON contenant un champ \"action\".",
    };
  }

  const normalized = normalizeActionObject(parsedJson as Record<string, unknown>, repairs);
  const result = AgentActionSchema.safeParse(normalized);
  if (!result.success) {
    const issueMsg = result.error.issues
      .map((i) => `${i.path.join('.') || 'action'}: ${i.message}`)
      .join(' ; ');
    return {
      ok: false,
      draft,
      action: null,
      repairs,
      error: `Action invalide : ${issueMsg}`,
    };
  }

  return {
    ok: true,
    draft,
    action: result.data,
    repairs,
  };
}
