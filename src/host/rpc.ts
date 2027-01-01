import {RPC_ENDPOINTS, type TeamMateApi} from '../shared/api'
import {StoreError} from './errors'
import {isValidSlug} from './paths'
import {asObject, assertAllowedKeys, optBool, optNumber, optString, optStringArray, reqString, validateScore} from './validate'

export type PeerLike = {principal: {kind: string}}

export type StoreRpcFace = TeamMateApi

export interface RpcExtras {
  onModeChanged: (sessionId: string) => void
}

export type RpcEnvelope = {ok: true; value: unknown} | {ok: false; error: {code: string; message: string; details: Record<string, unknown>}}

type RpcHandlerFn = (store: TeamMateApi, payload: unknown, extras: RpcExtras) => Promise<unknown>

function invalid(message: string): never {
  throw new StoreError('tm/invalid-request', message)
}

const reqSlug = (o: Record<string, unknown>, key: string): string => {
  const s = reqString(o, key, 48)
  if (!isValidSlug(s)) invalid(`Invalid slug field: ${key}`)
  return s
}

const optSlug = (o: Record<string, unknown>, key: string): string | undefined => {
  const s = optString(o, key, 48)
  if (s !== undefined && !isValidSlug(s)) invalid(`Invalid slug field: ${key}`)
  return s
}

const reqAnyString = (o: Record<string, unknown>, key: string, max: number): string => {
  const v = o[key]
  if (typeof v !== 'string' || v.length > max) invalid(`Invalid string field: ${key}`)
  return v
}

const reqEnum = <T extends string>(o: Record<string, unknown>, key: string, values: readonly T[]): T => {
  const s = reqString(o, key, 64)
  if (!(values as readonly string[]).includes(s)) invalid(`Invalid enum value for field: ${key}`)
  return s as T
}

const optEnum = <T extends string>(o: Record<string, unknown>, key: string, values: readonly T[]): T | undefined => {
  const s = optString(o, key, 64)
  if (s !== undefined && !(values as readonly string[]).includes(s)) invalid(`Invalid enum value for field: ${key}`)
  return s as T | undefined
}

const sessionIdOf = (o: Record<string, unknown>): string => reqString(o, 'sessionId', 160)

