// zoro-server: the rest timer's notifications. When a rest starts, the Zoro app sends when it
// ends; a Durable Object for that phone sets an alarm for then and, when it goes off, pushes
// "Your rest is over" to the phone (even while you're in another app), then reminds it 30
// seconds, a minute and two minutes later. Starting the next set, skipping or stretching the
// rest cancels or replaces them. One rest per phone.
import { DurableObject } from 'cloudflare:workers';
import { dueAt, parseRequest, restMessage, stillDue } from './rules.js';
import { sendPush } from './webpush.js';
import { parsePhotoRequest } from '../../src/core/photoServer.ts';
export { Photo } from './photo.js';

export class Rest extends DurableObject {
  async schedule(rest) {
    // Already cancelled (its cancel overtook it on the way here): not brought back.
    if ((await this.ctx.storage.get('cancelled')) === rest.endsAt) return;
    await this.ctx.storage.put('rest', { ...rest, stage: 0 });
    await this.ctx.storage.setAlarm(rest.endsAt);
  }

  /** Cancel the rest (only if it's still the one ending at `endsAt`, when that's given). */
  async cancel(endsAt) {
    if (endsAt !== undefined) {
      await this.ctx.storage.put('cancelled', endsAt);
      const rest = await this.ctx.storage.get('rest');
      if (rest && rest.endsAt !== endsAt) return;
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.delete('rest');
  }

  async alarm() {
    const rest = await this.ctx.storage.get('rest');
    if (!rest) return;
    const send = stillDue(rest);
    const stage = rest.stage ?? 0;
    // The next reminder set up first, so a retried alarm can't send this one twice.
    const next = { ...rest, stage: stage + 1 };
    const at = dueAt(next);
    if (at === null) await this.ctx.storage.delete('rest');
    else {
      await this.ctx.storage.put('rest', next);
      await this.ctx.storage.setAlarm(at);
    }
    if (!send) return;
    const vapid = { publicKey: this.env.VAPID_PUBLIC, privateKey: this.env.VAPID_PRIVATE, subject: this.env.APP_URL };
    try {
      const status = await sendPush(rest.subscription, restMessage(this.env.APP_URL, stage, rest.endsAt), vapid);
      console.log('push', stage, status);
      // The phone's subscription is gone: no more reminders for it.
      if (status === 404 || status === 410) await this.cancel();
    } catch (e) {
      console.log('push failed', String(e));
    }
  }
}

const cors = (origin, env) => ({
  'Access-Control-Allow-Origin': env.ALLOWED_ORIGINS.split(',').includes(origin) ? origin : 'null',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
});

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') ?? '';
    const headers = cors(origin, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    // Meal photos, read here so they carry on with the phone locked (photo.js).
    const path = new URL(request.url).pathname;
    if (path === '/photo' || path.startsWith('/photo/')) return photoRoute(request, env, path, headers);
    if (request.method !== 'POST') return Response.json({ ok: true, name: 'zoro-server' }, { headers });
    const r = parseRequest(await request.text());
    if (r.error) return Response.json({ error: r.error }, { status: 400, headers });
    const rest = env.RESTS.get(env.RESTS.idFromName(r.device));
    if (r.action === 'cancel') await rest.cancel(r.endsAt);
    else await rest.schedule({ endsAt: r.endsAt, subscription: r.subscription });
    return Response.json({ ok: true }, { headers });
  },
};

/** POST /photo (a photo to read), GET /photo/:id (how it's going), DELETE /photo/:id (done with it). */
async function photoRoute(request, env, path, headers) {
  if (request.method === 'POST' && path === '/photo') {
    let body;
    try {
      body = JSON.parse(await request.text());
    } catch {
      return Response.json({ error: 'not JSON' }, { status: 400, headers });
    }
    const r = parsePhotoRequest(body);
    if ('error' in r) return Response.json({ error: r.error }, { status: 400, headers });
    await env.PHOTOS.get(env.PHOTOS.idFromName(r.id)).start(r);
    return Response.json({ ok: true, id: r.id }, { headers });
  }
  const id = path.slice('/photo/'.length);
  if (!/^[A-Za-z0-9-]{16,64}$/.test(id)) return Response.json({ error: 'id' }, { status: 400, headers });
  const photo = env.PHOTOS.get(env.PHOTOS.idFromName(id));
  if (request.method === 'GET') {
    const state = await photo.state();
    return state ? Response.json(state, { headers: { ...headers, 'Cache-Control': 'no-store' } }) : Response.json({ status: 'unknown' }, { status: 404, headers });
  }
  if (request.method === 'DELETE') {
    await photo.forget();
    return Response.json({ ok: true }, { headers });
  }
  return Response.json({ error: 'method' }, { status: 405, headers });
}

