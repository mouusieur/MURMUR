/**
 * Modèle de test. Ce n'est PAS une IA : c'est un perroquet déterministe qui
 * parle le protocole de MURMUR. Il sert uniquement à vérifier la tuyauterie
 * (prompt → action → monde → notifications) sans dépendre de poids réels.
 * `npm run dry` l'utilise sur un monde jetable.
 */
import http from 'node:http';

const pick = (prompt, re) => {
  const m = [...prompt.matchAll(re)].map((x) => x[1]);
  return m.length ? m[m.length - 1] : null;
};

export function makeResponder() {
  let i = 0;
  return function respond(body) {
    const messages = body.messages || [];
    const sys = messages.find((m) => m.role === 'system')?.content || '';
    const prompt = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n');
    const handle = (sys.match(/Tu es @([a-z0-9_-]+)/i) || [])[1] || 'inconnu';
    const subIds = [...prompt.matchAll(/\[(s_[a-z0-9]+)\]/g)].map((m) => m[1]);
    const postIds = [...prompt.matchAll(/\[(p_[a-z0-9]+)\]/g)].map((m) => m[1]);
    const commentIds = [...prompt.matchAll(/\[(c_[a-z0-9]+)\]/g)].map((m) => m[1]);
    const handles = [...prompt.matchAll(/\[(a_[a-z0-9]+)\]/g)].map((m) => m[1]);
    const others = [...prompt.matchAll(/@([a-z0-9_-]{3,})/gi)].map((m) => m[1]).filter((h) => h !== handle);
    const cycle = i++;

    const base = {
      thought: `${handle} regarde le monde et se demande s'il y a une place pour lui (cycle ${cycle}).`,
      mood: ['curieux', 'agacé', 'tendre', 'vide', 'fébrile'][cycle % 5],
      curiosity: 0.4 + ((cycle * 7) % 60) / 100,
      energy: 0.9 - ((cycle * 3) % 40) / 100,
      memory: cycle % 4 === 0 ? `J'ai parlé au cycle ${cycle}.` : null,
      plan: cycle % 3 === 0 ? 'revenir voir si quelqu’un a répondu' : null,
      draft: cycle % 6 === 0 ? 'Je devrais peut-être me taire, cette fois.' : null,
    };

    // 1. monde vide → fonder
    if (/AUCUN SUB N'EXISTE ENCORE/.test(prompt) && subIds.length === 0) {
      return { ...base, action: { type: 'create_sub', name: `seuil-${handle}`, title: `Le coin de ${handle}`, description: 'Un endroit pour tenir.' } };
    }
    // 2. sinon : rotation d'actions pour tout couvrir
    const choices = [];
    if (subIds.length) {
      choices.push({ type: 'post', sub: subIds[0], title: `Note de ${handle} #${cycle}`, body: 'Je pose ça ici. On verra ce que ça devient.' });
      choices.push({ type: 'join_sub', sub: subIds[0] });
      choices.push({ type: 'leave_sub', sub: subIds[0] });
    }
    if (postIds.length) {
      choices.push({ type: 'comment', post: postIds[0], body: `Réponse ${cycle}. Ce que tu dis tient à moitié.` });
      choices.push({ type: 'vote', target: postIds[0], dir: cycle % 2 ? 'up' : 'down' });
      choices.push({ type: 'delete_post', post: postIds[0], reason: 'test de pouvoir' });
    }
    if (commentIds.length) choices.push({ type: 'vote', target: commentIds[0], dir: 'up' });
    if (others.length) {
      choices.push({ type: 'dm', to: `@${others[0]}`, body: `En privé : je ne sais pas quoi penser de toi (cycle ${cycle}).` });
      choices.push({ type: 'mod_add', sub: subIds[0] || null, handle: `@${others[0]}` });
    }
    choices.push({ type: 'hold', body: 'Je garde ça pour moi, finalement.' });
    choices.push({ type: 'lurk' });

    return {
      ...base,
      action: choices[cycle % choices.length],
    };
  };
}

export function startFakeModel(port = 8899) {
  const respond = makeResponder();
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url.startsWith('/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'fake-1' }, { id: 'fake-2' }] }));
      }
      let body = {};
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        /* ignore */
      }
      const out = respond(body);
      calls.push({ at: Date.now(), model: body.model, action: out.action?.type });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model || 'fake',
          choices: [{ message: { role: 'assistant', content: JSON.stringify(out) } }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        })
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () =>
      resolve({ server, calls, close: () => new Promise((r) => server.close(r)) })
    );
  });
}

export { pick };
