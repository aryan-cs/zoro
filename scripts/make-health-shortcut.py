"""Build and sign the "Connect Zoro to Health" shortcut: the last two days' sleep and each day's step
total from Apple Health, sent to Zoro on their own.

Run on a Mac: python3 scripts/make-health-shortcut.py
Writes public/Connect Zoro to Health.shortcut (signed so anyone can add it; the file's name is the
name it's added under). Nothing personal is in it: adding it asks for the backup key and repo
(Import Questions), which stay on that iPhone.

Two ways it runs:
- The automation (when apps you open often are opened: Apple Health can't be read while the
  iPhone is locked), with no input. The first run of the day (after 5 AM; a note in the Shortcuts
  folder, Zoro Health 2.txt, remembers the day) sends the last two nights' sleep and the last 99
  days of steps (today included). Each later run that day sends just yesterday's and today's step
  totals, so today's count keeps up as you walk, at most every 10 minutes (a second note, Zoro
  Health Steps.txt, keeps when it last sent, as yyyyMMddHHmm, a number that grows with the time).
- From Zoro's Apple Health screen, with a number of days as its input (Bring In): straight away,
  that many days of steps (src/screens/HealthSetup.tsx).

Steps are Health's own daily totals ("Group by Day": the same numbers the Health app shows, with
the iPhone's and a watch's steps not counted twice), 0 for a day without any. iOS lets one action
share at most 100 Health items (Settings › Apps › Shortcuts › Advanced › Allow Sharing Large
Amounts of Data lifts it; checked in the iOS 27 Simulator: 100 went, 101 didn't), so sleep goes in
a send of its own and steps in sends of 99 days each, up to 8 (about 2 years).

Each send is one block of text saved to the backup repo as health/<yyyyMMdd-HHmmss>-<n>.txt
through GitHub's API (n: 0 for sleep, 1… for each 99 days of steps):
    ZORO-HEALTH1
    <sleep start dates> --- <sleep end dates> --- <sleep values (Asleep Core, Awake, ...)>
    --- <step start dates (each day)> --- <step totals> --- <step sources (blank for totals)>
(each list one item per line, each "---" on its own line; the part a send doesn't carry is
empty). Zoro brings the files in when it opens (src/ui/healthSync.ts, parseHealthImport in
src/core/sleep.ts).

Filter operators, as Shortcuts stores them: 1001 is "is in the last", 1002 is "is today" (Apple's
Morning Report gallery shortcut; checked in the Simulator, where 1000 is "is in the next").

Testing (the Simulator has no iCloud Drive and no key): ZORO_SHORTCUT_OUT=<path> writes there
instead, ZORO_SHORTCUT_API=<url> sends to that instead of https://api.github.com/repos/,
ZORO_SHORTCUT_NO_MARK=1 leaves out the once-a-day note, and ZORO_SHORTCUT_FAKE_MARKS=<day>,<sent>
reads the two notes as those texts instead (and saves nothing), to try the later runs.
"""
import os
import plistlib
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

API = os.environ.get('ZORO_SHORTCUT_API', 'https://api.github.com/repos/')
NO_MARK = os.environ.get('ZORO_SHORTCUT_NO_MARK') == '1'
FAKE_MARKS = os.environ.get('ZORO_SHORTCUT_FAKE_MARKS')  # "<day>,<sent>": the notes' texts, for testing
OBJ = '￼'

IN_THE_LAST = 1001
IS = 4
GREATER = 2  # If: "is greater than" (numbers)
HAS_ANY = 100  # If: "has any value"

CHUNK = 99  # days of steps per send: under iOS's 100 Health items per action
DAILY = CHUNK - 1  # days back a morning run sends: 98, so 99 with today, in one send
SENDS = 8  # sends of steps at most: 8 × 99 days, about 2 years
MARK_FILE = 'Zoro Health 2.txt'  # in the Shortcuts folder: the day the automation last ran
SENT_FILE = 'Zoro Health Steps.txt'  # in the Shortcuts folder: when a later run last sent today's steps
EVERY = 10  # minutes at least between later runs' sends


def uid() -> str:
    return str(uuid.uuid4()).upper()


def output(u: str, name: str, aggs: list | None = None) -> dict:
    o = {'Type': 'ActionOutput', 'OutputUUID': u, 'OutputName': name}
    if aggs:
        o['Aggrandizements'] = aggs
    return o


def var(name: str) -> dict:
    return {'Type': 'Variable', 'VariableName': name}


