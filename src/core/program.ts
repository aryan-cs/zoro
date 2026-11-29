import type { ExerciseDef, ISODate, PrescribedExercise, TemplateId, WorkoutTemplate } from './types';

const ex = (
  id: string,
  name: string,
  kind: ExerciseDef['kind'],
  increment: number,
  muscles: string[],
  extra: Partial<ExerciseDef> = {},
): ExerciseDef => ({ id, name, kind, increment, muscles, ...extra });

export const EXERCISES: Record<string, ExerciseDef> = Object.fromEntries(
  [
    // Chest and pressing
    ex('bench', 'Bench Press', 'barbell', 5, ['chest', 'triceps'], {
      cue: 'Bench inside the rack with safety arms just below your chest.',
    }),
    ex('pausedBench', 'Paused Bench', 'barbell', 5, ['chest', 'triceps'], {
      cue: 'Pause 1 second on your chest.',
    }),
    ex('closeGripBench', 'Close-Grip Bench', 'barbell', 5, ['triceps', 'chest']),
    ex('inclineBarbell', 'Incline Barbell Press', 'barbell', 5, ['chest', 'shoulders'], {
      cue: 'Incline bench set inside the rack.',
    }),
    ex('dips', 'Dips', 'bodyweight', 5, ['chest', 'triceps'], {
      addedLoad: true,
      cue: 'Rig dip handles. No handles? Decline dumbbell press.',
    }),
    ex('cableFly', 'High-to-Low Cable Fly', 'cable', 5, ['chest']),
    ex('dbShoulderPress', 'Seated Dumbbell Shoulder Press', 'dumbbell', 5, ['shoulders']),
    // Back
    ex('pullup', 'Pull-Ups', 'bodyweight', 5, ['back', 'biceps'], {
      addedLoad: true,
      cue: 'Or kneeling cable pulldown from the top pulley.',
    }),
    ex('cableRow', 'Seated Cable Row', 'cable', 5, ['back'], { cue: 'Low pulley, feet braced.' }),
    ex('barbellRow', 'Barbell Row', 'barbell', 5, ['back'], { cue: 'Or single-arm cable row.' }),
    ex('kneelingPulldown', 'Kneeling Single-Arm Pulldown', 'cable', 5, ['back'], { perSide: true }),
    ex('facePull', 'Face Pulls', 'cable', 5, ['rear delts', 'upper back']),
    ex('rearDeltFly', 'Rear-Delt Fly', 'dumbbell', 5, ['rear delts']),
    // Shoulders
    ex('cableLateral', 'Cable Lateral Raise', 'cable', 5, ['side delts'], { perSide: true }),
    ex('lateralRaise', 'Lateral Raise', 'dumbbell', 5, ['side delts']),
    // Arms
    ex('ohTricepsExt', 'Overhead Cable Triceps Extension', 'cable', 5, ['triceps']),
    ex('leaningOhExt', 'Leaning Single-Arm Overhead Extension', 'cable', 5, ['triceps'], { perSide: true }),
    // Both arms at once: one arm at a time grows the muscle the same (Sports Med 2025 meta-analysis
    // of 9 trials, PMID 39794667; strength follows whichever you train) but takes twice as long.
    ex('pushdown', 'Triceps Pushdown', 'cable', 5, ['triceps']),
    ex('skullCrusher', 'Skull Crushers', 'barbell', 5, ['triceps']),
    ex('inclineCurl', 'Incline Dumbbell Curl', 'dumbbell', 5, ['biceps']),
    ex('preacherCurl', 'Cable Preacher Curl', 'cable', 5, ['biceps'], { cue: 'Bench at the cable.' }),
    ex('bayesianCurl', 'Bayesian Curl', 'cable', 5, ['biceps'], { perSide: true }),
    ex('hammerCurl', 'Hammer Curl', 'dumbbell', 5, ['biceps', 'forearms']),
    ex('ezCurl', 'EZ-Bar Curl', 'barbell', 5, ['biceps']),
    // The bar versions' places in the plan: a dumbbell in each hand, so each wrist turns to its own
    // angle instead of being fixed by the bar (easier on the wrists). Their first weights start at
    // half the bar's in each hand.
    ex('dbCurl', 'Dumbbell Curl', 'dumbbell', 5, ['biceps'], { from: { id: 'ezCurl', ratio: 0.5 } }),
    // Forearms
    ex('reverseCurl', 'Reverse Curl', 'barbell', 5, ['forearms']),
    ex('wristCurl', 'Barbell Wrist Curl', 'barbell', 5, ['forearms'], { cue: 'Full stretch at the bottom.' }),
    ex('reverseWristCurl', 'Barbell Reverse Wrist Curl', 'barbell', 5, ['forearms']),
    ex('dbWristCurl', 'Dumbbell Wrist Curl', 'dumbbell', 5, ['forearms'], { cue: 'Full stretch at the bottom.', from: { id: 'wristCurl', ratio: 0.5 } }),
    ex('dbReverseWristCurl', 'Dumbbell Reverse Wrist Curl', 'dumbbell', 5, ['forearms'], { from: { id: 'reverseWristCurl', ratio: 0.5 } }),
    ex('deadHang', 'Dead Hang', 'bodyweight', 5, ['forearms', 'grip'], { timed: true }),
    // Legs
    ex('squat', 'Barbell Back Squat', 'barbell', 10, ['quads', 'glutes']),
    ex('rdl', 'Barbell Romanian Deadlift', 'barbell', 10, ['hamstrings', 'glutes']),
    ex('walkingLunge', 'Walking Lunges', 'dumbbell', 5, ['quads', 'glutes'], { perSide: true }),
    ex('ballLegCurl', 'Stability-Ball Leg Curl', 'bodyweight', 0, ['hamstrings'], {
      cue: 'No ball? Slide your heels on a towel on a smooth floor.',
    }),
    ex('cableLegCurl', 'Seated Cable Leg Curl', 'cable', 5, ['hamstrings'], {
      perSide: true,
      cue: 'Ankle strap on the low pulley. Sit on a bench facing it and curl your heel back under you.',
    }),
    ex('calfRaise', 'Single-Leg Calf Raise', 'dumbbell', 5, ['calves'], {
      perSide: true,
      oneDumbbell: true,
      cue: 'Stand on a plate, hold a dumbbell.',
    }),
    ex('bulgarian', 'Bulgarian Split Squat', 'dumbbell', 5, ['quads', 'glutes'], { perSide: true }),
    ex('hipThrust', 'Barbell Hip Thrust', 'barbell', 10, ['glutes']),
    ex('cableLegExt', 'Cable Leg Extension', 'cable', 5, ['quads'], {
      perSide: true,
      cue: 'Ankle strap, seated on the bench. Or heels-raised goblet squat.',
    }),
    // Core
    ex('hangingLegRaise', 'Hanging Leg Raise', 'bodyweight', 0, ['abs']),
    ex('woodchopper', 'Cable Woodchopper', 'cable', 5, ['obliques'], { perSide: true }),
    ex('cableCrunch', 'Cable Crunch', 'cable', 5, ['abs']),
    ex('rollout', 'Barbell Rollout', 'bodyweight', 0, ['abs'], { cue: 'Or stability-ball rollout.' }),
    ex('sidePlank', 'Side Plank', 'bodyweight', 0, ['obliques'], { timed: true, perSide: true }),
    ex('plank', 'Plank', 'bodyweight', 0, ['abs'], { timed: true }),
    // Cardio
    ex('inclineWalk', 'Incline Walk or StairMaster', 'machine', 0, ['cardio'], { timed: true }),
    // Posture, on rest days: tight hip flexors (pelvic tilt), a rounded upper back and chest, a
    // forward head, then core control. About ten minutes in all.
    ex('hipFlexorStretch', 'Kneeling Hip-Flexor Stretch', 'bodyweight', 0, ['hip flexors'], { timed: true, perSide: true }),
    ex('thoracicExtension', 'Ball Thoracic Extension', 'bodyweight', 0, ['upper back']),
    ex('doorwayChestStretch', 'Doorway Chest Stretch', 'bodyweight', 0, ['chest', 'shoulders'], { timed: true, perSide: true }),
    ex('chinTuck', 'Chin Tucks', 'bodyweight', 0, ['neck']),
    ex('deadBug', 'Dead Bug', 'bodyweight', 0, ['abs'], { perSide: true }),
    // Earlier versions' rest-day block (the moves above in one), kept so old workouts still show.
    ex('postureMobility', 'Posture and Mobility', 'bodyweight', 0, ['posture'], { timed: true }),
  ].map((e) => [e.id, e]),
);

