/**

 * The settings page's host half: local HTTP routes backing the desktop

 * sidebar "桌宠" page (the client half lives in ./client/pet-settings.js and

 * registers through the web GUI's slot system, per the dsh-qqbot precedent).

 * Settings persist in their own JSON file in the dsh home — the platform

 * settings service derives namespaces from profile entry config schemas,

 * which this bundle does not declare; a file keeps the surface honest.

 * Routes use the raw handler form (resource routes postdate rc.3) behind a

 * same-origin loopback fence, one registration per path with internal method

 * dispatch — the webserver throws on duplicate path registration.

 * @module dsh-agentic-pet/settings-page

 */
import type { Context } from '@deepseek-ai/cordis';
import type { SummonOutcome } from './carrier-summon.ts';
import { type PetDriverControl } from './driver.ts';
import type { PetService } from './service.ts';
/** The proactivity switches. `enabled`/`cooldownMinutes`/

 * `idleThresholdMinutes` are the upcoming v1 speech scheduler's; the

 * `idleAnimation` pair is consumed TODAY by the renderer's idle theater

 * (riding to the pet on /state pushes). */
interface ProactivitySettings {
    enabled?: boolean;
    cooldownMinutes?: number;
    idleThresholdMinutes?: number;
    idleAnimation?: boolean;
    idleAnimationGapMinutes?: number;
}
/** The inner voice (docs/inner-voice.md §9): the self-initiated expression

 * loop's config. The driver re-reads pet-settings.json fresh on every wake/

 * touch decision, so a saved patch takes effect without any push. */
interface InnerVoiceSettings {
    enabled?: boolean;
    preset?: string;
    wakeIntervalMinutes?: number;
    speakProbability?: number;
    touchReplyProbability?: number;
    touchReplyCooldownSeconds?: number;
    /** 允许模型自调（总闸，默认关）：false = pet_set_rhythm 调用即失败、表达
     * 节律四项由用户独享；true = 模型可用 pet_set_rhythm 改这份全局值（无按宠
     * 覆盖层），设置页随时改回或关闸。 */
    selfTuning?: boolean;
    /** 梦境（默认开）：静默时段每晚最多一次「做梦」回合——模型把记忆重组成
     * 梦写进本子（不出声不弹气泡）。关 = 深夜安静如常。 */
    dreaming?: boolean;
    /** 自主唤醒（pet_schedule_wake 计划）到点遇用户忙的策略：
  
     * 'fire' = 到点必醒（默认）；'defer' = 忙时顺延下一拍重试。 */
    selfWakeBusyPolicy?: 'defer' | 'fire';
    /** 宠物间消息（pet_say audience 指向另一只宠）的投递方式：
  
     * 'queue' = 收件箱 + 下次唤醒报数（默认）；'immediate' = 立即唤醒目标。 */
    petToPetDelivery?: 'immediate' | 'queue';
    /** 宠物间定向消息的分档限频上限（滑动窗口分钟数固定 5/10/30/60）：
  
     * 任一档超了即拒。缺省 5/8/10/15。 */
    petMessageLimits?: {
        minutes5?: number;
        minutes10?: number;
        minutes30?: number;
        minutes60?: number;
    };
    boundSessions?: Record<string, string>;
    /** 启动问好（按宠开关，petId → boolean）：键缺席或 true = 照常问好；
     * false = 安静启动。缺键继承默认（开）。 */
    greetings?: Record<string, boolean>;
    /** Per-pet preset overrides (petId → preset id, multi-pet): absent keys
     * follow the global `preset`. */
    presets?: Record<string, string>;
}
/** Debug switches read by the carrier at startup (CDP needs a restart). */
interface DebugSettings {
    cdp?: boolean;
}
/** Say-side TTS (BreezeBlue): consumed by the carrier's /say pipeline, which

 * re-reads pet-settings.json with an mtime cache — a saved switch reaches the

 * pet on its next utterance, no push and no restart. The key lives in the

 * same local settings file as the rest of the dsh home's machine-local

 * secrets; the voices proxy route below is the only code that forwards it

 * onward (the settings page's browser cannot reach api.breeze.blue: CORS). */
