import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, test} from 'vitest'
import {TeammateStore} from '../../src/host/store'
import {pathsFor} from '../../src/host/storeCore'
import {registerSessionRecord} from '../../src/host/storeRecords'

const roots: string[] = []
afterEach(async () => {
  while (roots.length) {
    const r = roots.pop()
    if (r !== undefined) await rm(r, {recursive: true, force: true})
  }
})

describe('registerSession role tool refresh hook', () => {
  test('store.registerSession triggers options.onModeChange AFTER readModel binding committed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tm-reg-hook-'))
    roots.push(root)
    const seenModes: string[] = []
    const seenCachedBindingAtHook: Array<string | null> = []
    const store = new TeammateStore(root, {
      onModeChange: sid => {
        seenModes.push(sid)
        const b = store.getSessionBindingCached(sid)
        seenCachedBindingAtHook.push(b === null ? null : b.kind)
      },
    })
    await store.init()
    await store.createQuick({title: 'Hook Alpha', summary: 's'})
    const r = await store.registerSession({sessionId: 's-hook-1', tmSlug: 'hook-alpha', kind: 'training', purpose: 'train', title: 'Train Hook'})
    assert.equal(r.binding.kind, 'training')
    assert.deepEqual(seenModes, ['s-hook-1'])
    assert.deepEqual(seenCachedBindingAtHook, ['training'])
    store.dispose()
  })

  test('registerSessionRecord without onModeChange and with throwing onModeChange both resolve and emit once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tm-reg-hook2-'))
    roots.push(root)
    const store = new TeammateStore(root)
    await store.init()
    const ctx = store.getContext()
    void pathsFor(ctx)
    const r1 = await registerSessionRecord(ctx, {sessionId: 's-plain', tmSlug: 'plain-slug', kind: 'chat', title: 'Chat Plain'}, {now: () => 10, hasActive: () => true, isLive: () => true})
    assert.equal(r1.binding.kind, 'chat')
    const r2 = await registerSessionRecord(
      ctx,
      {sessionId: 's-throw', tmSlug: 'plain-slug', kind: 'training', title: 'Train Throw'},
      {
        now: () => 11,
        hasActive: () => true,
        isLive: () => false,
        onModeChange: () => {
          throw new Error('refresh boom')
        },
      },
    )
    assert.equal(r2.binding.kind, 'training')
    assert.equal(ctx.readModel.sessionBindings.get('s-throw')?.kind, 'training')
    store.dispose()
  })
})
