import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import type {SessionEventLike, SessionQueryFace} from '../../src/host/dshTypes'
import {StoreError} from '../../src/host/errors'
import {TeammateStore} from '../../src/host/store'
import {clampTranscriptLimit, readTranscriptPage, sliceTranscriptPage, transcriptRange} from '../../src/host/storeInvocations'
import type {TranscriptItem} from '../../src/shared/types'

const makeItems = (n: number): TranscriptItem[] => {
  const out: TranscriptItem[] = []
  for (let i = 0; i < n; i += 1) out.push({key: `k-${i}`, kind: i % 2 === 0 ? 'user' : 'assistant', text: `item ${String(i)}`})
  return out
}

describe('transcript page slicing and readTranscriptPage', () => {
  test('clampTranscriptLimit bounds and defaults', () => {
    expect(clampTranscriptLimit(undefined)).toBe(60)
    expect(clampTranscriptLimit(0)).toBe(1)
    expect(clampTranscriptLimit(-10)).toBe(1)
    expect(clampTranscriptLimit(1.9)).toBe(1)
    expect(clampTranscriptLimit(60)).toBe(60)
    expect(clampTranscriptLimit(200)).toBe(200)
    expect(clampTranscriptLimit(999)).toBe(200)
  })

  test('default, beforeItemIndex and sinceItemIndex ranges and slice flags', () => {
    const items = makeItems(150)
    expect(transcriptRange(0, {})).toEqual({start: 0, end: 0})
    const defPage = sliceTranscriptPage(items, {limit: 10}, false)
    expect(defPage).toMatchObject({totalItems: 150, startItemIndex: 140, endItemIndex: 150, hasMoreBefore: true, running: false})
    expect(defPage.items[0]?.key).toBe('k-140')
    const smallDefault = sliceTranscriptPage(makeItems(5), {limit: 10}, true)
    expect(smallDefault).toMatchObject({totalItems: 5, startItemIndex: 0, endItemIndex: 5, hasMoreBefore: false, running: true})
    const bMid = sliceTranscriptPage(items, {beforeItemIndex: 50, limit: 20}, false)
    expect(bMid).toMatchObject({startItemIndex: 30, endItemIndex: 50, hasMoreBefore: true})
    expect(bMid.items.length).toBe(20)
    const bBig = sliceTranscriptPage(items, {beforeItemIndex: 500, limit: 20}, false)
    expect(bBig).toMatchObject({startItemIndex: 130, endItemIndex: 150, hasMoreBefore: true})
    const bStart = sliceTranscriptPage(items, {beforeItemIndex: 10, limit: 20}, false)
    expect(bStart).toMatchObject({startItemIndex: 0, endItemIndex: 10, hasMoreBefore: false})
    const bNeg = sliceTranscriptPage(items, {beforeItemIndex: -5, limit: 20}, false)
    expect(bNeg).toMatchObject({startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false})
    expect(bNeg.items).toEqual([])
    const bFloat = sliceTranscriptPage(items, {beforeItemIndex: 10.7, limit: 20}, false)
    expect(bFloat.endItemIndex).toBe(10)
    const sMid = sliceTranscriptPage(items, {sinceItemIndex: 10, limit: 20}, true)
    expect(sMid).toMatchObject({startItemIndex: 10, endItemIndex: 30, hasMoreBefore: true, running: true})
    expect(sMid.items[0]?.key).toBe('k-10')
    const sNearEnd = sliceTranscriptPage(items, {sinceItemIndex: 145, limit: 20}, false)
    expect(sNearEnd).toMatchObject({startItemIndex: 145, endItemIndex: 150, hasMoreBefore: true})
    const sBeyond = sliceTranscriptPage(items, {sinceItemIndex: 300, limit: 20}, false)
    expect(sBeyond).toMatchObject({startItemIndex: 150, endItemIndex: 150, hasMoreBefore: true})
    expect(sBeyond.items).toEqual([])
    expect(transcriptRange(150, {sinceItemIndex: -5, limit: 20})).toEqual({start: 0, end: 20})
    expect(transcriptRange(150, {sinceItemIndex: 10.7, limit: 20})).toEqual({start: 10, end: 30})
    expect(transcriptRange(150, {sinceItemIndex: 5, beforeItemIndex: 100, limit: 10})).toEqual({start: 5, end: 15})
    const empty = sliceTranscriptPage([], {}, true)
    expect(empty).toEqual({items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: true})
  })

  test('readTranscriptPage without sessionQuery fallback and with eventsToTranscript mapping', async () => {
    const noQuery = await readTranscriptPage({}, {sessionId: 's1', limit: 10})
    expect(noQuery).toEqual({items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: false})
    const noQueryRunning = await readTranscriptPage({isSessionRunning: id => id === 's-run'}, {sessionId: 's-run', limit: 10})
    expect(noQueryRunning.running).toBe(true)
    expect(noQueryRunning.items).toEqual([])
    const runningFalse = await readTranscriptPage({isSessionRunning: () => false}, {sessionId: 's1'})
    expect(runningFalse.running).toBe(false)
    const events: SessionEventLike[] = []
    for (let i = 1; i <= 12; i += 1) {
      events.push({type: 'user/message', seq: i * 3, time: i * 100, data: {source: {kind: 'user'}, content: [{type: 'text', text: `User ${String(i)}`}]}})
      events.push({type: 'user/message', seq: i * 3 + 1, time: i * 100 + 1, data: {source: {kind: 'runtime-context'}, content: [{type: 'text', text: 'ctx'}]}})
      events.push({type: 'assistant/message', seq: i * 3 + 2, time: i * 100 + 2, data: {message: {content: [{type: 'text', text: `Reply ${String(i)}`}]}}})
    }
    events.push({type: 'tool/call', seq: 100, time: 1000, data: {name: 'teammate_draft_write', arguments: '{"path":"context/a.md"}'}})
    events.push({type: 'tool/call', seq: 101, time: 1001, data: {name: 'bash', arguments: '{}'}})
    events.push({type: 'tool/call', seq: 102, time: 1002, data: {name: 'teammate_draft_read', arguments: '{bad'}})
    const readSessionCalls: string[] = []
    const sq: SessionQueryFace = {
      readSession: async id => {
        readSessionCalls.push(id)
        return {events}
      },
    }
    const page = await readTranscriptPage({sessionQuery: sq, isSessionRunning: () => true}, {sessionId: 'real-sess', limit: 5})
    expect(readSessionCalls).toEqual(['real-sess'])
    expect(page.totalItems).toBe(26)
    expect(page.items.length).toBe(5)
    expect(page.hasMoreBefore).toBe(true)
    expect(page.running).toBe(true)
    expect(page.items.at(-1)?.kind).toBe('draft-action')
    expect(page.items.at(-1)?.key).toBe('ev-102')
    const before = await readTranscriptPage({sessionQuery: sq}, {sessionId: 'real-sess', beforeItemIndex: 3, limit: 2})
    expect(before).toMatchObject({startItemIndex: 1, endItemIndex: 3, hasMoreBefore: true, running: false})
    const since = await readTranscriptPage({sessionQuery: sq}, {sessionId: 'real-sess', sinceItemIndex: 24, limit: 10})
    expect(since.items.length).toBe(2)
    expect(since.hasMoreBefore).toBe(true)
    let threw: unknown = null
    try {
      await readTranscriptPage({}, {sessionId: '../bad'})
    } catch (err) {
      threw = err
    }
    assert.ok(threw instanceof StoreError)
    assert.equal(threw.code, 'tm/invalid-request')
  })
})