interface TtsSettings {
    enabled?: boolean;
    apiKey?: string;
    modelId?: string;
    languageCode?: string;
    /** Per-pet voice identity (multi-instance): `voices[petId]` pins that
     * pet's voiceId/speed/volume. There is NO global voice default (retired
     * 2026-11-11 per user call): a pet without a voices entry stays silent
     * (bubble only) — the carrier's speakable gate folds to closed when the
     * resolved voiceId is absent. mergeSettings drops the legacy global
     * voiceId/speed/volume keys from the stored file on every save. */
    voices?: Record<string, PetVoiceOverride>;
}
/** One pet's voice override. An empty-string voiceId clears the field —
 * with no global default anymore, that pet then stays silent (bubble only). */
interface PetVoiceOverride {
    voiceId?: string;
    /** 0.5–2.0 */
    speed?: number;
    /** 0.01–2.0 */
    volume?: number;
}
interface QuietSettings {
    from?: string;
    to?: string;
    allowTouchReply?: boolean;
}
interface RhythmSettings {
    quiet?: QuietSettings | null;
}
interface JournalSettings {
    enabled?: boolean;
    injectRecent?: number;
    maxEntryChars?: number;
    maxFileBytes?: number;
    allowUnboundAppend?: boolean;
    /** 每宠开关（2026-11-17）：冷启快照带长期骨架（钉住轮播 + epoch 目录）。
     * 整体替换、只留布尔值；缺席的宠 = 开。 */
    wakeEnhanced?: Record<string, boolean>;
}
interface PresenceSettings {
    enabled?: boolean;
}
interface PetSettings {
    proactivity?: ProactivitySettings;
    innerVoice?: InnerVoiceSettings;
    rhythm?: RhythmSettings;
    journal?: JournalSettings;
    presenceSummary?: PresenceSettings;
    tts?: TtsSettings;
    debug?: DebugSettings;
    /** The user-editable character card (src/persona.ts): absent or empty
     * falls back to DEFAULT_PERSONA at prompt-assembly time. */
    persona?: string;
    /** Per-preset persona slots (presetId → card): readPersonaCard resolves
     * personas.<presetId> → the global `persona` → DEFAULT_PERSONA. */
    personas?: Record<string, string>;
    /** 用户给各人设槽取的显示名（presetId → name）：只影响设置页展示，
     * wire 上的 preset id 不变。空 = 用内置标签。 */
    presetNames?: Record<string, string>;
}
/** Merge a patch into the settings, accepting only the known keys. Exported
 * for the persona-merge spec (tests/persona.spec.ts). */
export declare function mergeSettings(current: PetSettings, patch: Record<string, unknown>): PetSettings;
/**

 * Register the settings page's routes. One registration per exact path with

 * internal method dispatch; every handler runs behind the fence.

 * @param ctx - plugin context inside the runtime.

 * @param home - the dsh home holding the settings/ledger/manifest files.

 */
/** The multi-instance face (multi-pet design §4): per-pet summon/dismiss
 * backed by the plugin's spawn machinery. petId 'new' allocates the next
 * free instance id; the primary summons through the plain summon face. */
export interface InstanceControl {
    summonInstance(petId?: string): Promise<SummonOutcome & {
        petId?: string;
    }>;
    dismissInstance(petId: string): Promise<{
        ok: boolean;
        reason?: string;
    }>;
    /** 彻底销毁：杀进程（在线时）+ 遗忘内存账 + rm 宠物数据目录。 */
    destroyInstance(petId: string): Promise<{
        ok: boolean;
        reason?: string;
    }>;
}
export declare function installSettingsPage(ctx: Context, home: string, pet: PetService, control?: PetDriverControl, summon?: () => SummonOutcome, instances?: InstanceControl): void;
export {};
//# sourceMappingURL=settings-page.d.ts.map