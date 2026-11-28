import { useLiveQuery } from 'dexie-react-hooks';
import { Dialog, DialogButton, Page } from 'konsta/react';
import { createPortal } from 'react-dom';
import { useSlideSwap } from '../ui/pager';
import { Sym } from '../ui/Sym';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { addDays, sumEntries } from '../core/calc';
import { lookupBarcode, normalizeBarcode } from '../core/food';
import { entriesFor, logFood, today } from '../core/store';
import type { FoodEntry, FoodItem, Meal } from '../core/types';
import { db, fmt, Header, IconBtn, MacroSummary, Menu, useSettings, useToast } from '../ui/kit';
import { aiKey } from '../ui/aiKey';
import { queuePhotos } from '../ui/photoQueue';
import { useFileCancel } from '../ui/photo';
import { AmountSheet, QuickAddSheet } from './AddFood';
import { PhotoJobSheet, PhotoQueue } from './PhotoLog';
import { useNav } from '../ui/nav';
import { useScanner } from '../ui/Scanner';
import { SPRING_TOKENS, springEasing } from '../ui/motion';

/** Meals in the order they're shown. Food added without a meal goes to Other ('unsorted' in the data). */
export const MEALS: { id: Meal; label: string }[] = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'snack', label: 'Snacks' },
  { id: 'unsorted', label: 'Other' },
];