const trDirs: string[] = []
afterEach(async () => {
  for (const d of trDirs.splice(0, trDirs.length)) await rm(d, {recursive: true, force: true})
})

describe('TeammateStore readTranscript delegate', () => {
  test('delegates without sessionQuery, with running callback and with sessionQuery pages', async () => {
    const r1 = await mkdtemp(join(tmpdir(), 'tm-tr-store-'))
    trDirs.push(r1)
    const bare = new TeammateStore(r1)
    await bare.init()
    expect(await bare.readTranscript({sessionId: 's1'})).toEqual({items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: false})
    const r2 = await mkdtemp(join(tmpdir(), 'tm-tr-store-'))
    trDirs.push(r2)
    const liveOnly = new TeammateStore(r2, {isSessionRunning: id => id === 's-run'})
    await liveOnly.init()
    expect((await liveOnly.readTranscript({sessionId: 's-run'})).running).toBe(true)
    const r3 = await mkdtemp(join(tmpdir(), 'tm-tr-store-'))
    trDirs.push(r3)
    const events: SessionEventLike[] = []
    for (let i = 1; i <= 8; i += 1) events.push({type: 'user/message', seq: i, time: i * 10, data: {source: {kind: 'user'}, content: [{type: 'text', text: `msg ${String(i)}`}]}})
    const sq: SessionQueryFace = {readSession: async () => ({events})}
    const full = new TeammateStore(r3, {sessionQuery: sq, isSessionRunning: () => true})
    await full.init()
    const page = await full.readTranscript({sessionId: 's-real', beforeItemIndex: 5, limit: 2})
    expect(page).toMatchObject({totalItems: 8, startItemIndex: 3, endItemIndex: 5, hasMoreBefore: true, running: true})
    expect(page.items.map(i => ('text' in i ? i.text : ''))).toEqual(['msg 4', 'msg 5'])
  })
})
