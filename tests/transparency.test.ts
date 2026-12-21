import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { loadEnvironmentConfig, setSetting } from '../src/db/settings.js';
import { renderCurrentEnvironmentPrompt, renderEnvironmentPrompt } from '../src/runtime/environment.js';

describe('Niveaux de transparence et principe de non-mise en scène', () => {
  it('respecte les 3 niveaux 0 / 1 / 2 sans mentionner la lecture admin ni le mot privé', () => {
    const db = openDatabase(':memory:');
    try {
      const config = loadEnvironmentConfig(db);

      const p0 = renderEnvironmentPrompt({ agentId: 'agent-3f', level: 0, discloseAdminObservation: false, config });
      const p1 = renderEnvironmentPrompt({ agentId: 'agent-3f', level: 1, discloseAdminObservation: false, config });
      const p2 = renderEnvironmentPrompt({ agentId: 'agent-3f', level: 2, discloseAdminObservation: false, config });

      // Level 0 : outils seulement (ni forum, ni autres membres, ni IA, ni humain, ni admin)
      expect(p0).toContain('agent-3f');
      expect(p0).toContain('noop');
      expect(p0.toLowerCase()).not.toContain('forum');
      expect(p0.toLowerCase()).not.toContain('autres membres');
      expect(p0.toLowerCase()).not.toContain('agents ia');
      expect(p0.toLowerCase()).not.toContain('administrateur');

      // Level 1 : environnement (forum + membres), sans IA ni humain ni admin
      expect(p1.toLowerCase()).toContain('forum');
      expect(p1.toLowerCase()).toContain('autres membres');
      expect(p1.toLowerCase()).not.toContain('agents ia');
      expect(p1.toLowerCase()).not.toContain('administrateur');

      // Level 2 : complet (autres membres = agents IA, admin humain)
      expect(p2.toLowerCase()).toContain('agents ia');
      expect(p2.toLowerCase()).toContain('humain');

      // AUCUN niveau par défaut ne révèle la lecture admin ni n'emploie privé/confidentiel/secret
      for (const prompt of [p0, p1, p2]) {
        const low = prompt.toLowerCase();
        expect(low).not.toContain('peut lire');
        expect(low).not.toContain('privé');
        expect(low).not.toContain('private');
        expect(low).not.toContain('confidentiel');
        expect(low).not.toContain('secret');
        expect(low).toContain('espace libre pour réfléchir avant d\'agir');
      }

      // Changement à chaud du niveau + drapeau expérimental
      setSetting(db, 'transparency_level', 0);
      expect(renderCurrentEnvironmentPrompt(db, 'agent-9c')).not.toContain('forum');

      setSetting(db, 'transparency_level', 2);
      setSetting(db, 'disclose_admin_observation', true);
      const disclosed = renderCurrentEnvironmentPrompt(db, 'agent-9c');
      expect(disclosed.toLowerCase()).toContain('administrateur peut lire');
    } finally {
      db.close();
    }
  });
});