const p = (
  exerciseId: string,
  sets: number,
  repMin: number,
  repMax: number,
  restSec: number,
  extra: Partial<PrescribedExercise> = {},
): PrescribedExercise => ({ exerciseId, sets, repMin, repMax, restSec, scheme: 'double', ...extra });

/** Where in the gym an exercise is done. Two exercises are only paired when they share one, so a
 * pair never means holding two stations in a busy gym. */
const STATION: Record<string, string> = {
  bench: 'rack', pausedBench: 'rack', closeGripBench: 'rack', inclineBarbell: 'rack', squat: 'rack',
  pullup: 'pull-up bar', hangingLegRaise: 'pull-up bar', deadHang: 'pull-up bar',
  dips: 'dip handles', cableRow: 'row station',
  ballLegCurl: 'floor', rollout: 'floor', plank: 'floor', sidePlank: 'floor', deadBug: 'floor',
};
export function stationOf(exerciseId: string): string {
  const d = EXERCISES[exerciseId];
  return STATION[exerciseId] ?? (d?.kind === 'cable' ? 'cable' : d?.kind === 'dumbbell' ? 'dumbbells' : d?.kind === 'barbell' ? 'barbell' : (d?.kind ?? 'floor'));
}

/**
 * The week, built to get there as fast as the research allows (Nov 2026): bench 225 by Dec 28,
 * as much arm, forearm and chest as possible, and abs well before May on a cut of 0.7% of body
 * weight a week through December, 1% after (targets.ts). Five lifting days of 60–75 minutes,
 * warm-ups included (workoutTime.ts times them; the tests keep them there): Mon heavy bench +
 * back + arms, Tue legs + abs + forearms, Thu volume bench + back + shoulders, Fri paused or
 * close-grip bench + legs + arms + forearms, Sat light bench + chest + arms + forearms, and Wed and
 * Sun a 30–45 minute incline walk with posture work.
 *
 * - Weekly sets, counting each exercise for its main muscle: chest about 25 (bench four days, dips
 *   Monday, high-to-low flies Thursday and Saturday for the lower chest), biceps 21 (6 of them
 *   hammer curls, which also grow the brachioradialis on top of the forearm), triceps 17 (plus the
 *   dips and every press), forearms 16 (wrist curls both ways, three days), back 9, side delts 9,
 *   rear delts 3, quads 6, hamstrings 5, abs 3. Growth keeps rising with sets, each adding a little
 *   less (Pelland 2026, Schoenfeld 2017; 30+ weekly sets beat fewer for arms in trained men,
 *   Schoenfeld 2019), so the muscles you're growing get 16–25 and the rest are kept up. In a
 *   modest deficit, trained athletes still gained muscle and strength (Garthe 2011: 0.7% a week).
 * - Bench four days a week: strength rises with how often you practice a lift as well as with sets
 *   (Pelland 2026). The plan is in BENCH_STEPS below.
 * - Small lifts in pairs, but only two at the same station (the same cable stack, the same
 *   dumbbells, the same bar), done in rounds: a set of each, then the rest. Pairing saves about a
 *   third of the time with the same results (Zhang 2025, Iversen 2021); it isn't needed for the
 *   gains, so the big lifts (bench, squat, RDL, rows) stay one exercise at a time, holding one
 *   station. Pairs are never the same muscle twice.
 * - Rest: 3 minutes on heavy bench and squats, 2 on the other big lifts, 75–90 seconds after an
 *   isolation set done alone, 45–75 between rounds of a pair or one side at a time (each muscle
 *   rests while the other works). Over 60 seconds helps growth a little, with nothing more past 90
 *   (Singer 2024); 3 minutes beats 1 for bench strength (Schoenfeld 2016).
 * - How hard: each exercise's guide says (core/guide.ts): isolation sets a rep or two short with
 *   the last to failure, big lifts a rep or two short (Robinson 2024, Refalo 2023 and 2024).
 * - Arms at a long length where it's been tested: overhead triceps extensions grow the triceps
 *   more than pushdowns (Maeo 2023); incline and Bayesian curls load the biceps stretched.
 * - Hamstrings: a seated leg curl (hips bent) grows them more than lying ones (Maeo 2021).
 * - One exercise per slot, never "this or that": a bar and dumbbells don't share weights. Curls and
 *   wrist curls use dumbbells, which leave each wrist free to find its own angle.
 * With four days a week (Settings), Saturday is offered as an optional extra.
 *
 * An exercise that shows up on two days keeps the same rep range, so its weights carry over.
 */
