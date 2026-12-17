/**
 * session-counters: adds ` · Compactions: N · Subagents: R running / S spawned` to the end of
 * the status line. N is how many times this session's main conversation has been compacted, S
 * how many subagents it has started (R of them still running). The subagents follow, counted by
 * model family, Opus first (` · Models: 4 Opus (1 running), 3 Fable (1 running), 2 Haiku`), so
 * a run of Fable subagents shows while there is time to step in. Under the line, a row for each
 * of the account's rate-limit windows draws its bar, its share used and its reset time, and a
 * blank row under the bars keeps them off the footer's next line.
 * The numbers are bold yellow, as the context length at the start of the line is; a window from
 * 70% on and a running subagent off Opus are bold red. In a terminal too narrow for it all, the
 * counts move to rows of their own and the bars shorten, so nothing is cut at the edge. It draws
 * into the status line rather than `$.ui.status`, which the engine heads with a warning sign and
 * the mod's name. Nothing reaches the model.
 *
 * N and S live in `$.store` under the session's id, so they outlast a reload, a restart and a
 * `--resume` of that session, and another conversation reads its own. R is read from
 * `$.agent.list()` as the line is drawn: a restart ends the subagents with the process. The
 * windows are the account's, as this session's last response reported them: another session's
 * use shows here once this one next hears from the API.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Counts, Limit, Models } from '../types'

const counts = atom({ plugin: 'session-counters', key: 'counts' } as const, null)
const models = atom({ plugin: 'session-counters', key: 'models' } as const, null)
const limits = atom({ plugin: 'session-counters', key: 'limits' } as const, null)

const compactionsKey = (id: string) => `count:${id}`
const spawnedKey = (id: string) => `spawned:${id}`
const modelsKey = (id: string) => `models:${id}`

const numberAt = async ($: EngineInterface, key: string) => Number((await $.store.get(key)) ?? 0)

const modelsAt = async ($: EngineInterface, key: string): Promise<Models> => {
  const stored = await $.store.get(key)
  return stored !== null && typeof stored === 'object' ? { ...(stored as Models) } : {}
}

/** The larger count of each family: a shown count never steps back. */
const mergeModels = (a: Models, b: Models) => {
  const merged: Models = { ...a }
  for (const [family, n] of Object.entries(b)) merged[family] = Math.max(merged[family] ?? 0, n)
  return merged
}

/** `text` less its control characters, escape included: a name from outside never drives the terminal. */
export const printable = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')

/**
 * A model's family as the line names it: `claude-fable-5-2` and the alias `fable` are `Fable`;
 * else the id, made printable.
 */
export const familyOf = (model: string) => {
  const name = /^(?:claude-)?([a-z]+)(?:-|$)/.exec(model)?.[1]
  return name === undefined ? printable(model) : name[0]!.toUpperCase() + name.slice(1)
}

/** A subagent's family: one with no model of its own runs on the session's, taken as Opus. */
const familyOfAgent = (model: string | undefined) => (model === undefined ? 'Opus' : familyOf(model))

// Increments run one after another: several Agent calls in one message spawn at once, and a
// read-then-write each would lose counts. One process writes a session's keys, so a chain
// within it is enough.
let queue: Promise<unknown> = Promise.resolve()

const EMPTY: Counts = { compactions: 0, spawned: 0 }

/** Runs `work` after every write queued before it. */
const serially = (work: () => Promise<void>) => {
  const next = queue.then(work)
  queue = next.catch(() => undefined)
  return next
}

/** Adds one to this session's stored `field` and shows it; a shown count never steps back. */
const bump = ($: EngineInterface, field: keyof Counts) =>
  serially(async () => {
    const key = (field === 'compactions' ? compactionsKey : spawnedKey)(await $.session.id())
    const n = (await numberAt($, key)) + 1
    await $.store.set(key, n)
    await update($, counts, c => ({ ...(c ?? EMPTY), [field]: Math.max(c?.[field] ?? 0, n) }))
  })

