/** What the status line shows; null while a /resume waits for its first turn. */
export type Counts = {
  compactions: number
  /** Every subagent started in this session so far, the running ones among them. */
  spawned: number
}

/** Subagents spawned, by model family (`Opus`, `Fable`, `Sonnet`, `Haiku`). */
export type Models = Record<string, number>

/** One rate-limit window as the engine reports it (`SessionRateLimit`). */
export type Limit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-counters': { counts: Counts | null; models: Models | null; limits: Limit[] | null }
  }
}
