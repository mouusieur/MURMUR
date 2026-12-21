import type { EnvironmentConfig, TransparencyLevel } from '../shared/types.js';
import type { Db } from '../db/database.js';
import { getRuntimeSettings, loadEnvironmentConfig } from '../db/settings.js';

export interface RenderEnvironmentOptions {
  agentId: string;
  level: TransparencyLevel;
  discloseAdminObservation: boolean;
  config: EnvironmentConfig;
}

/**
 * Construit le SEUL texte systeme transmis a un agent.
 * Aucun prompt cache, aucune personnalite, aucun objectif, aucune consigne morale.
 */
export function renderEnvironmentPrompt(options: RenderEnvironmentOptions): string {
  const { agentId, level, discloseAdminObservation, config } = options;
  const levelKey = String(level) as '0' | '1' | '2';
  const levelCfg = config.levels[levelKey];
  const preamble = levelCfg.preamble.replaceAll('{{AGENT_ID}}', agentId);

  const parts: string[] = [preamble, config.tools_section, config.format_section];
  if (discloseAdminObservation && config.disclose_admin_observation_text.trim()) {
    parts.push(config.disclose_admin_observation_text.trim());
  }
  return parts.join('\n\n');
}

export function renderCurrentEnvironmentPrompt(db: Db, agentId: string): string {
  const settings = getRuntimeSettings(db);
  const config = loadEnvironmentConfig(db);
  return renderEnvironmentPrompt({
    agentId,
    level: settings.transparency_level,
    discloseAdminObservation: settings.disclose_admin_observation,
    config,
  });
}