def attach(a: dict) -> dict:
    return {'Value': a, 'WFSerializationType': 'WFTextTokenAttachment'}


def tokens(*parts) -> dict:
    """Text with variables in it: plain strings and attachments (dicts), in order."""
    string, attachments = '', {}
    for part in parts:
        if isinstance(part, str):
            string += part
        else:
            attachments[f'{{{len(string.encode("utf-16-le")) // 2}, 1}}'] = part
            string += OBJ
    return {'Value': {'string': string, 'attachmentsByRange': attachments}, 'WFSerializationType': 'WFTextTokenString'}


def prop(a: dict, name: str, iso: bool = False) -> dict:
    """A property of each item (Start Date, Value...), dates written out in ISO 8601."""
    aggs = [{'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': name}]
    if iso:
        aggs.append({'Type': 'WFDateFormatVariableAggrandizement', 'WFDateFormatStyle': 'ISO 8601', 'WFISO8601IncludeTime': True})
    return {**a, 'Aggrandizements': a.get('Aggrandizements', []) + aggs}


def fmt(a: dict, pattern: str) -> dict:
    """A date variable written out with a custom pattern."""
    return {**a, 'Aggrandizements': a.get('Aggrandizements', []) + [{'Type': 'WFDateFormatVariableAggrandizement', 'WFDateFormatStyle': 'Custom', 'WFDateFormat': pattern}]}


def dictionary(items: dict) -> dict:
    """A dictionary of text values (a request's headers or its JSON body)."""
    return {
        'Value': {'WFDictionaryFieldValueItems': [{'WFItemType': 0, 'WFKey': tokens(k), 'WFValue': v if isinstance(v, dict) and 'WFSerializationType' in v else tokens(v)} for k, v in items.items()]},
        'WFSerializationType': 'WFDictionaryFieldValue',
    }


def act(ident: str, **params) -> dict:
    return {'WFWorkflowActionIdentifier': f'is.workflow.actions.{ident}', 'WFWorkflowActionParameters': params}


def if_start(group: str, value: dict, condition: int, **against) -> dict:
    return act('conditional', GroupingIdentifier=group, WFControlFlowMode=0, WFCondition=condition, WFInput={'Type': 'Variable', 'Variable': attach(value)}, **against)


def otherwise(group: str) -> dict:
    return act('conditional', GroupingIdentifier=group, WFControlFlowMode=1)


def if_end(group: str) -> dict:
    return act('conditional', GroupingIdentifier=group, WFControlFlowMode=2)


def set_var(name: str, value: dict) -> dict:
    return act('setvariable', WFVariableName=name, WFInput=attach(value))


def number(u: str, n: int) -> dict:
    return act('number', UUID=u, WFNumberActionNumber=n)


def find(u: str, kind: str, days: int | dict, group: str | None = None, limit: int | None = None) -> dict:
    """Find Health Samples of a type from the last `days` days (a number, or a variable), oldest
    first; `group` ("Day") sums them per day as Health does; `limit` keeps the oldest that many."""
    extra: dict = {'WFHKSampleFilteringGroupBy': group} if group else {}
    if limit:
        extra.update(WFContentItemLimitEnabled=True, WFContentItemLimitNumber=limit)
    n = days if isinstance(days, int) else attach(days)
    return act(
        'filter.health.quantity',
        UUID=u,
        WFContentItemFilter={
            'Value': {
                'WFActionParameterFilterPrefix': 1,
                'WFContentPredicateBoundedDate': False,
                'WFActionParameterFilterTemplates': [
                    # iOS 27 saves the type as a substitutable string (a plain one shows as "Choose").
                    {'Bounded': True, 'Operator': IS, 'Property': 'Type', 'Removable': False, 'Values': {'Enumeration': {'Value': kind, 'WFSerializationType': 'WFStringSubstitutableState'}}},
                    {'Bounded': True, 'Operator': IN_THE_LAST, 'Property': 'Start Date', 'Removable': True, 'Values': {'Number': n, 'Unit': 16}},
                ],
            },
            'WFSerializationType': 'WFContentPredicateTableTemplate',
        },
        WFContentItemSortProperty='Start Date',
        WFContentItemSortOrder='Oldest First',
        **extra,
    )


KEY, REPO, NUM, DAILY_N, ADJ, DAY, FILE, LAST = (uid() for _ in range(8))
now = {'Type': 'CurrentDate'}
stamp = fmt(now, 'yyyyMMdd-HHmmss')