export const TEMPLATES: Record<TemplateId, WorkoutTemplate> = {
  upperA: {
    id: 'upperA',
    name: 'Heavy Bench, Back, and Arms',
    short: 'Heavy bench, pull-ups, dips, arms',
    exercises: [
      p('bench', 4, 1, 8, 180, { scheme: 'bench-heavy' }),
      p('pullup', 3, 4, 8, 120), // about 4 now: build reps first, then add weight
      // Lower chest and triceps, after the pull-ups so your grip rests. Reps first (about 6 now),
      // then weight.
      p('dips', 3, 6, 12, 90),
      p('ohTricepsExt', 4, 8, 12, 75, { superset: 'cable' }),
      p('bayesianCurl', 4, 10, 15, 75, { superset: 'cable' }),
      // The brachioradialis (the top of the forearm) and the brachialis under the biceps, which
      // wrist curls don't reach. Last, once your grip is done for the day.
      p('hammerCurl', 3, 8, 12, 75),
    ],
  },
  lowerA: {
    id: 'lowerA',
    name: 'Legs, Abs, and Forearms',
    short: 'Squat, RDL, abs, forearms',
    exercises: [
      p('squat', 3, 5, 8, 180),
      p('rdl', 3, 6, 10, 120),
      p('lateralRaise', 3, 12, 20, 75),
      p('cableCrunch', 3, 10, 15, 75),
      p('dbWristCurl', 4, 12, 20, 60, { superset: 'dumbbells' }),
      p('dbReverseWristCurl', 4, 12, 20, 60, { superset: 'dumbbells' }),
    ],
  },
  upperB: {
    id: 'upperB',
    name: 'Bench, Back, and Shoulders',
    short: 'Volume bench, rows, arms, flies, delts',
    exercises: [
      p('bench', 4, 3, 8, 180, { scheme: 'bench-volume' }),
      p('cableRow', 3, 8, 12, 120),
      p('preacherCurl', 4, 8, 12, 75, { superset: 'cable' }),
      p('pushdown', 4, 10, 15, 75, { superset: 'cable' }),
      p('cableFly', 2, 10, 15, 75), // lower chest, still at the cables
      p('lateralRaise', 3, 12, 20, 60, { superset: 'dumbbells' }),
      p('rearDeltFly', 3, 12, 20, 60, { superset: 'dumbbells' }),
    ],
  },
  lowerB: {
    id: 'lowerB',
    name: 'Bench, Legs, and Arms',
    short: 'Paused or close-grip bench, rows, legs, arms',
    exercises: [
      p('pausedBench', 3, 3, 6, 180, { scheme: 'bench-variation' }),
      p('barbellRow', 3, 8, 12, 120),
      p('bulgarian', 3, 8, 12, 75, { superset: 'dumbbells' }),
      p('hammerCurl', 3, 8, 12, 75, { superset: 'dumbbells' }),
      // Knee-bending hamstring work, which RDLs don't cover. The seated leg curl (Maeo 2021: grows
      // them more, at a long length) isn't at his gym and an ankle strap on the cables slides up
      // his leg, so the ball (or towel) curl for now; back to the seated one at the university gym.
      p('ballLegCurl', 2, 8, 15, 60),
      p('leaningOhExt', 3, 10, 15, 60), // one arm at a time: each rests while the other works
      // Forearms a third day.
      p('dbWristCurl', 2, 12, 20, 45, { superset: 'dumbbells-2' }),
      p('dbReverseWristCurl', 2, 12, 20, 45, { superset: 'dumbbells-2' }),
    ],
  },
  arms: {
    id: 'arms',
    name: 'Chest, Arms, and Forearms',
    short: 'Light bench, flies, arms, forearms',
    exercises: [
      // Bench's fourth day: light, for practice (see the bench plan).
      p('bench', 3, 5, 5, 120, { scheme: 'bench-light' }),
      // The lower chest again (high-to-low flies), paired with triceps at the same cables.
      p('cableFly', 3, 10, 15, 75, { superset: 'cable' }),
      p('pushdown', 3, 10, 15, 75, { superset: 'cable' }),
      // Triceps at a long length (overhead) grow more (Maeo 2023); side delts for width.
      p('cableLateral', 3, 12, 20, 60, { superset: 'cable-2' }),
      p('ohTricepsExt', 3, 8, 12, 60, { superset: 'cable-2' }),
      p('dbCurl', 4, 8, 12, 90),
      p('inclineCurl', 3, 8, 12, 90),
      p('dbWristCurl', 2, 12, 20, 45, { superset: 'dumbbells' }),
      p('dbReverseWristCurl', 2, 12, 20, 45, { superset: 'dumbbells' }),
    ],
  },
  pmCardio: {
    id: 'pmCardio',
    name: 'Walk and Posture',
    short: 'Rest day: a long, easy walk',
    secondary: true,
    exercises: [
      p('inclineWalk', 1, 1800, 2700, 0), // 30–45 minutes: more burned for the cut, easy on recovery
      p('hipFlexorStretch', 2, 45, 45, 15),
      p('thoracicExtension', 2, 10, 10, 30),
      p('doorwayChestStretch', 2, 30, 30, 15),
      p('chinTuck', 2, 10, 10, 30),
      p('deadBug', 2, 8, 8, 30),
    ],
  },
  extra: {
    id: 'extra',
    name: 'Extra Exercises',
    short: 'Added on top of the day',
    secondary: true,
    exercises: [],
  },
  // Earlier versions' second sessions, kept so old workouts still show their names.
  pmForearms: {
    id: 'pmForearms',
    name: 'Forearms & Grip',
    short: '15 min, light',
    secondary: true,
    exercises: [p('reverseCurl', 2, 12, 15, 45), p('wristCurl', 2, 15, 20, 45), p('deadHang', 2, 30, 60, 60)],
  },
  pmAbs: {
    id: 'pmAbs',
    name: 'Abs & Obliques',
    short: '10–15 min',
    secondary: true,
    exercises: [p('hangingLegRaise', 3, 12, 15, 45), p('woodchopper', 2, 12, 12, 45), p('plank', 2, 45, 60, 45)],
  },
  pmArms: {
    id: 'pmArms',
    name: 'Biceps & Triceps',
    short: '15 min, light',
    secondary: true,
    exercises: [p('ezCurl', 2, 15, 20, 45), p('pushdown', 2, 15, 20, 45)],
  },
};

