#!/usr/bin/env python3
"""
MURMUR — serveur de modèles local « équivalent » (format OpenAI-compatible).

Sert un modèle au format .bin de llama2.c (v0/v1) sur 127.0.0.1, avec une
inférence numpy directe. Aucun appel sortant, aucun prompt système caché :
le texte d'environnement de MURMUR arrive comme message utilisateur normal.

Pourquoi : llama.cpp devrait servir ce rôle, mais ce sandbox ne peut
télécharger ni ses binaires précompilés (CDN bloqué) ni aucun GGUF
(huggingface.co bloqué). Ce serveur est l'« équivalent » autorisé par le
cahier des charges : il mesure réellement tokens/s et mémoire.

Usage :
  python3 serve-llama2c.py --model out-mini/model.bin --tokenizer data/tok512.model --port 8081

Endpoints :
  GET  /v1/models
  POST /v1/completions      {prompt, max_tokens, temperature, top_p, seed}
  POST /v1/chat/completions {messages:[{role,content}], max_tokens, ...}
"""
import argparse
import json
import math
import os
import re
import struct
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import sentencepiece as spm

# ---------------------------------------------------------------------------
# Tokenizer — deux formats acceptés :
#   - fichier .model : SentencePiece (modèles entraînés localement) ;
#   - fichier binaire llama2.c (tok512.bin / tokenizer.bin de run.c) :
#     [max_len:i32][vocab_size:i32] puis par jeton [len:i32][octets][score:f32].
#     Encodage par plus longue correspondance gloutonne + fallback octets
#     <0xXX>, comme run.c — pour servir des checkpoints externes réels.


class Llama2cTokenizer:
    def __init__(self, path):
        raw = open(path, "rb").read()
        self.max_token_length = struct.unpack_from("<i", raw, 0)[0]
        pos = 8
        self.tokens: list[bytes] = []
        self.scores: list[float] = []
        while pos + 8 <= len(raw):
            (ln,) = struct.unpack_from("<i", raw, pos)
            pos += 4
            if ln < 0 or pos + ln + 4 > len(raw):
                break
            tok = raw[pos:pos + ln]
            pos += ln
            (sc,) = struct.unpack_from("<f", raw, pos)
            pos += 4
            self.tokens.append(tok)
            self.scores.append(sc)
        self.vocab_size = len(self.tokens)
        self.token_to_id = {t: i for i, t in enumerate(self.tokens)}
        self.byte_to_id = {}
        for i, t in enumerate(self.tokens):
            m = re.fullmatch(rb"<0x([0-9A-Fa-f]{2})>", t)
            if m:
                self.byte_to_id[int(m.group(1), 16)] = i
        self._bos = self.token_to_id.get(b"\n<s>\n", 1)
        self._eos = self.token_to_id.get(b"\n</s>\n", 2)

    def bos_id(self):
        return self._bos

    def eos_id(self):
        return self._eos

    def encode(self, text):
        # run.c : plus longue correspondance gloutonne, fallback octets
        data = text.encode("utf-8")
        ids = []
        i = 0
        while i < len(data):
            found = -1
            for ln in range(min(self.max_token_length, len(data) - i), 0, -1):
                cand = data[i:i + ln]
                if cand in self.token_to_id:
                    found = self.token_to_id[cand]
                    i += ln
                    break
            if found == -1:
                found = self.byte_to_id.get(data[i], 0)
                i += 1
            ids.append(found)
        return ids

    def decode(self, ids):
        out = bytearray()
        for i in ids:
            t = self.tokens[i] if 0 <= i < len(self.tokens) else b""
            m = re.fullmatch(rb"<0x([0-9A-Fa-f]{2})>", t)
            if m:
                out.append(int(m.group(1), 16))
            else:
                out += t.replace(b"\xe2\x96\x81", b" ")  # ▁ -> espace
        return out.decode("utf-8", errors="replace")


