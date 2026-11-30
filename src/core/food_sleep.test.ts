// @ts-ignore: Node's fs, for reading the test fixtures (no Node types in this project)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { barcodeVariants, parseFdcFood, parseOffProduct } from './food';
import { parseHealthImport, parseSleepImport, sleepFromTimes, stepsFromSamples } from './sleep';

describe('Open Food Facts parsing', () => {
  it('reads per-100 g and per-serving macros', () => {
    const f = parseOffProduct({
      code: '0049000006346',
      product_name: 'Greek Yogurt',
      brands: 'Fage, Total',
      serving_size: '170 g',
      serving_quantity: 170,
      nutriments: { 'energy-kcal_100g': 59, proteins_100g: 10.3, carbohydrates_100g: 3.6, fat_100g: 0.4 },
    })!;
    expect(f.brand).toBe('Fage');
    expect(f.per100g?.kcal).toBe(59);
    expect(f.serving?.macros.protein).toBeCloseTo(17.5, 1);
  });

  it('handles brands as a list (search results)', () => {
    const f = parseOffProduct({ code: '1', product_name: 'Greek Yogurt 0%', brands: ['fage'], nutriments: { 'energy-kcal_100g': 53, proteins_100g: 10.6 } })!;
    expect(f.brand).toBe('fage');
  });

  it('converts kJ when kcal is missing', () => {
    const f = parseOffProduct({ product_name: 'Oats', nutriments: { energy_100g: 1580, proteins_100g: 13 } })!;
    expect(f.per100g?.kcal).toBe(378);
  });

  it('rejects products without a name or nutrition', () => {
    expect(parseOffProduct({ product_name: '', nutriments: { proteins_100g: 3 } })).toBeNull();
    expect(parseOffProduct({ product_name: 'Mystery', nutriments: {} })).toBeNull();
  });
});

describe('USDA parsing', () => {
  it('reads nutrients by id', () => {
    const f = parseFdcFood({
      fdcId: 171477,
      description: 'CHICKEN, BROILERS OR FRYERS, BREAST, MEAT ONLY, COOKED, ROASTED',
      foodNutrients: [
        { nutrientId: 1008, unitName: 'KCAL', value: 165 },
        { nutrientId: 1003, unitName: 'G', value: 31 },
        { nutrientId: 1005, unitName: 'G', value: 0 },
        { nutrientId: 1004, unitName: 'G', value: 3.6 },
      ],
    })!;
    expect(f.name.startsWith('Chicken, broilers')).toBe(true);
    expect(f.per100g).toMatchObject({ kcal: 165, protein: 31, fat: 3.6 });
  });
});

describe('sleep import', () => {
  it('parses the Shortcut text format', () => {
    const s = parseSleepImport('ZORO-SLEEP start=2026-11-24T23:40:00 end=2026-11-25T07:10:00 minutes=412')!;
    expect(s.date).toBe('2026-11-25');
    expect(s.minutes).toBe(412);
  });

  it('parses JSON and falls back to time in bed', () => {
    const s = parseSleepImport('{"start":"2026-11-24T23:00:00","end":"2026-11-25T07:00:00"}')!;
    expect(s.minutes).toBe(480);
  });

  it('merges Health samples into one night and skips awake time', () => {
    const text = `ZORO-SLEEP [
      {"start":"2026-11-24T14:00:00-06:00","end":"2026-11-24T14:30:00-06:00","value":"Asleep Core"},
      {"start":"2026-11-24T23:30:00-06:00","end":"2026-11-25T02:00:00-06:00","value":"Asleep Core"},
      {"start":"2026-11-25T01:30:00-06:00","end":"2026-11-25T03:00:00-06:00","value":"Asleep Deep"},
      {"start":"2026-11-25T03:00:00-06:00","end":"2026-11-25T03:20:00-06:00","value":"Awake"},
      {"start":"2026-11-25T03:20:00-06:00","end":"2026-11-25T07:00:00-06:00","value":"Asleep REM"},
      {"start":"2026-11-24T23:00:00-06:00","end":"2026-11-25T07:15:00-06:00","value":"In Bed"},
    ]`;
    const s = parseSleepImport(text)!;
    // 23:30–03:00 (210 min) + 03:20–07:00 (220 min); the afternoon nap is a separate cluster.
    expect(s.minutes).toBe(430);
    expect(new Date(s.wakeTime!).toISOString()).toBe('2026-11-25T13:00:00.000Z');
  });

  it('reads the installable shortcut format (three lists)', () => {
    const text = [
      'ZORO-SLEEP2',
      '2026-11-24T23:30:00-06:00',
      '2026-11-25T03:00:00-06:00',
      '2026-11-25T03:20:00-06:00',
      '2026-11-24T23:00:00-06:00',
      '---',
      '2026-11-25T03:00:00-06:00',
      '2026-11-25T03:20:00-06:00',
      '2026-11-25T07:00:00-06:00',
      '2026-11-25T07:15:00-06:00',
      '---',
      'Asleep Core',
      'Awake',
      'Asleep REM',
      'In Bed',
    ].join('\n');
    const s = parseSleepImport(text)!;
    expect(s.minutes).toBe(430);
  });

  it('rejects junk', () => {
    expect(parseSleepImport('hello')).toBeNull();
    expect(parseSleepImport('start=2026-11-25T07:00 end=2026-11-24T23:00')).toBeNull();
  });

  it('builds an entry from bed and wake times across midnight', () => {
    expect(sleepFromTimes('2026-11-25', '23:30', '07:00')?.minutes).toBe(450);
    expect(sleepFromTimes('2026-11-25', '01:15', '08:00')?.minutes).toBe(405);
  });
});