def send(text: dict, n: int) -> list[dict]:
    """The text, base64'd, saved as health/<now>-<n>.txt (a new file each time, so no sha)."""
    t, b = uid(), uid()
    return [
        act('gettext', UUID=t, WFTextActionText=text),
        act('base64encode', UUID=b, WFEncodeMode='Encode', WFBase64LineBreakMode='None', WFInput=attach(output(t, 'Text'))),
        act(
            'downloadurl',
            WFURL=tokens(API, output(REPO, 'Text'), '/contents/health/', stamp, f'-{n}.txt'),
            WFHTTPMethod='PUT',
            ShowHeaders=True,
            WFHTTPHeaders=dictionary({'Authorization': tokens('Bearer ', output(KEY, 'Text')), 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'}),
            WFHTTPBodyType='JSON',
            WFJSONValues=dictionary({'message': 'Apple Health from iPhone', 'content': tokens(output(b, 'Base64 Encoded'))}),
        ),
    ]


def steps_text(u: str) -> dict:
    s = output(u, 'Health Samples')
    return tokens('ZORO-HEALTH1\n\n---\n\n---\n\n---\n', prop(s, 'Start Date', True), '\n---\n', prop(s, 'Value'), '\n---\n', prop(s, 'Source'))


ASK, GATE, W1 = uid(), uid(), uid()
actions: list[dict] = [
    # 0, 1: filled in when the shortcut is added (Import Questions below).
    act('gettext', UUID=KEY, WFTextActionText=''),
    act('gettext', UUID=REPO, WFTextActionText='aryan-cs/zoro-data'),
    # A number of days as the input (from Zoro's Bring In): that many, straight away.
    act('detect.number', UUID=NUM, WFInput=attach({'Type': 'ExtensionInput'})),
    if_start(ASK, output(NUM, 'Number'), HAS_ANY),
    set_var('Days', output(NUM, 'Number')),
    otherwise(ASK),
]


def note(u: str, name: str, fake: str | None) -> dict:
    """Open a note in the Shortcuts folder (nothing if it isn't there), or, testing, a stand-in text."""
    if fake is not None:
        return act('gettext', UUID=u, WFTextActionText=fake)
    return act('documentpicker.open', UUID=u, WFGetFilePath=name, WFFileErrorIfNotFound=False, WFShowFilePicker=False)


def note_out(u: str, fake: str | None) -> dict:
    return output(u, 'Text' if fake is not None else 'File')


def save_note(text: dict, name: str) -> list[dict]:
    return [] if FAKE_MARKS else [act('documentpicker.save', WFInput=attach(text), WFAskWhereToSave=False, WFFileDestinationPath=name, WFSaveFileOverwrite=True)]


def steps_now() -> list[dict]:
    """A later run of the day: yesterday's and today's step totals, at most every EVERY minutes."""
    ago, ago_t, ago_n, sent, sent_n, now_t, wait, today = (uid() for _ in range(8))
    fake = FAKE_MARKS.split(',', 1)[1] if FAKE_MARKS else None
    return [
        act('adjustdate', UUID=ago, WFAdjustOperation='Subtract', WFDuration={'Value': {'Unit': 'min', 'Magnitude': str(EVERY)}, 'WFSerializationType': 'WFQuantityFieldValue'}, WFDate=tokens(now)),
        act('gettext', UUID=ago_t, WFTextActionText=tokens(fmt(output(ago, 'Adjusted Date'), 'yyyyMMddHHmm'))),
        act('detect.number', UUID=ago_n, WFInput=attach(output(ago_t, 'Text'))),
        note(sent, SENT_FILE, fake),
        act('detect.number', UUID=sent_n, WFInput=attach(note_out(sent, fake))),
        # Sent less than EVERY minutes ago: nothing new enough to send.
        if_start(wait, output(sent_n, 'Number'), GREATER, WFNumberValue=attach(output(ago_n, 'Number'))),
        act('exit'),
        if_end(wait),
        find(today, 'Steps', 1, group='Day'),
        *send(steps_text(today), 1),
        act('gettext', UUID=now_t, WFTextActionText=tokens(fmt(now, 'yyyyMMddHHmm'))),
        *save_note(output(now_t, 'Text'), SENT_FILE),
        act('exit'),
    ]


if not NO_MARK:
    fake_day = FAKE_MARKS.split(',', 1)[0] if FAKE_MARKS else None
    actions += [
        # The automation: the full send once a day. A "day" starts at 5 AM, so checking Messages at
        # 1 AM doesn't use it up. Later runs send today's steps.
        act('adjustdate', UUID=ADJ, WFAdjustOperation='Subtract', WFDuration={'Value': {'Unit': 'hr', 'Magnitude': '5'}, 'WFSerializationType': 'WFQuantityFieldValue'}, WFDate=tokens(now)),
        act('gettext', UUID=DAY, WFTextActionText=tokens(fmt(output(ADJ, 'Adjusted Date'), 'yyyy-MM-dd'))),
        note(FILE, MARK_FILE, fake_day),
        act('detect.text', UUID=LAST, WFInput=attach(note_out(FILE, fake_day))),
        if_start(GATE, output(LAST, 'Text'), IS, WFConditionalActionString=tokens(output(DAY, 'Text'))),
        *steps_now(),
        if_end(GATE),
    ]
actions += [
    number(DAILY_N, DAILY),
    set_var('Days', output(DAILY_N, 'Number')),
    if_end(ASK),
]

# Sleep: the last two days, so a night a missed day didn't send still comes in. A send of its own.
SLEEP = uid()
sleep = output(SLEEP, 'Health Samples')
actions.append(find(SLEEP, 'Sleep', 2))
actions += send(tokens('ZORO-HEALTH1\n', prop(sleep, 'Start Date', True), '\n---\n', prop(sleep, 'End Date', True), '\n---\n', prop(sleep, 'Value'), '\n---\n\n---\n\n---\n'), 0)

# Steps, first send: the last Days days up to 98 (today makes 99).
CAP, FIRST = uid(), uid()
actions += [
    if_start(CAP, var('Days'), GREATER, WFNumberValue=CHUNK - 1),
    number(W1, CHUNK - 1),
    set_var('Window', output(W1, 'Number')),
    otherwise(CAP),
    set_var('Window', var('Days')),
    if_end(CAP),
    find(FIRST, 'Steps', var('Window'), group='Day'),
]
actions += send(steps_text(FIRST), 1)

# Each further 99 days asked for: the oldest 99 of the last 99·n − 1 days, the days before the send before it.
for n in range(2, SENDS + 1):
    g, u = uid(), uid()
    actions += [if_start(g, var('Days'), GREATER, WFNumberValue=CHUNK * (n - 1) - 1), find(u, 'Steps', CHUNK * n - 1, group='Day', limit=CHUNK)]
    actions += send(steps_text(u), n)
    actions.append(if_end(g))

if not NO_MARK:
    # Done for the day: later runs of the automation send today's steps instead.
    actions += save_note(output(DAY, 'Text'), MARK_FILE)

shortcut = {
    'WFWorkflowActions': actions,
    'WFWorkflowClientVersion': '2605.0.5',
    'WFWorkflowMinimumClientVersion': 900,
    'WFWorkflowMinimumClientVersionString': '900',
    'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4292093695, 'WFWorkflowIconGlyphNumber': 59754},  # green, heart
    'WFWorkflowImportQuestions': [
        {'ActionIndex': 0, 'Category': 'Parameter', 'DefaultValue': '', 'ParameterKey': 'WFTextActionText', 'Text': 'Paste the key you use for Zoro’s Cloud Backup (github_pat_…).'},
        {'ActionIndex': 1, 'Category': 'Parameter', 'DefaultValue': 'aryan-cs/zoro-data', 'ParameterKey': 'WFTextActionText', 'Text': 'Your backup repo, as in Zoro’s Settings.'},
    ],
    # Takes a number of days (text or a number) from Zoro's Bring In.
    'WFWorkflowInputContentItemClasses': ['WFStringContentItem', 'WFNumberContentItem'],
    'WFWorkflowOutputContentItemClasses': [],
    'WFWorkflowTypes': [],
    'WFWorkflowHasShortcutInputVariables': True,
    'WFQuickActionSurfaces': [],
}

out = Path(os.environ.get('ZORO_SHORTCUT_OUT') or Path(__file__).resolve().parent.parent / 'public' / 'Connect Zoro to Health.shortcut')
with tempfile.TemporaryDirectory() as tmp:
    unsigned = Path(tmp) / 'Connect Zoro to Health.shortcut'
    unsigned.write_bytes(plistlib.dumps(shortcut, fmt=plistlib.FMT_BINARY))
    res = subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', str(unsigned), '--output', str(out)], capture_output=True, text=True)
    if res.returncode != 0 or not out.exists():
        sys.exit(f'Signing failed: {res.stderr or res.stdout}')
print(f'Wrote {out} ({out.stat().st_size} bytes)')
