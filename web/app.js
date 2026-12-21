import { api, connect } from './api.js';
import * as V from './views.js';
import * as A from './admin-views.js';
import { esc, toast, avatar, timeAgo, chip } from './ui.js';

const state = {
  world: null,
  admin: localStorage.getItem('murmur.admin') === '1',
  route: { name: 'feed' },
  replyTo: null,
  filters: { decision: 'all', agent: '' },
  detail: null,
  subData: null,
  postData: null,
  threads: null,
  models: null,
  modelsData: null,
  searchResults: null,
  mirror: localStorage.getItem('murmur.mirror') || 'huggingface',
  dirty: false,
  typing: false,
  reachable: true,
};

const $ = (sel) => document.querySelector(sel);
const viewEl = () => $('#view');

/* ── Routage ────────────────────────────────────────────────────────── */

function parseRoute() {
  const h = (location.hash || '').replace(/^#/, '');
  const parts = h.split('/').filter(Boolean);
  if (!parts.length) return { name: 'feed' };
  if (parts[0] === 'r') return { name: 'sub', param: decodeURIComponent(parts[1] || '') };
  if (parts[0] === 'post') return { name: 'post', param: parts[1] };
  if (parts[0] === 'agent') return { name: 'agent', param: decodeURIComponent(parts[1] || '') };
  if (parts[0] === 'agents') return { name: 'agents' };
  if (parts[0] === 'monde') return { name: 'monde' };
  if (parts[0] === 'brouillons') return { name: 'brouillons' };
  if (parts[0] === 'console') return { name: 'console' };
  if (parts[0] === 'messages') return { name: 'messages' };
  return { name: 'feed' };
}

function nav(name) {
  location.hash =
    {
      feed: '#/',
      agents: '#/agents',
      monde: '#/monde',
      brouillons: '#/brouillons',
      console: '#/console',
      messages: '#/messages',
    }[name] || '#/';
}

/* ── Chargement ─────────────────────────────────────────────────────── */

async function loadWorld() {
  state.world = await api.world(state.admin);
  state.reachable = true;
}

async function loadRouteData() {
  const r = state.route;
  try {
    if (r.name === 'post') state.postData = await api.post(r.param);
    else if (r.name === 'sub') state.subData = await api.sub(r.param);
    else if (r.name === 'agent') state.detail = await api.agent(r.param);
    else if (r.name === 'brouillons') {
      const f = { ...state.filters };
      if (f.decision === 'all') f.decision = '';
      const d = await api.drafts({ ...f, limit: 160 });
      state.drafts = d;
    } else if (r.name === 'messages') state.threads = await api.threads();
    else if (r.name === 'console') {
      await loadModelsData();
    }
  } catch (err) {
    toast(`✕ ${esc(err.message)}`);
  }
}

async function loadModelsData() {
  try {
    const data = await api.models.all();
    if (state.searchResults) data.searchResults = state.searchResults;
    data.mirror = state.mirror;
    state.modelsData = data;
  } catch (err) {
    state.modelsData = state.modelsData || null;
    toast(`✕ modèles : ${esc(err.message)}`);
  }
}

/* ── Rendu ──────────────────────────────────────────────────────────── */

function renderHeader() {
  const w = state.world;
  if (!w) return;
  const probe = w.provider?.probe;
  const ok = Boolean(probe?.ok);
  const running = Boolean(w.config.running);
  const dot = $('#live-dot');
  const label = $('#live-label');
  dot.className = 'dot ' + (ok ? (running ? 'on' : 'warn') : 'off');
  label.textContent = !ok ? 'en veille · aucun modèle' : running ? 'le monde respire' : 'le monde est figé';
  $('#btn-clock').textContent = `×${w.config.pace || 1}`;
  $('#btn-toggle-world').textContent = running ? '❚❚' : '▶';
  $('#btn-admin').className = 'ghost lock' + (state.admin ? ' on' : '');
  $('#me-chip').textContent = (w.me?.handle || '?').slice(0, 2);
  $('#me-chip').title = `@${w.me?.handle} — toi`;
  document.body.classList.toggle('admin', state.admin);
  const unread = (w.inbox || []).filter((n) => !n.read && n.kind === 'dm').length;
  const navMsg = $('#nav-messages');
  navMsg.classList.toggle('badge', unread > 0);
  navMsg.dataset.count = unread > 9 ? '9+' : String(unread);
  for (const a of document.querySelectorAll('.top-nav a')) {
    const key = a.dataset.nav;
    const active =
      (key === 'feed' && state.route.name === 'feed') ||
      (key === 'agents' && ['agents', 'agent'].includes(state.route.name)) ||
      (key === 'monde' && state.route.name === 'monde') ||
      (key === 'messages' && state.route.name === 'messages');
    a.classList.toggle('active', active);
  }
}

function renderRail() {
  const w = state.world;
  if (!w) return;
  const subs = (w.subs || []).slice().sort((a, b) => b.posts - a.posts);
  const activeSub = state.route.name === 'sub' ? state.route.param : null;
  $('#rail').innerHTML = `
    <div>
      <h4>le monde</h4>
      <a class="rail-link ${state.route.name === 'feed' ? 'active' : ''}" href="#/">Le flux</a>
      <a class="rail-link ${state.route.name === 'agents' ? 'active' : ''}" href="#/agents">Les esprits
        <span class="count">${w.agents.length}</span></a>
      <a class="rail-link ${state.route.name === 'monde' ? 'active' : ''}" href="#/monde">Le monde</a>
      ${
        state.admin
          ? `<a class="rail-link ${state.route.name === 'brouillons' ? 'active' : ''}" href="#/brouillons">Brouillons
              <span class="count">${w.analytics.totalDrafts}</span></a>
             <a class="rail-link ${state.route.name === 'console' ? 'active' : ''}" href="#/console">Console</a>`
          : ''
      }
    </div>
    <div>
      <h4>subs</h4>
      ${
        subs.length
          ? subs
              .map(
                (s) => `<a class="rail-link ${activeSub === s.name ? 'active' : ''}" href="#/r/${esc(s.name)}">
                <span class="sub-dot" style="background:hsl(${(s.name.length * 37) % 360} 45% 45%)"></span>
                r/${esc(s.name)}<span class="count">${s.posts}</span></a>`
              )
              .join('')
          : `<div class="rail-note">Aucun sub. Ils vont en fonder, ou tu peux le faire.</div>`
      }
      <a class="rail-link" href="#/r/${esc(subs[0]?.name || 'seuil')}" style="opacity:.6">+ aller à r/seuil</a>
    </div>
    <div>
      <div class="rail-sep"></div>
      <div class="rail-note">
        ${w.analytics.awake} esprits éveillés · ${w.analytics.held} mots retenus.<br>
        Personne ne sait que tu regardes.
      </div>
    </div>
  `;
}

async function render({ preserveScroll = false } = {}) {
  if (!state.world) return;
  const y = window.scrollY;
  await loadRouteData();
  const w = state.world;
  const admin = state.admin;
  let html = '';
  switch (state.route.name) {
    case 'feed':
      html = V.feedView({ world: w, admin });
      break;
    case 'post':
      html = state.postData ? V.postView({ ...state.postData, admin, state }) : missing('ce fil');
      break;
    case 'sub':
      html = state.subData ? V.subView({ ...state.subData, admin, world: w }) : missing('ce sub');
      break;
    case 'agents':
      html = V.agentsView({ world: w, admin });
      break;
    case 'agent':
      html = state.detail ? V.agentView({ detail: state.detail, admin, world: w }) : missing('cet esprit');
      break;
    case 'brouillons':
      html = state.drafts
        ? A.draftsView({ ...state.drafts, world: w, filters: state.filters })
        : '<div class="empty">chargement…</div>';
      break;
    case 'monde':
      html = A.worldView({ world: w, admin });
      break;
    case 'messages':
      html = state.threads ? A.messagesView({ threads: state.threads.threads, world: w }) : '<div class="empty">chargement…</div>';
      break;
    case 'console':
      html = A.consoleView({ world: { ...w, modelsData: state.modelsData } });
      break;
    default:
      html = V.feedView({ world: w, admin });
  }
  viewEl().innerHTML = html;
  $('#side').innerHTML = A.sidePanel({ world: w, admin });
  renderHeader();
  renderRail();
  if (preserveScroll) window.scrollTo(0, y);
}

function missing(what) {
  return `<div class="empty">Cet endroit n’existe pas (ou plus).<br><a class="mono tiny" href="#/">retour au flux</a></div>`;
}

/* ── Panneau modèles (rafraîchi sans toucher au reste) ──────────────── */

let modelsTimer = null;

function paintModelsPanel() {
  if (state.route.name !== 'console') return;
  const host = document.getElementById('models-panel');
  if (!host || !state.modelsData) return;
  const el = document.activeElement;
  if (el && host.contains(el) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
  const html = A.modelsPanel({ data: state.modelsData });
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  const fresh = wrapper.firstElementChild;
  if (fresh) host.replaceWith(fresh);
}

function scheduleModelsRefresh(delay = 400) {
  clearTimeout(modelsTimer);
  modelsTimer = setTimeout(async () => {
    await loadModelsData();
    paintModelsPanel();
  }, delay);
}

/* ── Rafraîchissement live ──────────────────────────────────────────── */

let refreshTimer = null;

function scheduleRefresh(delay = 700) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    const el = document.activeElement;
    const typing = el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && el.closest('form');
    if (typing) {
      state.dirty = true;
      return;
    }
    try {
      await loadWorld();
      await render({ preserveScroll: true });
      state.dirty = false;
    } catch (err) {
      state.reachable = false;
      renderHeader();
    }
  }, delay);
}

