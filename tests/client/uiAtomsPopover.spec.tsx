// @vitest-environment jsdom
import {spyOn} from 'bun:test'
import assert from 'node:assert/strict'
import {act, type ReactElement, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {DefaultPortal, Popover, computePopoverPosition, type PortalComp} from '../../src/client/popover'
import {SegPills, Tag, TmMarkdown, TmModal, makePathImages} from '../../src/client/uiAtoms'

const t = createDictTranslate(en)
const cleanups: Array<() => Promise<void>> = []

const noop = (): void => {}

function closeSpy(): {box: {calls: number}; onClose: () => void} {
  const box = {calls: 0}
  return {
    box,
    onClose: () => {
      box.calls += 1
    },
  }
}

async function mountNode(node: ReactElement): Promise<{host: HTMLElement; root: Root}> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  await act(async () => {
    root.render(node)
  })
  cleanups.push(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  return {host, root}
}

function rectOf(top: number, left: number, width: number, height: number): DOMRect {
  return {top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({top})}
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  for (const m of [...document.querySelectorAll('[role="menu"], [data-primitive="modal"]')]) m.remove()
})

describe('computePopoverPosition and Popover', () => {
  test('re-exports computePopoverPosition from format with exact positioning behavior', () => {
    const below = computePopoverPosition({top: 10, bottom: 30, left: 40, right: 140, width: 100, height: 20}, 1200, 900, 260, 'start')
    assert.equal(below.placement, 'bottom')
    assert.equal(below.left, 40)
    assert.equal(below.top, 38)
    const above = computePopoverPosition({top: 520, bottom: 540, left: 40, right: 140, width: 100, height: 20}, 1200, 560, 260, 'end')
    assert.equal(above.placement, 'top')
    assert.ok('bottom' in above)
  })

  test('DefaultPortal renders into document.body and unmount removes node', async () => {
    const {host} = await mountNode(
      <DefaultPortal>
        <div id="dp-marker">portal body</div>
      </DefaultPortal>,
    )
    assert.equal(host.querySelector('#dp-marker'), null)
    const marker = document.getElementById('dp-marker')
    assert.ok(marker !== null)
    assert.equal(marker.textContent, 'portal body')
    const outerCleanups = cleanups.splice(0)
    for (const fn of outerCleanups) await fn()
    assert.equal(document.getElementById('dp-marker'), null)
  })

  test('Popover returns null when closed and renders fixed menu via default or custom portal when open', async () => {
    const anchor = document.createElement('button')
    anchor.getBoundingClientRect = () => rectOf(100, 50, 120, 30)
    document.body.appendChild(anchor)
    const c = closeSpy()
    const {root} = await mountNode(
      <Popover open={false} onClose={c.onClose} anchorEl={anchor}>
        <div>closed</div>
      </Popover>,
    )
    assert.equal(document.querySelector('[role="menu"]'), null)
    await act(async () => {
      root.render(
        <Popover open onClose={c.onClose} anchorEl={anchor} ariaLabel="Actions">
          <button type="button">Item</button>
        </Popover>,
      )
    })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')
    assert.ok(menu !== null)
    assert.equal(menu.getAttribute('aria-label'), 'Actions')
    assert.equal(menu.style.position, 'fixed')
    assert.ok(menu.style.top !== '')
    assert.equal(menu.parentElement, document.body)
    assert.equal(c.box.calls, 0)
    anchor.remove()
  })

  test('Popover handles placement top/bottom, align end, anchorRef, fallback rect, and custom portal/className', async () => {
    const prevH = window.innerHeight
    const prevW = window.innerWidth
    Object.defineProperty(window, 'innerHeight', {configurable: true, value: 560, writable: true})
    Object.defineProperty(window, 'innerWidth', {configurable: true, value: 1200, writable: true})
    try {
      const lowAnchor = document.createElement('div')
      lowAnchor.getBoundingClientRect = () => rectOf(500, 1100, 100, 40)
      document.body.appendChild(lowAnchor)
      const ref: {current: HTMLElement | null} = {current: lowAnchor}
      await mountNode(
        <Popover open onClose={noop} anchorRef={ref} align="end">
          <span>top menu</span>
        </Popover>,
      )
      const menu1 = document.querySelector<HTMLElement>('[role="menu"]')
      assert.ok(menu1 !== null)
      assert.equal(menu1.style.top, '')
      assert.notEqual(menu1.style.bottom, '')
      const expectedEnd = computePopoverPosition(lowAnchor.getBoundingClientRect(), 1200, 560, 260, 'end')
      assert.equal(menu1.style.left, `${expectedEnd.left}px`)
      await mountNode(
        <Popover open onClose={noop} anchorEl={lowAnchor} anchorRef={{current: document.body}} align="start" className="extra-menu" ariaLabel="custom-align">
          <span>aligned</span>
        </Popover>,
      )
      const menus = [...document.querySelectorAll<HTMLElement>('[role="menu"]')]
      const lastMenu = menus.at(-1)
      assert.ok(lastMenu !== undefined)
      const expectedStart = computePopoverPosition(lowAnchor.getBoundingClientRect(), 1200, 560, 260, 'start')
      assert.equal(lastMenu.style.left, `${expectedStart.left}px`)
      assert.ok(lastMenu.className.includes('extra-menu'))
      const customPortal: PortalComp = (portalProps: {children: ReactNode}) => <div data-custom-portal="yes">{portalProps.children}</div>
      const highAnchor = document.createElement('div')
      highAnchor.getBoundingClientRect = () => rectOf(10, 30, 80, 20)
      await mountNode(
        <Popover open onClose={noop} anchorEl={highAnchor} portal={customPortal}>
          <span>custom</span>
        </Popover>,
      )
      const customWrap = document.querySelector('[data-custom-portal="yes"]')
      assert.ok(customWrap !== null)
      assert.equal(customWrap.querySelector('[role="menu"]')?.textContent, 'custom')
      await mountNode(
        <Popover open onClose={noop} anchorEl={null} anchorRef={{current: null}}>
          <span>fallback</span>
        </Popover>,
      )
      const allMenus = [...document.querySelectorAll<HTMLElement>('[role="menu"]')]
      assert.ok(allMenus.some(m => m.textContent === 'fallback'))
      lowAnchor.remove()
    } finally {
      Object.defineProperty(window, 'innerHeight', {configurable: true, value: prevH, writable: true})
      Object.defineProperty(window, 'innerWidth', {configurable: true, value: prevW, writable: true})
    }
  })

  test('outside click, inside click, anchor click, Escape, non-Escape, non-Node target and listener cleanup', async () => {
    const anchor = document.createElement('button')
    anchor.textContent = 'anchor'
    anchor.getBoundingClientRect = () => rectOf(100, 50, 100, 28)
    document.body.appendChild(anchor)
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    const c = closeSpy()
    const addSpy = spyOn(document, 'addEventListener')
    const removeSpy = spyOn(document, 'removeEventListener')
    try {
      const {root} = await mountNode(
        <Popover open onClose={c.onClose} anchorEl={anchor}>
          <button type="button">Inside</button>
        </Popover>,
      )
      assert.ok(addSpy.mock.calls.some(call => call[0] === 'pointerdown'))
      assert.ok(addSpy.mock.calls.some(call => call[0] === 'keydown'))
      const menu = document.querySelector<HTMLElement>('[role="menu"]')
      assert.ok(menu !== null)
      await act(async () => {
        menu.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 0)
      await act(async () => {
        anchor.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 0)
      let pointerHandler: EventListener | null = null
      for (const call of addSpy.mock.calls) {
        if (call[0] === 'pointerdown' && typeof call[1] === 'function') pointerHandler = call[1]
      }
      assert.ok(pointerHandler !== null)
      const fnRef = pointerHandler
      await act(async () => {
        fnRef(new PointerEvent('pointerdown'))
      })
      assert.equal(c.box.calls, 0)
      await act(async () => {
        outside.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 1)
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
      })
      assert.equal(c.box.calls, 1)
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
      })
      assert.equal(c.box.calls, 2)
      await act(async () => {
        root.render(
          <Popover open={false} onClose={c.onClose} anchorEl={anchor}>
            <span>off</span>
          </Popover>,
        )
      })
      assert.ok(removeSpy.mock.calls.some(call => call[0] === 'pointerdown'))
      assert.ok(removeSpy.mock.calls.some(call => call[0] === 'keydown'))
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
        outside.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 2)
      await act(async () => {
        root.render(
          <Popover open onClose={c.onClose}>
            <span>no anchor</span>
          </Popover>,
        )
      })
      await act(async () => {
        outside.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 3)
      await act(async () => {
        root.unmount()
      })
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
        outside.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      })
      assert.equal(c.box.calls, 3)
      assert.equal(document.querySelector('[role="menu"]'), null)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
      anchor.remove()
      outside.remove()
    }
  })
})