const handlers = new Map<string, RpcHandlerFn>([
  [
    RPC_ENDPOINTS.getOverview,
    (store, payload) => {
      assertAllowedKeys(asObject(payload), [])
      return store.getOverview()
    },
  ],
  [
    RPC_ENDPOINTS.getMember,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['slug'])
      return store.getMember({slug: reqSlug(o, 'slug')})
    },
  ],
  [
    RPC_ENDPOINTS.createQuick,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['title', 'summary', 'hue', 'model', 'reasoningEffort'])
      const title = reqString(o, 'title', 200)
      const summary = reqAnyString(o, 'summary', 4000)
      const hue = optString(o, 'hue', 32)
      const model = optString(o, 'model', 200)
      const reasoningEffort = optString(o, 'reasoningEffort', 64)
      return store.createQuick({title, summary, ...(hue !== undefined ? {hue} : {}), ...(model !== undefined ? {model} : {}), ...(reasoningEffort !== undefined ? {reasoningEffort} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.duplicateMember,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['slug'])
      return store.duplicateMember({slug: reqSlug(o, 'slug')})
    },
  ],
  [
    RPC_ENDPOINTS.deleteMember,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['slug'])
      return store.deleteMember({slug: reqSlug(o, 'slug')})
    },
  ],
  [
    RPC_ENDPOINTS.restoreMember,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['slug'])
      return store.restoreMember({slug: reqSlug(o, 'slug')})
    },
  ],
  [
    RPC_ENDPOINTS.listDrafts,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['tmSlug'])
      const tmSlug = optSlug(o, 'tmSlug')
      return store.listDrafts({...(tmSlug !== undefined ? {tmSlug} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.getDraft,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['draftId'])
      return store.getDraft({draftId: reqString(o, 'draftId', 160)})
    },
  ],
  [
    RPC_ENDPOINTS.acceptDraft,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['draftId', 'changeKeys', 'newVersion', 'note'])
      const draftId = reqString(o, 'draftId', 160)
      const changeKeys = optStringArray(o, 'changeKeys')
      const newVersion = optString(o, 'newVersion', 32)
      const note = optString(o, 'note', 2000)
      return store.acceptDraft({draftId, ...(changeKeys !== undefined ? {changeKeys} : {}), ...(newVersion !== undefined ? {newVersion} : {}), ...(note !== undefined ? {note} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.discardDraft,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['draftId'])
      return store.discardDraft({draftId: reqString(o, 'draftId', 160)})
    },
  ],
  [
    RPC_ENDPOINTS.diffVersion,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['tmSlug', 'fromVersion'])
      return store.diffVersion({tmSlug: reqSlug(o, 'tmSlug'), fromVersion: reqString(o, 'fromVersion', 32)})
    },
  ],
  [
    RPC_ENDPOINTS.rollbackVersion,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['tmSlug', 'version', 'note'])
      const tmSlug = reqSlug(o, 'tmSlug')
      const version = reqString(o, 'version', 32)
      const note = optString(o, 'note', 2000)
      return store.rollbackVersion({tmSlug, version, ...(note !== undefined ? {note} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.listTasks,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['tmSlug', 'version', 'limit', 'beforeStartedAt', 'beforeId'])
      const tmSlug = optSlug(o, 'tmSlug')
      const version = optString(o, 'version', 32)
      const limit = optNumber(o, 'limit', 1, 100)
      const beforeStartedAt = optNumber(o, 'beforeStartedAt', 0)
      const beforeId = optString(o, 'beforeId', 160)
      return store.listTasks({
        ...(tmSlug !== undefined ? {tmSlug} : {}),
        ...(version !== undefined ? {version} : {}),
        ...(limit !== undefined ? {limit} : {}),
        ...(beforeStartedAt !== undefined ? {beforeStartedAt} : {}),
        ...(beforeId !== undefined ? {beforeId} : {}),
      })
    },
  ],
  [
    RPC_ENDPOINTS.rateTask,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['invocationId', 'score', 'comment'])
      const invocationId = reqString(o, 'invocationId', 160)
      const score = validateScore(o.score)
      const comment = optString(o, 'comment', 500)
      return store.rateTask({invocationId, score, ...(comment !== undefined ? {comment} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.getSessionBindings,
    (store, payload) => {
      assertAllowedKeys(asObject(payload), [])
      return store.getSessionBindings()
    },
  ],
  [
    RPC_ENDPOINTS.registerSession,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['sessionId', 'tmSlug', 'kind', 'purpose', 'title', 'activeDraftId'])
      const sessionId = sessionIdOf(o)
      const kind = reqEnum(o, 'kind', ['training', 'chat'] as const)
      const purpose = optEnum(o, 'purpose', ['train', 'create'] as const)
      const title = reqString(o, 'title', 200)
      const tmSlug = reqAnyString(o, 'tmSlug', 48)
      const effectivePurpose = kind === 'training' ? (purpose ?? 'train') : 'train'
      const badSlug = tmSlug === '' ? effectivePurpose !== 'create' : !isValidSlug(tmSlug)
      if (badSlug) invalid('Invalid or disallowed tmSlug in registerSession')
      const activeDraftId = optString(o, 'activeDraftId', 160)
      return store.registerSession({sessionId, tmSlug, kind, ...(purpose !== undefined ? {purpose} : {}), title, ...(activeDraftId !== undefined ? {activeDraftId} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.getWorkbench,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['sessionId'])
      return store.getWorkbench({sessionId: sessionIdOf(o)})
    },
  ],
  [
    RPC_ENDPOINTS.readTranscript,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['sessionId', 'beforeItemIndex', 'sinceItemIndex', 'limit'])
      const sessionId = sessionIdOf(o)
      const beforeItemIndex = optNumber(o, 'beforeItemIndex', 0)
      const sinceItemIndex = optNumber(o, 'sinceItemIndex', 0)
      const limit = optNumber(o, 'limit', 1, 200)
      return store.readTranscript({
        sessionId,
        ...(beforeItemIndex !== undefined ? {beforeItemIndex} : {}),
        ...(sinceItemIndex !== undefined ? {sinceItemIndex} : {}),
        ...(limit !== undefined ? {limit} : {}),
      })
    },
  ],
  [
    RPC_ENDPOINTS.getSessionMode,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['sessionId'])
      return store.getSessionMode({sessionId: sessionIdOf(o)})
    },
  ],
  [
    RPC_ENDPOINTS.setSessionMode,
    async (store, payload, extras) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['sessionId', 'mode'])
      const sessionId = sessionIdOf(o)
      const mode = reqString(o, 'mode', 64)
      const result = await store.setSessionMode({sessionId, mode})
      extras.onModeChanged(sessionId)
      return result
    },
  ],
  [
    RPC_ENDPOINTS.importFromHostFolder,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['path', 'conflictPolicy', 'overwriteConfirmed'])
      const path = reqString(o, 'path', 4096)
      const conflictPolicy = optEnum(o, 'conflictPolicy', ['rename', 'overwrite'] as const)
      const overwriteConfirmed = optBool(o, 'overwriteConfirmed')
      return store.importFromHostFolder({path, ...(conflictPolicy !== undefined ? {conflictPolicy} : {}), ...(overwriteConfirmed !== undefined ? {overwriteConfirmed} : {})})
    },
  ],
  [
    RPC_ENDPOINTS.exportToHostFolder,
    (store, payload) => {
      const o = asObject(payload)
      assertAllowedKeys(o, ['slug', 'targetDir', 'mode', 'includeResources', 'overwriteConfirmed'])
      const slug = reqSlug(o, 'slug')
      const targetDir = reqString(o, 'targetDir', 4096)
      const mode = optEnum(o, 'mode', ['package', 'archive'] as const)
      const includeResources = optBool(o, 'includeResources')
      const overwriteConfirmed = optBool(o, 'overwriteConfirmed')
      return store.exportToHostFolder({
        slug,
        targetDir,
        ...(mode !== undefined ? {mode} : {}),
        ...(includeResources !== undefined ? {includeResources} : {}),
        ...(overwriteConfirmed !== undefined ? {overwriteConfirmed} : {}),
      })
    },
  ],
])