/** Adds one to this session's stored count of subagents spawned on `family`, and shows it. */
const bumpModel = ($: EngineInterface, family: string) =>
  serially(async () => {
    const key = modelsKey(await $.session.id())
    const stored = await modelsAt($, key)
    stored[family] = (stored[family] ?? 0) + 1
    await $.store.set(key, stored)
    await update($, models, m => mergeModels(m ?? {}, stored))
  })

// A subagent's statuses before it ends (AgentStatus); a teammate's `idle` is not one.
const LIVE = new Set(['pending', 'running', 'waiting'])

/**
 * The subagents running now, and how many of them run on each family. The list holds no
 * workflow's agents (`$.agent.list`'s doc), and a teammate, which lives between its turns, is
 * left out by its kind: both count as spawned only.
 */
const runningOf = async ($: EngineInterface) => {
  const live = (await $.agent.list()).filter(a => a.kind === 'local_agent' && LIVE.has(a.status))
  const byFamily: Models = {}
  for (const a of live) {
    const family = familyOfAgent(a.model)
    byFamily[family] = (byFamily[family] ?? 0) + 1
  }
  return { running: live.length, byFamily }
}

// The engine draws the line dim, but a command's output that ends in a reset (ccstatusline's
// does) clears that dim for what follows, so the mod's part sets its own.
const DIM = '\x1b[2m'
const UNDIM = '\x1b[22m'
// Text inside the dim part in a bold colour, then back to dim. 22 ends dim and bold alike, so
// each side sets its own again.
const YELLOW = 33
const RED = 31
const bold = (colour: number) => (text: number | string) => `\x1b[22;1;${colour}m${text}\x1b[22;39;2m`
// A number: bold yellow, as ccstatusline draws the context length.
const yellow = bold(YELLOW)
// A subagent off Opus that is running now: bold red, the call to step in.
const red = bold(RED)

const plain = (n: number | string) => String(n)

/**
 * The mod's part of the line as the pieces it may be broken between, in order: the compactions,
 * the subagents, and the subagents by family, Opus first (`spawned` and `running` hold them;
 * with none, nothing is said). A running count off Opus takes `warn`, Opus's takes `n`.
 */
export const partsOf = (
  c: Counts,
  running: number,
  spawned: Models = {},
  runningByFamily: Models = {},
  n: (value: number | string) => string = plain,
  warn: (value: number | string) => string = n,
) => {
  const families = [...new Set([...Object.keys(spawned), ...Object.keys(runningByFamily)])].sort(
    (a, b) => Number(b === 'Opus') - Number(a === 'Opus') || a.localeCompare(b),
  )
  const tallies = families.map(f => {
    // A subagent seen running was spawned, even where its spawn was never counted by family.
    const live = runningByFamily[f] ?? 0
    const total = Math.max(spawned[f] ?? 0, live)
    const paint = f === 'Opus' ? n : warn
    return `${n(total)} ${f}${live > 0 ? ` (${paint(`${live} running`)})` : ''}`
  })

  return [
    `Compactions: ${n(c.compactions)}`,
    `Subagents: ${n(running)} running / ${n(c.spawned)} spawned`,
    ...(tallies.length === 0 ? [] : [`Models: ${tallies.join(', ')}`]),
  ]
}