describe('better food data', () => {
  it('reads USDA branded drinks with a real serving in ml', () => {
    const f = parseFdcFood({
      fdcId: 1627840,
      description: 'DIET COKE WITH LIME FLAVOR, LIME',
      brandOwner: 'Coca-Cola USA Operations',
      gtinUpc: '049000039139',
      servingSize: 240,
      servingSizeUnit: 'ml',
      householdServingFullText: '8 OZA',
      foodNutrients: [
        { nutrientId: 1008, unitName: 'KCAL', value: 0 },
        { nutrientId: 1003, unitName: 'G', value: 0 },
      ],
    } as Parameters<typeof parseFdcFood>[0])!;
    expect(f.liquid).toBe(true);
    expect(f.serving?.label).toBe('8 OZA (240 ml)');
    expect(f.serving?.macros.kcal).toBe(0);
  });

  it('scales a branded serving in grams', () => {
    const f = parseFdcFood({
      fdcId: 1,
      description: 'PROTEIN BAR',
      servingSize: 60,
      servingSizeUnit: 'GRM',
      foodNutrients: [
        { nutrientId: 1008, unitName: 'KCAL', value: 400 },
        { nutrientId: 1003, unitName: 'G', value: 33.3 },
      ],
    })!;
    expect(f.serving?.macros).toMatchObject({ kcal: 240, protein: 20 });
  });

  it('tries the 12-digit UPC and the 14-digit GTIN', () => {
    expect(barcodeVariants('0049000050110')).toEqual(['049000050110', '00049000050110']);
    expect(barcodeVariants('049000039139')).toEqual(['049000039139', '00049000039139']);
  });

  it('uses the package as the serving when Open Food Facts has none', () => {
    const f = parseOffProduct({
      code: '1',
      product_name: 'Cola',
      quantity: '355 ml',
      product_quantity: 355,
      product_quantity_unit: 'ml',
      nutriments: { 'energy-kcal_100g': 42, carbohydrates_100g: 10.6 },
    })!;
    expect(f.liquid).toBe(true);
    expect(f.serving?.label).toBe('1 package (355 ml)');
    expect(f.serving?.macros.kcal).toBe(149);
  });

  it("doesn't treat a big jar as one serving", () => {
    const f = parseOffProduct({
      code: '2',
      product_name: 'Nutella',
      quantity: '400 g',
      product_quantity: 400,
      product_quantity_unit: 'g',
      nutriments: { 'energy-kcal_100g': 539, fat_100g: 30.9 },
    })!;
    expect(f.serving).toBeUndefined();
    expect(f.per100g?.kcal).toBe(539);
  });
});

describe('steps from the Health shortcut', () => {
  it('adds up each day, counting the source with the most steps', () => {
    const starts = ['2026-11-25T09:00:00-06:00', '2026-11-25T12:00:00-06:00', '2026-11-25T09:05:00-06:00', '2026-11-26T08:00:00-06:00'];
    const counts = ['1200', '800', '1500', '300'];
    const sources = ['iPhone', 'iPhone', 'Apple Watch', 'iPhone'];
    const out = stepsFromSamples(starts, counts, sources);
    expect(out.find((d) => d.date === '2026-11-26')?.steps).toBe(300);
    // iPhone 2,000 vs Watch 1,500 on the 25th: the larger, not both.
    const d25 = out.find((d) => d.date === '2026-11-25');
    expect(d25?.steps).toBe(2000);
  });

  it('reads sleep and steps from one paste, and old sleep-only pastes still work', () => {
    const text = ['ZORO-HEALTH1', '2026-11-25T23:30:00-06:00', '---', '2026-11-26T07:00:00-06:00', '---', 'Asleep Core', '---', '2026-11-26T08:00:00-06:00', '2026-11-26T09:00:00-06:00', '---', '1,250', '640', '---', 'iPhone', 'iPhone'].join('\n');
    const r = parseHealthImport(text);
    expect(r.sleep?.minutes).toBe(450);
    expect(r.steps).toEqual([{ date: '2026-11-26', steps: 1890 }]);
    const old = parseHealthImport('ZORO-SLEEP2\n2026-11-25T23:30:00-06:00\n---\n2026-11-26T07:00:00-06:00\n---\nAsleep Core');
    expect(old.sleep?.minutes).toBe(450);
    expect(old.steps).toEqual([]);
  });
});

