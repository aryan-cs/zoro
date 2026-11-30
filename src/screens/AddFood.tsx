import { useLiveQuery } from 'dexie-react-hooks';
import { mealAt } from '../core/photoLog';
import { Block, Dialog, DialogButton, ListItem, Page, Preloader } from 'konsta/react';
import { createPortal } from 'react-dom';
import { SearchField } from '../ui/bars';
import { Sym } from '../ui/Sym';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BUILTIN_FOODS } from '../core/builtinFoods';
import { lookupBarcode, normalizeBarcode, searchOff, searchUsda, USDA_DEMO_KEY } from '../core/food';
import { amountLabel, logFood, macrosFor, quickAdd, recentFoods, recipeFood, searchLocalFoods, upsertFood } from '../core/store';
import type { FoodEntry, FoodItem, ISODate, Macros, Meal, RecipeItem } from '../core/types';
import { Btn, db, Field, FITNESS, FitText, fmt, GlassSheet, Header, IconGroup, Menu, Row, Section, Seg, SheetPage, useSettings, useToast, EmptyRow } from '../ui/kit';
import { useNav } from '../ui/nav';
import { useScanner, type ScanNote } from '../ui/Scanner';
import { MEALS } from './Food';
import { aiKey } from '../ui/aiKey';
import { queuePhotos } from '../ui/photoQueue';
import { useFileCancel } from '../ui/photo';
const num = (s: string) => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

/** "Meal  Lunch ⌃⌄": starts on the meal for the time of day; food without a meal goes to Other. */
function MealRow({ value, onChange }: { value: Meal; onChange: (m: Meal) => void }) {
  return (
    <ListItem
      title="Meal"
      innerClassName="zoro-row-inner"
      titleWrapClassName="zoro-row-title"
      after={
        <label className="ios-popup">
          {MEALS.find((m) => m.id === value)?.label}
          <Sym name="chevron.up.chevron.down" size={13} />
          <select aria-label="Meal" value={value} onChange={(e) => onChange(e.target.value as Meal)}>
            {MEALS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      }
    />
  );
}

/** Serving labels as stored, without the EU estimated-quantity mark ("400 g e", "400 g ℮"). */
const cleanServing = (label: string) => label.replace(/\s*(℮|\be)(?=\)|$)/gu, '');

/** One line per food, like Apple's lists: the name, and its calories on the right. */
function FoodRow({ food, onPick }: { food: FoodItem; onPick: (f: FoodItem) => void }) {
  const basis = food.serving ? food.serving.macros : food.per100g;
  return (
    <li className="food-li">
      <button type="button" className="food-row" onClick={() => onPick(food)}>
        <span className="food-row-name">{food.name}</span>
        {basis && <span className="food-row-kcal tabular">{fmt(basis.kcal)} kcal</span>}
      </button>
    </li>
  );
}

/**
 * How much of a food, with its calories and macros, and which meal. Adds it, or, given a logged
 * `entry`, edits that entry (Save, plus Delete and, for an earlier day, Log Again Today). With
 * `onPick` it only chooses an amount (a recipe's ingredient), starting from `initial` if given.
 */
