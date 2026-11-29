import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AiError, type GenerateResult } from './gemini';
import type { PhotoDeps, PhotoLog } from './photoLog';
import { PhotoDB, PhotoQueue, type PhotoJob, type QueueEnv, type RemoteEnv } from './photoQueue';
import { advance, newJob, parsePhotoRequest, phoneTime, photoState, SERVER_TRIES, STALL_MS, type PhotoRequest, type ServerJob } from './photoServer';

const reply = (o: unknown): GenerateResult => ({ text: JSON.stringify(o), urls: [], sources: [], model: 'test' });
const image = { mimeType: 'image/jpeg', data: 'AAAA' };
const BOWL = { name: 'Chicken Bowl', quantity: 1, serving: '1 bowl', grams: 500, kcal: 800, protein: 50, carbs: 90, fat: 25, fiber: 3, fromPhoto: false };
const HOMEMADE = { kind: 'meal', items: [BOWL] };
const ORDER = { kind: 'order', restaurant: 'Example Teriyaki', items: [BOWL] };
const KEY = 'AIzaFakeKeyForTests_0123456789abcdef';
const ID = '0f6d2c1e-1111-4222-8333-944455556666';

let generate: PhotoDeps['generate'];
let generated: number;
const deps = (extra: Partial<PhotoDeps> = {}): PhotoDeps => ({
  generate: (a) => {
    generated++;
    return generate(a);
  },
  search: async () => ({ args: { sources: [], items: [] }, sources: [], transcript: '' }),
  ...extra,
});

beforeEach(() => {
  generated = 0;
  generate = async () => reply(HOMEMADE);
});

const request = (over: Partial<PhotoRequest> = {}): PhotoRequest => ({ id: ID, image, key: KEY, createdAt: Date.now(), tzOffset: 360, ...over });

describe('zoro-server reading a photo', () => {
  it('takes only a well-formed request', () => {
    expect(parsePhotoRequest(request())).toMatchObject({ id: ID, key: KEY, tzOffset: 360 });
    expect(parsePhotoRequest({ ...request(), id: 'x' })).toEqual({ error: 'id' });
    expect(parsePhotoRequest({ ...request(), key: 'has spaces in it, not a key' })).toEqual({ error: 'key' });
    expect(parsePhotoRequest({ ...request(), image: { mimeType: 'text/html', data: 'AAAA' } })).toEqual({ error: 'image' });
    // A subscription is kept only for a real push service.
    const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } };
    expect((parsePhotoRequest({ ...request(), subscription: sub }) as PhotoRequest).subscription).toEqual(sub);
    expect((parsePhotoRequest({ ...request(), subscription: { ...sub, endpoint: 'https://evil.example/x' } }) as PhotoRequest).subscription).toBeUndefined();
  });

  it('reads the photo in one run and looks it up in the next, then drops the key and photo', async () => {
    generate = async () => reply(ORDER);
    let job: ServerJob = newJob(request());
    let r = await advance(job, deps());
    expect(r.again).toBe(true);
    expect(r.job).toMatchObject({ status: 'working', step: 'find', brand: 'Example Teriyaki' });
    job = r.job;
    r = await advance(job, deps());
    expect(r.again).toBe(false);
    expect(r.job.status).toBe('done');
    expect(r.job.log?.foods[0].food.name).toBe('Chicken Bowl');
    expect(r.job.key).toBeUndefined();
    expect(r.job.image).toBeUndefined();
    expect(generated).toBe(1);
    expect(photoState(r.job)).not.toHaveProperty('key');
  });

  it('works out the meal and day on the phone’s clock, not the server’s', () => {
    // 7:30 pm on the 28th in Chicago (UTC−6) is 1:30 am UTC on the 29th. The server runs on UTC,
    // where a Date's local fields are its UTC ones.
    const t = phoneTime({ createdAt: Date.UTC(2026, 10, 29, 1, 30), tzOffset: 360 });
    expect([t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes()]).toEqual([28, 19, 30]);
  });

  it('says why when Gemini turns it away, and gives up after runs that never finish', async () => {
    generate = async () => {
      throw new AiError('quota', 'quota');
    };
    const r = await advance(newJob(request()), deps());
    expect(r.job).toMatchObject({ status: 'failed', error: { kind: 'quota', title: 'Free Limit Reached' } });
    const cut = await advance({ ...newJob(request()), attempt: SERVER_TRIES + 1 }, deps());
    expect(cut.job).toMatchObject({ status: 'failed', error: { kind: 'server' } });
  });
});