describe('two days of sleep from the automation', () => {
  it('reads both nights, and a nap doesn’t replace the night', () => {
    const rows = [
      ['2026-11-24T23:00:00', '2026-11-25T06:30:00'],
      ['2026-11-25T23:30:00', '2026-11-26T07:00:00'],
      ['2026-11-26T14:00:00', '2026-11-26T14:40:00'], // afternoon nap
    ];
    const text = ['ZORO-HEALTH1', ...rows.map((r) => r[0]), '---', ...rows.map((r) => r[1]), '---', ...rows.map(() => 'Asleep Core'), '---', '---', '---'].join('\n');
    const { nights, sleep } = parseHealthImport(text);
    expect(nights.map((n) => [n.date, n.minutes])).toEqual([
      ['2026-11-25', 450],
      ['2026-11-26', 450],
    ]);
    expect(sleep?.date).toBe('2026-11-26');
  });
});

describe('Apple Health daily step totals (Connect Zoro to Health, Group by Day)', () => {
  // What the shortcut sent in the iOS 27 Simulator: one entry of sleep, then each of the last 30
  // days' step totals (0 for a day without any) with no source, as Group by Day gives them.
  const sent = "ZORO-HEALTH1\n2026-11-28T15:01:00-05:00\n---\n2026-11-28T15:01:00-05:00\n---\nIn Bed\n---\n2026-10-29T00:00:00-04:00\n2026-10-30T00:00:00-04:00\n2026-10-31T00:00:00-04:00\n2026-11-01T00:00:00-04:00\n2026-11-02T00:00:00-05:00\n2026-11-03T00:00:00-05:00\n2026-11-04T00:00:00-05:00\n2026-11-05T00:00:00-05:00\n2026-11-06T00:00:00-05:00\n2026-11-07T00:00:00-05:00\n2026-11-08T00:00:00-05:00\n2026-11-09T00:00:00-05:00\n2026-11-10T14:55:00-05:00\n2026-11-11T00:00:00-05:00\n2026-11-12T00:00:00-05:00\n2026-11-13T00:00:00-05:00\n2026-11-14T00:00:00-05:00\n2026-11-15T00:00:00-05:00\n2026-11-16T00:00:00-05:00\n2026-11-17T00:00:00-05:00\n2026-11-18T00:00:00-05:00\n2026-11-19T00:00:00-05:00\n2026-11-20T00:00:00-05:00\n2026-11-21T00:00:00-05:00\n2026-11-22T00:00:00-05:00\n2026-11-23T00:00:00-05:00\n2026-11-24T00:00:00-05:00\n2026-11-25T14:55:00-05:00\n2026-11-26T00:00:00-05:00\n2026-11-27T00:00:00-05:00\n2026-11-28T14:55:00-05:00\n---\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n4000\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n0\n2500\n0\n0\n1000\n---\n";
  it('reads each day, an empty one as 0 (Health counted none)', () => {
    const { steps } = parseHealthImport(sent);
    expect(steps).toHaveLength(31);
    expect(steps.filter((d) => d.steps > 0)).toEqual([
      { date: '2026-11-10', steps: 4000 },
      { date: '2026-11-25', steps: 2500 },
      { date: '2026-11-28', steps: 1000 },
    ]);
    expect(steps.find((d) => d.date === '2026-11-26')).toEqual({ date: '2026-11-26', steps: 0 });
  });

  it('reads a later run of the day: yesterday’s and today’s totals, no sleep', () => {
    // Sent by the shortcut in the iOS 27 Simulator on a later run (fixtures/health-later-1.txt).
    const text = readFileSync(new URL('./fixtures/health-later-1.txt', import.meta.url), 'utf8') as string;
    const found = parseHealthImport(text);
    expect(found.nights).toEqual([]);
    expect(found.steps).toEqual([
      { date: '2026-11-28', steps: 1000 },
      { date: '2026-11-29', steps: 0 },
    ]);
  });

  it('reads a 200-day Bring In: sleep on its own, then three back-to-back 99-day parts', () => {
    // Sent by the shortcut in the iOS 27 Simulator with 200 as its input (fixtures/health-200d-*.txt).
    const texts = [0, 1, 2, 3].map((n) => readFileSync(new URL(`./fixtures/health-200d-${n}.txt`, import.meta.url), 'utf8') as string);
    const parts = texts.map((t) => parseHealthImport(t));
    // The Simulator's one sleep entry (In Bed, no length) comes alone, with no steps.
    expect(texts[0].split('\n---\n')[2]).toBe('In Bed');
    expect(parts[0].steps).toEqual([]);
    for (const p of parts.slice(1)) {
      expect(p.nights).toEqual([]);
      expect(p.steps).toHaveLength(99);
    }
    const days = parts.flatMap((p) => p.steps.map((d) => d.date)).sort();
    expect(new Set(days).size).toBe(297); // no day twice
    expect(days[0]).toBe('2026-02-05');
    expect(days.at(-1)).toBe('2026-11-28');
  });
});
