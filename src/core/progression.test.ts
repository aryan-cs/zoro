import { describe, expect, it } from 'vitest';
import { EXERCISES, keepDone, optionalForWeekday, setWords, TEMPLATES, templateForWeekday } from './program';
import { benchState, planBenchHeavy, planBenchLight, planBenchVariation, planBenchVolume, planDouble, planWorkout, type HistorySession } from './progression';
import { DEFAULT_SETTINGS } from './settings';
import type { PrescribedExercise, SetLog, Settings } from './types';

const settings: Settings = { ...DEFAULT_SETTINGS, programStart: '2026-11-30', benchBlockStart: '2026-11-30', benchMax: 195 };

let nextId = 1;
function session(
  date: string,
  templateId: HistorySession['templateId'],
  sets: [string, number, number, number?][],
  extra: Partial<HistorySession> = {},
): HistorySession {
  const sessionId = nextId++;
  const logs: SetLog[] = sets.map(([exerciseId, weight, reps, targetReps], i) => ({
    sessionId,
    date,
    exerciseId,
    setIndex: i,
    weight,
    reps,
    targetReps,
    completedAt: 0,
  }));
  return { sessionId, date, templateId, sets: logs, ...extra };
}

const rx = (over: Partial<PrescribedExercise> = {}): PrescribedExercise => ({
  exerciseId: 'inclineBarbell',
  sets: 3,
  repMin: 8,
  repMax: 12,
  restSec: 90,
  scheme: 'double',
  ...over,
});

describe('double progression', () => {
  it('asks for a starting weight the first time', () => {
    const out = planDouble(rx(), EXERCISES.inclineBarbell, [], 'upperA', settings, false);
    expect(out.sets).toHaveLength(3);
    expect(out.sets[0].weight).toBeNull();
    expect(out.notes[0]).toMatch(/First time/);
  });

  it('keeps the weight and adds a rep per set until the top of the range', () => {
    const h = [session('2026-11-30', 'upperA', [['inclineBarbell', 135, 10], ['inclineBarbell', 135, 9], ['inclineBarbell', 135, 8]])];
    const out = planDouble(rx(), EXERCISES.inclineBarbell, h, 'upperA', settings, false);
    expect(out.sets.map((s) => s.weight)).toEqual([135, 135, 135]);
    expect(out.sets.map((s) => s.reps)).toEqual([11, 10, 9]);
  });

  it('adds weight once every set hits the top of the range', () => {
    const h = [session('2026-11-30', 'upperA', [['inclineBarbell', 135, 12], ['inclineBarbell', 135, 12], ['inclineBarbell', 135, 12]])];
    const out = planDouble(rx(), EXERCISES.inclineBarbell, h, 'upperA', settings, false);
    expect(out.sets.every((s) => s.weight === 140 && s.reps === 8)).toBe(true);
  });

  it('caps dumbbells at the gym max and raises the rep target instead', () => {
    const h = [session('2026-11-30', 'upperB', [['dbShoulderPress', 60, 10], ['dbShoulderPress', 60, 10], ['dbShoulderPress', 60, 10]])];
    const r = rx({ exerciseId: 'dbShoulderPress', repMin: 8, repMax: 10 });
    const out = planDouble(r, EXERCISES.dbShoulderPress, h, 'upperB', { ...settings, dumbbellMax: 60 }, false);
    expect(out.sets.every((s) => s.weight === 60)).toBe(true);
    expect(out.sets[0].reps).toBe(11);
    expect(out.sets[0].repMax).toBe(20);
  });

  it('drops 10% after two tough sessions at the same weight', () => {
    const h = [
      session('2026-12-07', 'upperA', [['inclineBarbell', 155, 6], ['inclineBarbell', 155, 6], ['inclineBarbell', 155, 5]]),
      session('2026-11-30', 'upperA', [['inclineBarbell', 155, 7], ['inclineBarbell', 155, 6], ['inclineBarbell', 155, 6]]),
    ];
    const out = planDouble(rx(), EXERCISES.inclineBarbell, h, 'upperA', settings, false);
    expect(out.sets[0].weight).toBe(140);
  });

  it('halves sets and holds the weight on easy weeks', () => {
    const h = [session('2026-11-30', 'upperA', [['inclineBarbell', 135, 12], ['inclineBarbell', 135, 12], ['inclineBarbell', 135, 12]])];
    const out = planDouble(rx(), EXERCISES.inclineBarbell, h, 'upperA', settings, true);
    expect(out.sets).toHaveLength(2);
    expect(out.sets[0].weight).toBe(135);
  });

  it('adds seconds to timed holds', () => {
    const h = [session('2026-11-30', 'lowerB', [['sidePlank', 0, 35], ['sidePlank', 0, 40]])];
    const r = rx({ exerciseId: 'sidePlank', sets: 2, repMin: 30, repMax: 45 });
    const out = planDouble(r, EXERCISES.sidePlank, h, 'lowerB', settings, false);
    expect(out.sets[0].reps).toBe(45);
  });
});

