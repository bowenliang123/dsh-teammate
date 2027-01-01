// @vitest-environment jsdom
import {spyOn} from 'bun:test'
import assert from 'node:assert/strict'
import {act, useState, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {AcceptModal, ExportModal, buildExportDownloadUrl, type AcceptModalProps, type ExportModalProps} from '../../src/client/components/AcceptExportModals'
import {ConfirmModal, messageOf, type ConfirmModalProps} from '../../src/client/components/ConfirmModal'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {CLIENT_ROUTES, type ChangeKind} from '../../src/shared/constants'
import type {ChangeItemDto} from '../../src/shared/types'

const t = createDictTranslate(en)
const cleanups: Array<() => Promise<void>> = []

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`)
  return value
}

async function mount(node: ReactElement): Promise<{rerender: (next: ReactElement) => Promise<void>; unmount: () => Promise<void>}> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  await act(async () => {
    root.render(node)
  })
  const unmount = async (): Promise<void> => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
  cleanups.push(unmount)
  return {
    rerender: async (next: ReactElement): Promise<void> => {
      await act(async () => {
        root.render(next)
      })
    },
    unmount,
  }
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  for (const el of [...document.querySelectorAll('[role="dialog"]')]) el.remove()
})

function counter(): {box: {value: number}; inc: () => void} {
  const box = {value: 0}
  return {
    box,
    inc: () => {
      box.value += 1
    },
  }
}

function recorder<T>(): {items: T[]; push: (item: T) => void} {
  const items: T[] = []
  return {
    items,
    push: item => {
      items.push(item)
    },
  }
}

function deferred(): {promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void} {
  const box: {resolve?: () => void; reject?: (reason: unknown) => void} = {}
  const promise = new Promise<void>((resolve, reject) => {
    box.resolve = resolve
    box.reject = reject
  })
  return {
    promise,
    resolve: () => {
      box.resolve?.()
    },
    reject: reason => {
      box.reject?.(reason)
    },
  }
}

function deferredValue<T>(): {promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void} {
  const box: {resolve?: (value: T) => void; reject?: (reason: unknown) => void} = {}
  const promise = new Promise<T>((resolve, reject) => {
    box.resolve = resolve
    box.reject = reject
  })
  return {
    promise,
    resolve: value => {
      box.resolve?.(value)
    },
    reject: reason => {
      box.reject?.(reason)
    },
  }
}

const resolveVoid = async (): Promise<void> => {}
const rejectWith =
  (reason: unknown): (() => Promise<void>) =>
  () =>
    Promise.reject(reason)

function dialogs(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
}

function dialogAt(index = 0): HTMLElement {
  return must(dialogs().at(index), `dialog ${index}`)
}

function buttonWithText(text: string, scope: ParentNode = document.body): HTMLButtonElement {
  const match = [...scope.querySelectorAll('button')].find(b => (b.textContent ?? '').trim() === text)
  return must(match, `button "${text}"`)
}

async function click(el: Element): Promise<void> {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

function lastClickedAnchor(spy: {mock: {instances: unknown[]}}): HTMLAnchorElement {
  const last = must(spy.mock.instances.at(-1), 'clicked anchor')
  return last as HTMLAnchorElement
}

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const view = must(el.ownerDocument.defaultView, 'window view')
  const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('missing value setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new view.Event('input', {bubbles: true}))
    await Promise.resolve()
  })
}

function itemOf(kind: ChangeKind, changeKey: string, overlap = false): ChangeItemDto {
  const base = {changeKey, title: `Title ${changeKey}`, op: 'modify' as const, subPath: null, stats: {added: 1, removed: 1}, overlap, baseText: null, currentText: null, lines: []}
  switch (kind) {
    case 'prompt':
      return {...base, kind, blockSlug: 'p1', order: 0}
    case 'context':
      return {...base, kind, blockSlug: 'c1', order: 1}
    case 'skill':
      return {...base, kind, descLines: [], attachedAdded: [], attachedRemoved: []}
    case 'resource':
      return {...base, kind, rows: [], resKind: 'file', bundled: false}
    case 'permission':
      return {...base, kind, tool: 'run_code', fromText: 'ask', toText: 'allow', toAllowed: true}
    case 'profile':
      return {...base, kind, part: 'body'}
  }
}

function sixItems(): ChangeItemDto[] {
  return [
    itemOf('prompt', 'k-prompt', true),
    itemOf('context', 'k-context'),
    itemOf('skill', 'k-skill'),
    itemOf('resource', 'k-resource'),
    itemOf('permission', 'k-permission'),
    itemOf('profile', 'k-profile'),
  ]
}

function acceptProps(overrides?: Partial<AcceptModalProps>): AcceptModalProps {
  const items = overrides?.items ?? sixItems()
  return {
    open: true,
    draftId: 'd1',
    draftTitle: 'Refine API prompt',
    items,
    suggestedVersion: '1.4.0',
    selectedKeys: items.map(item => item.changeKey),
    t,
    closeLabel: 'Close accept modal',
    onClose: () => {},
    onToggleKey: () => {},
    onSubmit: async () => ({version: '1.4.0'}),
    ...overrides,
  }
}

function exportProps(overrides?: Partial<ExportModalProps>): ExportModalProps {
  return {open: true, slug: 'writer', hasLocalResources: false, t, closeLabel: 'Close export modal', onClose: () => {}, ...overrides}
}

function confirmProps(overrides?: Partial<ConfirmModalProps>): ConfirmModalProps {
  return {
    open: true,
    title: 'Delete teammate?',
    desc: 'You can restore it later.',
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel',
    closeLabel: 'Close confirm modal',
    onClose: () => {},
    onConfirm: resolveVoid,
    ...overrides,
  }
}

describe('ConfirmModal', () => {
  test('closed renders nothing, open renders title/desc/labels and cancel closes without confirming', async () => {
    const closed = counter()
    const confirmed = counter()
    const view = await mount(<ConfirmModal {...confirmProps({open: false, onClose: closed.inc})} />)
    assert.equal(dialogs().length, 0)
    await view.rerender(
      <ConfirmModal
        {...confirmProps({
          onClose: closed.inc,
          onConfirm: async () => {
            confirmed.inc()
          },
        })}
      />,
    )
    const dialog = dialogAt()
    assert.equal(must(dialog.querySelector('.tm-modal-title'), 'title').textContent, 'Delete teammate?')
    assert.equal(must(dialog.querySelector('.tm-modal-desc'), 'desc').textContent, 'You can restore it later.')
    await click(buttonWithText('Cancel', dialog))
    assert.equal(closed.box.value, 1)
    assert.equal(confirmed.box.value, 0)
  })

  test('omitted desc and default tone render no description and resolve closes via parent', async () => {
    function Host(): ReactElement {
      const [open, setOpen] = useState(true)
      return (
        <ConfirmModal
          open={open}
          title="Discard draft"
          confirmLabel="Discard"
          cancelLabel="Keep"
          closeLabel="Dismiss"
          tone="default"
          onClose={() => {
            setOpen(false)
          }}
          onConfirm={async () => {
            await Promise.resolve()
          }}
        />
      )
    }
    await mount(<Host />)
    assert.equal(dialogAt().querySelector('.tm-modal-desc'), null)
    await click(buttonWithText('Discard', dialogAt()))
    assert.equal(dialogs().length, 0)
  })

  test('busy guards cancel and Modal close, rejection shows Error message and keeps dialog open, close clears error', async () => {
    const d = deferred()
    const closed = counter()
    await mount(<ConfirmModal {...confirmProps({tone: 'warning', onClose: closed.inc, onConfirm: () => d.promise})} />)
    const confirmBtn = buttonWithText('Delete', dialogAt())
    await click(confirmBtn)
    assert.equal(confirmBtn.disabled, true)
    await click(buttonWithText('Cancel', dialogAt()))
    assert.equal(closed.box.value, 0)
    await click(must(dialogAt().querySelector('button[aria-label="Close confirm modal"]'), 'modal close button'))
    assert.equal(closed.box.value, 0)
    await act(async () => {
      d.reject(new Error('Disk write failed'))
    })
    assert.equal(dialogs().length, 1)
    const alertEl = must(dialogAt().querySelector('[role="alert"]'), 'alert')
    assert.ok(alertEl.textContent?.includes('Disk write failed'))
    assert.equal(confirmBtn.disabled, false)
    await click(must(dialogAt().querySelector('button[aria-label="Close confirm modal"]'), 'modal close button'))
    assert.equal(closed.box.value, 1)
    assert.equal(dialogAt().querySelector('[role="alert"]'), null)
  })

  test('string rejection renders raw message and cancel clears error', async () => {
    const closed = counter()
    await mount(<ConfirmModal {...confirmProps({onClose: closed.inc, onConfirm: rejectWith('conflict')})} />)
    await click(buttonWithText('Delete', dialogAt()))
    assert.equal(dialogAt().querySelector('[role="alert"]')?.textContent, 'conflict')
    await click(buttonWithText('Cancel', dialogAt()))
    assert.equal(closed.box.value, 1)
    assert.equal(dialogAt().querySelector('[role="alert"]'), null)
  })

  test('messageOf handles Error, string, number, boolean, and other values', () => {
    assert.equal(messageOf(new Error('bad')), 'bad')
    assert.equal(messageOf('raw'), 'raw')
    assert.equal(messageOf(503), '503')
    assert.equal(messageOf(false), 'false')
    assert.equal(messageOf({reason: 1}), 'Request failed')
    assert.equal(messageOf(null), 'Request failed')
  })
})

describe('AcceptModal', () => {
  test('renders title, count, six kind summary chips, overlap warnings, and toggles item checkboxes', async () => {
    const toggled = recorder<string>()
    const closed = counter()
    await mount(<AcceptModal {...acceptProps({onToggleKey: toggled.push, onClose: closed.inc})} />)
    const dialog = dialogAt()
    assert.equal(must(dialog.querySelector('.tm-modal-title'), 'title').textContent, t('modal.acceptTitle'))
    assert.ok(dialog.textContent?.includes('Refine API prompt'))
    assert.ok(dialog.textContent?.includes('6 / 6'))
    const summary = must(dialog.querySelector('[data-role="kind-summary"]'), 'summary')
    for (const label of [t('change.promptKind'), t('change.contextKind'), t('change.skillKind'), t('change.resourceKind'), t('change.permissionKind'), t('change.profileKind')]) {
      assert.ok(summary.textContent?.includes(label), label)
    }
    assert.ok(dialog.querySelector('[data-role="overlap-banner"]') !== null)
    const boxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    assert.equal(boxes.length, 6)
    assert.ok(boxes.every(b => b.checked))
    await click(must(boxes.at(0), 'first checkbox'))
    assert.deepEqual(toggled.items, ['k-prompt'])
    await click(buttonWithText(t('modal.cancel'), dialog))
    assert.equal(closed.box.value, 1)
    await click(must(dialog.querySelector('button[aria-label="Close accept modal"]'), 'close button'))
    assert.equal(closed.box.value, 2)
  })

  test('partial selection with empty selection and empty items disables confirm and guards form submit', async () => {
    const submitted = recorder<unknown>()
    const onSubmit = async (req: unknown): Promise<unknown> => {
      submitted.push(req)
      return req
    }
    const items = [itemOf('prompt', 'only-key')]
    const view = await mount(<AcceptModal {...acceptProps({items, selectedKeys: [], onSubmit})} />)
    let dialog = dialogAt()
    assert.ok(dialog.querySelector('[data-role="overlap-banner"]') === null)
    assert.equal(must(dialog.querySelector('[data-role="kind-summary"]'), 'summary').children.length, 0)
    assert.ok(dialog.textContent?.includes('0 / 1'))
    const confirmBtn = buttonWithText(t('modal.confirmPublish'), dialog)
    assert.equal(confirmBtn.disabled, true)
    const box = must(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]'), 'checkbox')
    assert.equal(box.checked, false)
    await click(box)
    const form = must(dialog.querySelector('form'), 'form')
    await act(async () => {
      form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}))
    })
    assert.equal(submitted.items.length, 0)

    await view.rerender(<AcceptModal {...acceptProps({items: [], selectedKeys: [], onSubmit})} />)
    dialog = dialogAt()
    assert.ok(dialog.textContent?.includes(t('draft.emptyOpen')))
    assert.ok(dialog.textContent?.includes('0 / 0'))
    assert.equal(buttonWithText(t('modal.confirmPublish'), dialog).disabled, true)
  })

  test('form submit event with selected items calls onSubmit and prevents default', async () => {
    const received: unknown[] = []
    const closed = counter()
    await mount(
      <AcceptModal
        {...acceptProps({
          selectedKeys: ['k-context'],
          onSubmit: async req => {
            received.push(req)
            return 'done'
          },
          onClose: closed.inc,
        })}
      />,
    )
    const form = must(dialogAt().querySelector('form'), 'form')
    const evt = new Event('submit', {bubbles: true, cancelable: true})
    await act(async () => {
      form.dispatchEvent(evt)
    })
    assert.equal(evt.defaultPrevented, true)
    assert.deepEqual(received, [{draftId: 'd1', changeKeys: ['k-context'], newVersion: '1.4.0'}])
    assert.equal(closed.box.value, 1)
  })
  test('toggling all keys through parent callback syncs selection count and submit disabled state', async () => {
    function Host(): ReactElement {
      const [keys, setKeys] = useState<readonly string[]>(['k-a'])
      const toggle = (key: string): void => {
        setKeys(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]))
      }
      return <AcceptModal {...acceptProps({items: [itemOf('skill', 'k-a'), itemOf('context', 'k-b')], selectedKeys: keys, onToggleKey: toggle})} />
    }
    await mount(<Host />)
    const firstBox = must(dialogAt().querySelector<HTMLInputElement>('input[type="checkbox"]'), 'first box')
    await click(firstBox)
    assert.equal(buttonWithText(t('modal.confirmPublish'), dialogAt()).disabled, true)
    assert.ok(dialogAt().textContent?.includes('0 / 2'))
    await click(firstBox)
    assert.equal(buttonWithText(t('modal.confirmPublish'), dialogAt()).disabled, false)
    assert.ok(dialogAt().textContent?.includes('1 / 2'))
  })

  test('submit trims version and note, passes changeKeys, calls onAccepted with result, and closes on success', async () => {
    const d = deferredValue<unknown>()
    const received: unknown[] = []
    const accepted = recorder<unknown>()
    const closed = counter()
    await mount(
      <AcceptModal
        {...acceptProps({
          selectedKeys: ['k-prompt', 'k-skill'],
          onSubmit: req => {
            received.push(req)
            return d.promise
          },
          onAccepted: accepted.push,
          onClose: closed.inc,
        })}
      />,
    )
    const dialog = dialogAt()
    const versionInput = must(dialog.querySelector<HTMLInputElement>('[data-field="version"]'), 'version input')
    const noteInput = must(dialog.querySelector<HTMLTextAreaElement>('[data-field="note"]'), 'note input')
    assert.equal(versionInput.value, '1.4.0')
    await typeInto(versionInput, '  2.0.0  ')
    await typeInto(noteInput, '  ship it  ')
    const confirmBtn = buttonWithText(t('modal.confirmPublish'), dialog)
    await click(confirmBtn)
    assert.equal(confirmBtn.disabled, true)
    await act(async () => {
      d.resolve({version: '2.0.0', remainingChangeCount: 4})
    })
    assert.deepEqual(received, [{draftId: 'd1', changeKeys: ['k-prompt', 'k-skill'], newVersion: '2.0.0', note: 'ship it'}])
    assert.deepEqual(accepted.items, [{version: '2.0.0', remainingChangeCount: 4}])
    assert.equal(closed.box.value, 1)
    assert.equal(confirmBtn.disabled, false)
  })

  test('whitespace version and note omit optional fields and omitted onAccepted does not throw', async () => {
    const received: unknown[] = []
    const closed = counter()
    await mount(
      <AcceptModal
        {...acceptProps({
          onSubmit: async req => {
            received.push(req)
            return null
          },
          onClose: closed.inc,
        })}
      />,
    )
    const dialog = dialogAt()
    await typeInto(must(dialog.querySelector<HTMLInputElement>('[data-field="version"]'), 'version input'), '   ')
    await typeInto(must(dialog.querySelector<HTMLTextAreaElement>('[data-field="note"]'), 'note input'), '  ')
    await click(buttonWithText(t('modal.confirmPublish'), dialog))
    assert.deepEqual(received, [{draftId: 'd1', changeKeys: sixItems().map(i => i.changeKey)}])
    assert.equal(closed.box.value, 1)
  })

  test('reject keeps modal open with error, busy blocks close and duplicate submit, close resets error', async () => {
    const d = deferredValue<unknown>()
    let calls = 0
    const closed = counter()
    await mount(
      <AcceptModal
        {...acceptProps({
          onSubmit: () => {
            calls += 1
            return d.promise
          },
          onClose: closed.inc,
        })}
      />,
    )
    const dialog = dialogAt()
    const confirmBtn = buttonWithText(t('modal.confirmPublish'), dialog)
    await click(confirmBtn)
    assert.equal(calls, 1)
    assert.equal(confirmBtn.disabled, true)
    const form = must(dialog.querySelector('form'), 'form')
    await act(async () => {
      form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}))
    })
    assert.equal(calls, 1)
    await click(must(dialog.querySelector('button[aria-label="Close accept modal"]'), 'close button'))
    assert.equal(closed.box.value, 0)
    await click(buttonWithText(t('modal.cancel'), dialog))
    assert.equal(closed.box.value, 0)
    await act(async () => {
      d.reject(new Error('Version already exists'))
    })
    assert.equal(dialogs().length, 1)
    assert.equal(dialog.querySelector('[role="alert"]')?.textContent, 'Version already exists')
    assert.equal(confirmBtn.disabled, false)
    assert.equal(closed.box.value, 0)
    await click(buttonWithText(t('modal.cancel'), dialog))
    assert.equal(closed.box.value, 1)
    assert.equal(dialog.querySelector('[role="alert"]'), null)
  })

  test('remount with new draft key resets local version and note from props', async () => {
    const first = acceptProps({draftId: 'd1', draftTitle: 'Draft One', suggestedVersion: '1.1.0'})
    const view = await mount(<AcceptModal key={`${first.draftId}-0`} {...first} />)
    await typeInto(must(dialogAt().querySelector<HTMLInputElement>('[data-field="version"]'), 'version input'), '9.9.9')
    await typeInto(must(dialogAt().querySelector<HTMLTextAreaElement>('[data-field="note"]'), 'note input'), 'scratch')
    const second = acceptProps({draftId: 'd2', draftTitle: 'Draft Two', suggestedVersion: '3.2.1'})
    await view.rerender(<AcceptModal key={`${second.draftId}-0`} {...second} />)
    assert.equal(must(dialogAt().querySelector<HTMLInputElement>('[data-field="version"]'), 'version input').value, '3.2.1')
    assert.equal(must(dialogAt().querySelector<HTMLTextAreaElement>('[data-field="note"]'), 'note input').value, '')
    assert.ok(dialogAt().textContent?.includes('Draft Two'))
  })
})

describe('ExportModal and buildExportDownloadUrl', () => {
  test('buildExportDownloadUrl encodes slug, mode, and includeResources boolean', () => {
    assert.equal(buildExportDownloadUrl('api design', 'package', false), `${CLIENT_ROUTES.export}?slug=api+design&mode=package&includeResources=false`)
    assert.equal(buildExportDownloadUrl('writer', 'archive', true), `${CLIENT_ROUTES.export}?slug=writer&mode=archive&includeResources=true`)
  })

  test('no local resources hides checkbox and download triggers anchor click with package URL then closes', async () => {
    const closed = counter()
    const clickSpy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await mount(<ExportModal {...exportProps({memberTitle: 'Writer Pro', onClose: closed.inc})} />)
      const dialog = dialogAt()
      assert.ok(dialog.textContent?.includes('Writer Pro'))
      assert.equal(dialog.querySelector('input[type="checkbox"]'), null)
      const pkg = must(dialog.querySelector<HTMLInputElement>('input[type="radio"][value="package"]'), 'package radio')
      assert.equal(pkg.checked, true)
      await click(buttonWithText(t('modal.download'), dialog))
      assert.equal(clickSpy.mock.calls.length, 1)
      const anchor = lastClickedAnchor(clickSpy)
      assert.equal(anchor.getAttribute('href'), `${CLIENT_ROUTES.export}?slug=writer&mode=package&includeResources=false`)
      assert.equal(closed.box.value, 1)
    } finally {
      clickSpy.mockRestore()
    }
  })

  test('local resources toggles checkbox on and off and switches archive/package modes for URL', async () => {
    const closed = counter()
    const clickSpy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await mount(<ExportModal {...exportProps({slug: 'api design', hasLocalResources: true, onClose: closed.inc})} />)
      const dialog = dialogAt()
      assert.ok(dialog.textContent?.includes('api design'))
      const checkbox = must(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]'), 'resources checkbox')
      assert.equal(checkbox.checked, false)
      await click(checkbox)
      assert.equal(checkbox.checked, true)
      await click(checkbox)
      assert.equal(checkbox.checked, false)
      await click(checkbox)
      assert.equal(checkbox.checked, true)
      const pkg = must(dialog.querySelector<HTMLInputElement>('input[type="radio"][value="package"]'), 'package radio')
      const arc = must(dialog.querySelector<HTMLInputElement>('input[type="radio"][value="archive"]'), 'archive radio')
      await click(arc)
      assert.equal(arc.checked, true)
      assert.equal(pkg.checked, false)
      await click(pkg)
      assert.equal(pkg.checked, true)
      assert.equal(arc.checked, false)
      await click(arc)
      assert.equal(arc.checked, true)
      await click(buttonWithText(t('modal.download'), dialog))
      assert.equal(clickSpy.mock.calls.length, 1)
      const anchor = lastClickedAnchor(clickSpy)
      assert.equal(anchor.getAttribute('href'), `${CLIENT_ROUTES.export}?slug=api+design&mode=archive&includeResources=true`)
      assert.equal(closed.box.value, 1)
    } finally {
      clickSpy.mockRestore()
    }
  })

  test('two ExportModal instances use independent radio names, independent state, and close via modal/cancel buttons', async () => {
    const closeA = counter()
    const closeB = counter()
    const clickSpy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await mount(
        <div>
          <ExportModal {...exportProps({slug: 'alpha', hasLocalResources: true, onClose: closeA.inc})} />
          <ExportModal {...exportProps({slug: 'beta', hasLocalResources: true, onClose: closeB.inc})} />
        </div>,
      )
      const list = dialogs()
      assert.equal(list.length, 2)
      const a = must(list.at(0), 'dialog A')
      const b = must(list.at(1), 'dialog B')
      const pkgA = must(a.querySelector<HTMLInputElement>('input[type="radio"][value="package"]'), 'pkg A')
      const arcA = must(a.querySelector<HTMLInputElement>('input[type="radio"][value="archive"]'), 'arc A')
      const pkgB = must(b.querySelector<HTMLInputElement>('input[type="radio"][value="package"]'), 'pkg B')
      const arcB = must(b.querySelector<HTMLInputElement>('input[type="radio"][value="archive"]'), 'arc B')
      assert.notEqual(pkgA.name, pkgB.name)
      assert.notEqual(pkgA.name, '')
      await click(arcA)
      assert.equal(arcA.checked, true)
      assert.equal(pkgB.checked, true)
      assert.equal(arcB.checked, false)
      await click(buttonWithText(t('modal.download'), a))
      assert.equal(clickSpy.mock.calls.length, 1)
      assert.equal(lastClickedAnchor(clickSpy).getAttribute('href'), `${CLIENT_ROUTES.export}?slug=alpha&mode=archive&includeResources=false`)
      assert.equal(closeA.box.value, 1)
      assert.equal(closeB.box.value, 0)
      await click(buttonWithText(t('modal.cancel'), b))
      assert.equal(closeB.box.value, 1)
      await click(must(b.querySelector('button[aria-label="Close export modal"]'), 'export close button'))
      assert.equal(closeB.box.value, 2)
      assert.equal(clickSpy.mock.calls.length, 1)
    } finally {
      clickSpy.mockRestore()
    }
  })
})
