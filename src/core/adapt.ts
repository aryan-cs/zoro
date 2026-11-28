import { roundTo } from './calc';
import { GUIDE } from './guide';
import { EXERCISES } from './program';
import type { ExerciseDef, ExercisePlan, SetLog, SetTarget } from './types';

/**
 * The workout adapting as you go. A plan's targets come from past sessions; once you log a set,
 * the sets of that exercise still to do are worked out again from it:
 *
 * - Two or more reps past the target (or past the top of its rep range), or the target's reps at
 *   a heavier weight than it said: the weight goes up. Two or more reps short: it comes down.
 *   Within a rep either way is a normal set (reps drop a little as you tire), so nothing changes.
 * - How much: what that set says you could lift for the target's reps, by the same max formula
 *   as everywhere in the app (Epley), with the reps you're meant to leave in reserve on both sides
 *   (GUIDE's effort: a rep or two short of failure). One set can move it at most 10% up or 15%
 *   down, the way autoregulated programs adjust from set to set (APRE, Mann 2010; RPE-based load
 *   changes of 2–4% a rep, Helms 2018), and it's rounded to the weights you can load. The first
 *   time you do an exercise its weight is only a starting guess, so the first set you log sets it
 *   outright, however far off the guess was.
 * - Where the weight can't change by a whole step (light dumbbells, the heaviest dumbbell you
 *   have, bodyweight), the reps change instead: up to a rep under what you just did, or down to it.
 * - Left as planned: warm-ups, singles and max attempts (worked up to on purpose), timed holds and
 *   walks, and easy weeks (meant to stay light whatever you could do).
 * The set just shows its new numbers; `why` is kept for anything that wants to say what changed.
 */

/** A set's target after adapting, with what it was and why it changed (shown under the set). */
export interface AdaptedTarget extends SetTarget {
  was?: { weight: number | null; reps: number };
  why?: string;
}

const UP_CAP = 1.1;
const DOWN_CAP = 0.85;
/** Reps a set can miss its target by, or beat it by, and still count as on plan. */
const SLACK = 1;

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
  // Until a set is logged, a first-time weight is only a guess.
  let guess = ex.sets.some((t) => t.firstTime);
  for (let i = 0; i < out.length; i++) {
    const planned = ex.sets[i];
    const done = byIndex.get(i);
    const fixed = FIXED.test(planned.label ?? '');
    if (!done) {
      if (fixed || (scale === 1 && setReps === null && pick === null)) continue;
      const t = out[i];
      if (planned.weight === null && pick !== null) {
        t.weight = pick;
        t.why = `${because}.`;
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
    const uncapped = guess;
    guess = false;
    const tw = out[i].weight ?? done.weight;
    const tr = out[i].reps;
    const hi = Math.max(tr, planned.repMax ?? tr) + SLACK;
    const lo = tr - SLACK;
    // The reps this set comes to at the target's weight (more weight counts as more reps).
    const eq = !repsOnly && tw > 0 && done.weight > 0 ? (done.weight / tw) * (30 + done.reps + q) - 30 - q : done.reps;
    if (eq <= hi && eq >= lo) continue;
    because = `last set was ${done.weight && !repsOnly ? `${fmtW(done.weight)} × ` : ''}${done.reps}`;
    const up = eq > hi;
    if (!repsOnly && tw > 0) {
      // The weight for the target's reps at the same effort, from what you just did, rounded to a
      // loadable weight without going past the caps.
      const raw = (1 + (eq + q) / 30) / (1 + (tr + q) / 30);
      let next = roundTo(tw * (uncapped ? raw : Math.min(UP_CAP, Math.max(DOWN_CAP, raw))), step);
      if (!uncapped && next > tw * UP_CAP) next -= step;
      if (!uncapped && next < tw * DOWN_CAP) next += step;
      // On a light weight one step is more than the cap: take it if the set calls for a whole one.
      if (next === tw && tw * raw >= tw + step) next = tw + step;
      if (next === tw && tw * raw <= tw - step) next = tw - step;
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