const toErrorBody = (err: unknown): {code: string; message: string; details: Record<string, unknown>} => {
  if (err instanceof StoreError) return {code: err.code, message: err.message, details: {}}
  if (err instanceof Error) return {code: 'tm/io-error', message: err.message, details: {}}
  return {code: 'tm/io-error', message: 'Request failed', details: {}}
}

export function createRpcHandler(store: TeamMateApi, extras: RpcExtras): (endpoint: string, payload: unknown, signal: AbortSignal, peer: PeerLike) => Promise<RpcEnvelope> {
  return async (endpoint, payload, signal, peer): Promise<RpcEnvelope> => {
    try {
      if (peer.principal.kind !== 'owner') {
        return {ok: false, error: {code: 'tm/forbidden-peer', message: 'Only the owner principal may call this channel', details: {}}}
      }
      if (signal.aborted) {
        return {ok: false, error: {code: 'gateway/cancelled', message: 'Request was cancelled', details: {}}}
      }
      const fn = handlers.get(endpoint)
      if (fn === undefined) throw new StoreError('tm/invalid-request', `Unknown endpoint: ${endpoint}`)
      const value = await fn(store, payload, extras)
      return {ok: true, value}
    } catch (err) {
      return {ok: false, error: toErrorBody(err)}
    }
  }
}
