/**
 * racePetArms — the interaction race core (2026-11-23 review's P1). The old
 * shape collapsed the whole Promise.race on the first pet arm that settled
 * without a valid answer: with two pets, A going offline made B's later
 * valid click unreadable and the request hung on the web card alone. The
 * fix: a losing arm only removes ITSELF; the web wins the moment it
 * settles; the chain becomes the sole waiter only when every arm is spent.
 */

import { describe, expect, it } from 'vitest'
import { racePetArms } from '../src/driver.ts'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

const petOf = (id: string): { id: string } => ({ id })

describe('racePetArms（审批竞速核心）', () => {
  it('A 先离线不坍缩竞速：B 随后的有效答案仍然获胜（三方时序回归）', async () => {
    const a = deferred<{ answer?: unknown } | undefined>()
    const b = deferred<{ answer?: unknown } | undefined>()
    const chain = deferred<unknown>()
    const outcome = racePetArms(
      [
        { pet: petOf('a'), promise: a.promise },
        { pet: petOf('b'), promise: b.promise },
      ],
      chain.promise,
      answer => typeof answer === 'string',
    )
    // A 断线 → 一切非答案折叠成 undefined——只退出，不终结竞速
    a.resolve(undefined)
    await tick()
    // B 随后同意——这才是胜者
    b.resolve({ answer: 'agree' })
    await expect(outcome).resolves.toMatchObject({ from: 'pet', pet: { id: 'b' }, answer: 'agree' })
    // Web 最后拒绝——无人消费，但不得成为 unhandled rejection
    chain.reject(new Error('web rejected'))
    await tick()
  })

  it('无效答案与离线臂逐个退出，全部耗尽后才回落 chain（损耗留痕）', async () => {
    const a = deferred<{ answer?: unknown } | undefined>()
    const b = deferred<{ answer?: unknown } | undefined>()
    const chain = deferred<unknown>()
    const outcome = racePetArms(
      [
        { pet: petOf('a'), promise: a.promise },
        { pet: petOf('b'), promise: b.promise },
      ],
      chain.promise,
      answer => answer === 'valid',
    )
    a.resolve('garbage') // 有答案但 accept 拒绝 → pet_answer_invalid
    await tick()
    b.resolve(undefined) // 离线 → pet_offline_or_no_pet
    await tick()
    chain.resolve('webValue')
    await expect(outcome).resolves.toEqual({
      from: 'chain',
      value: 'webValue',
      losses: ['a=pet_answer_invalid', 'b=pet_offline_or_no_pet'],
    })
  })

  it('全部臂耗尽后 chain 拒绝 → 错误向上传播（旧行为保留）', async () => {
    const a = deferred<{ answer?: unknown } | undefined>()
    const chain = deferred<unknown>()
    const outcome = racePetArms(
      [{ pet: petOf('a'), promise: a.promise }],
      chain.promise,
      () => true,
    )
    a.resolve(undefined)
    await tick()
    chain.reject(new Error('gateway down'))
    await expect(outcome).rejects.toThrow('gateway down')
  })

  it('无宠物臂时 Web 即答案（行为与旧版一致，endedBy 语义不变）', async () => {
    const chain = deferred<unknown>()
    const outcome = racePetArms([], chain.promise, () => true)
    chain.resolve('webValue')
    await expect(outcome).resolves.toEqual({ from: 'web', value: 'webValue', error: undefined })
  })

  it('Web 先落定则 Web 胜——有效答案晚到也不等（web-first 语义保留）', async () => {
    const a = deferred<{ answer?: unknown } | undefined>()
    const chain = deferred<unknown>()
    const outcome = racePetArms(
      [{ pet: petOf('a'), promise: a.promise }],
      chain.promise,
      () => true,
    )
    chain.resolve('webValue')
    await expect(outcome).resolves.toMatchObject({ from: 'web', value: 'webValue' })
    a.resolve({ answer: 'late' })
    await tick()
  })

  it('Web 报错时错误对象随 web 结果返回（由消费方决定抛出）', async () => {
    const chain = deferred<unknown>()
    const outcome = racePetArms([], chain.promise, () => true)
    chain.reject(new Error('boom'))
    const result = await outcome
    expect(result.from).toBe('web')
    expect((result as { error: unknown }).error).toBeInstanceOf(Error)
  })
})