describe('bench plan', () => {
  const sets = (n: number, w: number, r: number, t = r) => Array.from({ length: n }, () => ['bench', w, r, t] as [string, number, number, number]);

  it('opens with an as-many-as-you-can set at 165 for a 195 max, then 4×4 at 155', () => {
    const plan = planWorkout({ template: TEMPLATES.upperA, settings, today: '2026-11-30', history: [] });
    const bench = plan.exercises.find((e) => e.exerciseId === 'bench')!;
    expect(plan.benchStep).toBe(0);
    expect(bench.sets.map((x) => [x.weight, x.reps])).toEqual([[165, 8], [155, 4], [155, 4], [155, 4], [155, 4]]);
    expect(bench.sets[0].label).toBe('As many as you can');
  });

  it('sets the max from week 1’s first set, counting the rep left in reserve', () => {
    const wk1 = session('2026-11-30', 'upperA', [['bench', 165, 10, 8], ...sets(4, 155, 4)], { benchStep: 0 });
    const st = benchState(settings, [wk1]);
    expect(st).toEqual({ step: 1, max: 225 }); // 165 × (1 + 11/30) = 225.5
    const plan = planWorkout({ template: TEMPLATES.upperA, settings, today: '2026-12-07', history: [wk1] });
    expect(plan.exercises.find((e) => e.exerciseId === 'bench')!.sets.slice(0, 2)).toMatchObject([
      { weight: 200, reps: 1, label: 'Top single' },
      { weight: 185, reps: 3, label: 'Back-off' },
    ]);
  });

  // 165 × 8 in week 1 sets a 210 max: week 2 is a single at 190, then 5×3 at 170.
  const wk1 = () => session('2026-11-30', 'upperA', [['bench', 165, 8, 8], ...sets(4, 155, 4)], { benchStep: 0 });

  it('moves on with at most one set short, and repeats the week with two', () => {
    const w = wk1();
    const ok = session('2026-12-07', 'upperA', [['bench', 190, 1, 1], ...sets(4, 170, 3), ['bench', 170, 2, 3]], { benchStep: 1 });
    expect(benchState(settings, [w, ok]).step).toBe(2);
    const rough = session('2026-12-07', 'upperA', [['bench', 190, 1, 1], ...sets(3, 170, 3), ['bench', 170, 2, 3], ['bench', 170, 2, 3]], { benchStep: 1 });
    expect(benchState(settings, [w, rough]).step).toBe(1);
  });

  it('doesn’t repeat the week for reps missed at a weight raised past the plan mid-workout', () => {
    const w = wk1();
    const raised = session('2026-12-07', 'upperA', [['bench', 190, 1, 1], ['bench', 180, 3, 3], ['bench', 180, 3, 3], ['bench', 180, 2, 3], ['bench', 180, 2, 3], ['bench', 180, 3, 3]], { benchStep: 1 });
    expect(benchState(settings, [w, raised]).step).toBe(2);
    // The same misses at the planned weight still repeat it.
    const missed = session('2026-12-07', 'upperA', [['bench', 190, 1, 1], ['bench', 170, 3, 3], ['bench', 170, 3, 3], ['bench', 170, 2, 3], ['bench', 170, 2, 3], ['bench', 170, 3, 3]], { benchStep: 1 });
    expect(benchState(settings, [w, missed]).step).toBe(1);
  });

  it('tests on Dec 28 for the goal, then raises the max to the best and carries on into block 2', () => {
    const history: HistorySession[] = [wk1()];
    for (let step = 1; step <= 3; step++) history.push(session(`2026-12-${String(step * 7).padStart(2, '0')}`, 'upperA', sets(6, 150, 5), { benchStep: step }));
    // Week 5 is the test, on Monday, Dec 28: your max, a PR single, then the goal.
    const test = planWorkout({ template: TEMPLATES.upperA, settings: { ...settings, benchGoal: 225 }, today: '2026-12-28', history });
    expect(test.benchStep).toBe(4);
    expect(test.exercises.find((e) => e.exerciseId === 'bench')!.sets.slice(-3).map((x) => [x.weight, x.label])).toEqual([
      [210, 'Your max'],
      [220, 'PR attempt'],
      [225, 'Goal attempt'],
    ]);
    history.push(session('2026-12-28', 'upperA', [['bench', 210, 1, 1], ['bench', 220, 1, 1], ['bench', 225, 1, 1]], { benchStep: 4 }));
    expect(benchState(settings, history)).toEqual({ step: 5, max: 225 });
  });

  it('leaves the goal off a test day whose PR attempt already reaches it', () => {
    const sets5 = planBenchHeavy(4, 215, false, 225).sets;
    expect(sets5.at(-1)).toMatchObject({ weight: 225, label: 'PR attempt' });
  });

  it('keeps the volume, variation and light days on the same week as the heavy day', () => {
    const w = wk1();
    expect(planBenchVolume(0, 195, false).sets.map((x) => [x.weight, x.reps])).toEqual([[140, 5], [140, 5], [140, 5], [140, 5], [140, 5]]);
    expect(planBenchVariation(0, 195, false)?.exerciseId).toBe('pausedBench');
    expect(planBenchLight(0, 195, false).sets.map((x) => [x.weight, x.reps])).toEqual([[125, 6], [125, 6], [125, 6], [125, 6]]);
    // The test week has no variation day.
    expect(planBenchVariation(4, 195, false)).toBeNull();
    expect(benchState(settings, [w]).step).toBe(1);
  });

  it('benches four days, Saturday light', () => {
    expect(TEMPLATES.arms.exercises[0]).toMatchObject({ exerciseId: 'bench', scheme: 'bench-light' });
  });

  it('goes light in a program easy week without using up a bench week', () => {
    const wk1 = session('2026-11-30', 'upperA', [['bench', 165, 8, 8], ...sets(3, 145, 5)], { benchStep: 0 });
    const plan = planWorkout({ template: TEMPLATES.upperA, settings, today: '2027-01-04', history: [wk1] });
    expect(plan.deload).toBe(true);
    expect(plan.benchStep).toBeUndefined();
    expect(plan.exercises.find((e) => e.exerciseId === 'bench')!.sets).toHaveLength(3);
  });
});

