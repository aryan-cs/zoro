import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ZoroDB, getSettings, saveSettings, saveTarget, setDB } from './db';
import {
  addActivity,
  buildPlan,
  dailySteps,
  dayTotals,
  exportAll,
  finishSession,
  importAll,
  logFood,
  applyInboxItem,
  quickAdd,
  recipeFood,
  upsertFood,
  logInboxFood,
  mergeBackup,
  saveHealthImport,
  logSet,
  openSession,
  saveMetric,
  saveSleep,
  startSession,
  today,
} from './store';
import type { FoodItem } from './types';

let db: ZoroDB;
beforeEach(async () => {
  db = new ZoroDB(`test-${Math.random()}`);
  setDB(db);
  await saveSettings({ programStart: today(), benchBlockStart: today() }, db);
});

const yogurt: FoodItem = {
  barcode: '123',
  name: 'Greek yogurt',
  per100g: { kcal: 59, protein: 10, carbs: 4, fat: 0.4 },
  serving: { label: '170 g', grams: 170, macros: { kcal: 100, protein: 17, carbs: 6, fat: 0.7 } },
  source: 'off',
  updatedAt: 0,
};

describe('store', () => {
  it('logs food and totals the day', async () => {
    await logFood({ food: yogurt, quantity: 2, unit: 'serving', meal: 'breakfast' }, db);
    await logFood({ food: yogurt, quantity: 100, unit: 'g', meal: 'snack' }, db);
    const t = await dayTotals(today(), db);
    expect(t.kcal).toBe(259);
    expect(t.protein).toBe(44);
    expect(await db.foods.count()).toBe(1); // same barcode is stored once
  });

  it('makes a recipe from several foods: totals split into servings, and logs like any food', async () => {
    const milk: FoodItem = { name: 'Whole milk', per100g: { kcal: 61, protein: 3.2, carbs: 4.8, fat: 3.3 }, liquid: true, source: 'usda', updatedAt: 0 };
    const whey: FoodItem = { name: 'Whey', serving: { label: '1 scoop (31 g)', grams: 31, macros: { kcal: 120, protein: 24, carbs: 3, fat: 1.5 } }, source: 'off', updatedAt: 0 };
    const items = [
      { food: milk, quantity: 300, unit: 'g' as const },
      { food: whey, quantity: 2, unit: 'serving' as const },
      { food: yogurt, quantity: 1, unit: 'serving' as const },
    ];
    const shake = recipeFood(' Milkshake ', 2, items);
    // 300 ml milk 183 kcal + 2 scoops 240 + yogurt 100 = 523 kcal over 2 servings.
    expect(shake.name).toBe('Milkshake');
    expect(shake.serving?.macros.kcal).toBeCloseTo(261.5);
    expect(shake.serving?.macros.protein).toBeCloseTo((9.6 + 48 + 17) / 2);
    expect(shake.serving?.grams).toBeCloseTo((300 + 62 + 170) / 2);
    expect(shake.serving?.label).toBe('1 serving (266 ml)');
    expect(shake.liquid).toBe(true);
    expect(shake.recipe?.servings).toBe(2);

    const id = await upsertFood(shake, db);
    await logFood({ food: { ...shake, id }, quantity: 1, unit: 'serving', meal: 'breakfast' }, db);
    expect((await dayTotals(today(), db)).kcal).toBeCloseTo(261.5);

    // Editing keeps the same food; a serving's weight is unknown once one ingredient's is.
    const loose: FoodItem = { name: 'Honey', serving: { label: '1 tbsp', macros: { kcal: 64, protein: 0, carbs: 17, fat: 0 } }, source: 'custom', updatedAt: 0 };
    const edited = recipeFood('Milkshake', 1, [...items, { food: loose, quantity: 1, unit: 'serving' }], { ...shake, id });
    expect(edited.id).toBe(id);
    expect(edited.sourceId).toBe(shake.sourceId);
    expect(edited.serving?.macros.kcal).toBeCloseTo(587);
    expect(edited.serving?.grams).toBeUndefined();
    expect(edited.per100g).toBeUndefined();
    expect(edited.serving?.label).toBe('1 serving');
  });

  it('progresses a lift from logged sets', async () => {
    const plan = await buildPlan('upperB', today(), db);
    const row = () => plan.exercises.find((e) => e.exerciseId === 'cableRow')!;
    expect(row().sets[0].weight).toBeNull(); // first time: pick a weight
    const sid = await startSession(plan, today(), db);
    for (let i = 0; i < row().sets.length; i++) await logSet({ sessionId: sid, date: today(), exerciseId: 'cableRow', setIndex: i, weight: 100, reps: 12, targetReps: 8 }, db);
    await finishSession(sid, db);
    const next = await buildPlan('upperB', today(), db);
    expect(next.exercises.find((e) => e.exerciseId === 'cableRow')!.sets[0].weight).toBe(105);
  });

  it('re-logging a set updates it instead of duplicating', async () => {
    const plan = await buildPlan('upperA', today(), db);
    const sid = await startSession(plan, today(), db);
    await logSet({ sessionId: sid, date: today(), exerciseId: 'bench', setIndex: 0, weight: 150, reps: 4 }, db);
    await logSet({ sessionId: sid, date: today(), exerciseId: 'bench', setIndex: 0, weight: 150, reps: 5 }, db);
    expect(await db.sets.count()).toBe(1);
  });

  it('keeps one sleep entry and one weigh-in per day', async () => {
    await saveSleep({ date: today(), minutes: 400, source: 'manual' }, db);
    await saveSleep({ date: today(), minutes: 430, source: 'shortcut' }, db);
    await saveMetric('weight', 195, today(), db);
    await saveMetric('weight', 194.6, today(), db);
    expect(await db.sleep.count()).toBe(1);
    expect((await db.metrics.toArray())[0].value).toBe(194.6);
  });

  it('round-trips a backup', async () => {
    await logFood({ food: yogurt, quantity: 1, unit: 'serving', meal: 'lunch' }, db);
    await saveMetric('waist', 35.25, today(), db);
    const backup = JSON.parse(JSON.stringify(await exportAll(db)));
    const other = new ZoroDB(`restore-${Math.random()}`);
    await importAll(backup, other);
    expect(await other.entries.count()).toBe(1);
    expect((await other.metrics.toArray())[0].value).toBe(35.25);
    await expect(importAll({ nope: true }, other)).rejects.toThrow(/not a Zoro backup/);
  });

  it('merges a set-up copy without losing what the phone logged', async () => {
    // The phone: a weigh-in today, a food, and settings it changed itself.
    await saveSettings({ sex: 'male', phase: 'cut', daysPerWeek: 5 }, db);
    await saveMetric('weight', 194, today(), db);
    await logFood({ food: yogurt, quantity: 1, unit: 'serving', meal: 'lunch' }, db);
    const setup = {
      app: 'zoro',
      version: 1,
      exportedAt: new Date().toISOString(),
      tables: {
        settings: [{ key: 'settings', birthDate: '2006-03-05', heightIn: 73, daysPerWeek: 4, goalMetric: 'arm' }],
        metrics: [
          { id: 1, date: today(), type: 'weight', value: 195 },
          { id: 2, date: today(), type: 'arm', value: 16.25 },
        ],
        entries: [],
      },
    };
    await mergeBackup(setup, db);
    const s = await db.settings.get('settings');
    expect(s).toMatchObject({ sex: 'male', phase: 'cut', birthDate: '2006-03-05', heightIn: 73, daysPerWeek: 4, goalMetric: 'arm' });
    const metrics = await db.metrics.toArray();
    expect(metrics.find((m) => m.type === 'weight')?.value).toBe(194);
    expect(metrics.find((m) => m.type === 'arm')?.value).toBe(16.25);
    expect(await db.entries.count()).toBe(1);
  });

  it('brings in Health uploads without overwriting a night you logged yourself', async () => {
    const text = (bed: string, wake: string) =>
      ['ZORO-HEALTH1', bed, '---', wake, '---', 'Asleep Core', '---', '2026-11-26T08:00:00', '---', '1250', '---', 'iPhone'].join('\n');
    await saveHealthImport(text('2026-11-25T23:30:00', '2026-11-26T07:00:00'), db);
    expect((await db.sleep.toArray())[0]).toMatchObject({ date: '2026-11-26', minutes: 450, source: 'shortcut' });
    expect((await db.metrics.where('type').equals('steps').toArray())[0]).toMatchObject({ date: '2026-11-26', value: 1250 });
    // A later upload of the same night replaces it; a night logged by hand stays.
    await saveHealthImport(text('2026-11-25T23:00:00', '2026-11-26T07:00:00'), db);
    expect((await db.sleep.toArray())[0].minutes).toBe(480);
    await db.sleep.update((await db.sleep.toArray())[0].id!, { source: 'manual', minutes: 400 });
    await saveHealthImport(text('2026-11-25T22:00:00', '2026-11-26T07:00:00'), db);
    expect((await db.sleep.toArray())[0].minutes).toBe(400);
  });

  it('logs an inbox food once, and turns away anything else', async () => {
    const item = {
      kind: 'food',
      date: today(),
      meal: 'lunch',
      quantity: 2,
      food: { name: 'Teriyaki Chicken Bowl, Fried Rice', brand: 'Blaze Teriyaki', serving: { label: '1 bowl', macros: { kcal: 1047, protein: 57, carbs: 103, fat: 46, fiber: 3 } } },
    };
    expect(await logInboxFood('a.json', item, db)).toBe(true);
    expect(await logInboxFood('a.json', item, db)).toBe(false);
    const entries = await db.entries.toArray();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ meal: 'lunch', quantity: 2, name: 'Teriyaki Chicken Bowl, Fried Rice (Blaze Teriyaki)', inboxId: 'a.json' });
    expect(entries[0].macros).toMatchObject({ kcal: 2094, protein: 114, carbs: 206, fat: 92 });
    await expect(logInboxFood('b.json', { ...item, meal: 'brunch' }, db)).rejects.toThrow();
    await expect(logInboxFood('c.json', { kind: 'note' }, db)).rejects.toThrow();
  });

  it('takes back what an inbox file logged', async () => {
    const food = { name: 'Bowl', serving: { label: '1 bowl', macros: { kcal: 500, protein: 30, carbs: 50, fat: 20 } } };
    await applyInboxItem('a.json', { kind: 'food', date: today(), meal: 'lunch', quantity: 2, food }, db);
    await applyInboxItem('b.json', { kind: 'food', date: today(), meal: 'lunch', quantity: 1, food }, db);
    expect(await applyInboxItem('c.json', { kind: 'unlog', inboxId: 'a.json' }, db)).toBe(true);
    expect((await db.entries.toArray()).map((e) => e.inboxId)).toEqual(['b.json']);
    expect(await applyInboxItem('c.json', { kind: 'unlog', inboxId: 'a.json' }, db)).toBe(false);
    await expect(applyInboxItem('d.json', { kind: 'unlog' }, db)).rejects.toThrow();
  });

  it('swaps a logged food for a saved one, in its meal, once', async () => {
    await quickAdd('Chicken Bowl (Chipotle)', { kcal: 995, protein: 54, carbs: 77, fat: 52 }, 'dinner', today(), db);
    await quickAdd('Fried Rice', { kcal: 1480, protein: 30, carbs: 190, fat: 64 }, 'breakfast', today(), db);
    const order = {
      kind: 'replace',
      date: today(),
      name: 'Chicken Bowl (Chipotle)',
      food: { kind: 'food', date: today(), meal: 'unsorted', quantity: 1, sourceId: 'usual-order', favorite: true, food: { name: 'Usual Order', serving: { label: '1 bowl', grams: 1218, macros: { kcal: 1335, protein: 65, carbs: 140, fat: 57, fiber: 33 } } } },
    };
    expect(await applyInboxItem('r.json', order, db)).toBe(true);
    expect(await applyInboxItem('r.json', order, db)).toBe(false);
    const entries = await db.entries.toArray();
    expect(entries.map((e) => [e.name, e.meal])).toEqual([
      ['Fried Rice', 'breakfast'],
      ['Usual Order', 'dinner'],
    ]);
    const saved = await db.foods.filter((f) => f.name === 'Usual Order').toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ favorite: true, sourceId: 'usual-order', source: 'custom' });
    // Sent again another day, it's the same saved food.
    await applyInboxItem('r2.json', { ...order, date: '2026-11-29', food: { ...order.food, date: '2026-11-29' } }, db);
    expect(await db.foods.filter((f) => f.name === 'Usual Order').count()).toBe(1);
    await expect(applyInboxItem('bad.json', { ...order, food: { kind: 'note' } }, db)).rejects.toThrow();
  });

  it('switches your phase from the inbox, once, and only the settings it may change', async () => {
    await saveSettings({ phase: 'cut', targetRate: -0.8, daysPerWeek: 4 }, db);
    const bulk = { kind: 'settings', settings: { phase: 'bulk', targetRate: 0.5, daysPerWeek: 5 } };
    expect(await applyInboxItem('bulk.json', bulk, db)).toBe(true);
    expect(await getSettings(db)).toMatchObject({ phase: 'bulk', targetRate: 0.5, daysPerWeek: 5 });
    // Changed back on the phone, the same file seen again doesn't undo it.
    await saveSettings({ daysPerWeek: 4 }, db);
    expect(await applyInboxItem('bulk.json', bulk, db)).toBe(false);
    expect((await getSettings(db)).daysPerWeek).toBe(4);
    // Anything else, or a rate the wrong way for the phase, is turned away.
    await expect(applyInboxItem('x.json', { kind: 'settings', settings: { name: 'X' } }, db)).rejects.toThrow();
    await expect(applyInboxItem('y.json', { kind: 'settings', settings: { phase: 'bulk', targetRate: -1 } }, db)).rejects.toThrow();
    await expect(applyInboxItem('z.json', { kind: 'settings', settings: { daysPerWeek: 7 } }, db)).rejects.toThrow();
    // One for a later day waits (stays in the inbox) until then.
    const later = { kind: 'settings', settings: { phase: 'cut', targetRate: -1.9 }, from: '2999-01-04' };
    await expect(applyInboxItem('later.json', later, db)).rejects.toThrow('Not yet.');
    expect(await applyInboxItem('due.json', { ...later, from: today() }, db)).toBe(true);
    expect(await getSettings(db)).toMatchObject({ phase: 'cut', targetRate: -1.9 });
  });

  it('ties an unfinished workout to its own day', async () => {
    const yesterday = new Date(Date.now() - 864e5);
    const y = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const old = await startSession(await buildPlan('upperB', y), y);
    expect(await openSession(db)).toBeUndefined();
    expect((await openSession(db, y))?.id).toBe(old);
    const now = await startSession(await buildPlan('lowerB'));
    expect((await openSession(db))?.id).toBe(now);
    await finishSession(now);
    expect(await openSession(db)).toBeUndefined();
  });
});

