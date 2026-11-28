import { roundTo } from './calc';
import { GUIDE } from './guide';
import { EXERCISES } from './program';
import type { ExerciseDef, ExercisePlan, SetLog, SetTarget } from './types';

/**
 * The workout adapting as you go, the way a coach watching your sets would. A plan's targets come
 * from past sessions; once you log a set, the sets of that exercise still to do are worked out
 * again from it:
 *
 * - Within a rep of the target either way (at the weight it said, or the same effort at another
 *   weight): on plan, and the sets after it follow the target it was done at.
 * - Two or more reps past the target, or the target's reps at a heavier weight than it said: the
 *   weight goes up. Two or more reps short: it comes down. By as much as the set says, not by a
 *   fixed step: what you could lift for the target's reps at the same effort, from what you just
 *   did, by the same max formula as everywhere in the app (Epley), with the reps you're meant to
 *   leave in reserve (GUIDE's effort: a rep or two short of failure) and a rep fewer for tiring
 *   from set to set. Reps past 20 don't count for more: max formulas are made for fewer. Rounded
 *   to the weights you can load, and never below a weight you just did the target's reps with.
 *   (Autoregulated programs set the next load from the last set like this: APRE, Mann 2010;
 *   RPE-based load changes of 2–4% a rep, Helms 2018.)
 * - Where the weight can't change by a whole step (light dumbbells, the heaviest dumbbell you
 *   have, bodyweight), the reps change instead: up to a rep under what you just did, or down to it.
 * - Left as planned: warm-ups, singles and max attempts (worked up to on purpose), timed holds and
 *   walks, and easy weeks (meant to stay light whatever you could do).
 * The set just shows its new numbers; `why` is kept for anything that wants to say what changed.
 */

/** A set's target after adapting, with what it was and why it changed. */
export interface AdaptedTarget extends SetTarget {
  was?: { weight: number | null; reps: number };
  why?: string;
}

/** Reps a set can miss its target by, or beat it by, and still count as on plan. */
const SLACK = 1;
/** Reps past this don't count for more in the estimate. */
const MOST_COUNTED = 20;

const FIXED = /warm-up|single|max attempt/i;

/** Reps left in reserve on a working set (GUIDE's effort): a rep or two short of failure, unless every set goes to failure. */
function reserve(exerciseId: string): number {
  const effort = GUIDE[exerciseId]?.effort;
  return effort === 'every' ? 0 : effort === 'one' ? 1 : 1.5;
}

export function weightStep(def: ExerciseDef): number {
  return def.kind === 'barbell' ? 5 : def.increment || 5;
}

