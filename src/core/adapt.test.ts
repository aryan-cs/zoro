import { describe, expect, it } from 'vitest';
import { adaptExercise, adaptPlan } from './adapt';
import type { ExercisePlan, SetLog, SetTarget } from './types';

const plan = (exerciseId: string, sets: SetTarget[]): ExercisePlan => ({ exerciseId, name: exerciseId, sets, restSec: 120, notes: [] });
let id = 0;
const log = (exerciseId: string, setIndex: number, weight: number, reps: number, target?: SetTarget): SetLog => ({
  id: ++id,
  sessionId: 1,
  date: '2026-11-26',
  exerciseId,
  setIndex,
  weight,
  reps,
  targetWeight: target?.weight,
  targetReps: target?.reps,
  completedAt: id,
});
const four = (w: number, r: number, repMax?: number): SetTarget[] => Array.from({ length: 4 }, () => ({ weight: w, reps: r, repMax }));

describe('the workout adapting to your last set', () => {
  it('raises the weight as far as an easy set says, not by a fixed step', () => {
    // Told 130 × 8, did 130 × 14: what that says you'd do for 8 on a slightly tired next set, 146.
    const ex = plan('bench', four(130, 8));
    const out = adaptExercise(ex, [log('bench', 0, 130, 14, ex.sets[0])]);
    expect(out.slice(1).map((t) => [t.weight, t.reps])).toEqual([[145, 8], [145, 8], [145, 8]]);
    expect(out[1].why).toBe('Up from 130 lb: last set was 130 lb × 14.');
    // Said once, under the next set.
    expect(out[2].why).toBeUndefined();
    expect(out[2].was).toEqual({ weight: 130, reps: 8 });
    expect(out[0].weight).toBe(130);
    // Way too light: told 35 × 10, did 35 × 20. The rest go to 45, not 40.
    const light = plan('pushdown', four(35, 10, 15));
    expect(adaptExercise(light, [log('pushdown', 0, 35, 20, light.sets[0])])[1].weight).toBe(45);
  });

  it('leaves the plan alone for a rep either way', () => {
    const ex = plan('bench', four(130, 8));
    expect(adaptExercise(ex, [log('bench', 0, 130, 9, ex.sets[0])])[1]).toEqual({ weight: 130, reps: 8 });
    expect(adaptExercise(ex, [log('bench', 0, 130, 7, ex.sets[0])])[1]).toEqual({ weight: 130, reps: 8 });
  });

  it('lowers the weight after a set two or more reps short, as far as the set says', () => {
    const ex = plan('bench', four(130, 8));
    const out = adaptExercise(ex, [log('bench', 0, 130, 5, ex.sets[0])]);
    expect(out[1]).toMatchObject({ weight: 115, reps: 8, why: 'Down from 130 lb: last set was 130 lb × 5.' });
  });

  it('keeps an earlier change when the next set goes to plan', () => {
    const ex = plan('bench', four(130, 8));
    const first = adaptExercise(ex, [log('bench', 0, 130, 14, ex.sets[0])]);
    const out = adaptExercise(ex, [log('bench', 0, 130, 14, ex.sets[0]), log('bench', 1, 145, 8, first[1])]);
    expect(out.slice(2).map((t) => t.weight)).toEqual([145, 145]);
  });

  it('follows a heavier weight you chose when you still got the reps, however much heavier', () => {
    const ex = plan('bench', four(130, 8));
    expect(adaptExercise(ex, [log('bench', 0, 135, 8, ex.sets[0])])[1].weight).toBe(135);
    // Told 35 × 10, did 60 × 10: the rest go to 60.
    const pd = plan('pushdown', four(35, 10, 15));
    expect(adaptExercise(pd, [log('pushdown', 0, 60, 10, pd.sets[0])]).slice(1).map((t) => t.weight)).toEqual([60, 60, 60]);
    // Told 35 × 10, did 50 × 10: never back below the 50 you just did.
    expect(adaptExercise(pd, [log('pushdown', 0, 50, 10, pd.sets[0])])[1].weight).toBe(50);
  });

  it('judges a set by the reps it showed, not the top of its rep range', () => {
    const ex = plan('ezCurl', four(50, 9, 12));
    expect(adaptExercise(ex, [log('ezCurl', 0, 50, 10, ex.sets[0])])[1]).toEqual({ weight: 50, reps: 9, repMax: 12 });
    // Two over: not enough for a heavier bar, so a rep more.
    expect(adaptExercise(ex, [log('ezCurl', 0, 50, 11, ex.sets[0])])[1]).toMatchObject({ weight: 50, reps: 10 });
    expect(adaptExercise(ex, [log('ezCurl', 0, 50, 13, ex.sets[0])])[1].weight).toBe(55);
  });

  it('changes the reps when the weight can’t move a whole step', () => {
    // 20 lb dumbbells, 18 of 12: 22 lb would be right, so the reps go up instead.
    const ex = plan('lateralRaise', four(20, 12, 15));
    const out = adaptExercise(ex, [log('lateralRaise', 0, 20, 18, ex.sets[0])]);
    expect(out[1]).toMatchObject({ weight: 20, reps: 17, why: 'Up from 12 reps: last set was 20 lb × 18.' });
    // Bodyweight: reps only, up or down.
    const hlr = plan('hangingLegRaise', four(0, 10, 15));
    expect(adaptExercise(hlr, [log('hangingLegRaise', 0, 0, 6, hlr.sets[0])])[1]).toMatchObject({ reps: 6, why: 'Down from 10 reps: last set was 6.' });
  });

  it('never moves warm-ups, singles or max attempts, nor anything in an easy week', () => {
    const heavy: SetTarget[] = [
      { weight: 155, reps: 3, label: 'Top set' },
      { weight: 145, reps: 5, label: 'Back-off' },
      { weight: 175, reps: 1, label: 'Top single' },
    ];
    const ex = plan('bench', heavy);
    const out = adaptExercise(ex, [log('bench', 0, 155, 7, ex.sets[0])]);
    expect(out[1].weight).toBeGreaterThan(145);
    expect(out[2].weight).toBe(175);
    const easy = adaptPlan({ deload: true, exercises: [plan('bench', four(130, 8))] }, [log('bench', 0, 130, 14, { weight: 130, reps: 8 })]);
    expect(easy.exercises[0].sets[1].weight).toBe(130);
  });

  it('picks the next weight for a first time from the set you did', () => {
    const ex = plan('ezCurl', four(null as unknown as number, 8, 12).map((t) => ({ ...t, weight: null })));
    expect(adaptExercise(ex, [log('ezCurl', 0, 40, 16, ex.sets[0])])[1].weight).toBe(45);
    // On plan: the rest show the weight you used.
    expect(adaptExercise(ex, [log('ezCurl', 0, 40, 8, ex.sets[0])])[1].weight).toBe(40);
  });

  it('judges a logged set by the target it was logged against, even after you change it', () => {
    // Set 2 showed 140 × 8 and was logged at 140 × 8: the rest follow it, at 140.
    const ex = plan('bench', four(130, 8));
    const logs = [log('bench', 0, 130, 14, ex.sets[0]), log('bench', 1, 140, 8, { weight: 140, reps: 8 })];
    const out = adaptExercise(ex, logs);
    expect(out[1]).toMatchObject({ weight: 140, reps: 8 });
    expect(out.slice(2).map((t) => t.weight)).toEqual([140, 140]);
  });
});