describe('uiAtoms', () => {
  test('makePathImages factory handles undefined and function resolver', () => {
    assert.equal(makePathImages(), undefined)
    const pi = makePathImages(src => (src.endsWith('.png') ? `https://cdn.test/${src}` : undefined))
    assert.ok(pi !== undefined)
    assert.equal(pi.resolve('a.png'), 'https://cdn.test/a.png')
    assert.equal(pi.resolve('b.txt'), undefined)
  })

  test('TmMarkdown renders MarkdownText stub with text for plain and resolved images', async () => {
    const {host} = await mountNode(
      <div>
        <TmMarkdown text="# Title one" />
        <TmMarkdown text="![img](pic.png)" resolveImage={src => `/asset/${src}`} />
      </div>,
    )
    const stubs = [...host.querySelectorAll('[data-primitive="markdown"]')]
    assert.equal(stubs.length, 2)
    assert.equal(stubs[0].textContent, '# Title one')
    assert.equal(stubs[1].textContent, '![img](pic.png)')
    assert.equal(stubs[0].getAttribute('data-variant'), 'body')
  })

  test('TmModal handles closed, open with default/wide/description/tone/footer and close click', async () => {
    const c = closeSpy()
    const closeLabel = t('common.close')
    const {root} = await mountNode(<TmModal open={false} onClose={c.onClose} title="Hidden" closeLabel={closeLabel} />)
    assert.equal(document.querySelector('[data-primitive="modal"]'), null)
    await act(async () => {
      root.render(
        <TmModal open onClose={c.onClose} title="Visible" closeLabel={closeLabel}>
          <p>Modal body text</p>
        </TmModal>,
      )
    })
    const dialog1 = document.querySelector('[data-primitive="modal"]')
    assert.ok(dialog1 !== null)
    assert.equal(dialog1.querySelector('.tm-modal-title')?.textContent, 'Visible')
    assert.equal(dialog1.querySelector('.tm-modal-desc'), null)
    assert.equal(dialog1.querySelector('.tm-modal-footer'), null)
    assert.ok(dialog1.textContent?.includes('Modal body text') ?? false)
    const cls1 = dialog1.className
    await act(async () => {
      root.render(
        <TmModal
          open
          onClose={c.onClose}
          title="Wide"
          closeLabel={closeLabel}
          wide
          description="Helpful desc"
          tone="warning"
          footer={
            <button type="button" id="modal-ok">
              OK
            </button>
          }
        >
          <span>Wide content</span>
        </TmModal>,
      )
    })
    const dialog2 = document.querySelector('[data-primitive="modal"]')
    assert.ok(dialog2 !== null)
    assert.notEqual(cls1, dialog2.className)
    assert.equal(dialog2.querySelector('.tm-modal-desc')?.textContent, 'Helpful desc')
    assert.ok(dialog2.querySelector('.tm-modal-footer')?.querySelector('#modal-ok') !== null)
    const closeBtn = dialog2.querySelector<HTMLButtonElement>(`button[aria-label="${closeLabel}"]`)
    assert.ok(closeBtn !== null)
    await act(async () => {
      closeBtn.click()
    })
    assert.equal(c.box.calls, 1)
    await act(async () => {
      root.render(<TmModal open={false} onClose={c.onClose} title="Wide" closeLabel={closeLabel} wide />)
    })
    assert.equal(document.querySelector('[data-primitive="modal"]'), null)
  })

  test('Tag renders all tones, default tone, custom className and children', async () => {
    const tones = ['neutral', 'draft', 'live', 'hue'] as const
    const {host} = await mountNode(
      <div>
        {tones.map(tone => (
          <Tag key={tone} tone={tone}>
            {tone}
          </Tag>
        ))}
        <Tag>Default</Tag>
        <Tag tone="live" className="custom-tag">
          Extra
        </Tag>
      </div>,
    )
    const spans = [...host.querySelectorAll('span')]
    assert.equal(spans.length, 6)
    const toneClasses = new Set(spans.slice(0, 4).map(s => s.className))
    assert.equal(toneClasses.size, 4)
    assert.equal(spans[4].className, spans[0].className)
    assert.ok(spans[5].className.endsWith('custom-tag'))
    assert.equal(spans[5].textContent, 'Extra')
  })

  test('SegPills renders active state, counts, and fires onChange on option clicks', async () => {
    const received: string[] = []
    const onChange = (v: string): void => {
      received.push(v)
    }
    const options = [
      {value: 'all', label: 'All', count: 12},
      {value: 'draft', label: 'Drafts'},
    ] as const
    const {host} = await mountNode(<SegPills options={options} value="all" onChange={onChange} ariaLabel="Filter mode" />)
    const group = host.querySelector('[role="group"]')
    assert.ok(group !== null)
    assert.equal(group.getAttribute('aria-label'), 'Filter mode')
    const buttons = [...host.querySelectorAll('button')]
    assert.equal(buttons.length, 2)
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'true')
    assert.equal(buttons[1].getAttribute('aria-pressed'), 'false')
    assert.notEqual(buttons[0].className, buttons[1].className)
    assert.ok(buttons[0].textContent?.includes('12') ?? false)
    assert.equal(buttons[1].textContent, 'Drafts')
    await act(async () => {
      buttons[1].click()
    })
    assert.deepEqual(received, ['draft'])
    await act(async () => {
      buttons[0].click()
    })
    assert.deepEqual(received, ['draft', 'all'])
  })
})
