// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {ChangeCards, ChangeGroupHeader, kindLabelKey, visibleChangeItems} from '../../src/client/views/ChangeCards'
import {CHANGE_KINDS, type ChangeKind} from '../../src/shared/constants'
import {allVariantItems, profileFieldFixture, promptFixture, resourceFixture, skillFixture} from './changeCardFixtures'

const t = createDictTranslate(en)
const cleanups: Array<() => Promise<void>> = []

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

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
})

function cardOf(host: HTMLElement, key: string): HTMLElement {
  const el = host.querySelector<HTMLElement>(`[data-chg-key="${key}"]`)
  assert.ok(el !== null, `missing card ${key}`)
  return el
}

describe('ChangeCards list and headers', () => {
  test('kindLabelKey maps all six kinds to existing locale keys', () => {
    for (const kind of CHANGE_KINDS) {
      const key = kindLabelKey[kind]
      assert.equal(typeof key, 'string')
      assert.notEqual(t(key), key)
    }
  })

  test('visibleChangeItems filters by kind and passes all through for all group', () => {
    const items = allVariantItems()
    assert.equal(visibleChangeItems(items, 'all').length, items.length)
    assert.notEqual(visibleChangeItems(items, 'all'), items)
    for (const kind of CHANGE_KINDS) {
      const filtered = visibleChangeItems(items, kind)
      const expected = items.filter(i => i.kind === kind)
      assert.equal(filtered.length, expected.length)
      assert.ok(filtered.length > 0)
      assert.ok(filtered.every(i => i.kind === kind))
    }
  })

  test('empty items renders empty state with no cards', async () => {
    const {host} = await mountNode(<ChangeCards items={[]} t={t} selectable={false} selectedKeys={[]} />)
    assert.equal(host.querySelectorAll('[data-chg-key]').length, 0)
    assert.ok((host.textContent ?? '').includes(t('diff.noChanges')))
  })

  test('renders group summary and all kind/op/header metadata cleanly', async () => {
    const items = allVariantItems()
    const {host} = await mountNode(<ChangeCards items={items} t={t} selectable={false} selectedKeys={[]} />)
    const group = host.querySelector('[data-part="group-header"]')
    assert.ok(group !== null)
    for (const kind of CHANGE_KINDS) {
      const chip: Element | null = group.querySelector(`[data-kind-count="${kind}"]`)
      assert.ok(chip !== null)
      const count = items.filter(i => i.kind === kind).length
      assert.ok((chip.textContent ?? '').includes(String(count)))
      assert.ok((chip.textContent ?? '').includes(t(kindLabelKey[kind])))
    }
    assert.equal(host.querySelectorAll('[data-chg-key]').length, items.length)
    assert.equal(host.querySelectorAll('input[type="checkbox"]').length, 0)

    const p = cardOf(host, 'k-prompt')
    assert.ok((p.textContent ?? '').includes(t('change.promptKind')))
    assert.ok((p.textContent ?? '').includes(t('change.modify')))
    assert.ok((p.textContent ?? '').includes('+4'))
    assert.ok((p.textContent ?? '').includes('-2'))
    const order = p.querySelector('[data-part="order-change"]')
    assert.ok(order !== null)
    assert.ok((order.textContent ?? '').includes('1 -> 4'))
    assert.ok((order.textContent ?? '').includes(t('diff.reorder')))
    const reason = p.querySelector('[data-part="reason"]')
    assert.ok(reason !== null)
    assert.ok((reason.textContent ?? '').includes('Tighten structure'))
    assert.ok((reason.textContent ?? '').includes(t('change.reason')))
    const subPath = p.querySelector('[data-part="sub-path"]')
    assert.ok(subPath !== null)
    assert.ok((subPath.textContent ?? '').includes('units/k-prompt.md'))

    const addCard = cardOf(host, 'k-prompt-add')
    assert.ok((addCard.textContent ?? '').includes(t('change.add')))
    assert.equal(addCard.querySelector('[data-part="sub-path"]'), null)
    assert.equal(addCard.querySelector('[data-part="order-change"]'), null)
    assert.equal(addCard.querySelector('[data-part="reason"]'), null)

    const delCard = cardOf(host, 'k-prompt-del')
    assert.ok((delCard.textContent ?? '').includes(t('change.remove')))
    assert.ok((delCard.querySelector('[data-part="order-change"]')?.textContent ?? '').includes('3 -> 1'))

    const skillTitle = cardOf(host, 'k-skill').querySelector('[data-part="title"]')
    assert.ok(skillTitle !== null)
  })

  test('onlyChanges defaults false and passes explicit true/false to bodies', async () => {
    const p = promptFixture({changeKey: 'only-p'})
    const r = resourceFixture({changeKey: 'only-r'})
    const {host: defaultHost} = await mountNode(<ChangeCards items={[p, r]} t={t} selectable={false} selectedKeys={[]} />)
    assert.ok((cardOf(defaultHost, 'only-p').textContent ?? '').includes('shared context line'))
    assert.ok(cardOf(defaultHost, 'only-r').querySelector('[data-res-label="Mode"]') !== null)

    const {host: onlyHost} = await mountNode(<ChangeCards items={[p, r]} t={t} selectable={false} selectedKeys={[]} onlyChanges={true} />)
    assert.ok(!(cardOf(onlyHost, 'only-p').textContent ?? '').includes('shared context line'))
    assert.ok((cardOf(onlyHost, 'only-p').textContent ?? '').includes('fresh phrase added'))
    assert.equal(cardOf(onlyHost, 'only-r').querySelector('[data-res-label="Mode"]'), null)

    const {host: explicitFalse} = await mountNode(<ChangeCards items={[p]} t={t} selectable={false} selectedKeys={[]} onlyChanges={false} />)
    assert.ok((cardOf(explicitFalse, 'only-p').textContent ?? '').includes('shared context line'))
  })

  test('selectable checkboxes reflect selectedKeys and toggle callback safely with or without handler', async () => {
    const first = promptFixture({changeKey: 'cb-1'})
    const second = profileFieldFixture('tags', {changeKey: 'cb-2'})
    const calls: string[] = []
    const {host} = await mountNode(
      <ChangeCards
        items={[first, second]}
        t={t}
        selectable={true}
        selectedKeys={['cb-2']}
        onToggleKey={key => {
          calls.push(key)
        }}
      />,
    )
    const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    assert.equal(boxes.length, 2)
    assert.equal(boxes[0].checked, false)
    assert.equal(boxes[1].checked, true)
    await act(async () => {
      boxes[0].click()
    })
    assert.deepEqual(calls, ['cb-1'])
    await act(async () => {
      boxes[1].click()
    })
    assert.deepEqual(calls, ['cb-1', 'cb-2'])

    const {host: noHandlerHost} = await mountNode(<ChangeCards items={[first]} t={t} selectable={true} selectedKeys={[]} />)
    const orphan = noHandlerHost.querySelector<HTMLInputElement>('input[type="checkbox"]')
    assert.ok(orphan !== null)
    await act(async () => {
      orphan.click()
    })
    assert.deepEqual(calls, ['cb-1', 'cb-2'])
  })

  test('collapse chevrons collapse and expand cards independently', async () => {
    const a = promptFixture({changeKey: 'col-a', title: 'Alpha block'})
    const b = skillFixture({changeKey: 'col-b', title: 'Beta skill'})
    const {host} = await mountNode(<ChangeCards items={[a, b]} t={t} selectable={false} selectedKeys={[]} />)
    const cardA = cardOf(host, 'col-a')
    const cardB = cardOf(host, 'col-b')
    const btnA = cardA.querySelector<HTMLButtonElement>('[data-part="collapse-toggle"]')
    const btnB = cardB.querySelector<HTMLButtonElement>('[data-part="collapse-toggle"]')
    assert.ok(btnA !== null)
    assert.ok(btnB !== null)
    assert.equal(btnA.getAttribute('aria-expanded'), 'true')
    assert.equal(btnA.getAttribute('aria-label'), t('change.collapse'))
    assert.ok(cardA.querySelector('[data-part="card-body"]') !== null)

    await act(async () => {
      btnA.click()
    })
    assert.equal(cardA.getAttribute('data-collapsed'), 'true')
    assert.equal(cardA.querySelector('[data-part="card-body"]'), null)
    assert.equal(btnA.getAttribute('aria-expanded'), 'false')
    assert.equal(btnA.getAttribute('aria-label'), t('change.expand'))
    assert.equal(btnB.getAttribute('aria-expanded'), 'true')
    assert.ok(cardB.querySelector('[data-part="card-body"]') !== null)

    await act(async () => {
      btnB.click()
    })
    assert.equal(cardB.getAttribute('data-collapsed'), 'true')
    assert.equal(cardB.querySelector('[data-part="card-body"]'), null)

    await act(async () => {
      btnA.click()
    })
    assert.equal(cardA.getAttribute('data-collapsed'), 'false')
    assert.ok(cardA.querySelector('[data-part="card-body"]') !== null)
    assert.ok((cardA.textContent ?? '').includes('Alpha block'))
    assert.equal(cardB.getAttribute('data-collapsed'), 'true')

    await act(async () => {
      btnB.click()
    })
    assert.equal(cardB.getAttribute('data-collapsed'), 'false')
    assert.ok(cardB.querySelector('[data-part="card-body"]') !== null)
  })

  test('ChangeGroupHeader renders standalone for empty and multi-kind lists', async () => {
    const {host: emptyHost} = await mountNode(<ChangeGroupHeader items={[]} t={t} />)
    assert.ok((emptyHost.textContent ?? '').includes(`0 ${t('draft.itemsUnit')}`))
    assert.equal(emptyHost.querySelectorAll('[data-kind-count]').length, 0)

    const kinds: ChangeKind[] = ['prompt', 'skill', 'skill']
    const items = kinds.map((k, i) => (k === 'prompt' ? promptFixture({changeKey: `gh-${i}`}) : skillFixture({changeKey: `gh-${i}`})))
    const {host} = await mountNode(<ChangeGroupHeader items={items} t={t} />)
    assert.equal(host.querySelectorAll('[data-kind-count]').length, 2)
    assert.ok((host.querySelector('[data-kind-count="skill"]')?.textContent ?? '').includes('2'))
  })

  test('changes.module.css has clean single-line rules and required classes', () => {
    const text = readFileSync('src/client/styles/changes.module.css', 'utf8')
    const lines = text.trimEnd().split('\n')
    assert.ok(lines.length > 20)
    for (const line of lines) {
      assert.ok(line.length > 0, 'no blank lines allowed')
      assert.ok(line.endsWith('}'), `rule must end with } on one line: ${line}`)
    }
    const required = [
      'list',
      'groupHeader',
      'groupTotal',
      'groupChip',
      'emptyState',
      'card',
      'cardHead',
      'checkbox',
      'kindTag',
      'opBadge',
      'opAdd',
      'opRemove',
      'opModify',
      'title',
      'subPath',
      'stats',
      'statAdded',
      'statRemoved',
      'orderBadge',
      'collapseBtn',
      'cardBody',
      'reasonRow',
      'reasonLabel',
      'reasonText',
      'bodyRoot',
      'sectionBlock',
      'sectionLabel',
      'chipRow',
      'chipAdded',
      'chipRemoved',
      'resMeta',
      'resKindBadge',
      'bundledBadge',
      'bundledExternal',
      'resRows',
      'resRow',
      'resLabel',
      'resOld',
      'resNew',
      'arrow',
      'permRow',
      'toolChip',
      'flowChip',
      'flowFrom',
      'flowTo',
      'allowTag',
      'denyTag',
      'fieldWrap',
      'fieldLabel',
      'beforeAfter',
      'beforeAfterCol',
      'colCaption',
      'textBox',
      'tagBox',
      'tagPillAdd',
      'tagPillRemove',
      'selectBox',
      'avatarPair',
      'avatarCol',
      'avatarSideLabel',
      'avatarImg',
      'avatarPlaceholder',
      'overlapBox',
      'overlapHead',
      'overlapPill',
      'threeWayBtn',
      'baseDetails',
      'baseSummary',
      'threeGrid',
      'threeCol',
      'threeLabel',
      'threePre',
    ]
    for (const name of required) assert.ok(text.includes(`.${name}{`), `missing .${name}`)
  })
})