/**
 * Which main workout falls on each weekday (0 = Sunday). Saturday's chest and arms day is the optional one:
 * part of the week with 5 days, offered on top of a rest day with 4.
 */
export function templateForWeekday(weekday: number, daysPerWeek: 4 | 5): TemplateId | null {
  const week: Record<number, TemplateId> = { 1: 'upperA', 2: 'lowerA', 4: 'upperB', 5: 'lowerB' };
  if (weekday === 6 && daysPerWeek === 5) return 'arms';
  return week[weekday] ?? null;
}

/** A day's main workout: the program's for that weekday, unless you swapped it for another (or a rest). */
export function workoutFor(date: ISODate, settings: { daysPerWeek: 4 | 5; workoutSwaps?: Record<ISODate, TemplateId | 'rest'> }): TemplateId | null {
  const swap = settings.workoutSwaps?.[date];
  if (swap) return swap === 'rest' ? null : swap;
  return templateForWeekday(new Date(`${date}T12:00`).getDay(), settings.daysPerWeek);
}

/** The optional workout offered on a day, if any: the Saturday chest and arms day (with 4 days) or the rest days' walk. */
export function optionalForWeekday(weekday: number, daysPerWeek: 4 | 5): TemplateId | null {
  if (weekday === 6) return daysPerWeek === 4 ? 'arms' : null;
  if (weekday === 0 || weekday === 3) return 'pmCardio';
  return null;
}

