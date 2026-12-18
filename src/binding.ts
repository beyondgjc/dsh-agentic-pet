/**
 * Binding facts shared by the driver and the settings page: preset
 * validation, attach-failure classification, path containment, and the
 * public diagnostics shape. Pure functions only — the mutable owner map
 * stays in the driver.
 * @module dsh-agentic-pet/binding
 */

/** Presets that mount the pet tool row (`pet-tools`). */
export const PET_PRESET_IDS: ReadonlySet<string> = new Set([
  'whale598',
  'whale598-standard',
  'whale598-custom-1',
  'whale598-custom-2',
  'pet-inner-voice',
  'pet',
])

/** Display names for the preset ids, settings page and validation copy. The
 * custom ids are placeholder-named (自定义1/2) until the user renames them —
 * ids are sticky (creation-time session metadata), display names are free. */
export const PET_PRESET_LABELS: Readonly<Record<string, string>> = {
  whale598: '精简（仅表达）',
  'whale598-standard': '普通（含工作工具）',
  'whale598-custom-1': '自定义1',
  'whale598-custom-2': '自定义2',
}

export function isPetPreset(preset: string | undefined | null): boolean {
  if (preset === undefined || preset === null || preset === '') return false
  return PET_PRESET_IDS.has(preset)
}

export type VoiceAttachErrorCode =
  | 'none'
  | 'cwd-mismatch'
  | 'registry-missing'
  | 'session-archived'
  | 'session-missing'
  | 'session-occupied'
  | 'preset-mismatch'
  | 'attach-failed'

export interface VoiceAttachState {
  ok: boolean
  errorCode: VoiceAttachErrorCode
  error: string | null
  expectedCwd: string
  actualCwd: string | null
  at: number
}

export interface VoiceBindingView {
  source: 'boundSessions' | 'innerVoiceStore' | 'none'
  configuredSessionId: string | null
  expectedSessionId: string | null
  effectiveSessionId: string | null
  storeSessionId: string | null
  usable: boolean
  /** The CURRENT preset (live projection or projection cache), not the
   * session header's creation-time value. */
  preset: string | null
  presetWarning: boolean
  cwd: string | null
  lastError: string | null
  armed: boolean
  armedAt: number | null
  attach: VoiceAttachState | null
  owners: string[]
  staleOwners: string[]
}

export interface VoiceBindingFailure {
  at: number
  petId: string
  sessionId: string
  errorCode: VoiceAttachErrorCode
  error: string
  expectedCwd: string
  actualCwd: string | null
}

export interface VoiceBindingSnapshot {
  updatedAt: number
  pets: Record<string, VoiceBindingView>
  failures: VoiceBindingFailure[]
}

export interface SessionHeaderInfo {
  id?: string
  agentPreset?: string
  cwd?: string
  title?: string
}

/** Structural face of the host's live Session store (`ctx.get('sessions')`).
 * `get()` only sees LIVE sessions; a stored-but-not-open binding is found
 * through {@link SessionPersistenceFace} instead. */
export interface SessionStoreFace {
  get(sessionId: string): { header?: SessionHeaderInfo } | undefined
}

/** Structural face of the host's session persistence listing. */
export interface SessionPersistenceFace {
  list(options?: unknown): Promise<readonly { header?: SessionHeaderInfo }[]>
}

/** Structural face of the host's preset registry. `presetForSession` reads
 * the session's committed `agent-preset/selected` projection — the current
 * mode, unlike the immutable creation-time header field. */
export interface AgentPresetFace {
  presetForSession(session: unknown): string | null
}

/** Structural face of the zero-I/O projection cache, used to read the
 * current preset of a stored-but-not-open session. dsh 0.3 removed the cache's
 * own `cachedSnapshot` face in favour of {@link SessionProjectionsFace}. */
export interface SessionProjectionCacheFace {
  cachedSnapshot(meta: unknown): { values?: { agentPreset?: unknown } } | undefined
}

/** Structural face of the host's `sessionProjections` service (dsh 0.3+): the
 * zero-I/O cache read that replaced `sessionProjectionCache.cachedSnapshot`. */
