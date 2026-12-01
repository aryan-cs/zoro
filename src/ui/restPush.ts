import { REST_PUSH_URL, VAPID_PUBLIC_KEY } from '../core/pushConfig';

/**
 * Rest notifications: when a rest starts, its end time goes to zoro-server, which pushes "Your
 * rest is over, let's start the next set!" to this phone at that moment (a Home Screen web app
 * is paused once you switch apps, so it can't tell you itself), then reminds it 30 seconds, a
 * minute and two minutes later until the next set starts. Starting it or skipping the rest
 * cancels them and clears away any showing; +30s moves them. On for this phone only (Settings › Notifications).
 */
const ON_KEY = 'zoro.restPush';
const DEVICE_KEY = 'zoro.device';

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* kept until the app closes */
  }
};

export const restPushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const restPushOn = () => read(ON_KEY) === '1' && restPushSupported() && Notification.permission === 'granted';

/** A random id for this phone: the server keeps one rest per phone. */
function device(): string {
  let id = read(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    write(DEVICE_KEY, id);
  }
  return id;
}

const keyBytes = (b64u: string) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4)), (c) => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

// The service worker's registration, ready before any tap, so subscribing can happen right in the
// tap (iOS only allows it from one).
let registration: ServiceWorkerRegistration | null = null;
if (restPushSupported()) void navigator.serviceWorker.ready.then((r) => (registration = r));

/** This phone's push subscription for zoro-server's key, if there is one. */
async function subscription(): Promise<PushSubscription | null> {
  const reg = registration ?? (await navigator.serviceWorker.ready);
  const sub = await reg.pushManager.getSubscription();
  return sub && sameKey(sub.options.applicationServerKey, keyBytes(VAPID_PUBLIC_KEY)) ? sub : null;
}

/** Why turning them on last failed (shown with the message, to tell one cause from another). */
export let restPushError = '';

/**
 * Turn rest notifications on. Call it straight from a tap: subscribing is the first thing it
 * does, which is what asks for permission on iOS (only allowed from a tap).
 */
export async function enableRestPush(): Promise<'on' | 'denied' | 'unsupported' | 'failed'> {
  if (!restPushSupported()) return 'unsupported';
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) };
  try {
    const reg = registration ?? (await navigator.serviceWorker.ready);
    try {
      await reg.pushManager.subscribe(options);
    } catch (e) {
      // One made for another server key: replace it.
      if (!(e instanceof DOMException && e.name === 'InvalidStateError')) throw e;
      await (await reg.pushManager.getSubscription())?.unsubscribe();
      await reg.pushManager.subscribe(options);
    }
  } catch (e) {
    restPushError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return Notification.permission === 'denied' ? 'denied' : 'failed';
  }
  write(ON_KEY, '1');
  return 'on';
}

export function disableRestPush() {
  const current = read(CURRENT_KEY);
  if (current) cancelRestPush(Number(current));
  else if (read(ON_KEY) === '1') void post({ action: 'cancel', device: device() });
  write(ON_KEY, null);
}

const post = (body: object) =>
  // Plain text, so it's a simple request; keepalive, so it still goes if the app is closing.
  fetch(REST_PUSH_URL, { method: 'POST', body: JSON.stringify(body), keepalive: true, headers: { 'content-type': 'text/plain' } }).catch(() => undefined);

/**
 * Which notifications are whose: each rest's are tagged rest-<id>-<stage> by zoro-server, the id
 * being the rest's end time (server/src/rules.js). The rest the server is notifying for now is kept
 * here; the rests you've moved on from (Done, Skip, the next set, +30s) are listed, and only their
 * notifications are ever cleared away, so the current rest's "Your rest is over!" stays until Done.
 */
const CURRENT_KEY = 'zoro.restCurrent';
const DONE_KEY = 'zoro.restDone';
/** Until when the clear-up keeps looking (kept, so reopening Zoro carries on with it). */
const CLEAR_UNTIL_KEY = 'zoro.restClearUntil';
/** A rest moved on from is remembered this long after its notifications were last seen showing. */
const KEEP_DONE_MS = 2 * 60 * 60_000;

const restId = (endsAt: number) => String(Math.round(endsAt));
const now = () => Date.now();
type Done = { id: string; at: number };
function doneList(): Done[] {
  try {
    const list = JSON.parse(read(DONE_KEY) ?? '[]') as Done[];
    return Array.isArray(list) ? list.filter((d) => d && typeof d.id === 'string' && now() - d.at < KEEP_DONE_MS) : [];
  } catch {
    return [];
  }
}
const saveDone = (list: Done[]) => write(DONE_KEY, JSON.stringify(list.slice(-50)));

/** A rest you've moved on from: its notifications are cleared away from now on. */
function markDone(id: string) {
  saveDone([...doneList().filter((d) => d.id !== id), { id, at: now() }]);
  clearUntil = now() + CLEAR_WINDOW_MS;
  write(CLEAR_UNTIL_KEY, String(clearUntil));
  // Ones from before rests had ids (rest-0…rest-3) showing now go too; any arriving later can't be
  // told apart from the next rest's, so they're left.
  takeLegacy = true;
  clearRestNotifications();
}

/**
 * A rest that ends at `endsAt`: notify then. `replaces` is the rest it takes over from (ticking the
 * next set, or +30s), whose notifications are cleared away.
 */
