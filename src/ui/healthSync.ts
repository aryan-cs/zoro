import { useSyncExternalStore } from 'react';
import { getDB } from '../core/db';
import { deleteFile, listFolder, readText } from '../core/github';
import { applyInboxItem, saveHealthImport } from '../core/store';
import { syncConfig, whenChecked } from './sync';

/**
 * Sleep and steps from Apple Health, brought in on their own. On the iPhone, a Shortcuts
 * automation runs the Zoro Health shortcut, which writes what it finds to the backup repo as
 * health/<yyyyMMdd-HHmmss>.txt (through the day, today's steps so far). Each time Zoro opens or
 * comes back to the front, it brings in any files it hasn't seen, oldest first (so the newest
 * wins), looks again a little later for one the automation was still sending, and clears out
 * ones over a week old.
 *
 * The same pull empties the repo's inbox/: foods to log, sent there when you ask Claude to log
 * something (see logInboxFood), or to take one back. Each is applied once and its file deleted.
 */

const FOLDER = 'health';
const LAST_KEY = 'zoro.health.last'; // the newest file brought in
// <yyyyMMdd-HHmmss>.txt, or <yyyyMMdd-HHmmss>-<n>.txt from the shortcut that sends in parts
// (0: sleep, 1…: each 99 days of steps).
const STAMP = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.txt$/;
const KEEP_DAYS = 7;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function keep(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    // Storage blocked: files are brought in again next time, which changes nothing.
  }
}

/** When a file was written, from its name (the iPhone's local time). */
export function stampTime(name: string): number | null {
  const m = name.match(STAMP);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}
const stampFor = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
};

const listeners = new Set<() => void>();
let lastName = read(LAST_KEY);

/** When the last Health file brought in was written, live (null before the first). */
export function useHealthSyncedAt(): number | null {
  const name = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => lastName,
  );
  return name ? stampTime(name) : null;
}

let running: Promise<number> | null = null;
let lastPull = 0;

/** Bring in new Health files. Returns how many. At most every 10 seconds unless `force`. */
export function pullHealth(force = false): Promise<number> {
  const cfg = syncConfig();
  if (!cfg) return Promise.resolve(0);
  if (running) return running;
  if (!force && Date.now() - lastPull < 10_000) return Promise.resolve(0);
  lastPull = Date.now();
  running = (async () => {
    try {
      await whenChecked();
      const files = (await listFolder(cfg, FOLDER)).filter((f) => STAMP.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
      const fresh = files.filter((f) => f.name > (lastName ?? '')).slice(-20);
      for (const f of fresh) {
        await saveHealthImport(await readText(cfg, f.path), getDB());
        lastName = f.name;
        keep(LAST_KEY, f.name);
      }
      if (fresh.length) listeners.forEach((l) => l());
      // A week of files is plenty (the automation sends many a day); old ones go a batch at a time.
      const cutoff = stampFor(Date.now() - KEEP_DAYS * 86_400_000);
      for (const f of files.filter((x) => x.name < cutoff && x.name <= (lastName ?? '')).slice(0, 30)) {
        await deleteFile(cfg, f, 'Remove an old Apple Health upload').catch(() => {});
      }
      await pullInbox(cfg);
      return fresh.length;
    } catch {
      return 0; // offline, or GitHub unreachable: try again next time
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Apply what's waiting in inbox/, then delete each file (a file that won't read is left alone). */
async function pullInbox(cfg: NonNullable<ReturnType<typeof syncConfig>>): Promise<void> {
  const files = (await listFolder(cfg, 'inbox')).filter((f) => f.name.endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name));
  for (const f of files) {
    try {
      await applyInboxItem(f.name, JSON.parse(await readText(cfg, f.path)), getDB());
      await deleteFile(cfg, f, `Logged ${f.name}`);
    } catch {
      // Not readable yet (or not a food): leave it for next time.
    }
  }
}

/**
 * How long after Zoro comes to the front to look again: opening an app the automation watches
 * (or switching through one on the way) sends today's steps a few seconds later.
 */
const AGAIN_MS = 12_000;

let started = false;
let again: ReturnType<typeof setTimeout> | undefined;
/** Pull now and whenever Zoro comes back to the front, and once more a little after. */
export function startHealthSync(): void {
  if (started) return;
  started = true;
  const pull = (force: boolean) => {
    void pullHealth(force);
    clearTimeout(again);
    again = setTimeout(() => document.visibilityState === 'visible' && void pullHealth(true), AGAIN_MS);
  };
  pull(true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pull(false);
  });
}
