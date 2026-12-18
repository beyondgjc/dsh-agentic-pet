/**
 * The pet driver: converges in-process DSH events into pet control
 * operations. This is the DSH-knowledge half of the §7.2 split — the pet
 * surface keeps shrinking toward a dumb display while everything that
 * understands the runtime's vocabulary lives here. v1 drives semantic state;
 * interaction waterfalls move over with the WS path's retirement.
 * @module dsh-agentic-pet/driver
 */
import type { Context } from '@deepseek-ai/cordis';
import { type VoiceAttachState, type VoiceBindingFailure, type VoiceBindingSnapshot, type VoiceBindingView } from './binding.ts';
import { type InnerVoiceStore, type PetMessage, type WakePlan } from './inner-voice.ts';
import { type PresenceCounts } from './presence.ts';
import { type PetService } from './service.ts';
declare module '@deepseek-ai/cordis' {
    interface Events {
        'api-session/status'(sessionId: string, running: boolean): void;
        'api-session/activity'(sessionId: string, updatedAt: number): void;
        'api-session/error'(sessionId: string, message: string): void;
        'api-session/removed'(sessionId: string): void;
        'pet-settings/changed'(): void;
        'pet-binding/failed'(payload: {
            petId: string;
            sessionId: string;
            errorCode: string;
            expectedCwd: string;
            actualCwd: string | null;
            at: number;
        }): void;
        'pet-binding/armed'(payload: {
            petId: string;
            sessionId: string;
            at: number;
        }): void;
        'pet-binding/rebound'(payload: {
            petId: string;
            fromSessionId: string;
            toSessionId: string | null;
            at: number;
        }): void;
        'approval/request'(request: {
            toolName?: string;
            reason?: string;
            displayReason?: {
                readonly en?: string;
                readonly [locale: string]: string | undefined;
            };
            signal?: AbortSignal;
            /** Host-side correlation (the asking controller's agent identity).
             * Read defensively — the ledger records null when absent. */
            agent?: {
                id?: unknown;
            };
        }, next: () => Promise<unknown>): Promise<unknown>;
        'user-questions/request'(request: {
            questions: Array<{
                id: string;
                question: unknown;
                detail?: unknown;
                header?: unknown;
                options?: Array<{
                    label: unknown;
                    description?: unknown;
                }>;
                multiSelect?: boolean;
            }>;
            signal?: AbortSignal;
            /** Host-side correlation — see approval/request. */
            agent?: {
                id?: unknown;
            };
        }, next: () => Promise<unknown>): Promise<unknown>;
    }
}
export declare const MOOD_IDS: readonly ["neutral", "happy", "excited", "calm", "focused", "sleepy", "sad", "angry", "shy", "curious"];
export declare function normalizeMoodInput(raw: unknown): string | undefined;
/** Local-time log stamp: the driver log is the user's primary debugging
 * tool, so timestamps show the USER's wall clock, not UTC (toISOString's Z
 * form read 8h off and cost a confusion round). Sortable, zero-padded. */
export declare const logStamp: () => string;
/** The interaction race core, extracted pure for tests. First VALID answer
 * wins — and an arm that settles with no answer (offline / HTTP error /
 * abort) or an invalid one only REMOVES ITSELF from the race. The old shape
 * collapsed the whole race on the first such arm and fell back to waiting
 * on the web alone: with two pets, A going offline made B's later valid
 * click unreadable, so the request hung until the web card answered
 * (the 2026-11-23 review's multi-pet approval bug). The web still wins the
 * moment it settles; only when EVERY pet arm is exhausted does the chain
 * become the sole waiter. */
export type RaceOutcome<P> = {
    from: 'pet';
    pet: P;
    answer: unknown;
} | {
    from: 'web';
    value: unknown;
    error: unknown;
} | {
    from: 'chain';
    value: unknown;
    losses: string[];
};
export declare function racePetArms<P>(arms: Array<{
    pet: P;
    promise: Promise<{
        answer?: unknown;
    } | undefined>;
}>, chain: Promise<unknown>, accept: (answer: unknown) => boolean): Promise<RaceOutcome<P>>;
/** pet_leave_letter's core, extracted for tests. The daily quota, the letter
 * archive and the delivery must correspond: the old order burned the day's
 * quota BEFORE the /say and only archived AFTER it — a transient failure
 * left no stored letter AND no way to retry the same day. Now the letter is
 * archived first as PENDING (its stable id is the `at` the read receipt
 * matches), and a later call redelivers the SAME letter instead of writing
 * a new one. */