export function scheduleRestPush(endsAt: number, replaces?: number) {
  const id = restId(endsAt);
  write(CURRENT_KEY, id);
  // A rest brought back (a tick undone) is current again: its notifications aren't old news.
  saveDone(doneList().filter((d) => d.id !== id));
  if (replaces !== undefined && restId(replaces) !== id) markDone(restId(replaces));
  if (!restPushOn() || endsAt < now() + 1500) return;
  void (async () => {
    const sub = await subscription().catch(() => null);
    // Moved on while finding the subscription: nothing to schedule.
    if (sub && read(CURRENT_KEY) === id) await post({ action: 'schedule', device: device(), endsAt, subscription: sub.toJSON() });
  })();
}

/**
 * The rest that ends at `endsAt` is over or gone (Done, Skip, or the next set started): no more
 * reminders for it, and its notifications showing are cleared away. Another rest the phone is
 * notifying for (another workout's) is left alone.
 */
export function cancelRestPush(endsAt: number) {
  const id = restId(endsAt);
  markDone(id);
  const current = read(CURRENT_KEY);
  if (current !== null && current !== id) return;
  write(CURRENT_KEY, null);
  if (read(ON_KEY) === '1') void post({ action: 'cancel', device: device(), endsAt: Number(id) });
}

const isRest = (n: Notification) => (n.tag ?? '').startsWith('rest') || (n.title ?? '').startsWith('Your rest');
const idOf = (n: Notification) => /^rest-(\d+)-\d+$/.exec(n.tag ?? '')?.[1];

/**
 * iOS won't close a notification in its first 30 seconds: WebKit's Notification.close() quietly does
 * nothing until then, counting from when it arrived, or from when the app was handed the handle
 * for one with no arrival time. So every handle to a notification that should go is held and closed
 * again once 31 seconds old, and the clear-up keeps going every few seconds while Zoro is on screen:
 * for a few minutes after you move on from a rest (a reminder already on its way arrives late), and
 * while any it should clear are still showing. Done in the page only.
 */
const CLEAR_WINDOW_MS = 3 * 60_000;
const IOS_CLOSE_AFTER_MS = 31_000;
let clearUntil = Number(read(CLEAR_UNTIL_KEY) ?? 0) || 0;
let takeLegacy = false;
/** Handles held to close again once 31 seconds old: one per notification showing (two showing
 * alike, two held), so they don't pile up while one waits. */
let held: { n: Notification; key: string; legacy: boolean; at: number }[] = [];
const keyOf = (n: Notification) => `${n.tag}|${n.title}`;
let timer: number | undefined;
let sweeping = false;
let sweepAgain = false;

/** Clear away the notifications of rests you've moved on from (Lock Screen, Notification Center). */
export function clearRestNotifications() {
  if (!restPushSupported()) return;
  window.clearTimeout(timer);
  if (sweeping) {
    sweepAgain = true;
    return;
  }
  sweeping = true;
  void sweep()
    .catch(() => undefined)
    .then(() => {
      sweeping = false;
      if (sweepAgain) {
        sweepAgain = false;
        return clearRestNotifications();
      }
      if (document.visibilityState !== 'visible' || !(held.length || now() < clearUntil)) return;
      // Every 5 seconds, or sooner when a held handle turns 31 seconds old.
      const due = held.length ? Math.min(...held.map((h) => h.at)) + IOS_CLOSE_AFTER_MS - now() + 100 : 5000;
      timer = window.setTimeout(clearRestNotifications, Math.max(100, Math.min(5000, due)));
    });
}

async function sweep() {
  const reg = registration ?? (await navigator.serviceWorker.ready);
  let shown: Notification[] = [];
  try {
    shown = await reg.getNotifications();
  } catch {
    /* tried again on the next round */
  }
  // Read after listing them, so a rest started or brought back meanwhile counts.
  const list = doneList();
  const done = new Set(list.map((d) => d.id));
  const legacy = takeLegacy;
  takeLegacy = false;
  const t = now();
  const seen = new Set<string>();
  const holding = new Map<string, number>();
  for (const h of held) holding.set(h.key, (holding.get(h.key) ?? 0) + 1);
  const counted = new Map<string, number>();
  for (const n of shown) {
    const id = idOf(n);
    const old = !id && legacy && isRest(n);
    if (!(id && done.has(id)) && !old) continue;
    if (id) seen.add(id);
    n.close();
    const key = keyOf(n);
    counted.set(key, (counted.get(key) ?? 0) + 1);
    if ((counted.get(key) ?? 0) > (holding.get(key) ?? 0)) held.push({ n, key, legacy: old, at: t });
  }
  // A rest whose notifications are still showing is remembered on, however long you're away.
  if (seen.size) saveDone(list.map((d) => (seen.has(d.id) ? { ...d, at: t } : d)));
  // Handles 31 seconds old: closed again (if they're still a done rest's), then let go.
  held = held.filter((h) => {
    if (t - h.at < IOS_CLOSE_AFTER_MS) return true;
    const id = idOf(h.n);
    if (h.legacy || (id && done.has(id))) h.n.close();
    return false;
  });
}

/** This phone's push subscription, for zoro-server to say a photo is done (when notifications are allowed). */
export async function pushSubscription(): Promise<PushSubscriptionJSON | undefined> {
  if (!restPushSupported() || Notification.permission !== 'granted') return undefined;
  return (await subscription().catch(() => null))?.toJSON();
}

// Whenever Zoro comes on screen: clear away what's left of rests you've moved on from.
if (restPushSupported()) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') clearRestNotifications();
  });
  clearRestNotifications();
}
