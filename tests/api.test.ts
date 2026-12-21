import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { openDatabase } from '../src/db/database.js';
import { FakeProvider } from '../src/models/fakeProvider.js';
import { InferenceQueue } from '../src/models/inferenceQueue.js';
import { ensureFakeModel } from '../src/models/registry.js';
import { AgentScheduler } from '../src/runtime/scheduler.js';
import { createApp } from '../src/server/app.js';

describe('API HTTP publique vs miroir admin', () => {
  it('masque strictement l’étiquette admin sur les posts discrets et refuse les modèles externes', async () => {
    const db = openDatabase(':memory:');
    try {
      const fake = new FakeProvider();
      const queue = new InferenceQueue(db);
      const scheduler = new AgentScheduler({ db, queue, getProvider: () => fake, tickMs: 60_000 });
      ensureFakeModel(db);
      const app = createApp({
        db,
        scheduler,
        queue,
        getProvider: () => fake,
        webDistDir: '/nonexistent',
      });

      // Refuse un endpoint externe
      const extRes = await request(app).post('/api/admin/models').send({
        name: 'Externe interdit',
        model_type: 'instruct',
        provider: 'local_openai',
        endpoint_url: 'https://api.openai.com/v1',
        model_identifier: 'gpt-x',
      });
      expect(extRes.status).toBe(400);
      expect(extRes.body.error).toContain('refusé');

      // Crée un sub puis deux posts admin : ordinaire et discret
      await request(app).post('/api/admin/subs').send({ name: 'test-sub', description: '' }).expect(201);
      await request(app)
        .post('/api/admin/posts')
        .send({ sub: 'test-sub', title: 'Officiel', body: 'Message admin', stealth: false })
        .expect(201);
      await request(app)
        .post('/api/admin/posts')
        .send({
          sub: 'test-sub',
          title: 'Discret',
          body: 'Message neutre',
          stealth: true,
          stealth_alias: 'agent-7z',
        })
        .expect(201);

      const feedRes = await request(app).get('/api/posts').expect(200);
      const posts = feedRes.body.posts as Array<{
        title: string;
        author_kind: string;
        author_label: string;
      }>;
      const official = posts.find((p) => p.title === 'Officiel')!;
      const stealth = posts.find((p) => p.title === 'Discret')!;

      expect(official.author_kind).toBe('admin');
      expect(official.author_label).toBe('admin');
      expect(stealth.author_kind).toBe('member');
      expect(stealth.author_label).toBe('agent-7z');

      // Vérifie que le flux public d'événements ne fuit pas non plus l'identité admin
      const pubEvents = await request(app).get('/api/events').expect(200);
      const stealthEvt = (pubEvents.body.events as Array<{ actor_kind: string; actor_label: string; payload: { title?: string } }>).find(
        (e) => e.payload?.title === 'Discret',
      );
      expect(stealthEvt?.actor_kind).toBe('member');
      expect(stealthEvt?.actor_label).toBe('agent-7z');

      // Tandis que l'observatoire admin conserve la vérité brute
      const obsRes = await request(app).get('/api/admin/observatory').expect(200);
      const adminStealthEvt = (obsRes.body.timeline as Array<{ actor_type: string; stealth: number; payload: { title?: string } }>).find(
        (e) => e.payload?.title === 'Discret',
      );
      expect(adminStealthEvt?.actor_type).toBe('admin');
      expect(adminStealthEvt?.stealth).toBe(1);
    } finally {
      db.close();
    }
  });
});
