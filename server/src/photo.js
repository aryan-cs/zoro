// Reading meal photos while the phone is locked (see src/core/photoServer.ts). One Durable Object
// per photo: the phone sends it, an alarm reads it (step 1, then the rest in a second run, each
// with the server's limits to itself), a notification says it's done, and the phone fetches what
// it found next time Zoro is open. The key and photo go as soon as it's read; the rest after
// the phone has it, or three days on.
import { DurableObject } from 'cloudflare:workers';
import { geminiDeps, photoName, photoSummary } from '../../src/core/photoLog.ts';
import { advance, KEEP_MS, newJob, phoneTime, photoState } from '../../src/core/photoServer.ts';
import { sendPush } from './webpush.js';

// The photo is kept in parts: Durable Object values have a size limit.
const PART = 100_000;

export class Photo extends DurableObject {
  async start(request) {
    if (await this.ctx.storage.get('job')) return;
    const { image, ...rest } = newJob(request);
    const parts = Math.ceil(image.data.length / PART);
    const put = { job: { ...rest, image: { mimeType: image.mimeType, parts } } };
    for (let i = 0; i < parts; i++) put[`img${i}`] = image.data.slice(i * PART, (i + 1) * PART);
    await this.ctx.storage.put(put);
    await this.ctx.storage.setAlarm(Date.now());
  }

  async state() {
    const job = await this.ctx.storage.get('job');
    return job ? photoState(job) : null;
  }

  async forget() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm() {
    const stored = await this.ctx.storage.get('job');
    if (!stored) return;
    // A finished one's alarm is its clean-up.
    if (stored.status !== 'working') return this.forget();
    // Counted before it starts, so a run the server cuts off still counts.
    const job = { ...stored, attempt: (stored.attempt ?? 0) + 1 };
    await this.ctx.storage.put('job', job);
    let image;
    if (stored.image) {
      const keys = Array.from({ length: stored.image.parts }, (_, i) => `img${i}`);
      const parts = await this.ctx.storage.get(keys);
      image = { mimeType: stored.image.mimeType, data: keys.map((k) => parts.get(k) ?? '').join('') };
    }
    const deps = geminiDeps(job.key ?? '', {
      now: () => phoneTime(job),
      // The phone shows the step it's on.
      onStep: (step, brand) => void this.ctx.storage.put('job', { ...job, step, ...(brand ? { brand } : {}), updatedAt: Date.now() }),
    });
    const { job: next, again } = await advance({ ...job, image }, deps);
    const { image: _image, ...keep } = next;
    if (again) {
      await this.ctx.storage.put('job', { ...keep, image: stored.image });
      await this.ctx.storage.setAlarm(Date.now());
      return;
    }
    // Done (or given up): no key or photo kept, and the rest cleared away in three days.
    await this.ctx.storage.delete(Array.from({ length: stored.image?.parts ?? 0 }, (_, i) => `img${i}`));
    await this.ctx.storage.put('job', keep);
    await this.ctx.storage.setAlarm(Date.now() + KEEP_MS);
    if (next.status === 'done' && next.subscription) await this.notify(next);
  }

  async notify(job) {
    const foods = job.log?.foods.filter((f) => f.quantity > 0) ?? [];
    if (!foods.length) return;
    const vapid = { publicKey: this.env.VAPID_PUBLIC, privateKey: this.env.VAPID_PRIVATE, subject: this.env.APP_URL };
    // As the app says it when it finishes one in the background (ui/photoQueue.ts).
    const message = JSON.stringify({
      web_push: 8030,
      notification: { title: `Finished analyzing ${photoName(job)}`, body: photoSummary(job.log), navigate: this.env.APP_URL, tag: `photo-${job.id}`, silent: false },
    });
    try {
      console.log('photo push', await sendPush(job.subscription, message, vapid));
    } catch (e) {
      console.log('photo push failed', String(e));
    }
  }
}
