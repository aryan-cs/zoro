import { Page } from 'konsta/react';
import { useEffect, useRef, useState } from 'react';
import { Cell, Header, Menu, Row, Section, useToast } from '../ui/kit';
import { pullHealth, useHealthSyncedAt } from '../ui/healthSync';
import { Sym } from '../ui/Sym';
import { useNav } from '../ui/nav';
import { useSync } from '../ui/sync';

/**
 * Apple Health, on its own: a Shortcuts automation runs Connect Zoro to Health (scripts/make-health-shortcut.py)
 * when apps you open often are opened. The first run of the day sends the last two days' sleep and
 * each day's step total for the last 99 days (Health's own totals) through the backup repo for Zoro
 * to bring in (src/ui/healthSync.ts); each later run sends yesterday's and today's totals (at most
 * every 10 minutes), so today's steps keep up through the day. iOS doesn't let an app add an
 * automation, so this walks you through making it once. Bring In runs it now for as far back as
 * you choose (it takes the number of days as its input).
 */

/** Runs Connect Zoro to Health now (the first run is when iOS asks to read Apple Health). */
export const RUN_URL = 'shortcuts://run-shortcut?name=Connect%20Zoro%20to%20Health';
/** Runs it for the last `days` days of steps, straight away (not just once a day). */
export const refillUrl = (days: number) => `${RUN_URL}&input=text&text=${days}`;

/**
 * How far back Bring In can go. Apple Health lets a shortcut share 100 items at a time, so the
 * shortcut sends steps 99 days at a time, up to 8 sends (scripts/make-health-shortcut.py).
 */
export const REFILL: [number, string][] = [
  [30, 'Last 30 Days'],
  [90, 'Last 3 Months'],
  [182, 'Last 6 Months'],
  [365, 'Last Year'],
  [730, 'Last 2 Years'],
];
const REFILL_KEY = 'zoro.health.refill';

/**
 * Connect Zoro to Health, shared from Shortcuts as an iCloud link (made on the Mac with Share ›
 * Copy iCloud Link; it opens Shortcuts' Add Shortcut screen). It's a snapshot: after changing the
 * shortcut (scripts/make-health-shortcut.py), add the new build and share a fresh link. The shared
 * copy asks for the backup key when added; no key is in it.
 */
const ICLOUD_URL = 'https://www.icloud.com/shortcuts/14e188d764a14e33a924d44a6a2aa734';

/** Add Connect Zoro to Health to Shortcuts, for the automation to run. */
export function addHealthAutomation() {
  window.location.href = ICLOUD_URL;
}

/** "today at 9:02 AM", "yesterday at 9:02 AM" or "Nov 24 at 9:02 AM". */
export function whenWas(t: number): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day =
    d.toDateString() === new Date().toDateString()
      ? 'today'
      : d.toDateString() === new Date(Date.now() - 86_400_000).toDateString()
        ? 'yesterday'
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day} at ${time}`;
}

export function HealthSetupScreen() {
  const nav = useNav();
  const toast = useToast();
  const connected = useSync().state !== 'off';
  const syncedAt = useHealthSyncedAt();
  const [days, setDays] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(REFILL_KEY));
      return REFILL.some(([d]) => d === n) ? n : 90;
    } catch {
      return 90;
    }
  });
  const [menu, setMenu] = useState<DOMRect | null>(null);
  // Back from Shortcuts after Bring In: bring the files in now, not on the usual 10-second wait.
  const waiting = useRef(false);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || !waiting.current) return;
      waiting.current = false;
      void pullHealth(true).then((n) => n && toast('Brought in from Apple Health'));
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [toast]);
  const label = REFILL.find(([d]) => d === days)?.[1] ?? `${days} Days`;
  return (
    <Page className="tab-safe">
      <Header title="Apple Health" onBack={nav.pop} />
      <Section
        footer={
          connected
            ? 'Once it’s set up, your sleep and steps come into Zoro on their own.'
            : 'Turn on Cloud Backup in Settings first. Your iPhone sends your sleep and steps to Zoro through it.'
        }
      >
        <Row title="Last Brought In" right={syncedAt ? whenWas(syncedAt) : 'Not Yet'} />
      </Section>
      <Section
        title="Bring In Now"
        footer="Your steps for as far back as you choose, as Apple Health counts them, and the last two nights’ sleep. Apple Health lets a shortcut send 100 days at a time, so longer spans come in parts; your iPhone may ask you to allow each one. Every morning the automation brings in the last 99 days on its own, then today’s steps each time it runs."
      >
        <Row
          title="Steps From"
          right={
            <button type="button" className="row-menu" onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}>
              {label}
              <Sym name="chevron.up.chevron.down" size={12} />
            </button>
          }
        />
        <Row
          accent
          title="Bring In"
          onClick={() => {
            waiting.current = true;
            window.location.href = refillUrl(days);
          }}
        />
      </Section>
      <Menu
        anchor={menu}
        onClose={() => setMenu(null)}
        items={REFILL.map(([d, name]) => ({
          label: name,
          icon: d === days ? <Sym name="checkmark" size={15} /> : undefined,
          onClick: () => {
            setDays(d);
            try {
              localStorage.setItem(REFILL_KEY, String(d));
            } catch {
              /* remembered until the app closes */
            }
          },
        }))}
      />
      <Section keep title="1. Add the Shortcut" footer="Adds Connect Zoro to Health, the steps the automation runs. It asks once for your Cloud Backup key.">
        <Row accent title="Add to Shortcuts" onClick={addHealthAutomation} />
      </Section>
      <Section
        keep
        title="2. Make the Automation"
        footer="The first time it runs after 5 AM, it brings in last night’s sleep and your recent steps. After that, each time one of those apps opens, it brings in today’s steps so far (at most every 10 minutes), so the more apps you pick, the closer Zoro keeps up. It waits for you to open an app because Apple Health can’t be read while your iPhone is locked."
      >
        <Cell className="py-2.5 text-[15px]">
          In Shortcuts, tap Automation, then +. Choose App, pick the apps you open most through the day (Messages, Safari, Instagram, say) and choose Is Opened. Then choose Run Immediately, turn off Notify When Run, and pick Connect Zoro to Health.
        </Cell>
      </Section>
      <Section keep title="3. Allow Apple Health" footer="Your iPhone asks once to let it read your sleep and steps, and to keep a note of the day it last ran. After that, nothing to tap.">
        <Row accent title="Run Now" onClick={() => (window.location.href = RUN_URL)} />
      </Section>
    </Page>
  );
}
