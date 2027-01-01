import {mock} from 'bun:test'
import {Button, MarkdownText, Modal} from './primitiveStubs'

;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

if (typeof Element === 'undefined') Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: undefined})

if (typeof Element !== 'undefined' && Element.prototype.scrollIntoView === undefined) Element.prototype.scrollIntoView = () => {}

void mock.module('@deepseek-ai/dsh-client-ui-primitives', () => ({MarkdownText, Modal, Button}))