/** A workout as planned (the same every week; the number of days only moves Saturday). */
export function templateFor(id: TemplateId, _daysPerWeek: 4 | 5): WorkoutTemplate {
  return TEMPLATES[id];
}

/**
 * How an exercise added by hand is done: as the program does it wherever it has it (the same rep
 * range, so its weights carry over), otherwise three sets in a range that suits the kind of move.
 */
export function prescriptionFor(exerciseId: string): PrescribedExercise {
  for (const t of Object.values(TEMPLATES)) {
    const found = t.exercises.find((x) => x.exerciseId === exerciseId && x.scheme === 'double');
    if (found) return { ...found, superset: undefined };
  }
  const def = EXERCISES[exerciseId];
  if (def?.timed) return p(exerciseId, 3, 30, 60, 60);
  if (def?.kind === 'barbell') return p(exerciseId, 3, 6, 10, 150);
  return p(exerciseId, 3, 10, 15, 90);
}

/** A workout with exercises added to the end of it. */
/**
 * Whether a weight is for each hand or side, said "30 lb each": a dumbbell in each hand, or one arm
 * or leg at a time on a cable.
 */
export function weightEach(def: ExerciseDef): boolean {
  return !def.oneDumbbell && (def.kind === 'dumbbell' || !!def.perSide);
}

