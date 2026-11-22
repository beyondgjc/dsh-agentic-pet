/**
 * The 2026-11-23 review's fixes, tool-level regression coverage through the
 * REAL registerPetTools against the mock pet seam (the eval harness wiring,
 * driven directly instead of through scenario grading):
 * - resolveTarget: a KNOWN-but-offline owner must not be replaced by
 *   focus/default — another pet's body may not speak (or leave letters) in
 *   this one's name. A no-owner session still falls through.
 * - pet_affection adjust: concurrent adjusts serialize under the per-pet
 *   ledger lock — the loser sees the winner's cooldown, no silent loss.
 * - withAffectionLock primitive: same-pet critical sections serialize,
 *   different pets run concurrently.
 * - pet_digest: after a carrier restart (queue rewound below the cursor)
 *   the local cursor restarts from 0 — the same first event is no longer
 *   re-reported forever.
 * - pet_leave_letter: the letter is archived PENDING before the /say; a
 *   transient failure leaves a storable, redeliverable letter instead of a
 *   burned daily quota.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildScenarioRuntime, type ScenarioRuntime } from '../eval/harness.ts'
import type { EvalScenario } from '../eval/schema.ts'
import { logStamp } from '../src/driver.ts'
import * as petdata from '../src/petdata.ts'
import { withAffectionLock } from '../src/petdata.ts'

const dirs: string[] = []

afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

const scenarioOf = (seed: EvalScenario['seed']): EvalScenario =>
  ({ id: 'fix-scenario', family: 'say', tool: 'pet_say', title: 'fix', seed, turn: {} as EvalScenario['turn'], expect: {} }) as EvalScenario

const boot = async (seed: EvalScenario['seed']): Promise<ScenarioRuntime> => {
  const runtime = await buildScenarioRuntime(scenarioOf(seed))
  dirs.push(runtime.home)
  return runtime
}

const ledgerOf = async (home: string, petId: string): Promise<Record<string, unknown>> =>
  petdata.readAffectionRaw(home, petId) ?? {}

describe('resolveTarget：离线 owner 不被顶替', () => {
  it('B 的会话在 B 离线时报错保留身份，绝不由 A 代口', async () => {
    const runtime = await boot({
      pets: [{ id: 'electron' }, { id: 'pure', online: false }],
      owners: { 'voice-session-1': 'pure' },
    })
    const say = runtime.tools.get('pet_say')
    expect(say).toBeDefined()
    await expect(say!.execute({ text: 'hello' }, runtime.exec)).rejects.toThrow(/pure/)
    // 关键反面：electron 的身体一个字都没替它说
    expect(runtime.mock.state.says).toEqual([])
  })

  it('无会话身份的调用保持旧回落（focus/默认宠）——修复不过度拦截', async () => {
    const runtime = await boot({ pets: [{ id: 'electron' }], session: null })
    const say = runtime.tools.get('pet_say')
    const result = await say!.execute({ text: 'hi' }, undefined)
    expect(String(result)).toContain('shown')
    expect(runtime.mock.state.says).toHaveLength(1)
    expect(runtime.mock.state.says[0]).toMatchObject({ pet: 'electron', text: 'hi' })
  })
})

describe('pet_affection adjust：按宠串行锁', () => {
  it('并发两次 +1：一次成功、一次如实报冷却，账本只落一次（无静默丢失）', async () => {
    const runtime = await boot({ pets: [{ id: 'electron' }], ledger: { electron: { affection: 40 } } })
    const adjust = runtime.tools.get('pet_affection')
    expect(adjust).toBeDefined()
    const results = await Promise.allSettled([
      adjust!.execute({ op: 'adjust', delta: 1, reason: '第一笔' }, runtime.exec),
      adjust!.execute({ op: 'adjust', delta: 1, reason: '第二笔' }, runtime.exec),
    ])
    const settled = results.map(r => r.status)
    expect(settled.sort()).toEqual(['fulfilled', 'rejected'])
    const rejection = results.find(r => r.status === 'rejected') as PromiseRejectedResult
    expect(rejection.reason).toBeInstanceOf(Error)
    expect(String(rejection.reason.message)).toMatch(/冷却/)
    // 账本恰好 +1（旧代码两笔都报成功、文件里只剩一笔；锁后先到者落账，
    // 后到者被冷却如实拒绝——两条路都不再丢信息）
    const ledger = await ledgerOf(runtime.home, 'electron')
    expect(ledger.affection).toBe(41)
    expect(((ledger.adjustments as Array<Record<string, unknown>>) ?? []).length).toBe(1)
  })
})

describe('withAffectionLock 原语', () => {
  it('同一宠的临界区按序执行不交叠', async () => {
    const home = await mkdtemp(join(tmpdir(), 'affection-lock-'))
    dirs.push(home)
    const order: string[] = []
    let inSection = false
    const section = (name: string, delayMs: number) => withAffectionLock(home, 'electron', async () => {
      expect(inSection).toBe(false)
      inSection = true
      order.push(`${name}-start`)
      await new Promise(resolve => setTimeout(resolve, delayMs))
      order.push(`${name}-end`)
      inSection = false
    })
    // 第二个临界区更快、先到——锁仍按进入顺序串行
    await Promise.all([section('slow-first', 20), section('fast-second', 1)])
    expect(order).toEqual(['slow-first-start', 'slow-first-end', 'fast-second-start', 'fast-second-end'])
  })

  it('不同宠互不阻塞', async () => {
    const home = await mkdtemp(join(tmpdir(), 'affection-lock-'))
    dirs.push(home)
    let entered = 0
    const release = new Promise<void>(resolve => { setTimeout(resolve, 15) })
    const first = withAffectionLock(home, 'electron', async () => {
      entered += 1
      await release
    })
    const second = withAffectionLock(home, 'pure', async () => {
      entered += 1
    })
    await Promise.all([first, second])
    expect(entered).toBe(2)
  })
})

describe('pet_digest：载体重启后游标从 0 重算', () => {
  it('重启回卷（latest < cursor）不再让同一事件被每次 digest 重报', async () => {
    const runtime = await boot({
      pets: [{ id: 'electron', events: [{ seq: 5, type: 'touch', part: 'head', at: 1_000 }] }],
    })
    const digest = runtime.tools.get('pet_digest')
    expect(digest).toBeDefined()
    // 第一次：读到 seq 5 的触摸，游标走到 5
    const first = JSON.parse(String(await digest!.execute({}, runtime.exec))) as { total: number; cursor: number }
    expect(first).toMatchObject({ total: 1, cursor: 5 })
    // 载体重启：队列从 seq 1 重新开始
    runtime.mock.setEvents('electron', [{ seq: 1, type: 'touch', part: 'body', at: 2_000 }])
    const second = JSON.parse(String(await digest!.execute({}, runtime.exec))) as { total: number; cursor: number }
    // 新触摸如实报告，游标落回 1（旧代码停在 5、每次重报）
    expect(second).toMatchObject({ total: 1, cursor: 1 })
    // 第三次：无新事件，不再重报
    const third = JSON.parse(String(await digest!.execute({}, runtime.exec))) as { total: number; cursor: number }
    expect(third).toMatchObject({ total: 0, cursor: 1 })
  })
})

describe('pet_leave_letter：待投递信与每日额度对应', () => {
  it('投递暂时失败：信落档案待重投，重投原样送出第一封，当日不再烧新额度', async () => {
    let sayDown = true
    const runtime = await boot({
      pets: [{
        id: 'electron',
        fail: (path) => path === '/say' && sayDown ? 'mock: /say down' : undefined,
      }],
    })
    const letter = runtime.tools.get('pet_leave_letter')
    expect(letter).toBeDefined()

    // 第一次：/say 失败 → 教学式报错（信已存档），不是旧版"额度烧掉且无信"
    await expect(letter!.execute({ text: '第一封' }, runtime.exec)).rejects.toThrow(/存进档案/)
    const archive = JSON.parse(await readFile(join(runtime.home, 'whale598', 'electron', 'pet-letters.json'), 'utf8')) as {
      letters: Array<{ at: number; text: string; pending?: boolean }>
    }
    expect(archive.letters).toHaveLength(1)
    expect(archive.letters[0]).toMatchObject({ text: '第一封', pending: true })
    const pendingAt = archive.letters[0].at
    // 当日额度已记（letter.lastDate === today）——但信在档案里等重投
    const innerState = JSON.parse(await readFile(join(runtime.home, 'whale598', 'electron', 'pet-inner-state.json'), 'utf8')) as {
      letter?: { lastDate?: string }
    }
    expect(innerState.letter?.lastDate).toBe(logStamp().slice(0, 10))

    // 第二次（换新文案）：重投的是同一封信，新文案不被消费
    sayDown = false
    const second = JSON.parse(String(await letter!.execute({ text: '第二封（应被忽略）' }, runtime.exec))) as {
      ok: boolean
      redelivered: boolean
    }
    expect(second).toMatchObject({ ok: true, redelivered: true })
    expect(runtime.mock.state.says).toEqual([
      { pet: 'electron', text: '第一封', letter: true, letterAt: pendingAt },
    ])
    // 待投标记清除、档案仍是一封
    const archiveAfter = JSON.parse(await readFile(join(runtime.home, 'whale598', 'electron', 'pet-letters.json'), 'utf8')) as {
      letters: Array<{ text: string; pending?: boolean }>
    }
    expect(archiveAfter.letters).toHaveLength(1)
    expect(archiveAfter.letters[0]).toMatchObject({ text: '第一封' })
    expect(archiveAfter.letters[0].pending).toBeUndefined()

    // 第三次：当日额度仍在——新信被一天一封如实拒绝
    await expect(letter!.execute({ text: '第三封' }, runtime.exec)).rejects.toThrow(/今天已经留过一封信/)
    expect(runtime.mock.state.says).toHaveLength(1)
  })
})
