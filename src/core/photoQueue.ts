import Dexie, { type EntityTable } from 'dexie';
import { AiError } from './gemini';
import { explain as explainError, logFromPhoto, photoName, type PhotoDeps, type PhotoErrorKind, type PhotoLog, type PhotoRead, type PhotoStep } from './photoLog';
import { phoneRetries, STALL_MS, type PhotoState } from './photoServer';
import type { ISODate, Meal } from './types';

/**
 * Photos waiting to be read, read in the background so you can keep using the app (or leave it).
 * Each one is saved on the phone first, so nothing is lost when iOS pauses Zoro in the background
 * or closes it: it picks up when you come back, from the last step that finished. A separate
 * database from your logs, so photos never go into the backup.
 */

/** A photo leaves the queue once it's read: its foods are logged, into the meal for its time. */
export type JobStatus = 'waiting' | 'working' | 'failed';

export interface PhotoJob {
  id?: number;
  createdAt: number;
  /** A small JPEG of the photo for its row, as a data URL. */
  thumb: string;
  /** The day you were on (used when the photo has no date printed) and the meal you picked, if any. */
  date: ISODate;
  meal?: Meal;
  status: JobStatus;
  /** While working: the step it's on, and the restaurant once it's known. */
  step?: PhotoStep;
  brand?: string;
  /** Why it's waiting: behind other photos, or for a connection. */
  offline?: boolean;
  /** Step 1's result, kept so a run that's cut short doesn't read the photo again. */
  read?: PhotoRead;
  /** What it found, once it's done (handed to onDone as the photo goes). */
  log?: PhotoLog;
  error?: { title: string; message: string; kind: PhotoErrorKind };
  /** Runs cut short so far (by iOS pausing the app, say); it gives up after MAX_TRIES. */
  tries: number;
  /** Queued for later (after running out of free quota, say): when it next tries, and how many times it has. */
  retryAt?: number;
  laterTries?: number;
  /** Being read on zoro-server (photoServer.ts): its id there. */
  remote?: string;
  /** Read on the phone only (the server couldn't take it, or gave it back). */
  local?: boolean;
  /** Times sending it to the server failed to get through (the phone locked mid-upload, say). */
  sends?: number;
}

/** The photo itself (base64 JPEG), kept apart from its row so lists stay light. */
export interface JobImage {
  id: number;
  mimeType: string;
  data: string;
}

export class PhotoDB extends Dexie {
  jobs!: EntityTable<PhotoJob, 'id'>;
  images!: EntityTable<JobImage, 'id'>;
  constructor(name = 'zoro-photos') {
    super(name);
    this.version(1).stores({ jobs: '++id, status, createdAt', images: 'id' });
  }
}

/** Two photos at a time: quick for a few receipts, gentle on the free quota. */
export const CONCURRENCY = 2;
export const MAX_TRIES = 5;
/** A run that's still going after this long is stuck (a connection iOS dropped): start it again. */
export const STUCK_MS = 4 * 60_000;
/** Queued for later, a photo tries again after 2, 10 and 30 minutes, then every hour until it works. */
export const LATER_MIN = [2, 10, 30, 60];
/**
 * Sending a photo to the server that doesn't get through (the phone locked or lost signal
 * mid-upload) is tried again whenever the app is back, so it still carries on there with the phone
 * locked. Only after this many failures with the app open and online does the phone read it itself.
 */
export const SEND_TRIES = 3;
/** How soon a send that didn't get through goes again while the app is open. */
export const RESEND_MS = 3000;
/** Failures worth waiting out: the free quota, a busy or unreachable Gemini, a hiccup. */
const LATER_KINDS: PhotoErrorKind[] = ['quota', 'busy', 'network', 'other', 'server'];
export const canWait = (job: Pick<PhotoJob, 'error'>) => !!job.error && LATER_KINDS.includes(job.error.kind);

/** What the queue needs from the app; tests pass fakes. */
export interface QueueEnv {
  db: PhotoDB;
  key: () => string | null;
  deps: (key: string, extra: Partial<PhotoDeps>) => PhotoDeps;
  /** Whether the app is in the background now. */
  hidden: () => boolean;
  online: () => boolean;
  /** Log a read photo's foods. The photo then leaves the queue. */
  add: (log: PhotoLog) => Promise<void>;
  /** A photo was read and its foods added. */
  onDone?: (job: PhotoJob) => void;
  /** zoro-server, to read photos while the app isn't running (photoServer.ts). */
  remote?: RemoteEnv;
}

