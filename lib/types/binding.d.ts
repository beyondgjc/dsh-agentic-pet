/**
 * Binding facts shared by the driver and the settings page: preset
 * validation, attach-failure classification, path containment, and the
 * public diagnostics shape. Pure functions only — the mutable owner map
 * stays in the driver.
 * @module dsh-agentic-pet/binding
 */
/** Presets that mount the pet tool row (`pet-tools`). */
export declare const PET_PRESET_IDS: ReadonlySet<string>;
/** Display names for the preset ids, settings page and validation copy. The
 * custom ids are placeholder-named (自定义1/2) until the user renames them —
 * ids are sticky (creation-time session metadata), display names are free. */
export declare const PET_PRESET_LABELS: Readonly<Record<string, string>>;
export declare function isPetPreset(preset: string | undefined | null): boolean;
export type VoiceAttachErrorCode = 'none' | 'cwd-mismatch' | 'registry-missing' | 'session-archived' | 'session-missing' | 'session-occupied' | 'preset-mismatch' | 'attach-failed';
export interface VoiceAttachState {
    ok: boolean;
    errorCode: VoiceAttachErrorCode;
    error: string | null;
    expectedCwd: string;
    actualCwd: string | null;
    at: number;
}
export interface VoiceBindingView {
    source: 'boundSessions' | 'innerVoiceStore' | 'none';
    configuredSessionId: string | null;
    expectedSessionId: string | null;
    effectiveSessionId: string | null;
    storeSessionId: string | null;
    usable: boolean;
    /** The CURRENT preset (live projection or projection cache), not the
     * session header's creation-time value. */
    preset: string | null;
    presetWarning: boolean;
    cwd: string | null;
    lastError: string | null;
    armed: boolean;
    armedAt: number | null;
    attach: VoiceAttachState | null;
    owners: string[];
    staleOwners: string[];
}
export interface VoiceBindingFailure {
    at: number;
    petId: string;
    sessionId: string;
    errorCode: VoiceAttachErrorCode;
    error: string;
    expectedCwd: string;
    actualCwd: string | null;
}
export interface VoiceBindingSnapshot {
    updatedAt: number;
    pets: Record<string, VoiceBindingView>;
    failures: VoiceBindingFailure[];
}
export interface SessionHeaderInfo {
    id?: string;
    agentPreset?: string;
    cwd?: string;
    title?: string;
}
/** Structural face of the host's live Session store (`ctx.get('sessions')`).
 * `get()` only sees LIVE sessions; a stored-but-not-open binding is found
 * through {@link SessionPersistenceFace} instead. */
export interface SessionStoreFace {
    get(sessionId: string): {
        header?: SessionHeaderInfo;
    } | undefined;
}
/** Structural face of the host's session persistence listing. */
export interface SessionPersistenceFace {
    list(options?: unknown): Promise<readonly {
        header?: SessionHeaderInfo;
    }[]>;
}
/** Structural face of the host's preset registry. `presetForSession` reads
 * the session's committed `agent-preset/selected` projection — the current
 * mode, unlike the immutable creation-time header field. */
export interface AgentPresetFace {
    presetForSession(session: unknown): string | null;
}
/** Structural face of the zero-I/O projection cache, used to read the
 * current preset of a stored-but-not-open session. dsh 0.3 removed the cache's
 * own `cachedSnapshot` face in favour of {@link SessionProjectionsFace}. */
export interface SessionProjectionCacheFace {
    cachedSnapshot(meta: unknown): {
        values?: {
            agentPreset?: unknown;
        };
    } | undefined;
}
/** Structural face of the host's `sessionProjections` service (dsh 0.3+): the
 * zero-I/O cache read that replaced `sessionProjectionCache.cachedSnapshot`. */
export interface SessionProjectionsFace {
    getProjectionsFromCache(header: unknown, keys?: unknown, options?: {
        readonly acceptLowerFormatVersion?: boolean;
    }): {
        values?: {
            agentPreset?: unknown;
        };
    } | undefined;
}
/** Read a stored session's current `agentPreset` from the host's projection
 * cache across the dsh 0.2→0.3 split: 0.3 removed
 * `sessionProjectionCache.cachedSnapshot(header)` and serves the same zero-I/O
 * read through `sessionProjections.getProjectionsFromCache(header, undefined,
 * { acceptLowerFormatVersion: true })`. Unknown stays undefined, never throws. */
export declare function readCachedAgentPreset(getService: (name: string) => unknown, header: unknown): string | undefined;
/** Parse the host's attachSession rejection into a stable code. The cwd is
 * the only field worth surfacing verbatim; everything else is a category. */
export declare function classifyAttachFailure(message: string): {
    errorCode: VoiceAttachErrorCode;
    actualCwd: string | null;
};
/** Whether this settings patch actually edits the electron binding. Unrelated
 * saves must not be hard-rejected because an EXISTING binding is invalid. */
export declare function patchTouchesElectronBinding(patch: Record<string, unknown>): boolean;
/** The host attaches a session only when its cwd IS the workspace path
 * (canonical equality), not a descendant. */
export declare function isPetWorkspace(cwd: string | undefined | null, root: string): boolean;
/** The collision guard for manually bound sessions: one session is exactly
 * one pet's brain (`voiceOwners` is sessionId → petId, so a second claimant
 * would hijack the mapping). Returns the OTHER petId currently holding
 * `sessionId` — via its configured binding or its durable store entry — or
 * undefined when the session is free for `selfPetId`. */
export declare function sessionOccupiedBy(sessionId: string, selfPetId: string, boundSessions: Record<string, string>, storeSessions: Record<string, {
    sessionId?: string;
}>): string | undefined;
/** The machine token for an occupied-session refusal (one spelling for the
 * reconcile error, the test answer, and the client's prefix parse). */
export declare function sessionOccupiedTag(occupiedBy: string): string;
//# sourceMappingURL=binding.d.ts.map