export declare function leaveLetterCore(home: string, petId: string, text: string, deliver: (text: string, letterAt: number) => Promise<unknown>): Promise<{
    ok: boolean;
    redelivered: boolean;
    archived: number;
    note: string;
}>;
/**
 * Structural face of the host's session-controller service the inner voice
 * needs (`ctx.get('sessionController')`; @Remote('create'/'prompt'/'rename')).
 * Declared locally for the same compilation-face-isolation reason as the
 * api-session events below — this bundle must not pull the controller's
 * transitive source graph into its types.
 */
interface SessionControllerFace {
    create(request: {
        sessionId?: string;
        agentPreset?: string;
        cwd?: string;
    }): Promise<{
        sessionId: string;
    }>;
    prompt(request: {
        requestId: string;
        sessionId: string;
        mode: 'queue' | 'steer';
        content: ReadonlyArray<{
            type: 'text';
            text: string;
        }>;
    }, signal: AbortSignal): Promise<unknown>;
    rename(request: {
        sessionId: string;
        title: string;
    }): Promise<unknown>;
}
/**
 * The composition root across the Cordis 4.0→4.2 split: dsh 0.3 ships Cordis
 * 4.2 where `ctx.root` is gone (reading it throws `cannot get property "root"
 * without inject`) and the root is published only under
 * `Symbol.for('cordis.root')`; older hosts still carry the `root` property.
 * Reading `ctx.root` on 4.2 throws rather than returning undefined, hence the
 * per-probe try/catch.
 */
export declare function resolveRootContext(ctx: Context): Context | undefined;
/**
 * The inner-voice runtime (docs/inner-voice.md): EVERY piece of module-level
 * voice/presence state in ONE constructed object (the 2026-11-23 review's
 * runtime-object cut). Module-level because two registration seams share it:
 * installPetDriver fills and drives it, while registerPetTools (the pet
 * preset's own row, a different fiber) reads the owner map in resolveTarget,
 * reports pet_say arrivals, schedules wakes and drains the inbox. A
 * re-install REBINDS the module binding to a fresh object — assignment, not
 * mutation, so no stale entry from a previous driver generation can survive.
 */
export interface VoiceRuntime {
    /** sessionId → petId. The authority on who may speak/act as whom. */
    owners: Map<string, string>;
    /** petId → epoch ms: the pending-turn lock (no stacked turns). */
    pendingUntil: Map<string, number>;
    /** petId → epoch ms of the last pet_say arrival (stall bookkeeping). */
    lastSpokeAt: Map<string, number>;
    /** petId → epoch ms of the last touch reply. */
    lastTouchReplyAt: Map<string, number>;
    /** petId → epoch ms of the next world-clock wake (±jitter). */
    nextWakeAt: Map<string, number>;
    /** Model-authored wake plans (pet_schedule_wake): per-pet one-shot self
     * alarms, write-through mirror of pet-wake-plans.json. */
    wakePlans: Map<string, WakePlan[]>;
    /** Pet-to-pet inbox (pet_say audience): per-pet unread messages,
     * write-through mirror of pet-messages.json. */
    petMessages: Map<string, PetMessage[]>;
    /** Cross-pet rate limit: per from→to pair's recent send timestamps — a
     * throttle, not an audit record (in-memory, resets on restart). */
    crossPetLog: Map<string, number[]>;
    /** Tool-plane → wake-machinery bridge: the overdue-schedule immediate
     * catch-up fire; set at install, absent until then (the schedule tool
     * degrades to storing the plan for the next sweep tick). */
    selfWakeSender: ((petId: string, plan: WakePlan) => void) | undefined;
    /** Same bridge for cross-pet immediate delivery (pet_say audience):
     * prompts the TARGET pet's session right away; returns whether admitted. */
    crossPetDeliverer: ((petId: string, prompt: string) => Promise<boolean>) | undefined;
    /** Boot-greeting latch: one hello per driver install. */
    greetedOnce: Set<string>;
    /** Per-boot base-injection latch (user decision 2026-11-11): the FIRST
     * admitted wake per pet carries the base blocks (ledger line + journal +
     * epochs); later wakes omit them — the session history holds the copy. A
     * prompt rejected by the gates does NOT consume the slot. */
    baseInjected: Set<string>;
    /** Custom display names (petId → label, pet-settings.json `names`),
     * surfaced to the model (pet_state) and the prompts' name lines. */
    names: Map<string, string>;
    /** The most recent UNANSWERED prompt per pet: a retire re-submits it into
     * the fresh session — a retire must not swallow the user's words. */
    lastPrompt: Map<string, {
        text: string;
        userDriven: boolean;
    }>;
    /** Manually bound sessions (petId → sessionId, innerVoice.boundSessions):
     * highest priority, never created/renamed/retired by the driver. */
    boundSessions: Map<string, string>;
    /** The wake sweep's pending timeout (self re-arming; disposal clears it). */
    wakeTimer: {
        timer: ReturnType<typeof setTimeout> | undefined;
    };
    /** The durable petId→sessionId store (rebuilt from disk at install). */
    store: InnerVoiceStore;
    /** The host's SessionController (absent = the inner voice stays off). */
    controller: SessionControllerFace | undefined;
    /** The bound session's latest activity: the wake prompt's "user is busy
     * working" fact (read outside installPetDriver's closure by triggerWake). */
    userActivityAt: number | undefined;
    /** Last reconciled binding facts per pet — `owners` owns the authority
     * (armed), this owns the WHY (configured vs effective, preset, attach). */
    bindingStates: Map<string, VoiceBindingInternal>;
    /** Recent binding failures (the settings page's diagnostics feed). */
    bindingFailures: VoiceBindingFailure[];
    /** Resolves once the boot binding reconciliation has run. */
    bindingsReady: Promise<void>;
    /** Pet ids discovered by the sweep (registry + pet directories) — ids are
     * DISCOVERED, never assumed: a hardcoded list goes stale the moment a new
     * instance appears. */
    knownPetIds: Set<string>;
    /** Per-pet presence state (counts vs baseline; presence.ts semantics). */
    presencePets: Map<string, PresencePetState>;
    /** Pets with a presence refresh already in flight. */
    presencePending: Set<string>;
    /** The user's latest activity (idle-theater's busy gate). */
    presenceLastUserActivityAt: number | undefined;
    /** Whether the persisted presence state has been loaded this install. */
    presenceLoaded: boolean;
    /** Activity timestamp seen before the persisted load answered. */
    presenceActivityBeforeLoad: number | undefined;
    /** Debounced presence persist timer. */
    presencePersistTimer: ReturnType<typeof setTimeout> | undefined;
}
export declare function createVoiceRuntime(): VoiceRuntime;
/** Eval harness seam (2026-11-17): the tool-call eval drives registerPetTools
 * outside the host and needs to classify sessions as pet-owned and pre-seed
 * the in-memory inbox/plan state the tools read — without booting
 * installPetDriver. This hands the eval the ACTIVE runtime's maps,
 * read/write (key names kept for the harness's existing call sites). Never
 * used by production code paths. */