describe('the week', () => {
  it('lifts Mon, Tue, Thu and Fri, with Saturday optional on 4 days and part of the week on 5', () => {
    const days = [0, 1, 2, 3, 4, 5, 6].map((d) => templateForWeekday(d, 4));
    expect(days).toEqual([null, 'upperA', 'lowerA', null, 'upperB', 'lowerB', null]);
    expect(optionalForWeekday(6, 4)).toBe('arms');
    expect(templateForWeekday(6, 5)).toBe('arms');
    expect(optionalForWeekday(0, 4)).toBe('pmCardio');
    expect(optionalForWeekday(3, 4)).toBe('pmCardio');
  });

  it('benches three days: heavy, volume, then paused or close-grip', () => {
    expect(TEMPLATES.upperA.exercises[0]).toMatchObject({ exerciseId: 'bench', scheme: 'bench-heavy' });
    expect(TEMPLATES.upperB.exercises[0]).toMatchObject({ exerciseId: 'bench', scheme: 'bench-volume' });
    expect(TEMPLATES.lowerB.exercises[0]).toMatchObject({ exerciseId: 'pausedBench', scheme: 'bench-variation' });
  });

  it('gives an exercise the same rep range on every day it appears', () => {
    const ranges = new Map<string, string>();
    for (const t of Object.values(TEMPLATES)) {
      if (t.secondary) continue;
      for (const e of t.exercises) {
        if (e.scheme !== 'double') continue;
        const r = `${e.repMin}-${e.repMax}`;
        expect(ranges.get(e.exerciseId) ?? r, e.exerciseId).toBe(r);
        ranges.set(e.exerciseId, r);
      }
    }
  });
});

describe('workoutDayPercent', () => {
  it('counts exercises started and averages the day', async () => {
    const { workoutDayPercent, templateFor } = await import('./program');
    const n = templateFor('upperA', 5).exercises.length;
    const ex = templateFor('upperA', 5).exercises.map((e) => e.exerciseId);
    // Three exercises started of upperA's n.
    const third = workoutDayPercent(['upperA'], [{ id: 1, templateId: 'upperA' }], ex.slice(0, 3).map((exerciseId) => ({ sessionId: 1, exerciseId })), 5);
    expect(third).toBe(Math.round((3 / n) * 100));
    // One finished and one halfway: 75%.
    const m = templateFor('pmAbs', 5).exercises.length;
    const half = templateFor('pmAbs', 5).exercises.slice(0, Math.max(1, m / 2)).map((e) => ({ sessionId: 2, exerciseId: e.exerciseId }));
    const day = workoutDayPercent(['upperA', 'pmAbs'], [{ id: 1, templateId: 'upperA', finishedAt: 1 }, { id: 2, templateId: 'pmAbs' }], half, 5);
    expect(day).toBe(Math.round(((1 + Math.min(1, half.length / m)) / 2) * 100));
    expect(workoutDayPercent([], [], [], 5)).toBeNull();
    expect(workoutDayPercent(['upperA'], [], [], 5)).toBe(0);
  });
});

