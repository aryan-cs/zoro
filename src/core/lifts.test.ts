import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { ZoroDB } from './db';
import { bestSetsByDay } from './lifts';
import { deleteLiftEntry, exportAll, liftEntries, saveLiftEntry, today } from './store';

describe('best sets by day', () => {
  it('takes the higher estimated max, from a workout or entered by hand', () => {
    const out = bestSetsByDay(
      [
        { date: '2026-11-20', exerciseId: 'bench', weight: 185, reps: 5 },
        { date: '2026-11-20', exerciseId: 'bench', weight: 175, reps: 8 },
        { date: '2026-11-22', exerciseId: 'bench', weight: 200, reps: 3, manual: true },
        { date: '2026-11-21', exerciseId: 'bench', weight: 0, reps: 10 },
        { date: '2026-11-21', exerciseId: 'squat', weight: 225, reps: 5 },
      ],
      ['bench'],
    );
    expect(Object.keys(out)).toEqual(['bench']);
    expect(out.bench.map((p) => p.date)).toEqual(['2026-11-20', '2026-11-22']);
    // 175 × 8 (≈ 221.7) beats 185 × 5 (≈ 215.8).
    expect(out.bench[0]).toMatchObject({ weight: 175, reps: 8 });
    expect(out.bench[0].e1rm).toBeCloseTo(175 * (1 + 8 / 30), 6);
    expect(out.bench[1]).toMatchObject({ weight: 200, reps: 3, manual: true });
    expect(out.bench[1].e1rm).toBeCloseTo(220, 6);
  });
});

describe('a bench variation standing in for bench', () => {
  it('works out the bench max from paused or close-grip bench on a day without bench', () => {
    const out = bestSetsByDay(
      [
        { date: '2026-11-26', exerciseId: 'bench', weight: 130, reps: 14 },
        { date: '2026-11-26', exerciseId: 'pausedBench', weight: 155, reps: 8 },
        { date: '2026-11-27', exerciseId: 'pausedBench', weight: 135, reps: 8 },
        { date: '2026-11-27', exerciseId: 'pausedBench', weight: 130, reps: 5 },
        { date: '2026-11-28', exerciseId: 'closeGripBench', weight: 135, reps: 6 },
      ],
      ['bench'],
    );
    // Bench itself decides on a day you benched, even with a heavier paused set.
    expect(out.bench[0]).toMatchObject({ date: '2026-11-26', weight: 130, reps: 14 });
    expect(out.bench[0].from).toBeUndefined();
    // 135 × 8 paused ≈ 171, so bench ≈ 171 / 0.94 ≈ 182.
    expect(out.bench[1]).toMatchObject({ date: '2026-11-27', weight: 135, reps: 8, from: 'pausedBench' });
    expect(Math.round(out.bench[1].e1rm)).toBe(182);
    expect(out.bench[2]).toMatchObject({ date: '2026-11-28', from: 'closeGripBench' });
  });

  it('leaves variations out when bench is not followed', () => {
    expect(bestSetsByDay([{ date: '2026-11-27', exerciseId: 'pausedBench', weight: 135, reps: 8 }], ['squat'])).toEqual({});
  });
});

describe('lifts entered by hand', () => {
  it('keeps one per lift per day, and backs up', async () => {
    const db = new ZoroDB(`lifts-${Math.random()}`);
    const d = today();
    const id = await saveLiftEntry({ date: d, exerciseId: 'bench', weight: 185, reps: 5 }, db);
    expect(await saveLiftEntry({ date: d, exerciseId: 'bench', weight: 195, reps: 4 }, db)).toBe(id);
    await saveLiftEntry({ date: d, exerciseId: 'squat', weight: 225, reps: 5 }, db);
    const rows = await liftEntries(30, db);
    expect(rows.map((r) => [r.exerciseId, r.weight, r.reps]).sort()).toEqual([
      ['bench', 195, 4],
      ['squat', 225, 5],
    ]);
    expect((await exportAll(db)).tables.lifts).toHaveLength(2);
    await deleteLiftEntry(id, db);
    expect(await liftEntries(30, db)).toHaveLength(1);
  });
});