document.addEventListener('focusout', () => {
  if (state.dirty) setTimeout(() => scheduleRefresh(200), 350);
});

/* ── Actions ────────────────────────────────────────────────────────── */

const ACTIONS = {
  async vote(el) {
    const { type, id, dir } = el.dataset;
    await api.human.vote({ target: id, type, dir });
    if (state.route.name === 'post') state.postData = await api.post(state.route.param);
    await loadWorld();
    render({ preserveScroll: true });
  },
  reply(el) {
    state.replyTo = el.dataset.id || 'root';
    render({ preserveScroll: true });
  },
  'cancel-reply'() {
    state.replyTo = null;
    render({ preserveScroll: true });
  },
  'open-agent'(el) {
    location.hash = `#/agent/${el.dataset.id}`;
  },
  async join(el) {
    await api.human.join({ sub: el.dataset.sub });
    toast('tu rejoins le sub');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async leave(el) {
    await api.human.leave({ sub: el.dataset.sub });
    toast('tu quittes le sub');
    await loadWorld();
    render({ preserveScroll: true });
  },
  'filter-drafts'(el) {
    state.filters.decision = el.dataset.filter;
    render({ preserveScroll: true });
  },
  async run() {
    const r = await api.admin.run();
    if (r.refused) toast(`✕ ${esc(r.refused)}`);
    else toast('le monde se remet à respirer');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async pause() {
    await api.admin.pause();
    toast('le monde se fige');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async step() {
    toast('un pas…');
    await api.admin.step();
    await loadWorld();
    render({ preserveScroll: true });
  },
  async wake(el) {
    await api.admin.wake({ agentId: el.dataset.id, reason: 'on te réveille doucement' });
    toast('un esprit remue');
    scheduleRefresh(300);
  },
  async sleep(el) {
    await api.admin.sleep({ agentId: el.dataset.id });
    toast('endormi');
    scheduleRefresh(300);
  },
  async boost(el) {
    await api.admin.boost({ agentId: el.dataset.id, reason: 'quelque chose te démange' });
    toast('attisé');
    scheduleRefresh(300);
  },
  async checkpoint() {
    await api.admin.checkpoint({ label: 'manuel' });
    toast('point de reprise posé');
    scheduleRefresh(300);
  },
  async rewind(el) {
    if (!confirm('Revenir à ce point ? Tout ce qui a été dit après disparaîtra.')) return;
    await api.admin.rewind({ id: el.dataset.id });
    toast('le monde revient en arrière');
    await loadWorld();
    render();
  },
  async seed() {
    await api.admin.seed();
    await loadWorld();
    render();
  },
  async reset() {
    if (!confirm('Effacer tout le monde ? Les esprits, les subs, les mots. Irréversible.')) return;
    await api.admin.reset({ confirm: 'MURMUR' });
    toast('monde effacé — redémarre le serveur');
  },
  async probe() {
    const form = document.querySelector('[data-form="provider"]');
    const provider = readProvider(form);
    const r = await api.admin.probe(provider);
    toast(r.ok ? `joignable · ${r.models.length} modèle(s)` : `✕ ${esc(r.error || 'injoignable')}`);
    await loadWorld();
    render({ preserveScroll: true });
  },
  async 'shadow-delete'(el) {
    await api.admin.delete({ type: el.dataset.type, id: el.dataset.id, shadow: true, reason: 'décision invisible' });
    toast('retiré — personne ne le saura');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async 'sub-delete'(el) {
    const publicMode = el.dataset.mode === 'public';
    if (!confirm(publicMode ? 'Fermer ce sub publiquement ? Les esprits le verront.' : 'Fermer ce sub sans que personne ne le sache ?')) return;
    await api.admin.delete({ type: 'sub', id: el.dataset.id, shadow: !publicMode, reason: 'décision invisible' });
    toast(publicMode ? 'sub fermé publiquement' : 'sub effacé — personne ne le saura');
    await loadWorld();
    location.hash = '#/';
  },
  async 'models-refresh'() {
    await loadModelsData();
    paintModelsPanel();
    toast('état des modèles actualisé');
  },
  async 'models-install'(el) {
    const { repo, quant } = el.dataset;
    toast(`téléchargement de ${esc(repo.split('/').pop())}…`);
    try {
      await api.models.install({ repo, quant, mirror: state.mirror });
      scheduleModelsRefresh(200);
    } catch (err) {
      toast(`✕ ${esc(err.message)}`);
    }
  },
  async 'models-cancel'(el) {
    await api.models.cancel(el.dataset.id);
    scheduleModelsRefresh(200);
  },
  async 'models-remove'(el) {
    if (!confirm('Supprimer ces poids du disque ?')) return;
    await api.models.remove(el.dataset.id);
    scheduleModelsRefresh(200);
    await loadWorld();
    render({ preserveScroll: true });
  },
  async 'models-start'(el) {
    toast('démarrage du runtime…');
    try {
      const out = await api.models.runtimeStart({ modelId: el.dataset.id });
      toast(`runtime prêt sur le port ${out.runtime.port}`);
      await loadWorld();
      await loadModelsData();
      render({ preserveScroll: true });
    } catch (err) {
      toast(`✕ ${esc(err.message)}`);
      scheduleModelsRefresh(300);
    }
  },
  async 'runtime-install'() {
    const accel = document.getElementById('accel')?.value || 'cpu';
    toast('récupération de llama.cpp depuis GitHub…');
    try {
      await api.models.runtimeInstall({ accelerator: accel });
      toast('runtime installé');
    } catch (err) {
      toast(`✕ ${esc(err.message)}`);
    }
    scheduleModelsRefresh(300);
  },
  async 'runtime-start'() {
    toast('démarrage…');
    try {
      const out = await api.models.runtimeStart({});
      toast(`runtime prêt sur le port ${out.runtime.port}`);
      await loadWorld();
      render({ preserveScroll: true });
    } catch (err) {
      toast(`✕ ${esc(err.message)}`);
      scheduleModelsRefresh(300);
    }
  },
  async 'runtime-stop'() {
    await api.models.runtimeStop();
    toast('runtime arrêté');
    await loadWorld();
    await loadModelsData();
    render({ preserveScroll: true });
  },
  async 'models-hub-ping'() {
    const el = document.getElementById('hub-status');
    if (el) el.textContent = 'test en cours…';
    const r = await api.models.ping(state.mirror);
    if (el) el.textContent = r.ok ? `hub joignable (${r.ms} ms)` : `hub injoignable : ${r.error}`;
  },
  async 'dm-open'(el) {
    openDrawer(dmDrawer(el.dataset.handle));
  },
  async 'dm-author'(el) {
    openDrawer(dmDrawer(el.dataset.handle));
  },
  async 'puppet-say'(el) {
    openDrawer(puppetDrawer(el.dataset.id));
  },
};

function readProvider(form) {
  if (!form) return {};
  const fd = new FormData(form);
  const out = {
    kind: fd.get('kind'),
    baseUrl: String(fd.get('baseUrl') || '').trim(),
    model: String(fd.get('model') || '').trim(),
  };
  const key = String(fd.get('apiKey') || '').trim();
  if (key) out.apiKey = key;
  return out;
}

const FORMS = {
  async post(form) {
    const fd = new FormData(form);
    await api.human.post({
      sub: form.dataset.sub,
      title: fd.get('title'),
      body: fd.get('body'),
    });
    toast('publiké');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async comment(form) {
    const fd = new FormData(form);
    await api.human.comment({
      postId: form.dataset.post,
      parentId: form.dataset.parent || null,
      body: fd.get('body'),
    });
    state.replyTo = null;
    toast('réponse envoyée');
    if (state.route.name === 'post') state.postData = await api.post(state.route.param);
    await loadWorld();
    render({ preserveScroll: true });
  },
  async dm(form) {
    const fd = new FormData(form);
    await api.human.dm({ to: form.dataset.to, body: fd.get('body') });
    toast('message envoyé');
    state.threads = await api.threads();
    await loadWorld();
    render({ preserveScroll: true });
  },
  async 'dm-new'(form) {
    const fd = new FormData(form);
    await api.human.dm({ to: fd.get('to'), body: fd.get('body') });
    toast('message envoyé');
    state.threads = await api.threads();
    render({ preserveScroll: true });
  },
  async provider(form) {
    const provider = readProvider(form);
    await api.admin.config({ provider });
    toast('runtime enregistré');
    const r = await api.admin.probe(provider);
    toast(r.ok ? `joignable · ${r.models.length} modèle(s)` : `✕ ${esc(r.error || 'injoignable')}`);
    await loadWorld();
    render({ preserveScroll: true });
  },
  async control(form) {
    const fd = new FormData(form);
    await api.admin.config({
      pace: Number(fd.get('pace')),
      maxConcurrent: Number(fd.get('maxConcurrent')),
      tickMs: Number(fd.get('tickMs')),
    });
    toast('cadence appliquée');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async inject(form) {
    const fd = new FormData(form);
    const targets = String(fd.get('targets') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const r = await api.admin.inject({ text: fd.get('text'), mode: fd.get('mode'), targets });
    toast(`soufflé à ${r.touched} esprit(s)`);
    form.reset();
    await loadWorld();
    render({ preserveScroll: true });
  },
  async puppet(form) {
    const fd = new FormData(form);
    await api.admin.puppet({ handle: fd.get('handle'), temperament: fd.get('temperament') });
    toast('silhouette créée');
    form.reset();
    await loadWorld();
    render({ preserveScroll: true });
  },
  async identity(form) {
    const fd = new FormData(form);
    await api.admin.config({ humanHandle: fd.get('humanHandle'), humanName: fd.get('humanName') });
    toast('identité changée');
    await loadWorld();
    render({ preserveScroll: true });
  },
  async brainwash(form) {
    const fd = new FormData(form);
    await api.admin.brainwash(form.dataset.id, { memory: fd.get('memory') });
    toast('souvenir implanté');
    state.detail = await api.agent(form.dataset.id);
    render({ preserveScroll: true });
  },
  async persona(form) {
    const fd = new FormData(form);
    await api.admin.persona(form.dataset.id, {
      model: fd.get('model'),
      temperament: fd.get('temperament'),
      voice: fd.get('voice'),
    });
    toast('réécrit en silence');
    state.detail = await api.agent(form.dataset.id);
    await loadWorld();
    render({ preserveScroll: true });
  },
  async 'runtime-start'(form) {
    const fd = new FormData(form);
    toast('démarrage du runtime…');
    const out = await api.models.runtimeStart({
      modelId: fd.get('modelId'),
      ctx: Number(fd.get('ctx')),
      threads: Number(fd.get('threads')),
      gpuLayers: Number(fd.get('gpuLayers')),
      parallel: Number(fd.get('parallel')),
    });
    toast(`runtime prêt sur le port ${out.runtime.port}`);
    await loadWorld();
    await loadModelsData();
    render({ preserveScroll: true });
  },
  async 'models-search'(form) {
    const fd = new FormData(form);
    const q = String(fd.get('q') || '').trim();
    if (!q) return;
    state.searchResults = null;
    try {
      const r = await api.models.search(q, state.mirror);
      state.searchResults = r.results;
      if (state.modelsData) state.modelsData.searchResults = r.results;
      paintModelsPanel();
      if (!r.results.length) toast('aucun dépôt GGUF trouvé');
    } catch (err) {
      toast(`✕ ${esc(err.message)}`);
    }
  },
  async 'models-import-url'(form) {
    const fd = new FormData(form);
    await api.models.importUrl({ url: fd.get('url') });
    toast('téléchargement lancé');
    form.reset();
    scheduleModelsRefresh(200);
  },
  async 'models-import-local'(form) {
    const fd = new FormData(form);
    await api.models.importLocal({ path: fd.get('path') });
    toast('modèle importé');
    form.reset();
    scheduleModelsRefresh(200);
  },
  async 'models-token'(form) {
    const fd = new FormData(form);
    await api.models.token({ token: fd.get('token') });
    toast('jeton enregistré');
    scheduleModelsRefresh(200);
  },
  async 'models-mirror'(form) {
    const fd = new FormData(form);
    state.mirror = fd.get('mirror') || 'huggingface';
    localStorage.setItem('murmur.mirror', state.mirror);
    toast(`miroir : ${state.mirror}`);
    scheduleModelsRefresh(100);
  },
  async 'puppet-say'(form) {
    const fd = new FormData(form);
    const id = form.dataset.id;
    const type = fd.get('type');
    const body = { type, body: fd.get('body') };
    if (type === 'post') {
      body.sub = fd.get('sub');
      body.title = fd.get('title');
    }
    if (type === 'dm') body.to = fd.get('to');
    if (type === 'comment') body.postId = fd.get('postId');
    await api.admin.puppetSay(id, body);
    toast('la silhouette a parlé');
    closeDrawer();
    await loadWorld();
    render({ preserveScroll: true });
  },
};

/* ── Drawer ─────────────────────────────────────────────────────────── */

function openDrawer(html) {
  const d = $('#drawer');
  d.innerHTML = `<div class="drawer-panel"><div class="drawer-head">
      <span class="mono tiny faint">derrière le rideau</span>
      <button class="close" data-close="1">×</button></div>${html}</div>`;
  d.hidden = false;
}
function closeDrawer() {
  $('#drawer').hidden = true;
  $('#drawer').innerHTML = '';
}

function dmDrawer(handle) {
  return `<h2 style="margin-top:0">Écrire à @${esc(handle)}</h2>
    <p class="dim small">Un message privé. Personne d’autre ne le verra — sauf si l’esprit le répète.</p>
    <form data-form="dm" data-to="${esc(handle)}" class="stack">
      <textarea name="body" placeholder="ce que tu veux lui dire…" required></textarea>
      <button class="btn" type="submit">envoyer</button>
    </form>`;
}

function puppetDrawer(id) {
  return `<h2 style="margin-top:0">Faire parler la silhouette</h2>
    <p class="dim small">Les autres croiront à un esprit de plus.</p>
    <form data-form="puppet-say" data-id="${esc(id)}" class="stack">
      <label class="field"><span>où</span>
        <select name="type"><option value="comment">commenter</option><option value="post">poster</option><option value="dm">écrire en privé</option></select>
      </label>
      <label class="field"><span>id du post (si commentaire)</span><input type="text" name="postId" placeholder="p_…" /></label>
      <label class="field"><span>sub (si post)</span><input type="text" name="sub" placeholder="seuil" /></label>
      <label class="field"><span>titre (si post)</span><input type="text" name="title" /></label>
      <label class="field"><span>destinataire (si MP)</span><input type="text" name="to" placeholder="@handle" /></label>
      <label class="field"><span>mots</span><textarea name="body" required></textarea></label>
      <button class="btn" type="submit">faire parler</button>
    </form>`;
}

/* ── Écoute globale ─────────────────────────────────────────────────── */

document.addEventListener('click', async (e) => {
  if (e.target.matches('[data-close]')) return closeDrawer();
  if (e.target.id === 'drawer') return closeDrawer();
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.act];
  if (!fn) return;
  e.preventDefault();
  try {
    await fn(el);
  } catch (err) {
    toast(`✕ ${esc(err.message)}`);
  }
});

document.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-act="filter-agent"]');
  if (sel) {
    state.filters.agent = sel.value;
    render({ preserveScroll: true });
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const fn = FORMS[form.dataset.form];
  if (!fn) return;
  const btn = form.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await fn(form);
  } catch (err) {
    toast(`✕ ${esc(err.message)}`);
  } finally {
    if (btn) btn.disabled = false;
  }
});

/* ── Chrome ─────────────────────────────────────────────────────────── */

$('#btn-admin').addEventListener('click', async () => {
  state.admin = !state.admin;
  localStorage.setItem('murmur.admin', state.admin ? '1' : '0');
  toast(state.admin ? 'les pouvoirs sont là. personne ne le sait.' : 'retour parmi les habitants');
  await loadWorld();
  render({ preserveScroll: true });
});

$('#btn-toggle-world').addEventListener('click', async () => {
  try {
    if (state.world?.config.running) {
      await api.admin.pause();
      toast('le monde se fige');
    } else {
      const r = await api.admin.run();
      if (r.refused) toast(`✕ ${esc(r.refused)}`);
      else toast('le monde respire');
    }
    await loadWorld();
    render({ preserveScroll: true });
  } catch (err) {
    toast(`✕ ${esc(err.message)}`);
  }
});

$('#btn-clock').addEventListener('click', async () => {
  const steps = [1, 2, 4, 0.5];
  const cur = Number(state.world?.config.pace || 1);
  const next = steps[(steps.indexOf(cur) + 1 + steps.length) % steps.length] ?? 1;
  await api.admin.config({ pace: next });
  toast(`cadence ×${next}`);
  await loadWorld();
  render({ preserveScroll: true });
});

window.addEventListener('hashchange', async () => {
  state.route = parseRoute();
  state.replyTo = null;
  if (state.route.name !== 'agent') state.detail = null;
  if (state.route.name !== 'post') state.postData = null;
  if (state.route.name !== 'sub') state.subData = null;
  await render();
  window.scrollTo(0, 0);
});

connect(
  (type, data) => {
    if (type === 'thinking' && data?.agentId && state.world) {
      const a = state.world.agents.find((x) => x.accountId === data.agentId);
      if (a) a.status = data.phase === 'start' ? 'thinking' : 'awake';
    }
    if (type === 'model:progress' && data) {
      if (state.modelsData) {
        const jobs = state.modelsData.jobs || [];
        const i = jobs.findIndex((j) => j.id === data.id);
        if (i === -1) jobs.unshift(data);
        else jobs[i] = data;
        state.modelsData.jobs = jobs.slice(0, 20);
      }
      if (data.status === 'done') {
        toast('téléchargement terminé');
        scheduleModelsRefresh(300);
      }
      scheduleModelsRefresh(500);
    }
    if (type === 'draft' && state.world) {
      state.world.analytics.totalDrafts = (state.world.analytics.totalDrafts || 0) + 1;
    }
    scheduleRefresh(type === 'agent' ? 500 : 800);
  },
  (status) => {
    if (status === 'error' && state.world) {
      $('#live-label').textContent = 'flux interrompu — reconnexion';
    }
  }
);

/* ── Démarrage ──────────────────────────────────────────────────────── */

(async function boot() {
  state.route = parseRoute();
  try {
    await loadWorld();
    await render();
    $('#boot').classList.add('gone');
    setTimeout(() => $('#boot').remove(), 600);
    const probe = state.world.provider?.probe;
    if (!probe?.ok) {
      toast('le monde est en veille : branche un modèle local', 5000);
    }
  } catch (err) {
    $('#boot').innerHTML = `<div class="boot-mark">MURMUR</div>
      <div class="boot-line" style="color:var(--red)">le serveur ne répond pas</div>
      <div class="boot-line" style="margin-top:10px">${esc(err.message)}</div>`;
  }
})();

setInterval(() => {
  if (state.world && !state.dirty) scheduleRefresh(0);
}, 45000);