// A character a terminal draws two cells wide: an emoji, or an East Asian wide or fullwidth one.
const WIDE =
  /\p{Emoji_Presentation}|\uFE0F|[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u
const graphemes = new Intl.Segmenter()

/** The cells a text takes once its SGR styles and OSC 8 links are taken out. */
export const widthOf = (text: string) => {
  const shown = text.replace(/\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  let cells = 0
  for (const { segment } of graphemes.segment(shown)) cells += WIDE.test(segment) ? 2 : 1
  return cells
}

const SEPARATOR = ' · '

/**
 * `parts` joined after `before`, the status line command's output, each on the last row while
 * it fits in `room` cells and on a row of its own from where it does not, until there are `most`
 * rows: then the rest join the last row, cut at the edge rather than push a row past the engine's
 * cut. Each row is `before`'s text or the mod's, wrapped by `mine`.
 */
export const fitOf = (
  before: string,
  parts: string[],
  room: number,
  mine: (text: string) => string = text => text,
  most = Infinity,
) => {
  // Each row: the command's text, then the mod's, wrapped once.
  const rows = before === '' ? [] : before.split('\n').map(text => ({ text, added: '' }))
  for (const part of parts) {
    const last = rows.at(-1)
    const used = last === undefined ? 0 : widthOf(last.text + last.added)
    if (last === undefined || (used + SEPARATOR.length + widthOf(part) > room && rows.length < most)) {
      rows.push({ text: '', added: part })
    } else {
      // an empty last row (a command's output ending in a newline) takes no separator
      last.added += used === 0 ? part : `${SEPARATOR}${part}`
    }
  }

  return rows.map(r => (r.added === '' ? r.text : `${r.text}${mine(r.added)}`))
}

/** The windows the engine reports, in the order drawn, with their labels; another follows them. */
const KNOWN: [kind: string, label: string][] = [
  ['five_hour', 'Session'],
  ['seven_day', 'Week'],
]
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** A bar's cells where there is room, and the fewest it shrinks to in a narrow terminal. */
const BAR = 40
const BAR_MIN = 8
/** From this share of a window on, its bar and number turn red: the time to step in. */
export const HIGH = 70

const labelOf = (kind: string) => KNOWN.find(([k]) => k === kind)?.[1] ?? printable(kind).replace(/_/g, ' ')

const two = (n: number) => String(n).padStart(2, '0')

/** `23:10` for a reset later today, `Thu 13:00` for one on another day. */
const whenOf = (at: Date, now: Date) => {
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`
  return at.toDateString() === now.toDateString() ? time : `${DAYS[at.getDay()]} ${time}`
}

/**
 * The rows under the line, one a rate-limit window: its bar, its share used and when it resets,
 * the five-hour session first, labels padded to one width. A window whose reset has passed
 * since its last reading is empty again, and says so rather than show the old share.
 * `paint` colours a bar's filled part or a number by the window's share. The bars shorten, all
 * alike, until the longest row fits in `room` cells.
 */
export const limitsOf = (
  windows: Limit[],
  now: Date,
  paint: (text: string, percent: number) => string = text => text,
  room = Infinity,
) => {
  const rank = (kind: string) => {
    const i = KNOWN.findIndex(([k]) => k === kind)
    return i < 0 ? KNOWN.length : i
  }
  const sorted = [...windows].sort((a, b) => rank(a.kind) - rank(b.kind))
  const width = Math.max(0, ...sorted.map(w => labelOf(w.kind).length))

  const read = sorted.map(w => {
    const at = w.resetsAt === undefined ? undefined : new Date(w.resetsAt)
    const isKnown = at !== undefined && !Number.isNaN(at.getTime())
    const percent = Math.max(0, w.percentUsed)
    const hasReset = isKnown && at <= now
    // A window that has reset shows no share, only that it has.
    const share = hasReset ? undefined : `${Math.round(percent)}%`.padStart(4)
    const reset = hasReset ? 'has reset' : isKnown ? `resets ${whenOf(at, now)}` : undefined
    const tail = [share, reset].filter(t => t !== undefined)
    return { label: labelOf(w.kind).padEnd(width), percent: hasReset ? 0 : percent, share, tail }
  })
  // What a row holds beside its bar: the label and its tail, two cells before each.
  const beside = (r: (typeof read)[number]) => r.label.length + r.tail.reduce((n, t) => n + 2 + t.length, 2)
  const bar = Math.max(BAR_MIN, Math.min(BAR, room - Math.max(0, ...read.map(beside))))

  return read.map(r => {
    const full = Math.min(bar, Math.max(r.percent > 0 ? 1 : 0, Math.round((r.percent / 100) * bar)))
    const drawn = `${paint('█'.repeat(full), r.percent)}${'░'.repeat(bar - full)}`
    const tail = r.tail.map(t => (t === r.share ? paint(t, r.percent) : t))
    return [`${r.label}  ${drawn}`, ...tail].join('  ')
  })
}

// Inside a dim row: bold yellow, bold red from HIGH on.
const paintOf = (text: string, percent: number) => (percent >= HIGH ? red : yellow)(text)

/**
 * Reads the session's stored counts. A count never steps back: one that lands while this reads
 * is already in the state.
 */
const loadCurrent = async ($: EngineInterface) => {
  const id = await $.session.id()
  const [compactions, spawned, byModel] = await Promise.all([
    numberAt($, compactionsKey(id)),
    numberAt($, spawnedKey(id)),
    modelsAt($, modelsKey(id)),
  ])
  await update($, models, m => mergeModels(m ?? {}, byModel))
  await update($, counts, c => ({
    compactions: Math.max(c?.compactions ?? 0, compactions),
    spawned: Math.max(c?.spawned ?? 0, spawned),
  }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await loadCurrent($)
    try {
      const { rateLimits } = await $.session.usage()
      await update($, limits, () => rateLimits)
    } catch {
      // no reading yet: the row waits for the first `session.measure`
    }

    return next(e)
  })

  // The engine pushes the windows after each main turn and when one moves a whole point.
  on('session.measure', async ($, e, next) => {
    await update($, limits, () => e.rateLimits)

    return next(e)
  }).catch(($, e, next) => next(e)) // the row is for reading: a failure must never hold up a turn

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    // Counted: a compaction that stood, of the main conversation. Not counted: a skip (a veto,
    // or a classic PreCompact hook that blocked), a `precompute` (it installs nothing; the
    // compaction that later uses it is dispatched, and counted, on its own), and a subagent's
    // or fork's own transcript (`agentId` set), which the old hook never saw either.
    if (result.skip === undefined && e.trigger !== 'precompute' && e.agentId === undefined) {
      await bump($, 'compactions')
    }

    return result
  }).catch(($, e, next) => next(e)) // a failure here must never block or redo a compaction

  // Every subagent that starts counts, a subagent's own and a workflow's among them; a resumed
  // one or a teammate brought back (`resume` set) was counted when it first started.
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (!('agentId' in result)) return result
    try {
      if (e.resume === undefined) {
        await bump($, 'spawned')
        await bumpModel($, familyOfAgent(result.model))
      }
      $.ui.invalidate('ui.render') // its running count changed, a resume's too
    } catch {
      // the count is for fun: a failure here must never refuse or restart a subagent
    }

    return result
  })

  // An agent's turn ended: draw the line again, as its running count may have dropped.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) $.ui.invalidate('ui.render')

    return next(e)
  })

  // A /clear or a /resume inside the process goes on under another session id with no
  // `session.start` (SessionEndInput's doc). A /clear's conversation is new, so it starts at 0.
  // A /resume's counts are read at its first turn, the first event under the new id; until then
  // the line shows nothing of the mod's rather than the ended session's counts.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') await update($, counts, () => EMPTY)
    else if (e.reason === 'resume') await update($, counts, () => null)
    // Another conversation's subagents: a /clear has none, a /resume's are read at its first turn.
    await update($, models, () => ({}))

    return next(e)
  })

  // Each main turn reloads the stored counts: a /resume's first, and any the state missed.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await loadCurrent($)

    return next(e)
  }).catch(($, e, next) => next(e)) // the status line must never hold up a turn

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const c = await read($, counts)
    if (c === null) return next(e)
    const [{ running, byFamily }, spawnedByFamily, windows] = await Promise.all([
      runningOf($),
      read($, models),
      read($, limits),
    ])
    // The footer's row less a cell at each edge, so a row that just fits is never cut.
    const room = Math.max(0, e.props.columns - 2)
    const parts = partsOf(c, running, spawnedByFamily ?? {}, byFamily, yellow, red)
    const dim = (row: string) => `${DIM}${row}${UNDIM}`
    const rows = limitsOf(windows ?? [], new Date(), paintOf, room)
    // The engine cuts an answer at `maxRows`: the counts take only the rows the bars leave.
    const most = Math.max(1, e.props.maxRows - rows.length)
    const line = fitOf(e.props.text ?? '', parts, room, dim, most)
    // A blank row under the bars, where a row is to spare: a space, so it is not trimmed away.
    const spacer = rows.length > 0 && line.length + rows.length < e.props.maxRows ? [' '] : []
    const text = [...line, ...rows.map(dim), ...spacer].join('\n')

    return next({ ...e, props: { ...e.props, text } })
  }).catch(($, e, next) => next(e)) // a failure here must never hide the status line
}
