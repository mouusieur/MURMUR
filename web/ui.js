export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function timeAgo(ts) {
  if (!ts) return '—';
  const d = Date.now() - ts;
  if (d < 0) {
    const m = Math.round(-d / 60000);
    return m < 1 ? 'maintenant' : `dans ${m} min`;
  }
  const s = Math.round(d / 1000);
  if (s < 45) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const j = Math.round(h / 24);
  if (j < 7) return `il y a ${j} j`;
  return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

export function clockTime(ts) {
  return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function fullDate(ts) {
  return new Date(ts).toLocaleString('fr-FR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const clamp = (n, a = 0, b = 1) => Math.min(b, Math.max(a, Number(n) || 0));
export const pct = (n) => `${Math.round(clamp(n) * 100)}%`;

export const hueBg = (hue = 30, l = 58, s = 52) => `hsl(${hue} ${s}% ${l}%)`;
export const hueBgSoft = (hue = 30) => `hsl(${hue} 40% 18%)`;
export const hueInk = (hue = 30) => `hsl(${hue} 60% 70%)`;

export function initial(name = '?') {
  return esc(String(name).replace(/^@/, '').slice(0, 1).toUpperCase() || '?');
}

export function avatar(acc, size = 20) {
  if (!acc) return `<span class="avatar" style="width:${size}px;height:${size}px;background:#333">?</span>`;
  const hue = acc.hue ?? 30;
  return `<span class="avatar" title="@${esc(acc.handle)}" style="width:${size}px;height:${size}px;font-size:${
    Math.round(size * 0.46)
  }px;background:${hueBg(hue)}">${initial(acc.displayName || acc.handle)}</span>`;
}

export function orb(acc, size = 30, thinking = false) {
  const hue = acc?.hue ?? 30;
  return `<span class="agent-orb ${thinking ? 'thinking' : ''}" style="width:${size}px;height:${size}px;font-size:${Math.round(
    size * 0.38
  )}px;background:radial-gradient(circle at 32% 28%, hsl(${hue} 70% 68%), hsl(${hue} 52% 42%))">${initial(
    acc?.displayName || acc?.handle
  )}</span>`;
}

/** Markdown très restreint, échappé d'abord. */
export function md(text) {
  let s = esc(text);
  s = s.replace(/```([\s\S]*?)```/g, (_, c) => `<pre>${c.trim()}</pre>`);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/^&gt;\s?(.*)$/gm, '<span class="dim">$1</span>');
  const paras = s.split(/\n{2,}/).map((p) => (p.startsWith('<pre>') ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`));
  return paras.join('');
}

export function chip(label, cls = '') {
  return `<span class="chip ${cls}">${label}</span>`;
}

export function bar(value, cls = '') {
  return `<div class="bar ${cls}"><i style="width:${Math.round(clamp(value) * 100)}%"></i></div>`;
}

export function statusFr(status) {
  return { sleeping: 'endormi', awake: 'éveillé', thinking: 'pense', error: 'en panne' }[status] || status;
}

export function toast(msg, ms = 2600) {
  const el = document.getElementById('toasts');
  if (!el) return;
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = msg;
  el.appendChild(t);
  setTimeout(() => {
    t.style.transition = 'opacity .4s';
    t.style.opacity = '0';
    setTimeout(() => t.remove(), 400);
  }, ms);
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
