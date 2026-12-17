import type { AgentInfo, On, SessionMessage } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import { familyOf, fitOf, limitsOf, widthOf } from '../hooks/register'

// A compaction leaves at least one message; this stands for the summary.
const MESSAGES: SessionMessage[] = [
  { role: 'user', text: 'Summary of the conversation so far.', toolUses: [] },
]

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

const PROVIDER = { plugin: 'engine', tier: 'core' } as const

const SPAWN = {
  tool_use_id: 'tu1',
  prompt: 'look this up',
  description: 'Look it up',
  subagentType: 'Explore',
  provider: PROVIDER,
  parentModel: 'claude-opus-5-5',
  background: false,
  fork: false,
}

const report = (agentId: string) =>
  ({ agentId, subagentType: 'Explore', provider: PROVIDER, status: 'completed', text: 'found it' }) as const

// Nothing sits beneath the plugin: each hook here stands for the engine. A call on `$` is
// answered `{ value }`; an event by its own result. `session.id` answers `ids.current`, so a
// test moves the process to another session by changing it; `store` is the plugin's store,
// holding `stored` at the start, `beforeSet` awaited before each write; `agents` is what
// `$.agent.list()` answers, kept as the engine keeps it: a spawn lists a subagent running (a
// teammate by its kind, a workflow's not at all), a report ends it, a resume runs it again. The
// engine draws the
// status line as one Text of the text it is handed with its SGR styles taken out (a Text child
// holds no escape sequence), `ccstatusline` standing for the command's; `drawn.text` keeps the
// text as handed, styles and all.
function engine(
  on: On,
  stored: Record<string, unknown> = {},
  { refuseSpawns = false, beforeSet = async (_key: string) => {} } = {},
) {
  const ids = { current: 's1' }
  const store = new Map(Object.entries(stored))
  const agents: AgentInfo[] = []
  const drawn: { text?: string } = {}
  let spawned = 0
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', async (_, e) => (await beforeSet(e.key), store.set(e.key, e.value), { value: undefined }))
  on('session.id', () => ({ value: ids.current }))
  on('agent.list', () => ({ value: agents.map(a => ({ ...a })) }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('agent.spawn', (_, e) => {
    if (refuseSpawns) return { deny: 'not now' }
    const agentId = e.resume?.agentId ?? `a${++spawned}`
    const listed = agents.find(a => a.id === agentId)
    if (listed !== undefined) listed.status = 'running'
    else if (e.workflow === undefined) {
      const kind = e.isTeammate ? 'in_process_teammate' : 'local_agent'
      agents.push({ id: agentId, description: e.description, type: e.subagentType, status: 'running', kind } as AgentInfo)
    }
    if (listed === undefined && agents.length > 0 && e.workflow === undefined) agents.at(-1)!.model = e.model ?? 'claude-opus-5-5'
    return { model: e.model ?? 'claude-opus-5-5', agentId }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('agent.report', (_, e) => {
    const listed = agents.find(a => a.id === e.agentId)
    if (listed !== undefined) listed.status = 'completed'
    return { text: 'done' }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    drawn.text = ('text' in e.props && e.props.text) || ''

    return <Text>{drawn.text.replace(/\x1b\[[0-9;]*m/g, '')}</Text>
  })
  return { ids, store, agents, drawn }
}

// What the status line reads now, the command's output `ccstatusline` among it.
async function line($: Engine, text: string | null = 'ccstatusline', columns = 120, maxRows = 5) {
  const ui = await $.ui.mount({
    plugin: 'session-counters',
    component: 'StatusLine',
    surface: 'terminal',
    props: { text, isManaged: false, isWorking: false, maxRows, columns },
  })
  const shown = (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()
  return shown
}

const counts = (compactions: number, running: number, spawned: number, models?: string) =>
  `ccstatusline · Compactions: ${compactions} · Subagents: ${running} running / ${spawned} spawned${models === undefined ? '' : ` · Models: ${models}`}`

test('the status line ends in the counts at 0 at start, with no warning sign or name', async ($, on) => {
  engine(on)

  await $.session.start(START)

  expect(await line($)).toBe(counts(0, 0, 0))
})

test('with no status line command, the counts stand alone', async ($, on) => {
  engine(on)

  await $.session.start(START)

  expect(await line($, null)).toBe('Compactions: 0 · Subagents: 0 running / 0 spawned')
})

test('the mod\'s part is dim of its own with bold yellow numbers, after a command\'s output that ends in a reset', async ($, on) => {
  const { drawn } = engine(on)

  await $.session.start(START)
  await line($, 'ccstatusline\x1b[0m')

  const n = '\x1b[22;1;33m0\x1b[22;39;2m'
  expect(drawn.text).toBe(
    `ccstatusline\x1b[0m\x1b[2m · Compactions: ${n} · Subagents: ${n} running / ${n} spawned\x1b[22m`,
  )
})

test('a compaction that stands makes it 1, kept in the store under the session id', async ($, on) => {
  const { store } = engine(on)
  on('session.compact', () => ({ messages: MESSAGES }))

  await $.session.start(START)
  await $.session.compact({ trigger: 'manual', messages: MESSAGES })
  expect(await line($)).toBe(counts(1, 0, 0))

  await $.session.compact({ trigger: 'auto', messages: MESSAGES })
  expect(await line($)).toBe(counts(2, 0, 0))
  expect(store.get('count:s1')).toBe(2)
})

test('a skipped compaction leaves it unchanged', async ($, on) => {
  engine(on)
  on('session.compact', () => ({ skip: 'blocked by a PreCompact hook' }))

  await $.session.start(START)
  await $.session.compact({ trigger: 'manual', messages: MESSAGES })

  expect(await line($)).toBe(counts(0, 0, 0))
})

test('a precompute and a subagent compaction are not counted', async ($, on) => {
  engine(on)
  on('session.compact', () => ({ messages: MESSAGES }))

  await $.session.start(START)
  await $.session.compact({ trigger: 'precompute', messages: MESSAGES })
  await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: MESSAGES })

  expect(await line($)).toBe(counts(0, 0, 0))
})

test('a subagent counts as running until it reports, and as spawned for good', async ($, on) => {
  const { store } = engine(on)

  await $.session.start(START)
  await $.agent.spawn(SPAWN)
  await $.agent.spawn(SPAWN)
  expect(await line($)).toBe(counts(0, 2, 2, '2 Opus (2 running)'))

  await $.agent.report(report('a1'))
  expect(await line($)).toBe(counts(0, 1, 2, '2 Opus (1 running)'))
  expect(store.get('spawned:s1')).toBe(2)
})

test('subagents spawned at once are all counted', async ($, on) => {
  const { store } = engine(on)

  await $.session.start(START)
  await Promise.all([$.agent.spawn(SPAWN), $.agent.spawn(SPAWN), $.agent.spawn(SPAWN)])

  expect(await line($)).toBe(counts(0, 3, 3, '3 Opus (3 running)'))
  expect(store.get('spawned:s1')).toBe(3)
})

test('a subagent that reports while its spawn is still being counted is not left running', async ($, on) => {
  engine(on, {}, { beforeSet: async () => void (await $.agent.report(report('a1'))) })

  await $.session.start(START)
  await $.agent.spawn(SPAWN)

  expect(await line($)).toBe(counts(0, 0, 1, '1 Opus'))
})

test('a resumed subagent runs again but is not spawned again', async ($, on) => {
  engine(on)

  await $.session.start(START)
  await $.agent.spawn(SPAWN)
  await $.agent.report(report('a1'))
  await $.agent.spawn({ ...SPAWN, resume: { agentId: 'a1' } })
  expect(await line($)).toBe(counts(0, 1, 1, '1 Opus (1 running)'))

  await $.agent.spawn({ ...SPAWN, resume: { agentId: 'a1' } })
  expect(await line($)).toBe(counts(0, 1, 1, '1 Opus (1 running)'))
})

test('a teammate and a workflow agent count as spawned only', async ($, on) => {
  engine(on)

  await $.session.start(START)
  await $.agent.spawn({ ...SPAWN, isTeammate: true, name: 'scout' })
  await $.agent.spawn({ ...SPAWN, workflow: { runId: 'wf_1', agentIndex: 1 } })

  expect(await line($)).toBe(counts(0, 0, 2, '2 Opus'))
})

test('a refused spawn is not counted', async ($, on) => {
  engine(on, {}, { refuseSpawns: true })

  await $.session.start(START)
  await $.agent.spawn(SPAWN)

  expect(await line($)).toBe(counts(0, 0, 0))
})

test('a subagent the engine lists as ended no longer runs, with no report', async ($, on) => {
  const { agents } = engine(on)

  await $.session.start(START)
  await $.agent.spawn(SPAWN)
  await $.agent.spawn(SPAWN)
  agents[0]!.status = 'killed'

  expect(await line($)).toBe(counts(0, 1, 2, '2 Opus (1 running)'))
})

test('a resume of the same session in a new process, or a reload, keeps its counts', async ($, on) => {
  engine(on, { 'count:s1': 3, 'spawned:s1': 5 })

  await $.session.start(START)

  expect(await line($)).toBe(counts(3, 0, 5))
})

test('a different session starts at 0', async ($, on) => {
  const { ids } = engine(on, { 'count:s1': 3, 'spawned:s1': 5 })
  ids.current = 's2'

  await $.session.start(START)

  expect(await line($)).toBe(counts(0, 0, 0))
})

test('a /resume inside the process shows the resumed session\'s counts from its first turn', async ($, on) => {
  const { ids } = engine(on, { 'count:s1': 3, 'spawned:s1': 5 })
  ids.current = 's2'

  await $.session.start(START)
  expect(await line($)).toBe(counts(0, 0, 0))

  await $.session.end({ reason: 'resume', sessionId: 's2', resume: { id: 's2' } })
  expect(await line($)).toBe('ccstatusline')

  ids.current = 's1'
  await $.turn.start({ text: 'where were we?', turnId: 't1' })
  expect(await line($)).toBe(counts(3, 0, 5))
})

test('a /clear starts the counts over and keeps the cleared session\'s', async ($, on) => {
  const { ids, store } = engine(on)
  on('session.compact', () => ({ messages: MESSAGES }))

  await $.session.start(START)
  await $.session.compact({ trigger: 'manual', messages: MESSAGES })
  await $.agent.spawn(SPAWN)
  await $.agent.report(report('a1'))
  expect(await line($)).toBe(counts(1, 0, 1, '1 Opus'))

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  expect(await line($)).toBe(counts(0, 0, 0))

  ids.current = 's2'
  await $.turn.start({ text: 'new topic', turnId: 't1' })
  expect(await line($)).toBe(counts(0, 0, 0))
  expect(store.get('count:s1')).toBe(1)
  expect(store.get('spawned:s1')).toBe(1)
})

test('a subagent\'s turn leaves the line alone', async ($, on) => {
  const { store } = engine(on, { 'count:s1': 2 })

  await $.session.start(START)
  store.set('count:s1', 9)
  await $.turn.start({ text: 'look this up', turnId: 't1', agentId: 'a1' })

  expect(await line($)).toBe(counts(2, 0, 0))
})

const CONTEXT = { windowSize: 200000 } as never

test('subagents are tallied by family, Opus first, the running ones named and red off Opus', async ($, on) => {
  const { store, drawn } = engine(on)

  await $.session.start(START)
  await $.agent.spawn(SPAWN)
  await $.agent.spawn({ ...SPAWN, model: 'claude-fable-5-2' })
  await $.agent.spawn({ ...SPAWN, model: 'claude-fable-5-2' })
  await $.agent.spawn({ ...SPAWN, model: 'claude-haiku-5-5' })
  await $.agent.report(report('a2'))
  await $.agent.report(report('a4'))

  expect(await line($, 'ccstatusline', 160)).toBe(counts(0, 2, 4, '1 Opus (1 running), 2 Fable (1 running), 1 Haiku'))
  expect(store.get('models:s1')).toEqual({ Opus: 1, Fable: 2, Haiku: 1 })
  // Opus running is yellow; a family off Opus running is red
  expect(drawn.text).toContain('Opus (\x1b[22;1;33m1 running')
  expect(drawn.text).toContain('Fable (\x1b[22;1;31m1 running')
})

test('the tally by family outlasts a restart and stays with its session', async ($, on) => {
  const { ids } = engine(on, { 'spawned:s1': 3, 'models:s1': { Fable: 2 } })

  await $.session.start(START)
  expect(await line($)).toBe(counts(0, 0, 3, '2 Fable'))

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  ids.current = 's2'
  await $.turn.start({ text: 'new topic', turnId: 't1' })
  expect(await line($)).toBe(counts(0, 0, 0))
})

test('each rate-limit window the engine measures gets a row under the line', async ($, on) => {
  const { drawn } = engine(on)
  const later = new Date(Date.now() + 3 * 86400000).toISOString()

  await $.session.start(START)
  await $.session.measure({
    context: CONTEXT,
    rateLimits: [
      { kind: 'seven_day', percentUsed: 75, resetsAt: later },
      { kind: 'five_hour', percentUsed: 10 },
    ],
    changed: ['rateLimits'],
  })
  const rows = (await line($))!.split('\n')

  expect(rows[0]).toBe(counts(0, 0, 0))
  expect(rows[1]).toBe(`Session  ${'█'.repeat(4)}${'░'.repeat(36)}   10%`)
  expect(rows[2]!.startsWith(`Week     ${'█'.repeat(30)}${'░'.repeat(10)}   75%  resets `)).toBe(true)
  // yellow below 70%, red from it on
  expect(drawn.text).toContain('\x1b[22;1;33m 10%')
  expect(drawn.text).toContain('\x1b[22;1;31m 75%')
})

test('a window is labelled, timed and emptied by its reset', () => {
  const now = new Date(2026, 11, 2, 18, 0)
  const rows = limitsOf(
    [
      { kind: 'seven_day_opus', percentUsed: 0.4, resetsAt: new Date(2026, 11, 3, 13, 0).toISOString() },
      { kind: 'five_hour', percentUsed: 10, resetsAt: new Date(2026, 11, 2, 23, 10).toISOString() },
      { kind: 'seven_day', percentUsed: 21, resetsAt: new Date(2026, 11, 2, 17, 0).toISOString() },
    ],
    now,
  )

  expect(rows).toEqual([
    `Session         ${'█'.repeat(4)}${'░'.repeat(36)}   10%  resets 23:10`,
    `Week            ${'░'.repeat(40)}  has reset`,
    `seven day opus  █${'░'.repeat(39)}    0%  resets Thu 13:00`,
  ])
})

test('in a narrow terminal the counts move to rows of their own, each kept whole', () => {
  const parts = ['Compactions: 0', 'Subagents: 0 running / 0 spawned', 'Models: 3 Fable (1 running)']

  expect(fitOf('152.3k (15%)', parts, 118)).toEqual([`152.3k (15%) · ${parts.join(' · ')}`])
  expect(fitOf('152.3k (15%)', parts, 64)).toEqual([
    '152.3k (15%) · Compactions: 0 · Subagents: 0 running / 0 spawned',
    'Models: 3 Fable (1 running)',
  ])
  expect(fitOf('152.3k (15%)', parts, 40)).toEqual([
    '152.3k (15%) · Compactions: 0',
    'Subagents: 0 running / 0 spawned',
    'Models: 3 Fable (1 running)',
  ])
  // a command's colours take no cells, and its earlier rows are left alone
  expect(fitOf('main\n\x1b[1;33m152.3k\x1b[0m', parts.slice(0, 1), 23)).toEqual([
    'main',
    '\x1b[1;33m152.3k\x1b[0m · Compactions: 0',
  ])
  expect(fitOf('', parts.slice(0, 2), 80)).toEqual(['Compactions: 0 · Subagents: 0 running / 0 spawned'])
})

test('the bars shorten alike until the longest row fits, and no further than 8 cells', () => {
  const now = new Date(2026, 11, 2, 18, 0)
  const windows = [
    { kind: 'five_hour', percentUsed: 50, resetsAt: new Date(2026, 11, 2, 23, 10).toISOString() },
    { kind: 'seven_day', percentUsed: 25, resetsAt: new Date(2026, 11, 3, 13, 0).toISOString() },
  ]
  const plain = (text: string) => text

  const rows = limitsOf(windows, now, plain, 64)
  expect(rows).toEqual([
    `Session  ${'█'.repeat(16)}${'░'.repeat(15)}   50%  resets 23:10`,
    `Week     ${'█'.repeat(8)}${'░'.repeat(23)}   25%  resets Thu 13:00`,
  ])
  expect(Math.max(...rows.map(r => r.length))).toBe(64)
  expect(limitsOf(windows, now, plain, 20)[0]).toBe(`Session  ${'█'.repeat(4)}${'░'.repeat(4)}   50%  resets 23:10`)
})

test('a narrow status line breaks before the counts and draws shorter bars', async ($, on) => {
  engine(on)

  await $.session.start(START)
  await $.session.measure({
    context: CONTEXT,
    rateLimits: [{ kind: 'five_hour', percentUsed: 50 }],
    changed: ['rateLimits'],
  })

  expect((await line($, 'ccstatusline', 40))!.split('\n')).toEqual([
    'ccstatusline · Compactions: 0',
    'Subagents: 0 running / 0 spawned',
    `Session  ${'█'.repeat(12)}${'░'.repeat(11)}   50%`,
    ' ',
  ])
})

test('a blank row sits under the bars where a row is to spare, and none without bars', async ($, on) => {
  engine(on)

  await $.session.start(START)
  expect((await line($))!.split('\n')).toEqual([counts(0, 0, 0)])

  await $.session.measure({
    context: CONTEXT,
    rateLimits: [
      { kind: 'five_hour', percentUsed: 50 },
      { kind: 'seven_day', percentUsed: 25 },
    ],
    changed: ['rateLimits'],
  })
  expect((await line($))!.split('\n').at(-1)).toBe(' ')
  expect((await line($, 'ccstatusline', 120, 3))!.split('\n').at(-1)!.startsWith('Week')).toBe(true)
})

test('the counts take only the rows the bars leave under the engine\'s cut', async ($, on) => {
  engine(on)

  await $.session.start(START)
  await $.session.measure({
    context: CONTEXT,
    rateLimits: [
      { kind: 'five_hour', percentUsed: 50 },
      { kind: 'seven_day', percentUsed: 25 },
      { kind: 'seven_day_opus', percentUsed: 5 },
    ],
    changed: ['rateLimits'],
  })
  const rows = (await line($, 'ccstatusline', 40, 4))!.split('\n')

  expect(rows.length).toBe(4)
  expect(rows[0]).toBe('ccstatusline · Compactions: 0 · Subagents: 0 running / 0 spawned')
  expect(rows.slice(1).map(r => r.split(' ')[0])).toEqual(['Session', 'Week', 'seven'])
})

test('a wide character takes two cells, and an empty last row takes no separator', () => {
  expect(widthOf('\x1b[1;33m⚡ 主\x1b[0m')).toBe(5)
  expect(fitOf('⚡⚡⚡⚡⚡⚡', ['Compactions: 0'], 24)).toEqual(['⚡⚡⚡⚡⚡⚡', 'Compactions: 0'])
  expect(fitOf('main\n', ['Compactions: 0'], 80)).toEqual(['main', 'Compactions: 0'])
})

test('a model or window name from outside reaches the line without control characters', async () => {
  expect(familyOf('\x1b]0;x\x07evil\x1b[2J')).toBe(']0;xevil[2J')
  expect(familyOf('claude-opus-5-5')).toBe('Opus')
  const [row] = limitsOf([{ kind: 'odd\x1b[31m_window', percentUsed: 10 }], new Date(2000, 0, 1))
  expect(row!.includes('\x1b')).toBe(false)
  expect(row!.startsWith('odd[31m window')).toBe(true)
})