describe('daily steps for the History chart', () => {
  it("adds walks you entered to Apple Health's count, day by day", async () => {
    await saveMetric('steps', 6000, '2026-11-25', db);
    await saveMetric('steps', 8000, '2026-11-26', db);
    await addActivity({ date: '2026-11-26', kind: 'walk', minutes: 20 }, db);
    await addActivity({ date: '2026-11-27', kind: 'stairs', floors: 10 }, db);
    const days = await dailySteps(db);
    expect(days.map((d) => d.date)).toEqual(['2026-11-25', '2026-11-26', '2026-11-27']);
    expect(days[0].steps).toBe(6000);
    expect(days[1].steps).toBeGreaterThan(8000);
    expect(days[2].steps).toBe(160);
  });
});

describe('setting one target yourself', () => {
  it('marks only that one as yours, without switching the automatic targets off', async () => {
    await saveTarget({ waterTargetOz: 100 }, db);
    await saveTarget({ sleepTargetMin: 450 }, db);
    await saveTarget({ waterTargetOz: 96 }, db);
    const s = await getSettings(db);
    expect(s.waterTargetOz).toBe(96);
    expect(s.manualTargets).toEqual(['waterTargetOz', 'sleepTargetMin']);
    expect(s.autoTargets).not.toBe(false);
  });
});