export function AmountSheet({
  food,
  meal,
  onMeal,
  date,
  onClose,
  onLogged,
  entry,
  onDelete,
  onLogToday,
  onPick,
  initial,
  onEditRecipe,
}: {
  food: FoodItem | null;
  meal?: Meal;
  onMeal?: (m: Meal) => void;
  date?: ISODate;
  onClose: () => void;
  onLogged?: () => void;
  entry?: FoodEntry | null;
  onDelete?: () => void;
  onLogToday?: () => void;
  onPick?: (quantity: number, unit: 'g' | 'serving') => void;
  initial?: { quantity: number; unit: 'g' | 'serving' };
  onEditRecipe?: () => void;
}) {
  const [unit, setUnit] = useState<'serving' | 'g'>('serving');
  const [qty, setQty] = useState('1');
  const start = entry ?? initial;
  useEffect(() => {
    if (!food) return;
    if (start) {
      setUnit(start.unit);
      setQty(String(start.quantity));
      return;
    }
    const u = food.serving ? 'serving' : 'g';
    setUnit(u);
    setQty(u === 'g' ? '100' : '1');
  }, [food, start]);
  // While the sheet slides away, keep showing the food it had (it's cleared when closing starts).
  const last = useRef<FoodItem | null>(null);
  if (food) last.current = food;
  const shown = food ?? last.current;
  const macros = shown ? macrosFor(shown, num(qty), unit) : null;
  const canServing = !!shown?.serving;
  const canGrams = !!shown?.per100g || !!shown?.serving?.grams;
  const g = shown?.liquid ? 'ml' : 'g';
  const step = unit === 'g' ? 10 : 0.5;

  const add = async () => {
    if (!food || num(qty) <= 0) return;
    if (onPick) return onPick(num(qty), unit);
    if (!meal) return;
    if (entry?.id !== undefined) await db.entries.update(entry.id, { quantity: num(qty), unit, macros: macrosFor(food, num(qty), unit), meal });
    else await logFood({ food, quantity: num(qty), unit, meal, date }, db);
    onLogged?.();
  };

  const nudge = (d: number) => setQty(String(Math.max(0, Math.round((num(qty) + d) * 10) / 10)));
  const unitLabel = unit === 'g' ? g : num(qty) === 1 ? 'serving' : 'servings';

  return (
    <GlassSheet opened={!!food} onClose={onClose}>
      {shown && macros && (
        <div className="amt">
          <div className="amt-head">
            <div className="amt-name">{shown.name}</div>
            {shown.brand && <div className="amt-brand">{shown.brand}</div>}
          </div>
          {canServing && canGrams && (
            <Seg
              value={unit}
              onChange={(u) => {
                setUnit(u);
                setQty(u === 'g' ? String(shown.serving?.grams ?? 100) : '1');
              }}
              options={[
                ['serving', 'Servings'],
                ['g', g === 'ml' ? 'Milliliters' : 'Grams'],
              ]}
            />
          )}

          {/* Amount: the number itself is the field (tap to type), with round glass − and + beside it. */}
          <div className="amt-dial">
            <button type="button" aria-label="Less" className="amt-step" onClick={() => nudge(-step)}>
              <Sym name="minus.medium" size={18} />
            </button>
            <label className="amt-value">
              <input
                inputMode="decimal"
                aria-label={unit === 'g' ? (g === 'ml' ? 'Milliliters' : 'Grams') : 'Servings'}
                value={qty}
                onChange={(e) => setQty(e.target.value.replace(/[^\d.]/g, ''))}
                onFocus={(e) => e.target.select()}
              />
              <span>{unitLabel}</span>
            </label>
            <button type="button" aria-label="More" className="amt-step" onClick={() => nudge(step)}>
              <Sym name="plus.medium" size={18} />
            </button>
          </div>
          {/* Always one line, so switching Servings ⇄ Grams never changes the sheet's height: the
              serving's size, or in grams how many servings that is. */}
          <div className="amt-serving">
            {unit === 'serving'
              ? shown.serving
                ? cleanServing(shown.serving.label)
                : '\u00a0'
              : shown.serving?.grams
                ? `${fmt(num(qty) / shown.serving.grams, num(qty) % shown.serving.grams ? 1 : 0)} × ${cleanServing(shown.serving.label)}`
                : '\u00a0'}
          </div>

          <div className="amt-macros">
            {(
              [
                ['Calories', macros.kcal, 'KCAL', FITNESS.move],
                ['Protein', macros.protein, 'G', FITNESS.exercise],
                ['Carbs', macros.carbs, 'G', FITNESS.carbs],
                ['Fat', macros.fat, 'G', FITNESS.steps],
              ] as const
            ).map(([label, v, u, color]) => (
              <div key={label}>
                <div className="amt-macro-label">{label}</div>
                <FitText className="amt-macro-value" style={{ color }}>
                  {fmt(v, v > 0 && v < 10 && u === 'G' ? 1 : 0)}
                  <small>{u}</small>
                </FitText>
              </div>
            ))}
          </div>

          {onMeal && meal && !onPick && (
          <label className="amt-card amt-row">
            <span>Meal</span>
            <span className="ios-popup">
              {MEALS.find((m) => m.id === meal)?.label}
              <Sym name="chevron.up.chevron.down" size={13} />
              <select aria-label="Meal" value={meal} onChange={(e) => onMeal(e.target.value as Meal)}>
                {MEALS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </span>
          </label>
          )}

          <Btn kind="tint" size="lg" className="mt-4" disabled={!(num(qty) > 0)} onClick={() => void add()}>
            {start ? 'Save' : 'Add'}
          </Btn>
          {(start || (shown.recipe && onEditRecipe)) && (
            <div className="amt-actions">
              {shown.recipe && onEditRecipe && (
                <button type="button" className="amt-action" onClick={onEditRecipe}>
                  Edit Recipe
                </button>
              )}
              {onLogToday && (
                <button type="button" className="amt-action" onClick={onLogToday}>
                  Log Again Today
                </button>
              )}
              {onDelete && (
                <button type="button" className="amt-action is-danger" onClick={onDelete}>
                  Delete
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </GlassSheet>
  );
}

/** A scanned barcode's food: one you saved first, else Open Food Facts or USDA (null if neither knows it). */
export async function foodForBarcode(code: string, usdaKey?: string): Promise<FoodItem | null> {
  return (await db.foods.where('barcode').equals(normalizeBarcode(code)).first()) ?? (await lookupBarcode(code, usdaKey));
}

/**
 * Scan to log: one barcode after another until Done, each adding a serving to `mealFor()` on
 * `date`. After Done, `onDone` gets how many were added and the first barcode no database knew.
 */
export function useScanToLog(date: ISODate, mealFor: () => Meal, onDone: (added: number, unknown?: string) => void) {
  const settings = useSettings();
  const unknown = useRef<string[]>([]);
  const added = useRef(0);
  const [scanMany, scanner] = useScanner(
    async (code): Promise<ScanNote> => {
      try {
        const food = await foodForBarcode(code, settings.usdaApiKey);
        if (!food) {
          if (!unknown.current.includes(code)) unknown.current.push(code);
          return { ok: false, title: 'Not Found', detail: code };
        }
        const quantity = food.serving ? 1 : 100;
        const unit = food.serving ? 'serving' : 'g';
        await logFood({ food, quantity, unit, meal: mealFor(), date }, db);
        added.current++;
        return { ok: true, title: food.name, detail: `${fmt(macrosFor(food, quantity, unit).kcal)} kcal` };
      } catch {
        return { ok: false, title: 'Couldn’t Look That Up', detail: code };
      }
    },
    { several: true, onDone: () => onDone(added.current, unknown.current[0]) },
  );
  const scan = () => {
    added.current = 0;
    unknown.current = [];
    scanMany();
  };
  return [scan, scanner] as const;
}

/** Searching foods: your own and the built-in ones as you type, then online on Search. */
function useFoodSearch() {
  const settings = useSettings();
  const [q, setQ] = useState('');
  const [online, setOnline] = useState<{ off: FoodItem[]; usda: FoodItem[]; branded: FoodItem[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = useLiveQuery(() => (q.trim() ? searchLocalFoods(q, db) : recentFoods(25, db)), [q]) ?? [];
  const key = settings.usdaApiKey || USDA_DEMO_KEY;

  const search = async () => {
    if (!q.trim()) return;
    setLoading(true);
    setError(null);
    const [off, usda, branded] = await Promise.allSettled([
      searchOff(q),
      searchUsda(q, key),
      settings.usdaApiKey ? searchUsda(q, settings.usdaApiKey, undefined, true) : Promise.resolve([]),
    ]);
    const ok = <T,>(r: PromiseSettledResult<T[]>) => (r.status === 'fulfilled' ? r.value : []);
    setOnline({ off: ok(off), usda: ok(usda), branded: ok(branded) });
    if (usda.status === 'rejected' && String(usda.reason).includes('USDA_LIMIT')) setError("USDA limit reached. Add a key in Settings.");
    else if (off.status === 'rejected' && usda.status === 'rejected') setError('Search failed. Try again.');
    setLoading(false);
  };
  const change = (v: string) => {
    setQ(v);
    setOnline(null);
  };
  return { q, change, local, online, loading, setLoading, error, search };
}

/** The search's results: your foods (or Recent), Common Foods, and what was found online. */
function FoodResults({ s, onPick }: { s: ReturnType<typeof useFoodSearch>; onPick: (f: FoodItem) => void }) {
  const list = (foods: FoodItem[], prefix: string) => foods.map((f) => <FoodRow key={`${prefix}:${f.id ?? f.sourceId ?? f.name}`} food={f} onPick={onPick} />);
  const typed = !!s.q.trim();
  return (
    <>
      {s.loading && (
        <div className="mt-4 text-center">
          <Preloader />
        </div>
      )}

      <Section title={typed ? 'Your Foods' : 'Recent'}>
        {s.local.length ? list(s.local, 'local') : <EmptyRow>{typed ? 'No Saved Matches' : 'No Recent Foods'}</EmptyRow>}
        {typed && !s.online && !s.loading && <Row accent title="Search Online" onClick={() => void s.search()} />}
      </Section>
      {!typed && <Section title="Common Foods">{list(BUILTIN_FOODS, 'builtin')}</Section>}

      {s.error && <Block role="status" className="!my-3 text-[#ff453a]">{s.error}</Block>}
      {s.online && (
        <>
          <Section title="Basic Foods · USDA">{s.online.usda.length ? list(s.online.usda, 'usda') : <EmptyRow>No Matches</EmptyRow>}</Section>
          <Section title="Packaged Foods">
            {s.online.branded.length || s.online.off.length ? (
              <>
                {list(s.online.branded, 'usdab')}
                {list(s.online.off, 'off')}
              </>
            ) : (
              <EmptyRow>No Matches</EmptyRow>
            )}
          </Section>
        </>
      )}
    </>
  );
}

/** Find a food to put in a recipe: search, or pick from Recent or Common Foods. */
function IngredientPicker({ opened, onClose, onPick }: { opened: boolean; onClose: () => void; onPick: (f: FoodItem) => void }) {
  const s = useFoodSearch();
  useEffect(() => {
    if (opened) s.change('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  return (
    <SheetPage
      opened={opened}
      onClose={onClose}
      title="Add Ingredient"
      sub={<SearchField value={s.q} placeholder="Search foods" onChange={s.change} onSubmit={() => void s.search()} />}
    >
      <FoodResults s={s} onPick={onPick} />
    </SheetPage>
  );
}

/**
 * A recipe: a food made of several (a shake: milk, whey, a banana). Its ingredients add up, split
 * into servings, and it's saved as one of your foods to log like any other. Given `recipe`, edits
 * it. Scan Ingredients reads one barcode after another, each going in as a serving, until Done.
 */
function RecipeSheet({ opened, recipe, onClose, onSaved }: { opened: boolean; recipe?: FoodItem; onClose: () => void; onSaved: (f: FoodItem) => void }) {
  const [name, setName] = useState('');
  const [servings, setServings] = useState('1');
  const [items, setItems] = useState<RecipeItem[]>([]);
  const [picking, setPicking] = useState(false);
  // The ingredient whose amount is being chosen: a new one, or the one at `index`.
  const [amount, setAmount] = useState<{ food: FoodItem; index?: number; initial?: { quantity: number; unit: 'g' | 'serving' } } | null>(null);
  useEffect(() => {
    if (!opened) return;
    setName(recipe?.name ?? '');
    setServings(String(recipe?.recipe?.servings ?? 1));
    setItems(recipe?.recipe?.items ?? []);
  }, [opened, recipe]);
  const n = num(servings) > 0 ? num(servings) : 1;
  const per = recipeFood(name, n, items, recipe).serving?.macros ?? { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  const ready = !!name.trim() && items.length > 0;
  const settings = useSettings();
  const [scanMany, scanner] = useScanner(
    async (code): Promise<ScanNote> => {
      const food = await foodForBarcode(code, settings.usdaApiKey);
      if (!food) return { ok: false, title: 'Not Found', detail: code };
      const unit = food.serving ? 'serving' : 'g';
      const quantity = unit === 'g' ? 100 : 1;
      setItems((list) => [...list, { food, quantity, unit }]);
      return { ok: true, title: food.name, detail: `${fmt(macrosFor(food, quantity, unit).kcal)} kcal` };
    },
    { several: true },
  );
  const save = async () => {
    if (!ready) return;
    const food = recipeFood(name, n, items, recipe);
    const id = await upsertFood(food, db);
    onSaved({ ...food, id });
  };
  const g = (v: number) => `${fmt(v, v > 0 && v < 10 ? 1 : 0)} g`;

  return (
    <>
      <SheetPage opened={opened} onClose={onClose} title={recipe ? 'Edit Recipe' : 'New Recipe'}>
        <Section>
          <Field label="Name" placeholder="Protein shake" value={name} onChange={setName} wide />
          <Field label="Servings" inputMode="decimal" value={servings} onChange={(v) => setServings(v.replace(/[^\d.]/g, ''))} />
        </Section>
        <Section keep title="Ingredients">
          {items.map((it, i) => (
            <Row
              key={i}
              title={it.food.brand ? `${it.food.name} (${it.food.brand})` : it.food.name}
              sub={cleanServing(amountLabel(it.food, it.quantity, it.unit))}
              right={<span className="tabular">{fmt(macrosFor(it.food, it.quantity, it.unit).kcal)} kcal</span>}
              onClick={() => setAmount({ food: it.food, index: i, initial: { quantity: it.quantity, unit: it.unit } })}
            />
          ))}
          <Row accent title="Add Ingredient" onClick={() => setPicking(true)} />
          <Row accent title="Scan Ingredients" onClick={scanMany} />
        </Section>
        <Section keep title="Per Serving" footer={n === 1 ? 'The whole recipe is one serving.' : `The whole recipe split into ${fmt(n, n % 1 ? 1 : 0)} servings.`}>
          <Row title="Calories" right={<span className="tabular">{fmt(per.kcal)}</span>} />
          <Row title="Protein" right={<span className="tabular">{g(per.protein)}</span>} />
          <Row title="Carbs" right={<span className="tabular">{g(per.carbs)}</span>} />
          <Row title="Fat" right={<span className="tabular">{g(per.fat)}</span>} />
        </Section>
        <div className="mx-4 mt-4">
          <Btn kind="tint" size="lg" disabled={!ready} onClick={() => void save()}>
            Save Recipe
          </Btn>
        </div>
      </SheetPage>
      {scanner}
      <IngredientPicker opened={picking} onClose={() => setPicking(false)} onPick={(food) => setAmount({ food })} />
      <AmountSheet
        food={amount?.food ?? null}
        initial={amount?.initial}
        onClose={() => setAmount(null)}
        onPick={(quantity, unit) => {
          const item = { food: amount!.food, quantity, unit };
          setItems((list) => (amount?.index === undefined ? [...list, item] : list.map((x, i) => (i === amount.index ? item : x))));
          setAmount(null);
          setPicking(false);
        }}
        onDelete={
          amount?.index === undefined
            ? undefined
            : () => {
                setItems((list) => list.filter((_, i) => i !== amount.index));
                setAmount(null);
              }
        }
      />
    </>
  );
}

/** Make your own food (for things without a barcode, or a barcode neither database knows). */
function CustomFoodSheet({ opened, barcode, onClose, onCreated }: { opened: boolean; barcode?: string; onClose: () => void; onCreated: (f: FoodItem) => void }) {
  const blank = { name: '', brand: '', serving: '1 serving', grams: '', kcal: '', protein: '', carbs: '', fat: '' };
  const [f, setF] = useState(blank);
  // Optional barcode: filled in when you got here from a scan, or scan/type it now, so scanning
  // this item later brings this food straight back.
  const [code, setCode] = useState(barcode ?? '');
  const [scan, scanner] = useScanner(setCode);
  useEffect(() => setCode(barcode ?? ''), [barcode, opened]);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const save = async () => {
    if (!f.name.trim() || !f.kcal) return;
    const macros: Macros = { kcal: num(f.kcal), protein: num(f.protein), carbs: num(f.carbs), fat: num(f.fat) };
    const grams = num(f.grams) || undefined;
    const food: FoodItem = {
      name: f.name.trim(),
      brand: f.brand.trim() || undefined,
      barcode: code.length >= 8 ? normalizeBarcode(code) : undefined,
      serving: { label: f.serving || '1 serving', grams, macros },
      per100g: grams ? { kcal: (macros.kcal * 100) / grams, protein: (macros.protein * 100) / grams, carbs: (macros.carbs * 100) / grams, fat: (macros.fat * 100) / grams } : undefined,
      source: 'custom',
      sourceId: `custom:${Date.now()}`,
      updatedAt: Date.now(),
    };
    const id = await upsertFood(food, db);
    setF(blank);
    onCreated({ ...food, id });
  };
  return (
    <SheetPage opened={opened} onClose={onClose} title="New Food">
      <Section>
        <Field label="Name" placeholder="Protein bar" value={f.name} onChange={set('name')} wide />
        <Field label="Brand" placeholder="Optional" value={f.brand} onChange={set('brand')} wide />
        <Field label="Serving" placeholder="1 bar" value={f.serving} onChange={set('serving')} />
        <Field label="Serving Weight (g)" inputMode="decimal" placeholder="Optional" value={f.grams} onChange={set('grams')} />
      </Section>
      <Section title="Per Serving">
        <Field label="Calories" inputMode="decimal" value={f.kcal} onChange={set('kcal')} />
        <Field label="Protein (g)" inputMode="decimal" value={f.protein} onChange={set('protein')} />
        <Field label="Carbs (g)" inputMode="decimal" value={f.carbs} onChange={set('carbs')} />
        <Field label="Fat (g)" inputMode="decimal" value={f.fat} onChange={set('fat')} />
      </Section>
      <Section title="Barcode">
        <Field label="Barcode" inputMode="numeric" placeholder="Optional" value={code} onChange={(v) => setCode(v.replace(/\D/g, ''))} />
        <Row accent title="Scan Barcode" onClick={scan} />
      </Section>
      {scanner}
      <div className="mx-4 mt-4">
        <Btn kind="tint" size="lg" disabled={!f.name.trim() || !f.kcal} onClick={() => void save()}>
          Save Food
        </Btn>
      </div>
    </SheetPage>
  );
}

export function QuickAddSheet({ opened, meal, onMeal, date, onClose, onDone }: { opened: boolean; meal: Meal; onMeal: (m: Meal) => void; date: ISODate; onClose: () => void; onDone: () => void }) {
  const blank = { name: '', kcal: '', protein: '', carbs: '', fat: '' };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const save = async () => {
    if (!f.kcal) return;
    await quickAdd(f.name.trim() || 'Quick add', { kcal: num(f.kcal), protein: num(f.protein), carbs: num(f.carbs), fat: num(f.fat) }, meal, date, db);
    setF(blank);
    onDone();
  };
  return (
    <SheetPage opened={opened} onClose={onClose} title="Quick Add">
      <Section>
        <Field label="Name" placeholder="Optional" value={f.name} onChange={set('name')} wide />
        <Field label="Calories" inputMode="decimal" value={f.kcal} onChange={set('kcal')} />
        <Field label="Protein (g)" inputMode="decimal" value={f.protein} onChange={set('protein')} />
        <Field label="Carbs (g)" inputMode="decimal" value={f.carbs} onChange={set('carbs')} />
        <Field label="Fat (g)" inputMode="decimal" value={f.fat} onChange={set('fat')} />
      </Section>
      <Section>
        <MealRow value={meal} onChange={onMeal} />
      </Section>
      <div className="mx-4 mt-4">
        <Btn kind="tint" size="lg" disabled={!f.kcal} onClick={() => void save()}>
          Add
        </Btn>
      </div>
    </SheetPage>
  );
}

export function AddFoodScreen({ meal: initialMeal, date, barcode }: { meal?: Meal; date: ISODate; barcode?: string }) {
  const nav = useNav();
  // The meal you came from, else the one for the time of day.
  const [meal, setMeal] = useState<Meal>(initialMeal ?? mealAt());
  const toast = useToast();
  const s = useFoodSearch();
  const [picked, setPicked] = useState<FoodItem | null>(null);
  const [recipe, setRecipe] = useState<{ food?: FoodItem } | null>(null);
  const [quick, setQuick] = useState(false);
  // Two bar buttons (scan, +) keep the title centered; + opens the other ways to add.
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [custom, setCustom] = useState<{ barcode?: string } | null>(null);
  // Log from Photo: the picker (camera or library, iOS asks); the photos are then read in the
  // background, under Photos on Food, so this goes back there.
  const photoInput = useRef<HTMLInputElement>(null);
  useFileCancel(photoInput, useCallback(() => setMenu(null), []));
  const [needKey, setNeedKey] = useState(false);
  // Arrived from a scan that found nothing: go straight to entering it from the label.
  useEffect(() => {
    if (barcode) setCustom({ barcode });
  }, [barcode]);

  const mealNow = useRef(meal);
  mealNow.current = meal;
  const [scan, scanner] = useScanToLog(
    date,
    () => mealNow.current,
    (added, unknown) => {
      if (unknown) {
        if (added) toast(added === 1 ? 'Added 1 food' : `Added ${added} foods`);
        setCustom({ barcode: unknown });
      } else if (added) {
        toast(added === 1 ? 'Added 1 food' : `Added ${added} foods`);
        nav.pop();
      }
    },
  );

  const logged = () => {
    setPicked(null);
    toast('Added');
    nav.pop();
  };

  return (
    <Page className="tab-safe">
      <Header
        title="Add Food"
        onBack={nav.pop}
        right={
          <IconGroup
            items={[
              { label: 'Scan barcode', icon: <Sym name="barcode.viewfinder" size={16.5} />, onClick: scan },
              { label: 'More ways to add', icon: <Sym name="plus" size={18.3} />, onClick: (e) => setMenu(e.currentTarget.getBoundingClientRect()) },
            ]}
          />
        }
      >
        <SearchField value={s.q} placeholder="Search foods" onChange={s.change} onSubmit={() => void s.search()} />
      </Header>

      <FoodResults s={s} onPick={setPicked} />

      <AmountSheet
        food={picked}
        meal={meal}
        onMeal={setMeal}
        date={date}
        onClose={() => setPicked(null)}
        onLogged={logged}
        onEditRecipe={
          picked?.recipe && picked.id !== undefined
            ? () => {
                setRecipe({ food: picked });
                setPicked(null);
              }
            : undefined
        }
      />
      {scanner}
      <Menu
        anchor={menu}
        onClose={() => setMenu(null)}
        items={[
          {
            label: 'Log from Photo',
            icon: <Sym name="camera" size={16} />,
            // Opened right in the tap, as Safari only shows the picker for one.
            onClick: () => (aiKey() ? photoInput.current?.click() : setNeedKey(true)),
            // iOS's picker opens over this menu, which waits behind it.
            submenu: true,
            keepOpen: !!aiKey(),
          },
          { label: 'Quick Add Calories', icon: <Sym name="bolt.fill" size={16} />, onClick: () => setQuick(true) },
          { label: 'New Food', icon: <Sym name="square.and.pencil" size={16} />, onClick: () => setCustom({}) },
          { label: 'New Recipe', icon: <Sym name="fork.knife" size={16} />, onClick: () => setRecipe({}) },
        ]}
      />
      <QuickAddSheet
        opened={quick}
        meal={meal}
        onMeal={setMeal}
        date={date}
        onClose={() => setQuick(false)}
        onDone={() => {
          setQuick(false);
          toast('Added');
          nav.pop();
        }}
      />
      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          setMenu(null);
          if (!files.length) return;
          queuePhotos(files, date, meal).catch(() => toast('Couldn’t open that photo'));
          nav.pop();
        }}
      />
      {createPortal(
        <Dialog
          opened={needKey}
          onBackdropClick={() => setNeedKey(false)}
          title="Add Your Gemini Key"
          content="Logging from a photo uses your own free Gemini key. Add it in Settings › Connect to Gemini."
          buttons={
            <>
              <DialogButton onClick={() => setNeedKey(false)}>Cancel</DialogButton>
              <DialogButton
                strong
                onClick={() => {
                  setNeedKey(false);
                  nav.push({ name: 'settings' });
                }}
              >
                Settings
              </DialogButton>
            </>
          }
        />,
        document.querySelector('.k-app') ?? document.body,
      )}
      <RecipeSheet
        opened={!!recipe}
        recipe={recipe?.food}
        onClose={() => setRecipe(null)}
        onSaved={(f) => {
          setRecipe(null);
          setPicked(f);
        }}
      />
      <CustomFoodSheet
        opened={!!custom}
        barcode={custom?.barcode}
        onClose={() => setCustom(null)}
        onCreated={(f) => {
          setCustom(null);
          setPicked(f);
        }}
      />
    </Page>
  );
}
