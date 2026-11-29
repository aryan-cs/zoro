import { geminiDeps, photoSummary, toInboxFoods } from '../core/photoLog';
import { jobName, PhotoDB, PhotoQueue, type PhotoJob, type RemoteEnv } from '../core/photoQueue';
import { REST_PUSH_URL } from '../core/pushConfig';
import type { PhotoState } from '../core/photoServer';
import { logFoods, today } from '../core/store';
import type { ISODate, Meal } from '../core/types';
import { aiKey } from './aiKey';
import { pushSubscription } from './restPush';
import { shrinkPhoto } from './photo';

/** The app's one photo queue (see core/photoQueue). */
export const photoDB = new PhotoDB();

type DoneListener = (job: PhotoJob) => void;
const listeners = new Set<DoneListener>();

/** Hear when a photo is read and its foods added. Returns a function that stops listening. */
export function onPhotoDone(fn: DoneListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** "3 foods · 1,240 kcal" for a photo that was read. */
export const jobSummary = (job: PhotoJob): string => photoSummary(job.log);

/**
 * zoro-server reads photos so they carry on with the phone locked (core/photoServer.ts): each one
 * goes there as soon as it's picked, with your Gemini key (deleted there once it's read).
 */
const PHOTO_URL = `${REST_PUSH_URL}/photo`;
const server: RemoteEnv = {
  start: async (job, image) => {
    const key = aiKey();
    if (!key) return null;
    const id = crypto.randomUUID();
    const subscription = await pushSubscription().catch(() => undefined);
    const body = { id, image: { mimeType: image.mimeType, data: image.data }, key, createdAt: job.createdAt, tzOffset: new Date(job.createdAt).getTimezoneOffset(), read: job.read, subscription };
    // Plain text, so it goes as one simple request (no preflight first). A failed connection (the
    // phone locked mid-upload) or a server error throws, so it's sent again; a 4xx turns it away.
    const res = await fetch(PHOTO_URL, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'text/plain' }, signal: AbortSignal.timeout(30_000) });
    if (res.status >= 500) throw new Error(`zoro-server ${res.status}`);
    return res.ok ? id : null;
  },
  check: async (id) => {
    try {
      const res = await fetch(`${PHOTO_URL}/${id}`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (res.status === 404) return 'unknown';
      return res.ok ? ((await res.json()) as PhotoState) : null;
    } catch {
      return null;
    }
  },
  forget: async (id) => void (await fetch(`${PHOTO_URL}/${id}`, { method: 'DELETE', keepalive: true })),
};

/** "Added Example Teriyaki to Lunch" (with the day, when it isn't today). */
export function doneMessage(job: PhotoJob): string {
  const date = job.log?.date;
  const day = date && date !== today() ? ` on ${new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}` : '';
  const where = MEAL_NAMES[job.log?.meal ?? 'unsorted'];
  return `Added ${jobName(job)} to ${where}${day}`;
}
const MEAL_NAMES: Record<Meal, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snacks', unsorted: 'Other' };

/** A notification for a photo that finished while Zoro was in the background (if they're allowed). */
async function notify(job: PhotoJob) {
  try {
    if (!document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker?.ready;
    // iOS adds "from Zoro" under the title, so the title just says what finished.
    await reg?.showNotification(`Finished analyzing ${jobName(job)}`, { body: jobSummary(job), tag: `photo-${job.id}`, icon: 'icon-192.png' });
  } catch {
    /* no notifications here: the row and the badge still show it */
  }
}

export const photoQueue = new PhotoQueue({
  db: photoDB,
  key: aiKey,
  deps: geminiDeps,
  hidden: () => typeof document !== 'undefined' && document.hidden,
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  add: async (log) => void (await logFoods(toInboxFoods(log))),
  onDone: (job) => {
    void notify(job);
    listeners.forEach((fn) => fn(job));
  },
  remote: server,
});

let started = false;
/** Start reading saved photos, and keep going whenever the app comes back or gets online. */
export function startPhotoQueue(): void {
  if (started) return;
  started = true;
  document.addEventListener('visibilitychange', () => (document.hidden ? photoQueue.paused() : void photoQueue.pump()));
  window.addEventListener('pagehide', () => photoQueue.paused());
  window.addEventListener('pageshow', () => void photoQueue.pump());
  window.addEventListener('online', () => void photoQueue.pump());
  void photoQueue.pump();
  // Photos that failed over a bad request ("Unknown name id": a saved photo's id went to Gemini
  // with it, fixed 27 Nov 2026) are read again rather than left for you to retry.
  void photoDB.jobs
    .where('status')
    .equals('failed')
    .toArray()
    .then((jobs) => Promise.all(jobs.filter((j) => j.error?.message?.includes('Unknown name')).map((j) => photoQueue.retry(j.id!))))
    .catch(() => undefined);
}

/** Save picked photos to the queue: each is made small first, then read in the background. */
export async function queuePhotos(files: Iterable<File>, date: ISODate, meal?: Meal): Promise<number> {
  let n = 0;
  for (const file of files) {
    const [image, thumb] = await Promise.all([shrinkPhoto(file), shrinkPhoto(file, 180)]);
    await photoQueue.add(image, `data:${thumb.mimeType};base64,${thumb.data}`, date, meal);
    n++;
  }
  return n;
}