describe('Apple Health step totals', () => {
  it('replace what a day had, and a day Health counts as 0 loses its old number', async () => {
    await saveMetric('steps', 20, '2026-11-26', db);
    await saveMetric('steps', 29, '2026-11-27', db);
    const text = ['ZORO-HEALTH1', '', '---', '', '---', '', '---', '2026-11-26T00:00:00-05:00', '2026-11-27T00:00:00-05:00', '---', '950', '0', '---', ''].join('\n');
    await saveHealthImport(text, db);
    const days = await dailySteps(db);
    expect(days).toEqual([{ date: '2026-11-26', steps: 950 }]);
  });

  it('keep up through the day: a later run’s count for today replaces the morning’s', async () => {
    const send = (dates: string[], counts: number[]) => ['ZORO-HEALTH1', '', '---', '', '---', '', '---', ...dates, '---', ...counts.map(String), '---', ''].join('\n');
    // The morning run: yesterday's full day, today's first few steps.
    await saveHealthImport(send(['2026-11-28T00:00:00-05:00', '2026-11-29T00:00:00-05:00'], [9100, 240]), db);
    // Later runs send just yesterday and today.
    await saveHealthImport(send(['2026-11-28T00:00:00-05:00', '2026-11-29T00:00:00-05:00'], [9100, 4875]), db);
    await saveHealthImport(send(['2026-11-28T00:00:00-05:00', '2026-11-29T00:00:00-05:00'], [9100, 11230]), db);
    expect(await dailySteps(db)).toEqual([
      { date: '2026-11-28', steps: 9100 },
      { date: '2026-11-29', steps: 11230 },
    ]);
  });
});
