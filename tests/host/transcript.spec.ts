import {describe, expect, test} from 'vitest'
import type {SessionEventLike} from '../../src/host/dshTypes'
import {eventsToTranscript} from '../../src/host/transcript'
import {DRAFT_TOOLS} from '../../src/shared/constants'

describe('eventsToTranscript', () => {
  test('maps real user and agent-message events to user bubbles with text blocks only', () => {
    const events: SessionEventLike[] = [
      {
        seq: 1,
        time: 1000,
        type: 'user/message',
        data: {
          role: 'user',
          content: [{type: 'text', text: 'First line'}, {type: 'reasoning', text: 'hidden reasoning'}, {type: 'text', text: ''}, {type: 'image'}, {type: 'text', text: 'Second line'}],
          source: {kind: 'user'},
        },
      },
      {
        seq: 2,
        time: 1010,
        type: 'user/message',
        data: {role: 'user', content: [{type: 'text', text: 'Parent instruction'}], source: {kind: 'agent-message', form: 'relay', senderSessionId: 'parent-1'}},
      },
    ]
    expect(eventsToTranscript(events)).toEqual([
      {key: 'ev-1', kind: 'user', text: 'First line\nSecond line', at: 1000},
      {key: 'ev-2', kind: 'user', text: 'Parent instruction', at: 1010},
    ])
  })

  test('skips runtime-context, catalog reminders, synthetic sources and empty user text', () => {
    const events: SessionEventLike[] = [
      {seq: 1, time: 1, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'ctx snapshot'}], source: {kind: 'runtime-context', form: 'snapshot'}}},
      {seq: 2, time: 2, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'catalog'}], source: {kind: 'user', form: 'catalog'}}},
      {seq: 3, time: 3, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'todo reminder'}], source: {kind: 'todo-reminder'}}},
      {seq: 4, time: 4, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'model switch'}], source: {kind: 'model-selection', form: 'notice'}}},
      {seq: 5, time: 5, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'no source'}], source: null}},
      {seq: 6, time: 6, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: '   '}].slice(0, 0), source: {kind: 'user'}}},
      {seq: 7, time: 7, type: 'user/message', data: {role: 'user', content: 'not-array', source: {kind: 'user'}}},
      {seq: 8, time: 8, type: 'user/message', data: {role: 'user', content: [{type: 'image'}], source: {kind: 'user'}}},
    ]
    expect(eventsToTranscript(events)).toEqual([])
  })

  test('maps assistant message text blocks from data.message.content and skips empty or malformed messages', () => {
    const events: SessionEventLike[] = [
      {
        seq: 10,
        time: 500,
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'assistant',
            content: [
              {type: 'reasoning', text: 'think'},
              {type: 'text', text: 'Hello'},
              {type: 'text', text: 'world'},
            ],
          },
          stream: [],
        },
      },
      {seq: 11, time: 501, type: 'assistant/message', data: {turn: 1, step: 2, message: {role: 'assistant', content: [{type: 'reasoning', text: 'only thought'}]}, stream: [], interrupted: true}},
      {seq: 12, time: 502, type: 'assistant/message', data: {turn: 1, step: 3, message: null}},
      {seq: 13, time: 503, type: 'assistant/message'},
    ]
    expect(eventsToTranscript(events)).toEqual([{key: 'ev-10', kind: 'assistant', text: 'Hello\nworld', at: 500}])
  })

  test('maps DRAFT_TOOLS tool/call events to draft-action items with path extraction', () => {
    const events: SessionEventLike[] = [
      {seq: 20, time: 700, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c1', name: 'teammate_draft_write', arguments: JSON.stringify({path: 'prompts/10-role.md', content: 'x'})}},
      {seq: 21, time: 701, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c2', name: 'teammate_draft_delete', arguments: JSON.stringify({key: 'context:rules'})}},
      {seq: 22, time: 702, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c3', name: 'teammate_draft_read', arguments: {changeKey: 'skill:demo'}}},
      {seq: 23, time: 703, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c4', name: 'teammate_draft_list', arguments: '{"unitKey":"permission:bash"}'}},
      {seq: 24, time: 704, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c5', name: 'teammate_draft_write', arguments: '{"path":"prompts/a.md","key":"ignored"}'}},
    ]
    const items = eventsToTranscript(events)
    expect(items).toEqual([
      {key: 'ev-20', kind: 'draft-action', toolName: 'teammate_draft_write', path: 'prompts/10-role.md', at: 700},
      {key: 'ev-21', kind: 'draft-action', toolName: 'teammate_draft_delete', path: 'context:rules', at: 701},
      {key: 'ev-22', kind: 'draft-action', toolName: 'teammate_draft_read', path: 'skill:demo', at: 702},
      {key: 'ev-23', kind: 'draft-action', toolName: 'teammate_draft_list', path: 'permission:bash', at: 703},
      {key: 'ev-24', kind: 'draft-action', toolName: 'teammate_draft_write', path: 'prompts/a.md', at: 704},
    ])
    for (const toolName of DRAFT_TOOLS) {
      const single = eventsToTranscript([{seq: 99, time: 1, type: 'tool/call', data: {name: toolName, arguments: '{}'}}])
      expect(single).toHaveLength(1)
    }
  })

  test('returns null path for malformed JSON, non-object JSON, arrays, missing or non-string keys and non-draft tools skipped', () => {
    const cases: unknown[] = ['{bad json', 'null', '[1,2]', '123', null, 42, {path: 123}, {other: 'x'}]
    const events: SessionEventLike[] = cases.map((args, i) => ({seq: 100 + i, time: 800 + i, type: 'tool/call', data: {name: 'teammate_draft_write', arguments: args}}))
    const items = eventsToTranscript(events)
    expect(items).toHaveLength(cases.length)
    for (const item of items) {
      expect(item.kind).toBe('draft-action')
      if (item.kind === 'draft-action') expect(item.path).toBeNull()
    }
    const mixed: SessionEventLike[] = [
      {seq: 200, time: 1, type: 'tool/call', data: {name: 'teammate_run', arguments: '{}'}},
      {seq: 201, time: 2, type: 'tool/call', data: {name: 123, arguments: '{}'}},
      {seq: 202, time: 3, type: 'tool/call'},
      {seq: 203, time: 4, type: 'turn/start', data: {turn: 1}},
      {seq: 204, time: 5, type: 'turn/end', data: {turn: 1, reason: {kind: 'completed'}}},
      {seq: 205, time: 6, type: 'tool/result', data: {message: {role: 'tool'}}},
    ]
    expect(eventsToTranscript(mixed)).toEqual([])
  })
})