export interface SessionProjectionsFace {
  getProjectionsFromCache(
    header: unknown,
    keys?: unknown,
    options?: { readonly acceptLowerFormatVersion?: boolean },
  ): { values?: { agentPreset?: unknown } } | undefined
}

/** Read a stored session's current `agentPreset` from the host's projection
 * cache across the dsh 0.2→0.3 split: 0.3 removed
 * `sessionProjectionCache.cachedSnapshot(header)` and serves the same zero-I/O
 * read through `sessionProjections.getProjectionsFromCache(header, undefined,
 * { acceptLowerFormatVersion: true })`. Unknown stays undefined, never throws. */
export function readCachedAgentPreset(
  getService: (name: string) => unknown,
  header: unknown,
): string | undefined {
  try {
    const projections = getService('sessionProjections') as SessionProjectionsFace | undefined
    if (typeof projections?.getProjectionsFromCache === 'function') {
      const preset = projections.getProjectionsFromCache(header, undefined, { acceptLowerFormatVersion: true })?.values?.agentPreset
      return typeof preset === 'string' && preset !== '' ? preset : undefined
    }
    const cache = getService('sessionProjectionCache') as SessionProjectionCacheFace | undefined
    const preset = cache?.cachedSnapshot(header)?.values?.agentPreset
    return typeof preset === 'string' && preset !== '' ? preset : undefined
  } catch {
    return undefined
  }
}

/** Parse the host's attachSession rejection into a stable code. The cwd is
 * the only field worth surfacing verbatim; everything else is a category. */
export function classifyAttachFailure(message: string): {
  errorCode: VoiceAttachErrorCode
  actualCwd: string | null
} {
  const cwd = /its cwd resolves to '([^']+)'/.exec(message)
  if (cwd !== null) return { errorCode: 'cwd-mismatch', actualCwd: cwd[1] ?? null }
  if (/no such session/i.test(message)) return { errorCode: 'session-missing', actualCwd: null }
  if (/carries no cwd|does not resolve|not a directory/i.test(message)) {
    return { errorCode: 'attach-failed', actualCwd: null }
  }
  return { errorCode: 'attach-failed', actualCwd: null }
}

/** Whether this settings patch actually edits the electron binding. Unrelated
 * saves must not be hard-rejected because an EXISTING binding is invalid. */
export function patchTouchesElectronBinding(patch: Record<string, unknown>): boolean {
  const inner = patch.innerVoice
  if (typeof inner !== 'object' || inner === null) return false
  const bound = (inner as Record<string, unknown>).boundSessions
  if (typeof bound !== 'object' || bound === null) return false
  return Object.prototype.hasOwnProperty.call(bound, 'electron')
}

/** The host attaches a session only when its cwd IS the workspace path
 * (canonical equality), not a descendant. */
export function isPetWorkspace(cwd: string | undefined | null, root: string): boolean {
  if (cwd === undefined || cwd === null || cwd === '') return false
  const normalize = (value: string): string =>
    value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return normalize(cwd) === normalize(root)
}

/** The collision guard for manually bound sessions: one session is exactly
 * one pet's brain (`voiceOwners` is sessionId → petId, so a second claimant
 * would hijack the mapping). Returns the OTHER petId currently holding
 * `sessionId` — via its configured binding or its durable store entry — or
 * undefined when the session is free for `selfPetId`. */
export function sessionOccupiedBy(
  sessionId: string,
  selfPetId: string,
  boundSessions: Record<string, string>,
  storeSessions: Record<string, { sessionId?: string }>,
): string | undefined {
  for (const [petId, bound] of Object.entries(boundSessions)) {
    if (petId !== selfPetId && bound === sessionId) return petId
  }
  for (const [petId, entry] of Object.entries(storeSessions)) {
    if (petId !== selfPetId && entry?.sessionId === sessionId) return petId
  }
  return undefined
}

/** The machine token for an occupied-session refusal (one spelling for the
 * reconcile error, the test answer, and the client's prefix parse). */
export function sessionOccupiedTag(occupiedBy: string): string {
  return `session-occupied-by:${occupiedBy}`
}