const fmtW = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} lb`;

/**
 * One exercise's targets, given the sets of it logged so far in this workout. Logged sets keep the
 * target they were logged against; the rest follow the latest of them.
 */
export function adaptExercise(ex: ExercisePlan, logged: SetLog[], opts: { deload?: boolean; dumbbellMax?: number } = {}): AdaptedTarget[] {
  const def = EXERCISES[ex.exerciseId];
  const out: AdaptedTarget[] = ex.sets.map((t) => ({ ...t }));
  if (!def || def.timed || opts.deload) return out;
  // Bodyweight and fixed-weight exercises, and added-load ones (the load isn't the whole weight): reps only.
  const repsOnly = (def.kind === 'bodyweight' && !def.addedLoad) || def.increment === 0 || !!def.addedLoad;
  const byIndex = new Map(logged.filter((s) => s.exerciseId === ex.exerciseId).map((s) => [s.setIndex, s]));
  const q = reserve(ex.exerciseId);
  const step = weightStep(def);
  const cap = def.kind === 'dumbbell' && opts.dumbbellMax ? opts.dumbbellMax : Infinity;

  // How far the targets have moved from the plan so far: a weight multiplier, and reps set from a set.
  let scale = 1;
  // For a first time (no planned weight): the weight the last set says to use.
  let pick: number | null = null;
  let setReps: number | null = null;
  let because = '';
  for (let i = 0; i < out.length; i++) {
    const planned = ex.sets[i];
    const done = byIndex.get(i);
    const fixed = FIXED.test(planned.label ?? '');
    if (!done) {
      if (fixed || (scale === 1 && setReps === null && pick === null)) continue;
      const t = out[i];
      if (planned.weight === null && pick !== null) {
        t.weight = pick;
        if (because) t.why = `${because}.`;
      }
      if (scale !== 1 && planned.weight) {
        const w = Math.min(cap, roundTo(planned.weight * scale, step));
        if (w !== planned.weight) {
          t.weight = w;
          t.was = { weight: planned.weight, reps: planned.reps };
          t.why = `${w > planned.weight ? 'Up' : 'Down'} from ${fmtW(planned.weight)}: ${because}.`;
        }
      }
      if (setReps !== null && setReps !== planned.reps) {
        t.reps = setReps;
        t.was = { weight: planned.weight, reps: planned.reps };
        t.why = `${setReps > planned.reps ? 'Up' : 'Down'} from ${planned.reps} reps: ${because}.`;
      }
      continue;
    }
    // A logged set keeps the target it was logged against (what it showed then), so changing
    // what you did on it later is judged against that, not against the plan.
    if (done.targetWeight !== undefined) out[i].weight = done.targetWeight;
    if (done.targetReps !== undefined) out[i].reps = done.targetReps;
    if (/warm-up/i.test(planned.label ?? '')) continue;
    const tw = out[i].weight ?? done.weight;
    const tr = out[i].reps;
    // The reps this set comes to at the target's weight (more weight counts as more reps).
    const eq = !repsOnly && tw > 0 && done.weight > 0 ? (done.weight / tw) * (30 + done.reps + q) - 30 - q : done.reps;
    if (Math.abs(eq - tr) <= SLACK) {
      // On plan: the sets after it follow the target it was done at.
      if (fixed) continue;
      if (tw > 0 && planned.weight) scale = tw / planned.weight;
      else if (tw > 0 && !repsOnly) pick = tw;
      setReps = tr !== planned.reps ? tr : null;
      continue;
    }
    because = `last set was ${done.weight && !repsOnly ? `${fmtW(done.weight)} × ` : ''}${done.reps}`;
    const up = eq > tr;
    if (!repsOnly && tw > 0 && done.weight > 0) {
      const reps = Math.max(0, Math.min(MOST_COUNTED, done.reps) - 1);
      let next = roundTo((done.weight * (1 + (reps + q) / 30)) / (1 + (tr + q) / 30), step);
      if (up) next = Math.max(next, tw, done.reps >= tr ? done.weight : 0);
      else next = Math.min(next, tw);
      next = Math.min(cap, next);
      if (next !== tw) {
        if (planned.weight) scale = next / planned.weight;
        else pick = next;
        setReps = null;
        continue;
      }
    }
    // The weight can't move a whole step (or there's none): the reps follow instead.
    setReps = up ? Math.max(tr, done.reps - 1) : Math.max(1, done.reps);
    if (tw > 0 && planned.weight) scale = tw / planned.weight;
  }
  // The reason is said once, under the next set to do; the ones after it just show the new numbers.
  let said = false;
  for (const [i, t] of out.entries()) {
    if (byIndex.has(i) || !t.why) continue;
    if (said) delete t.why;
    said = true;
  }
  return out;
}

/** Every exercise of a workout, adapted to what's been logged in it. */
export function adaptPlan<T extends { exercises: ExercisePlan[]; deload?: boolean }>(plan: T, logged: SetLog[], dumbbellMax?: number): T {
  return { ...plan, exercises: plan.exercises.map((ex) => ({ ...ex, sets: adaptExercise(ex, logged, { deload: plan.deload, dumbbellMax }) })) };
}