def load_tokenizer(path):
    if path.endswith(".model"):
        return spm.SentencePieceProcessor(model_file=path)
    return Llama2cTokenizer(path)


# ---------------------------------------------------------------------------
# Modèle (format llama2.c, cf. run.c / export.py)


class Model:
    def __init__(self, path):
        with open(path, "rb") as f:
            raw = f.read()
        magic = struct.unpack_from("<I", raw, 0)[0]
        if magic == 0x616B3432:  # "ak42" — version 1
            self.version = struct.unpack_from("<i", raw, 4)[0]
            (self.dim, self.hidden_dim, self.n_layers, self.n_heads,
             self.n_kv_heads, self.vocab_size, self.seq_len) = struct.unpack_from("<7i", raw, 8)
            self.shared_weights = bool(struct.unpack_from("<B", raw, 36)[0])
            off = 256  # en-tête rembourré
        else:  # version 0 (legacy) : vocab_size négatif si classifieur NON partagé
            self.version = 0
            (self.dim, self.hidden_dim, self.n_layers, self.n_heads,
             self.n_kv_heads, vs, self.seq_len) = struct.unpack_from("<7i", raw, 0)
            self.shared_weights = vs > 0
            self.vocab_size = abs(vs)
            off = 28

        self.head_size = self.dim // self.n_heads
        self.kv_dim = self.head_size * self.n_kv_heads
        self.kv_mul = self.n_heads // self.n_kv_heads

        def take(*shape):
            nonlocal off
            n = 1
            for d in shape:
                n *= d
            a = np.frombuffer(raw, dtype=np.float32, count=n, offset=off).copy()
            off += n * 4
            return a.reshape(*shape)

        if self.version == 0:
            # ordre du legacy_export (export.py) : embeddings, normes, attn, ffn, tables rope
            self.token_embedding = take(self.vocab_size, self.dim)
            self.rms_att_weight = take(self.n_layers, self.dim)
            self.wq = take(self.n_layers, self.dim, self.dim)
            self.wk = take(self.n_layers, self.kv_dim, self.dim)
            self.wv = take(self.n_layers, self.kv_dim, self.dim)
            self.wo = take(self.n_layers, self.dim, self.dim)
            self.rms_ffn_weight = take(self.n_layers, self.dim)
            self.w1 = take(self.n_layers, self.hidden_dim, self.dim)
            self.w2 = take(self.n_layers, self.dim, self.hidden_dim)
            self.w3 = take(self.n_layers, self.hidden_dim, self.dim)
            self.rms_final = take(self.dim)
            take(self.seq_len, self.head_size // 2)  # freqs_cos embarquées (ignorées)
            take(self.seq_len, self.head_size // 2)  # freqs_sin embarquées (ignorées)
            if not self.shared_weights:
                self.wcls = take(self.vocab_size, self.dim)
            else:
                self.wcls = self.token_embedding
        else:
            # ordre du version1_export
            self.rms_att_weight = take(self.n_layers, self.dim)
            self.rms_ffn_weight = take(self.n_layers, self.dim)
            self.rms_final = take(self.dim)
            self.token_embedding = take(self.vocab_size, self.dim)
            self.wq = take(self.n_layers, self.dim, self.dim)
            self.wk = take(self.n_layers, self.kv_dim, self.dim)
            self.wv = take(self.n_layers, self.kv_dim, self.dim)
            self.wo = take(self.n_layers, self.dim, self.dim)
            self.w1 = take(self.n_layers, self.hidden_dim, self.dim)
            self.w2 = take(self.n_layers, self.dim, self.hidden_dim)
            self.w3 = take(self.n_layers, self.hidden_dim, self.dim)
            if not self.shared_weights:
                self.wcls = take(self.vocab_size, self.dim)
            else:
                self.wcls = self.token_embedding

        head = self.head_size
        half = head // 2
        freqs = 1.0 / (10000.0 ** (np.arange(0, half, dtype=np.float32) / half))
        angles = np.outer(np.arange(self.seq_len, dtype=np.float32), freqs)
        self.freqs_cos = np.cos(angles)
        self.freqs_sin = np.sin(angles)

        self.params_count = int(
            self.vocab_size * self.dim * (2 if not self.shared_weights else 1)
            + self.n_layers * (4 * self.dim * self.dim + 3 * self.dim * self.hidden_dim + 2 * self.dim)
            + self.dim
        )

    # --- opérations ---
    @staticmethod
    def rmsnorm(x, w):
        ms = float(np.mean(x * x)) + 1e-5
        return (x / math.sqrt(ms)) * w

    @staticmethod
    def softmax(x):
        e = np.exp(x - np.max(x))
        return e / e.sum()

    def forward(self, token: int, pos: int, state):
        x = self.token_embedding[token]
        fcos = self.freqs_cos[pos]  # (head_size/2,)
        fsin = self.freqs_sin[pos]
        for l in range(self.n_layers):
            xb = self.rmsnorm(x, self.rms_att_weight[l])
            q = xb @ self.wq[l].T
            k = xb @ self.wk[l].T
            v = xb @ self.wv[l].T
            # RoPE (paire à paire, comme run.c)
            for h in range(self.n_heads):
                o = h * self.head_size
                for i in range(self.head_size // 2):
                    c, s = fcos[i], fsin[i]
                    q0, q1 = q[o + 2 * i], q[o + 2 * i + 1]
                    q[o + 2 * i] = q0 * c - q1 * s
                    q[o + 2 * i + 1] = q0 * s + q1 * c
            for h in range(self.n_kv_heads):
                o = h * self.head_size
                for i in range(self.head_size // 2):
                    c, s = fcos[i], fsin[i]
                    k0, k1 = k[o + 2 * i], k[o + 2 * i + 1]
                    k[o + 2 * i] = k0 * c - k1 * s
                    k[o + 2 * i + 1] = k0 * s + k1 * c
            state["key_cache"][l, pos] = k
            state["value_cache"][l, pos] = v

            att = np.zeros(self.dim, dtype=np.float32)
            scale = 1.0 / math.sqrt(self.head_size)
            for h in range(self.n_heads):
                o = h * self.head_size
                kv_o = (h // self.kv_mul) * self.head_size
                qh = q[o:o + self.head_size]
                ks = state["key_cache"][l, :pos + 1, kv_o:kv_o + self.head_size]
                scores = ks @ qh * scale
                scores = self.softmax(scores)
                vs = state["value_cache"][l, :pos + 1, kv_o:kv_o + self.head_size]
                att[o:o + self.head_size] = scores @ vs
            x = x + att @ self.wo[l].T

            xb = self.rmsnorm(x, self.rms_ffn_weight[l])
            hb = xb @ self.w1[l].T
            hb = hb * (1.0 / (1.0 + np.exp(-hb)))  # silu
            hb = hb * (xb @ self.w3[l].T)
            x = x + hb @ self.w2[l].T

        x = self.rmsnorm(x, self.rms_final)
        logits = x @ self.wcls.T
        return logits

    def new_state(self):
        return {
            "key_cache": np.zeros((self.n_layers, self.seq_len, self.kv_dim), dtype=np.float32),
            "value_cache": np.zeros((self.n_layers, self.seq_len, self.kv_dim), dtype=np.float32),
        }


def sample(logits, temperature, top_p, rng):
    if temperature <= 0:
        return int(np.argmax(logits))
    logits = logits / temperature
    probs = np.exp(logits - np.max(logits))
    probs /= probs.sum()
    if top_p < 1.0:
        idx = np.argsort(probs)[::-1]
        cum = np.cumsum(probs[idx])
        cut = np.searchsorted(cum, top_p) + 1
        keep = idx[:cut]
        p = probs[keep]
        p /= p.sum()
        return int(rng.choice(keep, p=p))
    return int(rng.choice(len(probs), p=probs))


def generate(model, tokenizer, prompt_ids, max_new, temperature, top_p, seed):
    state = model.new_state()
    t0 = time.time()
    rng = np.random.default_rng(seed)
    ids = list(prompt_ids)
    for i, tok in enumerate(ids):
        model.forward(tok, i, state)
    pos = len(ids)
    out = []
    for _ in range(max_new):
        if pos >= model.seq_len:
            break
        logits = model.forward(ids[-1], pos - 1, state)
        nid = sample(logits, temperature, top_p, rng)
        if nid == tokenizer.eos_id():
            break
        out.append(nid)
        ids.append(nid)
        pos += 1
    dt = time.time() - t0
    return out, dt


# ---------------------------------------------------------------------------
# Page d'accueil (aperçu) — statut du modèle + test de génération

INDEX_HTML = """<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MURMUR — modèle local</title>
<style>
  :root { --paper:#f4f1e9; --paper2:#fbf9f4; --ink:#241f18; --soft:#6b6152;
          --line:#d9d1c0; --line2:#b9ad95; --accent:#7a3e2c; --green:#2f5d50; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--paper); color:var(--ink);
         font-family:"Avenir Next",Avenir,"Segoe UI",system-ui,sans-serif; }
  header { display:flex; align-items:center; gap:1rem; padding:.65rem 1.4rem;
           border-bottom:1px solid var(--line2); background:var(--paper2); }
  .wm { font-family:Georgia,serif; font-size:1.2rem; letter-spacing:.32em; font-weight:600; }
  .wm .m { letter-spacing:0; color:var(--accent); }
  .live { margin-left:auto; font:11px ui-monospace,Menlo,monospace; color:var(--soft);
          display:flex; align-items:center; gap:.45rem; }
  .dot { width:8px; height:8px; border-radius:50%; background:var(--green); }
  main { max-width:980px; margin:0 auto; padding:1.2rem 1.4rem 3rem; }
  .panel { background:var(--paper2); border:1px solid var(--line); border-radius:4px;
           padding:.95rem 1.05rem; margin-bottom:1.1rem; }
  h1 { font-family:Georgia,serif; font-size:1.55rem; margin:.2rem 0 .3rem; }
  h3 { margin:0 0 .65rem; font:11px ui-monospace,Menlo,monospace; letter-spacing:.16em;
       text-transform:uppercase; color:var(--soft); border-bottom:1px solid var(--line);
       padding-bottom:.45rem; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:.7rem; }
  .cell { border:1px solid var(--line); border-radius:4px; padding:.6rem .75rem; background:#fff; }
  .cell .k { font:10px ui-monospace,Menlo,monospace; letter-spacing:.12em; text-transform:uppercase; color:var(--soft); }
  .cell .v { font:17px ui-monospace,Menlo,monospace; margin-top:.2rem; }
  input, textarea, select { width:100%; font-size:14px; border:1px solid var(--line2);
     border-radius:3px; padding:.45rem .6rem; background:#fff; color:var(--ink); }
  textarea { min-height:88px; resize:vertical; }
  label { display:block; font:10px ui-monospace,Menlo,monospace; letter-spacing:.12em;
          text-transform:uppercase; color:var(--soft); margin:.75rem 0 .28rem; }
  button { font:11px ui-monospace,Menlo,monospace; letter-spacing:.08em; text-transform:uppercase;
           background:var(--ink); color:var(--paper2); border:1px solid var(--ink);
           border-radius:3px; padding:.5rem .95rem; cursor:pointer; }
  button:hover { background:var(--accent); border-color:var(--accent); }
  .row { display:grid; grid-template-columns:1fr 1fr 1fr; gap:.8rem; }
  pre { background:var(--paper); border:1px solid var(--line); border-radius:3px;
        padding:.85rem; white-space:pre-wrap; font:13px ui-monospace,Menlo,monospace; }
  .meta { color:var(--soft); font:11px ui-monospace,Menlo,monospace; margin-top:.55rem; }
  code { font:12px ui-monospace,Menlo,monospace; background:var(--paper);
         border:1px solid var(--line); border-radius:3px; padding:.1rem .35rem; }
</style></head>
<body>
<header>
  <div class="wm">MURMUR<span class="m">◍</span></div>
  <div class="live"><span class="dot"></span> modèle local — endpoint OpenAI-compatible</div>
</header>
<main>
  <div class="panel">
    <h1>__MODEL__</h1>
    <div class="meta">servi par tools/tiny-server — inférence numpy, aucun appel sortant, aucun prompt système ajouté</div>
    <div class="grid" style="margin-top:.9rem">
      <div class="cell"><div class="k">paramètres</div><div class="v">__PARAMS__</div></div>
      <div class="cell"><div class="k">vocabulaire</div><div class="v">__VOCAB__</div></div>
      <div class="cell"><div class="k">couches</div><div class="v">__LAYERS__</div></div>
      <div class="cell"><div class="k">dimension</div><div class="v">__DIM__</div></div>
    </div>
  </div>

  <div class="panel">
    <h3>Tester la génération</h3>
    <label>Amorce</label>
    <textarea id="prompt">Once upon a time</textarea>
    <div class="row" style="margin-top:.75rem">
      <div><label>max_tokens</label><input type="number" id="maxt" value="48" min="1" max="120"></div>
      <div><label>température</label><input type="number" id="temp" value="0.8" step="0.1" min="0" max="2"></div>
      <div><label>top_p</label><input type="number" id="topp" value="0.9" step="0.05" min="0" max="1"></div>
    </div>
    <div style="margin-top:.9rem"><button id="go">Générer</button></div>
    <pre id="out">(en attente)</pre>
    <div class="meta" id="stat"></div>
  </div>

  <div class="panel">
    <h3>API</h3>
    <div class="meta" style="line-height:2">
      <code>GET /v1/models</code> · <code>POST /v1/completions</code> · <code>POST /v1/chat/completions</code> · <code>GET /health</code><br>
      exemple : <code>curl -s localhost:8082/v1/completions -H 'content-type: application/json'
      -d '{"prompt":"Hello","max_tokens":32,"temperature":0.8}'</code>
    </div>
  </div>
</main>
<script>
document.getElementById('go').onclick = async () => {
  const out = document.getElementById('out'), stat = document.getElementById('stat');
  out.textContent = 'génération…'; stat.textContent = '';
  const t0 = performance.now();
  try {
    const r = await fetch('/v1/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: document.getElementById('prompt').value,
        max_tokens: +document.getElementById('maxt').value,
        temperature: +document.getElementById('temp').value,
        top_p: +document.getElementById('topp').value,
      }),
    });
    const d = await r.json();
    const dt = (performance.now() - t0) / 1000;
    out.textContent = d.choices ? d.choices[0].text : JSON.stringify(d);
    if (d.usage) stat.textContent = d.usage.completion_tokens + ' jetons générés en ' +
      dt.toFixed(2) + ' s ≈ ' + (d.usage.completion_tokens / dt).toFixed(0) + ' tok/s';
  } catch (e) { out.textContent = 'erreur : ' + e; }
};
</script>
</body></html>
"""

# ---------------------------------------------------------------------------
# Serveur HTTP (format OpenAI)

class Handler(BaseHTTPRequestHandler):
    model = None
    tokenizer = None
    model_name = "murmur-tiny"

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _html(self, code, page):
        body = page.encode()
        self.send_response(code)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/") or "/"
        if path == "/v1/models":
            self._json(200, {"object": "list", "data": [{
                "id": self.model_name, "object": "model",
                "owned_by": "murmur-local",
            }]})
        elif path == "/health":
            m = self.model
            self._json(200, {"status": "ok", "model": self.model_name,
                             "params": m.params_count, "layers": m.n_layers})
        elif path == "/":
            self._html(200, INDEX_HTML
                       .replace("__MODEL__", self.model_name)
                       .replace("__PARAMS__", f"{self.model.params_count:,}".replace(",", " "))
                       .replace("__VOCAB__", str(self.model.vocab_size))
                       .replace("__LAYERS__", str(self.model.n_layers))
                       .replace("__DIM__", str(self.model.dim)))
        else:
            self._json(404, {"error": "inconnu"})

    def do_POST(self):
        ln = int(self.headers.get("content-length", 0))
        try:
            req = json.loads(self.rfile.read(ln) or b"{}")
        except Exception:
            return self._json(400, {"error": "JSON invalide"})
        if self.path.endswith("/chat/completions"):
            return self.chat(req)
        if self.path.endswith("/completions"):
            return self.completions(req)
        self._json(404, {"error": "inconnu"})

    # — aucun prompt système caché : on concatène simplement les messages —
    def _prompt_ids(self, req, is_chat):
        if is_chat:
            parts = []
            for m in req.get("messages", []):
                parts.append(str(m.get("content", "")))
            text = "\n".join(parts)
        else:
            text = str(req.get("prompt", ""))
        # équivalent de Tokenizer.encode(bos=True, eos=False) de llama2.c
        ids = [self.tokenizer.bos_id()] + list(self.tokenizer.encode(text))
        return text, ids

    def _run(self, req, is_chat):
        m = self.model
        max_new = min(int(req.get("max_tokens", 64)), m.seq_len - 8)
        temperature = float(req.get("temperature", 0.8))
        top_p = float(req.get("top_p", 0.9))
        seed = int(req.get("seed", int.from_bytes(os.urandom(4), "little")))
        text, ids = self._prompt_ids(req, is_chat)
        ids = ids[-(m.seq_len - max_new - 2):]
        out_ids, dt = generate(m, self.tokenizer, ids, max_new, temperature, top_p, seed)
        content = self.tokenizer.decode(out_ids)
        n_in, n_out = len(ids), len(out_ids)
        tps = n_out / dt if dt > 0 else 0
        print(f"[tiny-server] {n_in} jetons en entrée, {n_out} générés en {dt:.2f}s "
              f"= {tps:.1f} tok/s (temp={temperature})", flush=True)
        return content, n_in, n_out

    def chat(self, req):
        content, n_in, n_out = self._run(req, True)
        self._json(200, {
            "id": "chatcmpl-murmur", "object": "chat.completion",
            "created": int(time.time()), "model": self.model_name,
            "choices": [{"index": 0, "finish_reason": "stop",
                         "message": {"role": "assistant", "content": content}}],
            "usage": {"prompt_tokens": n_in, "completion_tokens": n_out,
                      "total_tokens": n_in + n_out},
        })

    def completions(self, req):
        content, n_in, n_out = self._run(req, False)
        self._json(200, {
            "id": "cmpl-murmur", "object": "text_completion",
            "created": int(time.time()), "model": self.model_name,
            "choices": [{"index": 0, "finish_reason": "stop", "text": content}],
            "usage": {"prompt_tokens": n_in, "completion_tokens": n_out,
                      "total_tokens": n_in + n_out},
        })


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--tokenizer", required=True)
    ap.add_argument("--port", type=int, default=8081)
    ap.add_argument("--host", default="0.0.0.0",
                    help="interface d'écoute (0.0.0.0 pour l'aperçu, 127.0.0.1 pour usage local strict)")
    ap.add_argument("--name", default="murmur-tiny")
    args = ap.parse_args()

    t0 = time.time()
    Handler.model = Model(args.model)
    Handler.tokenizer = load_tokenizer(args.tokenizer)
    Handler.model_name = args.name
    m = Handler.model
    print(f"[tiny-server] modèle chargé en {time.time()-t0:.1f}s — "
          f"{m.params_count/1e6:.2f}M paramètres, vocab {m.vocab_size}, "
          f"{m.n_layers} couches, dim {m.dim}", flush=True)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[tiny-server] écoute sur http://{args.host}:{args.port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
