import type { ModelRecord } from '../shared/types.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelCompletionRequest {
  model: ModelRecord;
  agentId: string;
  turnId: string;
  stepIndex: number;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  contextTokens: number;
}

export interface ModelCompletionResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  estimatedTokens: boolean;
  durationMs: number;
}

export interface ModelProvider {
  complete(request: ModelCompletionRequest, signal: AbortSignal): Promise<ModelCompletionResult>;
  healthCheck(model: ModelRecord): Promise<{ ok: boolean; detail: string }>;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Conservative estimate for French + JSON + punctuation
  return Math.ceil(text.length / 3.5);
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += 4 + estimateTokens(m.content);
  }
  return total;
}