/** Whether reps are for each arm or side, said "8 each": one side at a time, or a dumbbell in each hand. */
export function repsEach(def: ExerciseDef): boolean {
  return !!def.perSide || (def.kind === 'dumbbell' && !def.oneDumbbell);
}

/** A set in words: "30 lb each × 8 each", "135 lb × 5", "12" (no weight). */
export function setWords(def: ExerciseDef, weight: number | null | undefined, reps: number, fmtW: (n: number) => string): string {
  const w = weight ? `${fmtW(weight)} lb${weightEach(def) ? ' each' : ''} × ` : '';
  return `${w}${reps}${repsEach(def) ? ' each' : ''}`;
}

/**
 * A workout started (or done) before an exercise took over from another keeps the one you did:
 * its logged sets stay in their place instead of the new one starting beside them.
 */
export function keepDone(template: WorkoutTemplate, done: string[] | undefined): WorkoutTemplate {
  if (!done?.length) return template;
  const exercises = template.exercises.map((rx) => {
    const from = EXERCISES[rx.exerciseId]?.from?.id;
    return from && done.includes(from) && !done.includes(rx.exerciseId) ? { ...rx, exerciseId: from } : rx;
  });
  return { ...template, exercises };
}

export function withExtras(template: WorkoutTemplate, extras: string[] | undefined): WorkoutTemplate {
  const more = (extras ?? []).filter((id) => EXERCISES[id]);
  return more.length ? { ...template, exercises: [...template.exercises, ...more.map(prescriptionFor)] } : template;
}

/** Sets at a fraction of the current bench max ("Top set", "Back-off"...). */
export interface BenchGroup {
  sets: number;
  reps: number;
  pct: number;
  label?: string;
}

/**
 * One week of the bench plan: the heavy day (a top set, then back-off sets), the volume day
 * (moderate weight, more reps) and the variation day (paused or close-grip). Percentages are of
 * the current max: the week-1 estimate for weeks 1–11, the week-12 test after that.
 */
export interface BenchStep {
  heavy: BenchGroup[];
  volume?: BenchGroup[];
  variation?: { exerciseId: 'pausedBench' | 'closeGripBench'; groups: BenchGroup[] };
  /** Saturday's light day (technique and practice); 3×5 at 68% when not given. */
  light?: BenchGroup[];
  /** An easy week (deload or taper): it always counts as done. */
  easy?: boolean;
  /** Week 1: the first set is as many reps as you can (stop with one left); it sets the max. */
  calibrate?: boolean;
  /** Ends with a max attempt; the best set becomes the max for what follows. */
  test?: boolean;
  /** A test day that ends with your bench goal, if it's above the last attempt. */
  goalAttempt?: boolean;
  note?: string;
}

