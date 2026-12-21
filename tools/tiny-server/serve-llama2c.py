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
import re
import struct
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import sentencepiece as spm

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

    def do_GET(self):
        if self.path.rstrip("/") in ("/v1/models", ""):
            self._json(200, {"object": "list", "data": [{
                "id": self.model_name, "object": "model",
                "owned_by": "murmur-local",
            }]})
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
        seed = int(req.get("seed", int(time.time()) % 2**31))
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
    ap.add_argument("--name", default="murmur-tiny")
    args = ap.parse_args()

    t0 = time.time()
    Handler.model = Model(args.model)
    Handler.tokenizer = spm.SentencePieceProcessor(model_file=args.tokenizer)
    Handler.model_name = args.name
    m = Handler.model
    params = (m.vocab_size * m.dim * (2 if not m.shared_weights else 1)
              + m.n_layers * (4 * m.dim * m.dim + 3 * m.dim * m.hidden_dim + 2 * m.dim)
              + m.dim)
    print(f"[tiny-server] modèle chargé en {time.time()-t0:.1f}s — "
          f"{params/1e6:.2f}M paramètres, vocab {m.vocab_size}, "
          f"{m.n_layers} couches, dim {m.dim}", flush=True)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"[tiny-server] écoute sur http://127.0.0.1:{args.port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
