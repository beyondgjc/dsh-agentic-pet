/**
 * dsh 0.3.0-rc.4 (Cordis 4.2 + Connection authentication registry) compat
 * helpers: the root-context probe, the pet surface credential/cookie checks
 * and the projection-cache read across the host split.
 */
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { resolveRootContext } from '../src/driver.ts'
import { surfaceCookieHeader, surfaceCredentialValid } from '../src/index.ts'
import { readCachedAgentPreset } from '../src/binding.ts'

const TOKEN = 'A'.repeat(43)

describe('resolveRootContext', () => {
  it('prefers Symbol.for("cordis.root") over ctx.root (Cordis 4.2 hosts)', () => {
    const symbolRoot = { tag: 'symbol' } as unknown as Context
    const propRoot = { tag: 'prop' } as unknown as Context
    const ctx = { [Symbol.for('cordis.root')]: symbolRoot, root: propRoot } as unknown as Context
    expect(resolveRootContext(ctx)).toBe(symbolRoot)
  })

  it('falls back to ctx.root on older hosts', () => {
    const propRoot = { tag: 'prop' } as unknown as Context
    expect(resolveRootContext({ root: propRoot } as unknown as Context)).toBe(propRoot)
  })

  it('returns undefined when neither face exists', () => {
    expect(resolveRootContext({} as Context)).toBeUndefined()
  })

  it('survives the Cordis 4.2 throwing root getter', () => {
    const ctx: Record<string, unknown> = {}
    Object.defineProperty(ctx, 'root', {
      get() { throw new Error('cannot get property "root" without inject') },
    })
    expect(resolveRootContext(ctx as unknown as Context)).toBeUndefined()
  })

  it('still yields the symbol root when ctx.root throws', () => {
    const symbolRoot = { tag: 'symbol' } as unknown as Context
    const ctx: Record<string | symbol, unknown> = { [Symbol.for('cordis.root')]: symbolRoot }
    Object.defineProperty(ctx, 'root', {
      get() { throw new Error('cannot get property "root" without inject') },
    })
    expect(resolveRootContext(ctx as unknown as Context)).toBe(symbolRoot)
  })
})

describe('surfaceCredentialValid', () => {
  it('accepts the token in the first-load URL query', () => {
    expect(surfaceCredentialValid({ headers: {}, url: `http://127.0.0.1:5/whale598/?pet_session=${TOKEN}` }, TOKEN)).toBe(true)
  })

  it('accepts the token in a node:http cookie header', () => {
    const request = { headers: { cookie: `x=1; dsh-pet-surface=${TOKEN}; y=2` }, url: 'http://127.0.0.1:5/whale598/' }
    expect(surfaceCredentialValid(request, TOKEN)).toBe(true)
  })

  it('accepts the token in a Fetch Headers cookie or an array cookie value', () => {
    expect(surfaceCredentialValid({ headers: new Headers({ cookie: `dsh-pet-surface=${TOKEN}` }) }, TOKEN)).toBe(true)
    expect(surfaceCredentialValid({ headers: { cookie: ['other=1', `dsh-pet-surface=${TOKEN}`] } }, TOKEN)).toBe(true)
  })

  it('rejects wrong, missing or malformed credentials', () => {
    expect(surfaceCredentialValid({ headers: {}, url: `http://127.0.0.1:5/whale598/?pet_session=${'B'.repeat(43)}` }, TOKEN)).toBe(false)
    expect(surfaceCredentialValid({ headers: { cookie: 'dsh-pet-surface=short' } }, TOKEN)).toBe(false)
    expect(surfaceCredentialValid({ headers: {} }, TOKEN)).toBe(false)
    expect(surfaceCredentialValid(null, TOKEN)).toBe(false)
    expect(surfaceCredentialValid({ headers: {}, url: 'not a url' }, TOKEN)).toBe(false)
  })
})

describe('surfaceCookieHeader', () => {
  it('mints the HttpOnly cookie for the token-carrying load', () => {
    expect(surfaceCookieHeader(`/whale598/?pet_session=${TOKEN}`, TOKEN))
      .toBe(`dsh-pet-surface=${TOKEN}; Path=/; HttpOnly; SameSite=Lax`)
  })

  it('stays silent without the matching token', () => {
    expect(surfaceCookieHeader('/whale598/', TOKEN)).toBeUndefined()
    expect(surfaceCookieHeader(`/whale598/?pet_session=${'C'.repeat(43)}`, TOKEN)).toBeUndefined()
    expect(surfaceCookieHeader(undefined, TOKEN)).toBeUndefined()
  })
})

describe('readCachedAgentPreset', () => {
  it('prefers sessionProjections.getProjectionsFromCache on dsh 0.3', () => {
    let seenOptions: unknown
    const services: Record<string, unknown> = {
      sessionProjections: {
        getProjectionsFromCache: (_header: unknown, _keys: unknown, options: unknown) => {
          seenOptions = options
          return { values: { agentPreset: 'pet' } }
        },
      },
      sessionProjectionCache: { cachedSnapshot: () => ({ values: { agentPreset: 'old' } }) },
    }
    expect(readCachedAgentPreset((name) => services[name], { id: 's' })).toBe('pet')
    expect(seenOptions).toEqual({ acceptLowerFormatVersion: true })
  })

  it('falls back to sessionProjectionCache.cachedSnapshot on older hosts', () => {
    const services: Record<string, unknown> = {
      sessionProjectionCache: { cachedSnapshot: () => ({ values: { agentPreset: 'pet-old' } }) },
    }
    expect(readCachedAgentPreset((name) => services[name], { id: 's' })).toBe('pet-old')
  })

  it('returns undefined when the projection read misses, is empty or throws', () => {
    expect(readCachedAgentPreset(() => undefined, { id: 's' })).toBeUndefined()
    expect(readCachedAgentPreset(() => ({ getProjectionsFromCache: () => undefined }), { id: 's' })).toBeUndefined()
    expect(readCachedAgentPreset(
      () => ({ getProjectionsFromCache: () => ({ values: { agentPreset: null } }) }),
      { id: 's' },
    )).toBeUndefined()
    expect(readCachedAgentPreset(
      () => ({ getProjectionsFromCache: () => { throw new Error('no cache') } }),
      { id: 's' },
    )).toBeUndefined()
  })
})