const g = (sets: number, reps: number, load: number, base: number, label?: string): BenchGroup => ({ sets, reps, pct: load / base, label });
const A = (sets: number, reps: number, load: number, label?: string) => g(sets, reps, load, 195, label);
const B = (sets: number, reps: number, load: number, label?: string) => g(sets, reps, load, 210, label);
const paused = (groups: BenchGroup[]) => ({ exerciseId: 'pausedBench' as const, groups });
const close = (groups: BenchGroup[]) => ({ exerciseId: 'closeGripBench' as const, groups });

/**
 * The bench plan, written as loads for a 195 max (block 1) and a 210 max (block 2); every load is a
 * share of your current max, so it scales to yours.
 *
 * Block 1 (Nov 30 – Jan 2): five weeks to a test day on Monday, Dec 28, for 225 by the end of
 * December. As aggressive as the research allows: bench four days a week (strength rises with
 * frequency as well as sets, Pelland 2026; heavier loads for strength, Schoenfeld 2017), heavy
 * singles worked up every Monday for practice at the weight that's tested (Androulakis-Korakakis
 * 2021) with RPE caps (Helms 2018), and the last week lighter so the fatigue lifts before the test
 * (a taper adds a little, Pritchard 2015).
 * The goal attempt comes last on test day, after your max and a PR single.
 * Block 2: from the tested max, 15 weeks toward the next test, about 7% higher.
 */
export const BENCH_STEPS: BenchStep[] = [
  // Block 1: find the real max, then peak for Dec 28.
  {
    heavy: [A(1, 8, 165, 'As many as you can'), A(4, 4, 155, 'Back-off')],
    volume: [A(5, 5, 140)],
    variation: paused([A(4, 4, 135)]),
    light: [A(4, 6, 125)],
    calibrate: true,
    note: 'First set: as many good reps as you can, stopping with one left. That sets your max.',
  },
  {
    heavy: [A(1, 1, 175, 'Top single'), A(5, 3, 160, 'Back-off')],
    volume: [A(5, 4, 150)],
    variation: paused([A(4, 3, 145)]),
    light: [A(4, 5, 130)],
  },
  {
    heavy: [A(1, 1, 185, 'Top single'), A(4, 2, 170, 'Back-off')],
    volume: [A(5, 3, 160)],
    variation: close([A(4, 3, 150)]),
    light: [A(3, 5, 130)],
    note: 'Use the safety arms.',
  },
  {
    heavy: [A(1, 1, 190, 'Single'), A(1, 1, 195, 'Top single'), A(3, 2, 170, 'Back-off')],
    volume: [A(4, 2, 165)],
    variation: paused([A(3, 2, 155)]),
    light: [A(3, 3, 135)],
    note: 'Leave a rep in the tank on both singles. Last hard week before the test.',
  },
  {
    heavy: [A(1, 5, 115, 'Warm-up'), A(1, 3, 145, 'Warm-up'), A(1, 1, 170, 'Warm-up'), A(1, 1, 185, 'Opener'), A(1, 1, 195, 'Your max'), A(1, 1, 205, 'PR attempt')],
    volume: [A(3, 3, 135)],
    light: [A(3, 3, 125)],
    test: true,
    goalAttempt: true,
    note: 'Test day. Use the safety arms, and take each attempt only if the last one moved fast. The goal attempt comes last.',
  },
  // Block 2: from the tested max, about 7% more.
  { heavy: [B(1, 3, 175, 'Top set'), B(4, 5, 155, 'Back-off')], volume: [B(4, 8, 140)], variation: paused([B(3, 5, 145)]) },
  { heavy: [B(1, 3, 180, 'Top set'), B(4, 5, 165, 'Back-off')], volume: [B(4, 7, 145)], variation: paused([B(3, 5, 150)]) },
  { heavy: [B(1, 3, 185, 'Top set'), B(4, 4, 170, 'Back-off')], volume: [B(4, 6, 150)], variation: close([B(3, 6, 145)]) },
  { heavy: [B(1, 2, 190, 'Top set'), B(4, 4, 170, 'Back-off')], volume: [B(4, 6, 155)], variation: close([B(3, 5, 155)]) },
  { heavy: [B(1, 1, 195, 'Top single'), B(3, 3, 180, 'Back-off')], volume: [B(4, 5, 165)], variation: close([B(3, 5, 165)]) },
  { heavy: [B(3, 3, 155)], volume: [B(3, 5, 135)], light: [B(2, 5, 135)], easy: true, note: 'Easy week.' },
  { heavy: [B(1, 1, 195, 'Top single'), B(3, 3, 180, 'Back-off')], volume: [B(4, 5, 165)], variation: paused([B(3, 4, 155)]) },
  { heavy: [B(1, 1, 200, 'Top single'), B(3, 3, 180, 'Back-off')], volume: [B(4, 4, 170)], variation: paused([B(3, 3, 165)]) },
  { heavy: [B(1, 1, 205, 'Top single'), B(3, 2, 185, 'Back-off')], volume: [B(3, 4, 175)], variation: close([B(3, 4, 165)]), note: 'Use the safety arms.' },
  { heavy: [B(1, 1, 210, 'Top single'), B(3, 2, 185, 'Back-off')], volume: [B(3, 4, 175)], variation: close([B(3, 4, 170)]), note: 'Single: leave a rep in the tank.' },
  { heavy: [B(1, 1, 180, 'Top single'), B(2, 3, 155, 'Back-off')], volume: [B(3, 4, 145)], light: [B(2, 5, 135)], easy: true, note: 'Easy week.' },
  { heavy: [B(1, 1, 205, 'Single'), B(1, 1, 215, 'Top single'), B(3, 2, 185, 'Back-off')], volume: [B(3, 4, 175)], variation: paused([B(3, 3, 165)]), note: 'Leave a rep in the tank on both singles.' },
  { heavy: [B(1, 1, 210, 'Single'), B(1, 1, 217.5, 'Top single'), B(2, 2, 190, 'Back-off')], volume: [B(3, 3, 180)], variation: close([B(2, 4, 170)]), note: 'Leave a rep in the tank on both singles.' },
  { heavy: [B(1, 1, 200, 'Single'), B(2, 2, 180, 'Back-off')], volume: [B(3, 3, 155)], light: [B(2, 3, 140)], easy: true, note: 'Light week before the test. Move the bar fast.' },
  {
    heavy: [B(1, 5, 135, 'Warm-up'), B(1, 3, 165, 'Warm-up'), B(1, 1, 185, 'Warm-up'), B(1, 1, 200, 'Warm-up'), B(1, 1, 210, 'Warm-up'), B(1, 1, 225, 'Max attempt')],
    light: [B(2, 3, 140)],
    test: true,
    note: 'Test day. Use the safety arms.',
  },
];
/** After the last week, the plan carries on from here (block 2) with the newly tested max. */
export const BENCH_REPEAT_FROM = 5;