describe('the phone with zoro-server', () => {
  let db: PhotoDB;
  let server: Map<string, ServerJob>;
  let env: QueueEnv & { isHidden: boolean; added: PhotoLog[]; done: PhotoJob[] };
  let started: number;
  /** Sends that don't get through (the phone locked mid-upload), from the next one on. */
  let failSends = 0;
  /** The server's runs, driven by the test. */
  async function serverRuns(n = 10) {
    for (let i = 0; i < n; i++)
      for (const [id, job] of server) {
        if (job.status !== 'working') continue;
        const r = await advance({ ...job, attempt: job.attempt + 1 }, deps());
        server.set(id, r.job);
      }
  }
  function makeQueue(remote: Partial<RemoteEnv> = {}) {
    server = new Map();
    started = 0;
    const rem: RemoteEnv = {
      start: async (job, img) => {
        if (failSends > 0) {
          failSends--;
          throw new TypeError('Load failed');
        }
        started++;
        const r = parsePhotoRequest({ id: crypto.randomUUID(), image: { mimeType: img.mimeType, data: img.data }, key: KEY, createdAt: job.createdAt, tzOffset: 0, read: job.read });
        if ('error' in r) throw new Error(r.error);
        server.set(r.id, newJob(r));
        return r.id;
      },
      check: async (id) => {
        const j = server.get(id);
        return j ? photoState(j) : 'unknown';
      },
      forget: async (id) => void server.delete(id),
      pollMs: 2,
      resendMs: 2,
      ...remote,
    };
    env = {
      db,
      isHidden: false,
      added: [],
      done: [],
      key: () => KEY,
      hidden: () => env.isHidden,
      online: () => true,
      add: async (log) => void env.added.push(log),
      onDone: (j) => env.done.push(j),
      deps: (_key, extra) => deps(extra),
      remote: rem,
    };
    return new PhotoQueue(env);
  }
  async function until(id: number, ok: (j: PhotoJob | undefined) => boolean) {
    for (let i = 0; i < 300; i++) {
      const j = await db.jobs.get(id);
      if (ok(j)) return j;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`job ${id} never got there: ${JSON.stringify(await db.jobs.get(id))}`);
  }

  beforeEach(() => {
    db = new PhotoDB(`photos-${Math.random()}`);
    failSends = 0;
  });

  it('sends a photo straight away, even with the phone locked, and logs it once the server is done', async () => {
    const q = makeQueue();
    env.isHidden = true; // locked as soon as the photo was picked
    const id = await q.add(image, 'data:thumb', '2026-11-20', 'dinner');
    await until(id, (j) => !!j?.remote);
    expect(started).toBe(1);
    await serverRuns(); // the server reads it while the phone is locked
    expect(generated).toBe(1);
    expect(env.added).toEqual([]); // nothing logged until the app is back
    env.isHidden = false;
    void q.pump();
    await until(id, (j) => j === undefined);
    expect(env.added).toMatchObject([{ date: '2026-11-20', meal: 'dinner', foods: [{ food: { name: 'Chicken Bowl' } }] }]);
    expect(server.size).toBe(0); // forgotten there once logged
  });

  it('shows the server’s step while it works', async () => {
    generate = async () => reply(ORDER);
    const q = makeQueue();
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => !!j?.remote);
    const [rid, job] = [...server][0];
    server.set(rid, (await advance({ ...job, attempt: 1 }, deps())).job);
    const j = await until(id, (x) => x?.step === 'find');
    expect(j).toMatchObject({ status: 'working', brand: 'Example Teriyaki' });
    await serverRuns();
    await until(id, (x) => x === undefined);
  });

  it('sends it again when the upload didn’t get through as the phone locked, instead of reading it on the phone', async () => {
    const q = makeQueue();
    env.isHidden = true;
    failSends = 1;
    const id = await q.add(image, 'data:thumb', '2026-11-20', 'dinner');
    const j = await until(id, (x) => (x?.sends ?? 0) === 1);
    expect(j).toMatchObject({ status: 'waiting' });
    expect(j?.local).toBeFalsy();
    expect(started).toBe(0);
    // Back in the app: it goes to the server, which reads it.
    env.isHidden = false;
    void q.pump();
    await until(id, (x) => !!x?.remote);
    await serverRuns();
    await until(id, (x) => x === undefined);
    expect(env.added).toHaveLength(1);
    expect(generated).toBe(1);
  });

  it('reads it on the phone when the server stays out of reach with the app open', async () => {
    const q = makeQueue();
    failSends = 99;
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => j === undefined);
    expect(env.added).toHaveLength(1);
    expect(started).toBe(0);
  });

  it('sends a photo tried again to the server, so it carries on with the phone locked', async () => {
    generate = async () => {
      throw new AiError('quota', 'quota');
    };
    const q = makeQueue({ start: async () => null });
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => j?.status === 'failed');
    expect((await db.jobs.get(id))?.local).toBe(true);
    await q.retry(id);
    const j = await db.jobs.get(id);
    expect(j?.local).toBeFalsy();
    expect(j?.sends).toBe(0);
    await q.remove(id);
  });

  it('reads it on the phone when the server can’t take it', async () => {
    const q = makeQueue({ start: async () => null });
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => j === undefined);
    expect(env.added).toHaveLength(1);
    expect(generated).toBe(1);
  });

  it('takes a photo back when the server fails at it, without reading it again', async () => {
    generate = async () => reply(ORDER);
    const q = makeQueue();
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => !!j?.remote);
    const [rid, job] = [...server][0];
    // Step 1 done there, then the server keeps getting cut off.
    const read = (await advance({ ...job, attempt: 1 }, deps())).job;
    server.set(rid, (await advance({ ...read, attempt: SERVER_TRIES + 1 }, deps())).job);
    await until(id, (j) => j === undefined);
    expect(generated).toBe(1); // the phone went on from the server's step 1
    expect(env.added[0].restaurant).toBe('Example Teriyaki');
  });

  it('takes it back from a server that has stalled or forgot it', async () => {
    const q = makeQueue();
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => !!j?.remote);
    const [rid, job] = [...server][0];
    server.set(rid, { ...job, updatedAt: Date.now() - STALL_MS - 1 });
    await until(id, (j) => j === undefined);
    expect(env.added).toHaveLength(1);
  });

  it('shows Gemini’s answer when it turns the photo away there', async () => {
    generate = async () => {
      throw new AiError('quota', 'quota');
    };
    const q = makeQueue();
    const id = await q.add(image, 'data:thumb', '2026-11-20');
    await until(id, (j) => !!j?.remote);
    await serverRuns();
    const j = await until(id, (x) => x?.status === 'failed');
    expect(j?.error?.title).toBe('Free Limit Reached');
    expect(j?.remote).toBeUndefined();
  });
});