export declare function petEvalSeam(): {
    voiceOwners: Map<string, string>;
    voicePetMessages: Map<string, PetMessage[]>;
    voiceWakePlans: Map<string, WakePlan[]>;
    crossPetLog: Map<string, number[]>;
};
/** Last reconciled binding facts per pet. `voiceRt.owners` still owns the
 * authority (armed); this map owns the WHY (configured vs effective, preset,
 * attach result) so pet_state and the settings page can explain it. */
interface VoiceBindingInternal {
    configuredSessionId?: string;
    effectiveSessionId?: string;
    storeSessionId?: string;
    source: 'boundSessions' | 'innerVoiceStore' | 'none';
    usable: boolean;
    fallback?: boolean;
    preset?: string;
    cwd?: string;
    armedAt?: number;
    attach: VoiceAttachState | null;
    lastError?: string;
}
interface PresencePetState {
    counts: PresenceCounts;
    baseline: PresenceCounts;
    baselineAt: number;
}
/** Export for the settings page: the live snapshot, no file round-trip. */
export declare function voiceBindingSnapshot(): VoiceBindingSnapshot;
export interface PetDriverControl {
    bindingSnapshot(): VoiceBindingSnapshot;
    testBinding(petId: string): Promise<{
        ok: boolean;
        petId: string;
        sessionId: string | null;
        binding: VoiceBindingView;
    }>;
    /** Re-run the known-pet-id sweep immediately (a summon/dismiss just
     * changed the instance set; the 60s cadence would lag behind). */
    refreshPetIds(): Promise<void>;
    /** 销毁前置（destroyInstance 调用）：把 petId 从全部内存账里遗忘并按新
     * 状态重写持久层——否则下一次 save 会把刚删掉的宠物目录原样写回来。
     * 只清账，不碰文件（文件由 destroyPetData 删）。 */
    forgetPet(petId: string): Promise<void>;
}
export declare function installPetDriver(ctx: Context, home: string, pet: PetService): PetDriverControl;
/**
 * The model-expression layer: three thin tools over the pet's control
 * interface (§6 — accurate state stays program-driven; these carry only the
 * model's expressive intent). Registered only when a tools service is
 * mounted; a missing pet answers with a clear string the model can relay.
 * @param ctx - plugin context inside the runtime.
 * @param home - the dsh home holding the pet control manifest.
 */
export declare function registerPetTools(ctx: Context, home: string, pet: PetService): void;
export {};
//# sourceMappingURL=driver.d.ts.map