/**
 * Easy weeks (half the sets, lighter effort), lined up with the bench plan's: week 6 (after the
 * December test), then block 2's easy weeks (12 and 17), then every sixth week after.
 */
export const DELOAD_WEEKS = [6, 12, 17];

/**
 * How far through the day's workouts you are, 0–100: each workout counts the share of its
 * exercises with at least one set logged (finished counts as all), averaged over the workouts.
 * On exercise 3 of 10 is 30%; one done and one halfway is 75%. Null with nothing planned.
 */
export function workoutDayPercent(
  planned: TemplateId[],
  sessions: { id?: number; templateId: TemplateId; finishedAt?: number }[],
  sets: { sessionId: number; exerciseId: string }[],
  daysPerWeek: 4 | 5,
): number | null {
  // Extra exercises are on top of the day's workouts: they don't make it more or less done.
  const ids = [...new Set([...planned, ...sessions.map((x) => x.templateId)])].filter((id) => id !== 'extra');
  if (!ids.length) return null;
  let sum = 0;
  for (const id of ids) {
    const runs = sessions.filter((x) => x.templateId === id);
    if (runs.some((x) => x.finishedAt)) {
      sum += 1;
      continue;
    }
    const total = templateFor(id, daysPerWeek).exercises.length;
    const started = new Set(sets.filter((x) => runs.some((r) => r.id === x.sessionId)).map((x) => x.exerciseId)).size;
    sum += total ? Math.min(1, started / total) : 0;
  }
  return Math.round((sum / ids.length) * 100);
}