function dayLabel(date: string): string {
  const t = today();
  if (date === t) return 'Today';
  if (date === addDays(t, -1)) return 'Yesterday';
  return new Date(`${date}T12:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export const amountText = (e: FoodEntry) =>
  e.unit === 'g' ? `${fmt(e.quantity)} ${e.liquid ? 'ml' : 'g'}` : `${fmt(e.quantity, e.quantity % 1 ? 1 : 0)} serving${e.quantity === 1 ? '' : 's'}`;

/** "‹ Today ›": the day switcher lives in the title, like Calendar and Health. */
function DayTitle({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  return (
    <span className="flex items-center justify-center">
      <button type="button" aria-label="Previous day" className="ios-title-chevron" onClick={() => onChange(addDays(date, -1))}>
        <Sym name="chevron.left" size={15} />
      </button>
      <span className="truncate px-1">{dayLabel(date)}</span>
      <button type="button" aria-label="Next day" className="ios-title-chevron" disabled={date >= today()} onClick={() => onChange(addDays(date, 1))}>
        <Sym name="chevron.right" size={15} />
      </button>
    </span>
  );
}

/** Where a dragged food would land: a meal, and its place among that meal's other foods. */
interface Drop {
  id: number;
  meal: Meal;
  index: number;
  height: number;
}

/** Order within a meal: where you dragged it, otherwise when you logged it. */
const sortKey = (e: FoodEntry) => e.order ?? e.loggedAt;

/** Rows and cards moving aside for a dragged food: quick, on a spring (no bounce). */
const SLIDE_SPRING = springEasing(SPRING_TOKENS.quick);

/**
 * Touch and hold a food row, then drag it, as in iOS's reorderable lists (Settings, the share
 * sheet): the row lifts and follows your finger, the other rows slide apart to open a gap where
 * it would land, in its meal or another one, and it settles into that gap when you let go.
 * A quick swipe still scrolls the page.
 */
function useMealDrag(root: RefObject<HTMLDivElement | null>, entries: FoodEntry[], onDrop: (d: Drop) => void) {
  const [drop, setDrop] = useState<Drop | null>(null);
  // Latest values for the touch handlers, which stay attached for the whole drag.
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;
  const before = useRef<Map<string, DOMRect> | null>(null);
  // The slides running now, cut short (back to the real layout) before the next one is measured.
  const running = useRef<Animation[]>([]);

  /** Remember where everything is drawn now, so the next render can slide it from there (FLIP). */
  const snapshot = useCallback(() => {
    const m = new Map<string, DOMRect>();
    root.current?.querySelectorAll<HTMLElement>('[data-flip]').forEach((el) => m.set(el.dataset.flip!, el.getBoundingClientRect()));
    before.current = m;
  }, [root]);

  // After each change of drop spot: rows slide to their new places, cards grow and shrink. Only
  // heights animate on the cards: they're stacked, so each one below rides along with them.
  // (Moving the cards as well counted that twice: they jumped a row's height, then slid back.)
  useLayoutEffect(() => {
    const old = before.current;
    before.current = null;
    const box = root.current;
    if (!box) return;
    if (old || !drop) {
      running.current.forEach((a) => a.cancel());
      running.current = [];
    }
    const els = [...box.querySelectorAll<HTMLElement>('[data-flip]')];
    const now = new Map(els.map((el) => [el.dataset.flip!, el.getBoundingClientRect()]));
    if (!old) return;
    const timing = { duration: SLIDE_SPRING.ms, easing: SLIDE_SPRING.easing };
    for (const el of els) {
      const key = el.dataset.flip!;
      const o = old.get(key);
      const n = now.get(key)!;
      if (!o) continue;
      if (key.startsWith('c')) {
        if (Math.abs(o.height - n.height) > 0.5) running.current.push(el.animate([{ height: `${o.height}px` }, { height: `${n.height}px` }], timing));
      } else {
        // Rows move within their card.
        const card = el.closest<HTMLElement>('[data-flip^="c"]')?.dataset.flip;
        const oc = card ? old.get(card) : undefined;
        const nc = card ? now.get(card) : undefined;
        const dy = o.top - (oc?.top ?? 0) - (n.top - (nc?.top ?? 0));
        if (Math.abs(dy) > 0.5) running.current.push(el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], timing));
      }
    }
  });

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const page = el.closest<HTMLElement>('.k-page') ?? el;
    let timer = 0;
    let start: { x: number; y: number; row: HTMLElement; id: number; offsetY: number } | null = null;
    let ghost: HTMLElement | null = null;
    let active = false;
    let current: Drop | null = null;
    let suppressClick = false;
    // Every place the food could land, measured once as it lifts: a meal, its place among that
    // meal's foods, and where the gap's top would be there (from the top of the list). The gap only
    // ever pushes down what's below it, so where it starts doesn't depend on where it was before.
    let slots: { meal: Meal; index: number; y: number }[] = [];
    let landY: number | null = null;

    const move = (next: Drop) => {
      if (current && next.meal === current.meal && next.index === current.index) return;
      current = next;
      snapshot();
      setDrop(next);
    };
    /** The places it could land, with the dragged row (`id`, `h` tall) taken out of the list. */
    const measure = (id: number, h: number) => {
      const base = el.getBoundingClientRect().top;
      const empty = el.querySelector<HTMLElement>('.meal-row.is-empty')?.getBoundingClientRect().height ?? 44;
      const out: typeof slots = [];
      let shift = 0; // how far everything below the dragged row moves up once it's out
      el.querySelectorAll<HTMLElement>('[data-meal]').forEach((section) => {
        const meal = section.dataset.meal as Meal;
        const head = section.querySelector<HTMLElement>('.meal-row.is-head')!.getBoundingClientRect();
        const rows = [...section.querySelectorAll<HTMLElement>('[data-entry-id]')];
        const dragged = rows.find((r) => Number(r.dataset.entryId) === id);
        const draggedTop = dragged?.getBoundingClientRect().top ?? Infinity;
        const others = rows.filter((r) => r !== dragged);
        out.push({ meal, index: 0, y: head.bottom - base + shift });
        others.forEach((row, k) => {
          const b = row.getBoundingClientRect();
          out.push({ meal, index: k + 1, y: b.bottom - base + shift - (b.top > draggedTop ? h : 0) });
        });
        // Its meal loses the row, and shows No Items if that was its only food.
        if (dragged) shift += (others.length ? 0 : empty) - h;
      });
      return out;
    };
    /** Where it would land: the place whose gap starts nearest the top of the lifted row. */
    const spotAt = (ghostTop: number, id: number, height: number): Drop | null => {
      if (!slots.length) return null;
      const y = ghostTop - el.getBoundingClientRect().top;
      let best = slots[0];
      for (const s of slots) if (Math.abs(s.y - y) < Math.abs(best.y - y)) best = s;
      landY = best.y;
      return { id, meal: best.meal, index: best.index, height };
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      start = null;
      active = false;
      slots = [];
      landY = null;
    };
    const activate = () => {
      if (!start) return;
      const entry = entriesRef.current.find((e) => e.id === start!.id);
      if (!entry) return;
      active = true;
      navigator.vibrate?.(10);
      const r = start.row.getBoundingClientRect();
      start.offsetY = start.y - r.top;
      slots = measure(entry.id!, r.height);
      ghost = start.row.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-flip');
      ghost.classList.add('meal-drag-ghost');
      Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, transform: '' });
      document.body.appendChild(ghost);
      // Its slot becomes the gap, right where it was.
      const same = entriesRef.current.filter((e) => e.meal === entry.meal && e.id !== entry.id).sort((a, b) => sortKey(a) - sortKey(b));
      const index = same.filter((e) => sortKey(e) < sortKey(entry)).length;
      current = null;
      landY = slots.find((s) => s.meal === entry.meal && s.index === index)?.y ?? null;
      move({ id: entry.id!, meal: entry.meal, index, height: r.height });
    };

    const onStart = (e: TouchEvent) => {
      const row = (e.target as Element).closest<HTMLElement>('[data-entry-id]');
      if (!row || e.touches.length !== 1 || ghost) return;
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY, row, id: Number(row.dataset.entryId), offsetY: 0 };
      timer = window.setTimeout(activate, 380);
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const t = e.touches[0];
      if (!active) {
        // Moved before the hold finished: it's a scroll, not a drag.
        if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cleanup();
        return;
      }
      e.preventDefault();
      // Not a swipe between tabs as well.
      e.stopPropagation();
      const top = t.clientY - start.offsetY;
      if (ghost) ghost.style.top = `${top}px`;
      const spot = spotAt(top, start.id, current?.height ?? 52);
      if (spot) move(spot);
      // Scroll when dragging near the top or bottom edge.
      if (t.clientY < 140) page.scrollTop -= 10;
      else if (t.clientY > window.innerHeight - 160) page.scrollTop += 10;
    };
    const onEnd = () => {
      if (active && current && ghost) {
        const d = current;
        const g = ghost;
        ghost = null;
        suppressClick = true;
        window.setTimeout(() => (suppressClick = false), 400);
        // Settle into the gap, then put the food there for real: where the gap ends up, not where
        // its card's slide has it this moment.
        g.classList.add('is-dropping');
        if (landY != null) g.style.top = `${el.getBoundingClientRect().top + landY}px`;
        window.setTimeout(() => {
          g.remove();
          dropRef.current(d);
          before.current = null;
          setDrop(null);
        }, 280);
      } else if (ghost) {
        ghost.remove();
        ghost = null;
        setDrop(null);
      }
      current = null;
      cleanup();
    };
    const onCancel = () => {
      ghost?.remove();
      ghost = null;
      current = null;
      setDrop(null);
      cleanup();
    };
    const onClick = (e: MouseEvent) => {
      if (!suppressClick) return;
      e.stopPropagation();
      e.preventDefault();
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onCancel);
    el.addEventListener('click', onClick, true);
    return () => {
      onCancel();
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
      el.removeEventListener('click', onClick, true);
    };
  }, [root, snapshot]);

  return drop;
}

export function FoodScreen() {
  const nav = useNav();
  const toast = useToast();
  const settings = useSettings();
  const [date, setDate] = useState(today());
  const entries = useLiveQuery(() => entriesFor(date, db), [date]) ?? [];
  const [selected, setSelected] = useState<FoodEntry | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const slideMeals = useSlideSwap(listRef, date);
  const totals = sumEntries(entries);

  // A dropped food shows in its new place straight away, before the database catches up.
  const [moved, setMoved] = useState<{ id: number; meal: Meal; order: number } | null>(null);
  const shown = entries
    .map((e) => (moved && e.id === moved.id ? { ...e, meal: moved.meal, order: moved.order } : e))
    .sort((a, b) => sortKey(a) - sortKey(b));
  useEffect(() => {
    if (moved && entries.some((e) => e.id === moved.id && e.meal === moved.meal && e.order === moved.order)) setMoved(null);
  }, [entries, moved]);
  const place = useCallback(
    (d: Drop) => {
      // Between its new neighbours: halfway between their sort keys.
      const others = shown.filter((e) => e.meal === d.meal && e.id !== d.id);
      const prev = others[d.index - 1];
      const next = others[d.index];
      const order = prev && next ? (sortKey(prev) + sortKey(next)) / 2 : prev ? sortKey(prev) + 1 : next ? sortKey(next) - 1 : Date.now();
      setMoved({ id: d.id, meal: d.meal, order });
      void db.entries.update(d.id, { meal: d.meal, order });
    },
    [shown],
  );
  const drop = useMealDrag(listRef, shown, place);

  // Scan: add one serving straight to Other. Unknown barcodes open New Food with it filled in.
  const onCode = useCallback(
    async (code: string) => {
      try {
        const saved = await db.foods.where('barcode').equals(normalizeBarcode(code)).first();
        const food = saved ?? (await lookupBarcode(code, settings.usdaApiKey));
        if (!food) {
          nav.push({ name: 'addFood', date, barcode: code });
          return;
        }
        await logFood({ food, quantity: food.serving ? 1 : 100, unit: food.serving ? 'serving' : 'g', meal: 'unsorted', date }, db);
        toast(`Added ${food.name}`);
      } catch {
        toast('Couldn’t look that up. Check your connection.');
      }
    },
    [date, nav, settings.usdaApiKey, toast],
  );
  const [scan, scanner] = useScanner((c) => void onCode(c));
  // + opens every way to add: search, a barcode, a photo (read by Gemini), or just the calories.
  const [addMenu, setAddMenu] = useState<DOMRect | null>(null);
  const [quick, setQuick] = useState(false);
  const [quickMeal, setQuickMeal] = useState<Meal>('unsorted');
  const photoInput = useRef<HTMLInputElement>(null);
  useFileCancel(photoInput, useCallback(() => setAddMenu(null), []));
  // Photos are read in the background (ui/photoQueue): the one opened from its row, if any.
  const [job, setJob] = useState<number | null>(null);
  const closeJob = useCallback(() => setJob(null), []);
  const [needKey, setNeedKey] = useState(false);
  const pickPhoto = () => (aiKey() ? photoInput.current?.click() : setNeedKey(true));

  // Tapping a logged food opens it in the amount sheet (as adding one does) to change how much
  // or which meal, or to delete it. A food with no saved copy (Quick Add) is rebuilt from the entry.
  const [editFood, setEditFood] = useState<FoodItem | null>(null);
  const [editMeal, setEditMeal] = useState<Meal>('unsorted');
  const open = async (e: FoodEntry) => {
    const saved = e.foodId !== undefined ? await db.foods.get(e.foodId) : undefined;
    const per = (k: number) => ({ kcal: e.macros.kcal * k, protein: e.macros.protein * k, carbs: e.macros.carbs * k, fat: e.macros.fat * k, fiber: (e.macros.fiber ?? 0) * k });
    const food: FoodItem = saved ?? {
      name: e.name,
      source: 'custom',
      updatedAt: e.loggedAt,
      liquid: e.liquid,
      ...(e.unit === 'g' ? { per100g: per(100 / (e.quantity || 1)) } : { serving: { label: '1 serving', macros: per(1 / (e.quantity || 1)) } }),
    };
    setEditMeal(e.meal);
    setSelected(e);
    setEditFood(food);
  };
  const closeEdit = () => {
    setEditFood(null);
    setSelected(null);
  };
  const remove = async () => {
    if (selected?.id !== undefined) await db.entries.delete(selected.id);
    closeEdit();
  };
  const duplicateToToday = async () => {
    if (!selected) return;
    const { id: _id, ...rest } = selected;
    await db.entries.add({ ...rest, date: today(), loggedAt: Date.now() });
    closeEdit();
    toast('Added to today');
  };

  return (
    <Page className="tab-safe">
      <Header
        title={
          <DayTitle
            date={date}
            onChange={(d) => {
              // The meals slide: a later day comes in from the right, an earlier one from the left.
              slideMeals(d > date ? 1 : -1);
              setDate(d);
            }}
          />
        }
        right={
          <IconBtn label="Add food" onClick={(e) => setAddMenu(e.currentTarget.getBoundingClientRect())}>
            <Sym name="plus" size={18.3} />
          </IconBtn>
        }
      />

      <div className="fit-stack">
        <div className="fit-card is-plain">
          <MacroSummary totals={totals} settings={settings} hero />
        </div>
      </div>

      <PhotoQueue onOpen={setJob} />

      <div className="slide-clip">
      <div ref={listRef}>
        {MEALS.map((m) => {
          const items = shown.filter((e) => e.meal === m.id && e.id !== drop?.id);
          const gapHere = drop?.meal === m.id;
          if (m.id === 'unsorted' && items.length === 0 && !gapHere) return null;
          const kcal = sumEntries(items).kcal;
          const row = (e: FoodEntry, hidden = false) => (
            <button
              type="button"
              key={e.id}
              data-entry-id={hidden ? undefined : e.id}
              data-flip={hidden ? undefined : `e${e.id}`}
              className={`meal-row is-item meal-entry ${hidden ? 'is-dragged' : ''}`}
              onClick={() => void open(e)}
            >
              <span className="meal-row-name">{e.name}</span>
              <span className="meal-row-value tabular">{fmt(e.macros.kcal)} kcal</span>
            </button>
          );
          const rows: ReactNode[] = items.map((e) => row(e));
          // The gap where the dragged food would land.
          if (drop && gapHere) rows.splice(drop.index, 0, <div key="gap" data-placeholder className="meal-row is-gap" style={{ height: drop.height }} />);
          // The dragged row itself stays in the page, hidden: iOS keeps sending the touch to the
          // element you first touched, and a removed one would end the drag.
          const dragged = drop ? shown.find((e) => e.id === drop.id && e.meal === m.id) : undefined;
          if (dragged) rows.push(row(dragged, true));
          return (
            <div key={m.id} data-meal={m.id} className="meal-gap">
              <div className="meal-card" data-flip={`c${m.id}`}>
                <div className="meal-row is-head" data-flip={`h${m.id}`}>
                  <span className="meal-row-title">{m.label}</span>
                  {items.length > 0 && <span className="meal-row-value tabular">{fmt(kcal)} kcal</span>}
                  <button
                    type="button"
                    aria-label={`Add to ${m.label}`}
                    className="meal-add"
                    onClick={() => nav.push({ name: 'addFood', date, meal: m.id })}
                  >
                    <Sym name="plus" size={17} />
                  </button>
                </div>
                {items.length === 0 && !gapHere && (
                  <div className="meal-row is-empty" data-flip={`n${m.id}`}>
                    No Items
                  </div>
                )}
                {rows}
              </div>
            </div>
          );
        })}
      </div>
      </div>

      {scanner}
      <Menu
        anchor={addMenu}
        onClose={() => setAddMenu(null)}
        items={[
          { label: 'Search Foods', icon: <Sym name="magnifyingglass" size={16} />, onClick: () => nav.push({ name: 'addFood', date }) },
          // Both open right in the tap, as Safari only shows the camera or photo picker for one.
          { label: 'Scan Barcode', icon: <Sym name="barcode.viewfinder" size={16} />, onClick: scan },
          // iOS's own picker (Photo Library, Take Photo, Choose File) opens over this menu, which
          // waits behind it until a photo is picked or the picker is dismissed.
          { label: 'Log from Photo', icon: <Sym name="camera" size={16} />, onClick: pickPhoto, submenu: true, keepOpen: !!aiKey() },
          { label: 'Quick Add Calories', icon: <Sym name="bolt.fill" size={16} />, onClick: () => setQuick(true) },
        ]}
      />
      <QuickAddSheet
        opened={quick}
        meal={quickMeal}
        onMeal={setQuickMeal}
        date={date}
        onClose={() => setQuick(false)}
        onDone={() => {
          setQuick(false);
          toast('Added');
        }}
      />
      {/* Visually hidden rather than display:none, which iOS won't open from a script. */}
      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        multiple
        aria-hidden
        tabIndex={-1}
        style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none', left: 0, top: 0 }}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          setAddMenu(null);
          // Saved and read in the background: each shows up as its own capsule straight away.
          if (files.length) queuePhotos(files, date).catch(() => toast('Couldn’t open that photo'));
        }}
      />
      <PhotoJobSheet id={job} onClose={closeJob} />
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

      <AmountSheet
        food={editFood}
        entry={selected}
        meal={editMeal}
        onMeal={setEditMeal}
        date={date}
        onClose={closeEdit}
        onLogged={() => {
          closeEdit();
          toast('Saved');
        }}
        onDelete={() => void remove()}
        onLogToday={selected && selected.date !== today() ? () => void duplicateToToday() : undefined}
      />
    </Page>
  );
}
