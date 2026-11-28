import { e1rm } from './calc';
import type { ISODate } from './types';

/** One day's best set of a lift, by its estimated one-rep max. */
export interface LiftPoint {
  date: ISODate;
  e1rm: number;
  weight: number;
  reps: number;
  /** Entered by hand on the Lifts card, not logged in a workout. */
  manual?: boolean;
  /** Worked out from a variation (paused or close-grip bench) on a day without the lift itself. */
  from?: string;
}

/**
 * Variations that stand in for a lift on days you didn't do the lift itself: their estimated max,
 * divided by how much less they move, gives the lift's. Both bench variations run about 94%:
 * - Paused bench: 62.3 against 66.5 kg touch-and-go in 96 men on a Smith machine (PeerJ 2020;
 *   8:e8760); a full stop on the chest (concentric-only) came out 7.8% under touch-and-go in men
 *   ("Concentric-Only Versus Touch-and-Go Bench Press One-Repetition Maximum in Men and Women", 2021).
 * - Close-grip bench: 92.5 against 98.3 kg in 20 trained men (Lockie et al., J Hum Kinet 2017;60:19–28).
 */
export const STANDS_IN: Record<string, { lift: string; ratio: number }> = {
  pausedBench: { lift: 'bench', ratio: 0.94 },
  closeGripBench: { lift: 'bench', ratio: 0.94 },
  // EZ-bar curls before the dumbbell ones took their place: half the bar in each hand.
  ezCurl: { lift: 'dbCurl', ratio: 0.5 },
};

type AnySet = { date: ISODate; exerciseId: string; weight: number; reps: number; manual?: boolean };

/**
 * Each lift's best set per day, oldest first, from workout sets and sets entered by hand alike:
 * whichever has the higher estimated max (Epley) that day. Sets with no weight don't count. A day
 * with only a variation (STANDS_IN) gets the lift's max worked out from that instead; when you did
 * the lift itself, its own sets decide.
 */
export function bestSetsByDay(sets: AnySet[], lifts: string[]): Record<string, LiftPoint[]> {
  const wanted = new Set(lifts);
  const direct = new Map<string, LiftPoint & { id: string }>();
  const standIn = new Map<string, LiftPoint & { id: string }>();
  for (const s of sets) {
    if (!(s.weight > 0) || !(s.reps > 0)) continue;
    const via = STANDS_IN[s.exerciseId];
    const id = wanted.has(s.exerciseId) ? s.exerciseId : via && wanted.has(via.lift) ? via.lift : null;
    if (!id) continue;
    const own = id === s.exerciseId;
    const point = { id, date: s.date, e1rm: e1rm(s.weight, s.reps) / (own ? 1 : via.ratio), weight: s.weight, reps: s.reps, manual: s.manual, ...(!own && { from: s.exerciseId }) };
    const into = own ? direct : standIn;
    const key = `${id} ${s.date}`;
    const had = into.get(key);
    if (!had || point.e1rm > had.e1rm) into.set(key, point);
  }
  for (const [key, p] of standIn) if (!direct.has(key)) direct.set(key, p);
  const out: Record<string, LiftPoint[]> = {};
  for (const { id, ...p } of direct.values()) (out[id] ??= []).push(p);
  for (const list of Object.values(out)) list.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}