/** Talking to zoro-server about photos. */
export interface RemoteEnv {
  /** Send a photo: its id there, or null if it turned it away. Throws if it didn't get through. */
  start: (job: PhotoJob, image: JobImage) => Promise<string | null>;
  /** How it's going there ('unknown': it has no such photo); null when the server can't be reached. */
  check: (id: string) => Promise<PhotoState | 'unknown' | null>;
  /** Done with it there. */
  forget: (id: string) => Promise<void>;
  /** How long to wait between checks. */
  pollMs?: number;
  /** How soon a send that didn't get through goes again (RESEND_MS). */
  resendMs?: number;
}

/** A failure in words for its row and sheet. */
export const explain = explainError;

/** What a finished photo is called in its row: the restaurant, else its food(s). */
export const jobName = (job: Pick<PhotoJob, 'log' | 'brand' | 'read'>): string => photoName(job);

export class PhotoQueue {
  private running = new Map<number, { abort: AbortController; hidden: boolean }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private env: QueueEnv) {}

  get db() {
    return this.env.db;
  }

  /** Save a photo to read and start on it. Returns its id. */
  async add(image: { mimeType: string; data: string }, thumb: string, date: ISODate, meal?: Meal): Promise<number> {
    const { db } = this.env;
    const id = await db.transaction('rw', db.jobs, db.images, async () => {
      const id = (await db.jobs.add({ createdAt: Date.now(), thumb, date, meal, status: 'waiting', tries: 0 })) as number;
      await db.images.put({ id, ...image });
      return id;
    });
    // Off to the server straight away (even as the phone locks); read here if it can't take it.
    void this.send(id).finally(() => void this.pump());
    void this.pump();
    return id;
  }

  /** Hand a photo to zoro-server now, if it isn't being read already. */
  private async send(id: number): Promise<void> {
    if (!this.env.remote || this.running.has(id)) return;
    const run = { abort: new AbortController(), hidden: false };
    this.running.set(id, run);
    try {
      await this.offload(id);
    } finally {
      if (this.running.get(id) === run) this.running.delete(id);
    }
  }

  /**
   * Hand a photo to zoro-server, if there is one and the photo isn't the phone's to read. Returns
   * its id there; null if the phone should read it (the server turned it away, or kept being out of
   * reach with the app open); 'later' if the send didn't get through and goes again when it can.
   */
  private async offload(id: number): Promise<string | null | 'later'> {
    const remote = this.env.remote;
    const { db } = this.env;
    const job = await db.jobs.get(id);
    if (!remote || !job || job.local) return null;
    if (job.remote) return job.remote;
    const image = await db.images.get(id);
    if (!image || !this.env.key()) return null;
    let rid: string | null;
    try {
      rid = await remote.start(job, image);
    } catch {
      const now = await db.jobs.get(id);
      if (!now) return null;
      const sends = (now.sends ?? 0) + 1;
      const give = sends >= SEND_TRIES && !this.env.hidden() && this.env.online();
      await db.jobs.update(id, give ? { sends, local: true } : { sends, status: 'waiting' });
      if (give) return null;
      // With the app open, again in a moment; in the background, as soon as it's back.
      if (!this.env.hidden()) setTimeout(() => void this.pump(), this.env.remote?.resendMs ?? RESEND_MS);
      return 'later';
    }
    if (!(await db.jobs.get(id))) {
      if (rid) void remote.forget(rid).catch(() => undefined);
      return null;
    }
    await db.jobs.update(id, rid ? { remote: rid, sends: 0 } : { local: true });
    return rid;
  }

  /**
   * Follow a photo being read on zoro-server: show its step, and log it once it's done. The phone
   * takes it back if the server fails at it, forgets it, stalls or stays out of reach.
   */
  private async follow(job: PhotoJob, rid: string, run: { abort: AbortController }): Promise<void> {
    const remote = this.env.remote!;
    const { db } = this.env;
    const id = job.id!;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        run.abort.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
      });
    let misses = 0;
    while (!run.abort.signal.aborted) {
      const st = await remote.check(rid).catch(() => null);
      const now = await db.jobs.get(id);
      if (run.abort.signal.aborted || !now) return;
      if (st === null) {
        // Out of reach: it carries on there anyway. Take it back if that lasts while online.
        if (this.env.online() && ++misses >= 3) return this.takeBack(now);
      } else if (st === 'unknown' || (st.status === 'failed' && phoneRetries(st.error?.kind)) || (st.status === 'working' && Date.now() - st.updatedAt > STALL_MS)) {
        return this.takeBack(now, st === 'unknown' ? undefined : st.read);
      } else if (st.status === 'failed') {
        await db.jobs.update(id, { status: 'failed', step: undefined, remote: undefined, local: true, error: st.error, ...(st.read ? { read: st.read } : {}) });
        void remote.forget(rid).catch(() => undefined);
        return;
      } else if (st.status === 'done' && st.log) {
        return this.finish(now, st.log);
      } else {
        misses = 0;
        await db.jobs.update(id, { status: 'working', step: st.step, offline: false, ...(st.brand ? { brand: st.brand } : {}), ...(st.read ? { read: st.read } : {}) });
      }
      // In the background it carries on there; checking starts again when you're back.
      if (this.env.hidden()) return void (await db.jobs.update(id, { status: 'waiting' }));
      await wait(remote.pollMs ?? 2500);
    }
  }

  /** The phone reads it after all, from what the server got through (its step 1, say). */
  private async takeBack(job: PhotoJob, read?: PhotoRead): Promise<void> {
    if (job.remote) void this.env.remote?.forget(job.remote).catch(() => undefined);
    await this.env.db.jobs.update(job.id!, { status: 'waiting', remote: undefined, local: true, ...(read ? { read } : {}) });
  }

  /** A read photo: its foods logged (or why there's nothing to log), and the photo gone. */
  private async finish(now: PhotoJob, log: PhotoLog): Promise<void> {
    const { db } = this.env;
    const id = now.id!;
    const fail = async (error: NonNullable<PhotoJob['error']>) => {
      if (now.remote) void this.env.remote?.forget(now.remote).catch(() => undefined);
      await db.jobs.update(id, { status: 'failed', step: undefined, error, remote: undefined, local: true });
    };
    if (!log.foods.length) return fail({ kind: 'empty', title: 'No Food Found', message: 'Zoro couldn’t find any food in this photo.' });
    // A menu lists dishes but says nothing about what you had.
    if (!log.foods.some((f) => f.quantity > 0)) return fail({ kind: 'empty', title: 'Nothing to Add', message: 'This looks like a menu. Take a photo of your food, receipt or order instead.' });
    // Logged straight away: in the meal you picked it from, else the one for the time printed on
    // it or when you took it (breakfast in the morning, a snack late at night: mealForHour), on the
    // day printed on it or else the day you were on. Tap a food to change it, or drag it to a meal.
    const done: PhotoLog = { ...log, date: log.dated ? log.date : now.date, meal: now.meal && now.meal !== 'unsorted' ? now.meal : log.meal };
    if (!(await db.jobs.get(id))) return;
    await this.env.add(done);
    await this.remove(id);
    this.env.onDone?.({ ...now, log: done });
  }

  /** Forget a photo (stopping it if it's being read). */
  async remove(id: number): Promise<void> {
    this.running.get(id)?.abort.abort();
    const { db } = this.env;
    const rid = (await db.jobs.get(id))?.remote;
    if (rid) void this.env.remote?.forget(rid).catch(() => undefined);
    await db.transaction('rw', db.jobs, db.images, async () => {
      await db.jobs.delete(id);
      await db.images.delete(id);
    });
  }

  /**
   * Try a photo again now, from the last step that finished (also one queued for later). It goes
   * to the server again, so it still carries on if you lock the phone.
   */
  async retry(id: number): Promise<void> {
    await this.env.db.jobs.update(id, { status: 'waiting', error: undefined, tries: 0, offline: false, retryAt: undefined, laterTries: undefined, remote: undefined, local: undefined, sends: 0 });
    void this.pump();
  }

  /** Queue a photo for later: it waits, then tries again on its own (LATER_MIN) until it works. */
  async later(id: number): Promise<void> {
    await this.env.db.jobs.update(id, { status: 'waiting', error: undefined, tries: 0, offline: false, retryAt: Date.now() + LATER_MIN[0] * 60_000, laterTries: 0 });
    void this.pump();
  }

  /** The app went to the background: runs going now may be cut off, so they get another go. */
  paused(): void {
    for (const r of this.running.values()) r.hidden = true;
  }

  /** Start photos that are waiting, up to CONCURRENCY at once. Safe to call any time. */
  async pump(): Promise<void> {
    if (this.env.hidden()) return;
    const { db } = this.env;
    const now = Date.now();
    const pending = (await db.jobs.where('status').anyOf('waiting', 'working').sortBy('createdAt')).filter((j) => !this.running.has(j.id!));
    // Photos queued for later wait for their time; the next one due wakes the queue.
    const next = Math.min(...pending.map((j) => (j.retryAt && j.retryAt > now ? j.retryAt : Infinity)));
    clearTimeout(this.timer);
    if (Number.isFinite(next)) this.timer = setTimeout(() => void this.pump(), next - now + 50);
    const todo = pending.filter((j) => !j.retryAt || j.retryAt <= now);
    // Checked and claimed with no await in between, so two pumps never start the same photo.
    for (const job of todo) {
      if (this.running.size >= CONCURRENCY) break;
      if (this.running.has(job.id!)) continue;
      if (job.offline && !this.env.online()) continue;
      const run = { abort: new AbortController(), hidden: this.env.hidden() };
      this.running.set(job.id!, run);
      void this.run(job, run);
    }
  }

  private async run(job: PhotoJob, run: { abort: AbortController; hidden: boolean }): Promise<void> {
    const { db } = this.env;
    const id = job.id!;
    const stuck = setTimeout(() => run.abort.abort(), STUCK_MS);
    const alive = () => !run.abort.signal.aborted;
    try {
      // On zoro-server (or sent there now, if it hasn't been): follow it there.
      const rid = this.env.remote && !job.local ? await this.offload(id) : null;
      if (rid === 'later') return;
      if (rid) return await this.follow((await db.jobs.get(id)) ?? job, rid, run);
      await db.jobs.update(id, { status: 'working', step: job.read ? 'find' : 'read', offline: false, error: undefined });
      const key = this.env.key();
      if (!key) throw new AiError('No key.', 'key');
      const image = await db.images.get(id);
      if (!image) return void (await db.jobs.delete(id));
      const deps = this.env.deps(key, {
        // Meals and dates are guessed from when you took it, not when it finished.
        now: () => new Date(job.createdAt),
        onStep: (step, brand) => void (alive() && db.jobs.update(id, { step, ...(brand ? { brand } : {}) })),
        onRead: (read) => void (alive() && db.jobs.update(id, { read, brand: read.restaurant })),
      });
      const log = await logFromPhoto(image, deps, run.abort.signal, job.read);
      const now = await db.jobs.get(id);
      if (!now) return; // removed while it ran
      // Looking up the restaurant settles for estimates when a search or document fails, as one
      // cut off by iOS pausing the app does: if it was paused, look again (from step 2).
      if ((run.hidden || this.env.hidden()) && log.restaurant && log.foods.some((f) => f.basis === 'estimate') && (now.tries ?? 0) + 1 < MAX_TRIES) {
        await db.jobs.update(id, { status: 'waiting', tries: (now.tries ?? 0) + 1 });
        return;
      }
      await this.finish(now, log);
    } catch (err) {
      const now = await db.jobs.get(id);
      if (!now) return; // removed while it ran
      const tries = (now.tries ?? 0) + 1;
      const cut = run.hidden || this.env.hidden() || run.abort.signal.aborted;
      const kind = err instanceof AiError ? err.kind : undefined;
      if (cut && tries < MAX_TRIES) {
        // iOS paused the app (or a connection hung): go again when it's back.
        await db.jobs.update(id, { status: 'waiting', tries });
      } else if (now.retryAt !== undefined && canWait({ error: explain(err) })) {
        // Queued for later and still not through (the quota hasn't reset yet): wait longer.
        const n = (now.laterTries ?? 0) + 1;
        await db.jobs.update(id, { status: 'waiting', tries: 0, laterTries: n, retryAt: Date.now() + LATER_MIN[Math.min(n, LATER_MIN.length - 1)] * 60_000 });
      } else if (kind === 'network' && !this.env.online()) {
        await db.jobs.update(id, { status: 'waiting', offline: true });
      } else {
        await db.jobs.update(id, { status: 'failed', step: undefined, error: explain(err), tries });
      }
    } finally {
      clearTimeout(stuck);
      this.running.delete(id);
      void this.pump();
    }
  }
}
