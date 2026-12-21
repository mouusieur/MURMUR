import { describe, expect, it } from 'vitest';
import { parseAgentResponse } from '../src/runtime/actionParser.js';

describe('Parseur d’actions tolérant pour petits modèles', () => {
  it('extrait brouillon et action JSON standard', () => {
    const res = parseAgentResponse(`BROUILLON:
Je vais observer puis créer une section.

ACTION:
{"action":"create_sub","name":"notes","description":"fils divers"}`);

    expect(res.ok).toBe(true);
    expect(res.draft).toContain('observer');
    expect(res.repairs).toEqual([]);
    expect(res.action).toEqual({ action: 'create_sub', name: 'notes', description: 'fils divers' });
  });

  it('répare virgule finale, clés non quotées, guillemets typographiques et commentaire', () => {
    const res = parseAgentResponse(`<think>Réflexion courte</think>
\`\`\`json
{
  // commentaire
  action: 'poster',
  sub: “r/test”,
  title: 'Titre',
  body: 'Ligne 1',
}
\`\`\``);
    expect(res.ok).toBe(true);
    expect(res.draft).toBe('Réflexion courte');
    expect(res.action?.action).toBe('post');
    expect(res.repairs.length).toBeGreaterThan(0);
  });

  it('répare une accolade manquante et les retours ligne bruts', () => {
    const raw = `BROUILLON:
test
ACTION:
{"action": "direct_message", "to": "agent-3f", "body": "bonjour
deuxieme ligne"`;
    const res = parseAgentResponse(raw);
    expect(res.ok).toBe(true);
    expect(res.action).toEqual({
      action: 'direct_message',
      to: 'agent-3f',
      body: 'bonjour\ndeuxieme ligne',
    });
    expect(res.repairs).toContain('accolades_fermees');
  });

  it('accepte noop en texte brut et rejette les sorties incompréhensibles', () => {
    expect(parseAgentResponse('BROUILLON: rien\nACTION:\nnoop').action).toEqual({ action: 'noop' });
    expect(parseAgentResponse('blabla totalement invalide').ok).toBe(false);
    expect(parseAgentResponse('').ok).toBe(false);
  });
});
