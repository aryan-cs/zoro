import { explain, logFromPhoto, readPhoto, type PhotoDeps, type PhotoErrorKind, type PhotoLog, type PhotoRead, type PhotoStep } from './photoLog';

/**
 * Reading a photo on zoro-server, so it carries on with the phone locked. A Home Screen web app
 * stops running when you lock the phone or leave it, so a photo read on the phone waits until you
 * come back. Instead, as soon as you pick a photo, the phone sends it (with your Gemini key) to
 * zoro-server, which reads it the same way the phone would (photoLog.ts), tells the phone when
 * it's done (a notification) and keeps what it found until the phone fetches it and logs it.
 * The key and photo are deleted from the server as soon as it's read; the result after the phone
 * has it, or three days on. If the server can't take the photo or fails at it, the phone reads
 * it itself, as before.
 *
 * This file is shared: the phone (ui/photoQueue.ts) and the server (server/src/photo.js) both use it.
 */

/** What the phone sends. */
export interface PhotoRequest {
  /** A random id the phone makes up for it (the result is fetched with it). */
  id: string;
  image: { mimeType: string; data: string };
  key: string;
  /** When the photo was taken, and the phone's time zone then (getTimezoneOffset), for the meal and day. */
  createdAt: number;
  tzOffset: number;
  /** Step 1's result, if the phone got that far already. */
  read?: PhotoRead;
  /** The phone's push subscription, to say it's done. */
  subscription?: { endpoint: string; keys: { p256dh: string; auth: string } };
}

/** What the server keeps for a photo while it works on it. */
export interface ServerJob extends Omit<PhotoRequest, 'image' | 'key'> {
  image?: PhotoRequest['image'];
  key?: string;
  status: 'working' | 'done' | 'failed';
  step: PhotoStep;
  brand?: string;
  log?: PhotoLog;
  error?: { kind: PhotoErrorKind; title: string; message: string };
  /** Runs started so far: one that never finished (cut off by the server) counts too. */
  attempt: number;
  updatedAt: number;
}

/** What the phone is told when it asks. */
export type PhotoState = Pick<ServerJob, 'status' | 'step' | 'brand' | 'read' | 'log' | 'error' | 'updatedAt'>;

/** A run that started this many times without finishing is given back to the phone. */
export const SERVER_TRIES = 3;
/** Biggest photo accepted, as base64 (the phone sends one made smaller, well under this). */
export const MAX_IMAGE = 6_000_000;
/** How long the server keeps a result the phone hasn't fetched. */
export const KEEP_MS = 3 * 24 * 3600_000;
/** A server run that hasn't moved in this long has stalled: the phone takes the photo back. */
export const STALL_MS = 3 * 60_000;

const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

/** A photo request from the phone, checked, or { error }. */
export function parsePhotoRequest(body: unknown, now = Date.now()): PhotoRequest | { error: string } {
  const r = body as Partial<PhotoRequest> | null;
  if (!r || typeof r !== 'object') return { error: 'empty' };
  if (typeof r.id !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(r.id)) return { error: 'id' };
  if (typeof r.key !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(r.key)) return { error: 'key' };
  const img = r.image;
  if (!img || !/^image\/(jpeg|png|webp|heic)$/.test(String(img.mimeType)) || typeof img.data !== 'string' || !img.data || img.data.length > MAX_IMAGE || !/^[A-Za-z0-9+/=]+$/.test(img.data)) return { error: 'image' };
  const createdAt = Number(r.createdAt);
  if (!Number.isFinite(createdAt) || createdAt > now + 60_000 || createdAt < now - 7 * 24 * 3600_000) return { error: 'createdAt' };
  const tzOffset = Number(r.tzOffset);
  if (!Number.isInteger(tzOffset) || Math.abs(tzOffset) > 14 * 60) return { error: 'tzOffset' };
  let subscription: PhotoRequest['subscription'];
  const s = r.subscription;
  if (s) {
    let host = '';
    try {
      const u = new URL(s.endpoint);
      host = u.protocol === 'https:' ? u.hostname : '';
    } catch {
      host = '';
    }
    const b64u = (x: unknown, min: number, max: number) => typeof x === 'string' && x.length >= min && x.length <= max && /^[A-Za-z0-9_-]+$/.test(x);
    if (PUSH_HOSTS.some((h) => h.test(host)) && b64u(s.keys?.p256dh, 80, 100) && b64u(s.keys?.auth, 16, 32)) subscription = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
  }
  const read = r.read && typeof r.read === 'object' && Array.isArray(r.read.items) ? r.read : undefined;
  return { id: r.id, image: { mimeType: img.mimeType, data: img.data }, key: r.key, createdAt, tzOffset, read, subscription };
}

/** A new job from a request. */
export function newJob(r: PhotoRequest, now = Date.now()): ServerJob {
  return { ...r, status: 'working', step: r.read ? 'find' : 'read', brand: r.read?.restaurant, attempt: 0, updatedAt: now };
}

/**
 * The phone's clock at the photo, for a server on UTC: a Date whose local-time fields (hours, day)
 * read as they did on the phone, so the meal and day come out the same as there.
 */
export function phoneTime(job: Pick<ServerJob, 'createdAt' | 'tzOffset'>): Date {
  return new Date(job.createdAt - job.tzOffset * 60_000);
}

/**
 * One run on the server: step 1 (reading the photo) on its own, then the rest (looking the
 * restaurant up and checking) in a second run, each with the server's limits to itself. Returns
 * the job as it now stands, and whether there's another run to do.
 */
export async function advance(job: ServerJob, deps: PhotoDeps, signal?: AbortSignal, now = () => Date.now()): Promise<{ job: ServerJob; again: boolean }> {
  if (job.status !== 'working') return { job, again: false };
  // Started too often without finishing (the server cut it off): the phone does it instead.
  if (job.attempt > SERVER_TRIES) return { job: drop({ ...job, status: 'failed', error: { kind: 'server', title: 'Couldn’t Read Photo', message: 'The server couldn’t finish it.' }, updatedAt: now() }), again: false };
  if (!job.image || !job.key) return { job: { ...job, status: 'failed', error: { kind: 'server', title: 'Couldn’t Read Photo', message: 'The photo is gone.' }, updatedAt: now() }, again: false };
  try {
    if (!job.read) {
      const read = await readPhoto(job.image, deps, signal);
      return { job: { ...job, read, brand: read.restaurant, step: 'find', attempt: 0, updatedAt: now() }, again: true };
    }
    const log = await logFromPhoto(job.image, deps, signal, job.read);
    return { job: drop({ ...job, status: 'done', log, updatedAt: now() }), again: false };
  } catch (err) {
    return { job: drop({ ...job, status: 'failed', error: explain(err), updatedAt: now() }), again: false };
  }
}

/** A finished job keeps no key or photo. */
function drop(job: ServerJob): ServerJob {
  const { key: _key, image: _image, ...rest } = job;
  return rest;
}

/** What the phone is told. */
export function photoState(job: ServerJob): PhotoState {
  return { status: job.status, step: job.step, brand: job.brand, read: job.read, log: job.log, error: job.error, updatedAt: job.updatedAt };
}

/** Failures the phone should try again itself rather than show: the server's, or the connection's. */
export const phoneRetries = (kind: PhotoErrorKind | undefined) => kind === 'server' || kind === 'network' || kind === 'other';