describe('next time, after a workout that adapted', () => {
  const curl = (over: Partial<PrescribedExercise> = {}) => rx({ exerciseId: 'ezCurl', sets: 4, repMin: 8, repMax: 12, ...over });
  it('picks up from the weight the session settled on, raised or lowered', () => {
    const raised = session('2026-12-01', 'upperB', [['ezCurl', 50, 15], ['ezCurl', 55, 9], ['ezCurl', 55, 9], ['ezCurl', 55, 8]]);
    const up = planDouble(curl(), EXERCISES.ezCurl, [raised], 'upperB', settings, false);
    expect(up.sets.map((x) => x.weight)).toEqual([55, 55, 55, 55]);
    expect(up.sets.map((x) => x.reps)).toEqual([10, 10, 9, 8]);
    const lowered = session('2026-12-01', 'upperB', [['ezCurl', 50, 5], ['ezCurl', 45, 9], ['ezCurl', 45, 9], ['ezCurl', 45, 8]]);
    expect(planDouble(curl(), EXERCISES.ezCurl, [lowered], 'upperB', settings, false).sets[0].weight).toBe(45);
  });
});

describe('one exercise per slot', () => {
  it('has no "this or that" lifts, and curls and wrist curls use dumbbells', () => {
    for (const t of Object.values(TEMPLATES)) for (const e of t.exercises) if (!EXERCISES[e.exerciseId].timed) expect(EXERCISES[e.exerciseId].name).not.toMatch(/ or /);
    const ids = [...TEMPLATES.arms.exercises, ...TEMPLATES.lowerA.exercises].map((e) => e.exerciseId);
    expect(ids).toEqual(expect.arrayContaining(['dbCurl', 'dbWristCurl', 'dbReverseWristCurl']));
    expect(ids).not.toEqual(expect.arrayContaining(['ezCurl']));
  });

  it('starts a dumbbell version at half the bar in each hand', () => {
    // Last EZ-bar curls at 50: dumbbell curls start at 25 a hand. Wrist curls never done, from the
    // bar's starting weights (55 and 30): 25 and 15.
    const s = { ...settings, startWeights: { wristCurl: 55, reverseWristCurl: 30 } };
    const plan = planWorkout({ template: TEMPLATES.arms, settings: s, today: '2026-12-12', history: [session('2026-11-28', 'arms', [['ezCurl', 50, 8], ['ezCurl', 50, 8]])] });
    const by = Object.fromEntries(plan.exercises.map((e) => [e.exerciseId, e]));
    expect(by.dbCurl.sets[0].weight).toBe(25);
    expect(by.dbCurl.notes[0]).toBe('First time: about half your EZ-Bar Curl weight (50 lb) in each hand.');
    expect(by.dbWristCurl.sets[0].weight).toBe(25);
    expect(by.dbReverseWristCurl.sets[0].weight).toBe(15);
    // Once done, its own sets decide.
    const later = planWorkout({ template: TEMPLATES.arms, settings: s, today: '2026-12-19', history: [session('2026-12-12', 'arms', [['dbCurl', 30, 12], ['dbCurl', 30, 12], ['dbCurl', 30, 12], ['dbCurl', 30, 12]])] });
    expect(later.exercises.find((e) => e.exerciseId === 'dbCurl')!.sets[0].weight).toBe(35);
  });

  it('keeps the EZ-bar curl in a workout that already has it logged', () => {
    const ids = keepDone(TEMPLATES.arms, ['ezCurl']).exercises.map((e) => e.exerciseId);
    expect(ids).toContain('ezCurl');
    expect(ids).not.toContain('dbCurl');
    expect(keepDone(TEMPLATES.arms, ['ezCurl', 'dbCurl']).exercises.map((e) => e.exerciseId)).toContain('dbCurl');
  });
});

describe('saying each', () => {
  const f = (n: number) => String(n);
  it('says each for a dumbbell in each hand or one side at a time', () => {
    expect(setWords(EXERCISES.dbCurl, 30, 4, f)).toBe('30 lb each × 4 each');
    expect(setWords(EXERCISES.cableLateral, 20, 12, f)).toBe('20 lb each × 12 each');
    expect(setWords(EXERCISES.bulgarian, 15, 10, f)).toBe('15 lb each × 10 each');
  });
  it('doesn’t for one weight with both hands, or one dumbbell', () => {
    expect(setWords(EXERCISES.bench, 135, 5, f)).toBe('135 lb × 5');
    expect(setWords(EXERCISES.pushdown, 60, 10, f)).toBe('60 lb × 10');
    expect(setWords(EXERCISES.ezCurl, 60, 10, f)).toBe('60 lb × 10');
    // One dumbbell, one leg at a time.
    expect(setWords(EXERCISES.calfRaise, 25, 12, f)).toBe('25 lb × 12 each');
    expect(setWords(EXERCISES.hangingLegRaise, 0, 10, f)).toBe('10');
  });
});
