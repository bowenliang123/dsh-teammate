// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {
  ChangeBody,
  ChangeItemBody,
  OverlapSection,
  PermissionBody,
  ProfileAvatarBody,
  ProfileBodyView,
  ProfileFieldBody,
  PromptContextBody,
  ResourceBody,
  SkillBody,
  avatarDataUrl,
  rowsForChanges,
  sanitizeSvg,
  svgDataUri,
} from '../../src/client/views/changeBodies'
import type {ChangeItemDto} from '../../src/shared/types'
import {
  SAMPLE_DIFF_LINES,
  SAMPLE_SVG_A,
  SAMPLE_SVG_B,
  allVariantItems,
  contextFixture,
  permissionFixture,
  profileAvatarFixture,
  profileBodyFixture,
  profileFieldDto,
  profileFieldFixture,
  promptFixture,
  resourceFixture,
  skillFixture,
} from './changeCardFixtures'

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

describe('pure svg and row helpers', () => {
  test('svgDataUri builds encoded utf-8 data uri and strips unsafe svg content', () => {
    const uri = svgDataUri(SAMPLE_SVG_A)
    assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'))
    assert.equal(decodeURIComponent(uri.slice(uri.indexOf(',') + 1)), SAMPLE_SVG_A)
    const dirtyUri = svgDataUri('<svg onload="x()"><script>bad()</script><rect width="4"/></svg>')
    const decoded = decodeURIComponent(dirtyUri.slice(dirtyUri.indexOf(',') + 1))
    assert.ok(!decoded.includes('<script'))
    assert.ok(!decoded.includes('onload='))
    assert.ok(decoded.includes('<rect width="4"/>'))
  })

  test('avatarDataUrl maps null to null and non-null svg to data uri', () => {
    assert.equal(avatarDataUrl(null), null)
    assert.equal(avatarDataUrl(SAMPLE_SVG_B), svgDataUri(SAMPLE_SVG_B))
  })

  test('sanitizeSvg strips script tags, on* handlers, and javascript urls', () => {
    assert.equal(sanitizeSvg(SAMPLE_SVG_A), SAMPLE_SVG_A)
    const scriptStripped = sanitizeSvg('<svg><script type="text/javascript">evil()</script><script src="bad.js"/><rect/></svg>')
    assert.ok(!scriptStripped.toLowerCase().includes('<script'))
    assert.ok(!scriptStripped.includes('evil()'))
    assert.ok(scriptStripped.includes('<rect/>'))

    const handlersStripped = sanitizeSvg('<svg><circle onload="a()" onmouseover="b()" onclick=c() cx="3"/><g ONFOCUS="d()">t</g></svg>')
    assert.ok(!/\son\w+\s*=/i.test(handlersStripped))
    assert.ok(!handlersStripped.includes('a()'))
    assert.ok(!handlersStripped.includes('b()'))
    assert.ok(!handlersStripped.includes('c()'))
    assert.ok(!handlersStripped.includes('d()'))
    assert.ok(handlersStripped.includes('cx="3"'))

    const singleQuoted = sanitizeSvg("<circle onload='x()'/>")
    assert.equal(singleQuoted, '<circle/>')

    const urlStripped = sanitizeSvg('<svg><a href="javascript:alert(1)">a</a><a href="JaVaScRiPt:evil()">b</a><a href=" javascript :x()">c</a></svg>')
    assert.ok(!urlStripped.toLowerCase().includes('javascript'))
    assert.ok(urlStripped.includes('href="alert(1)"'))
  })

  test('rowsForChanges filters ctx and gap only when onlyChanges true', () => {
    const only = rowsForChanges(SAMPLE_DIFF_LINES, true)
    assert.ok(only.length > 0)
    assert.ok(only.every(r => r.kind !== 'ctx' && r.kind !== 'gap'))
    const all = rowsForChanges(SAMPLE_DIFF_LINES, false)
    assert.equal(all.length, SAMPLE_DIFF_LINES.length)
    assert.ok(all.some(r => r.kind === 'gap'))
  })
})

describe('changeBodies kind bodies', () => {
  test('ChangeBody and ChangeItemBody render every ChangeItemDto variant cleanly', async () => {
    const items = allVariantItems()
    const {host} = await mountNode(
      <div>
        {items.map(item => (
          <ChangeBody key={item.changeKey} item={item} t={t} onlyChanges={false} />
        ))}
      </div>,
    )
    assert.equal(host.querySelectorAll('[data-kind-body]').length, items.length)
    const {host: onlyHost} = await mountNode(
      <div>
        {items.map(item => (
          <ChangeItemBody key={item.changeKey} item={item} t={t} onlyChanges={true} />
        ))}
      </div>,
    )
    assert.equal(onlyHost.querySelectorAll('[data-kind-body]').length, items.length)
  })

  test('PromptContextBody renders prompt and context DiffRows with onlyChanges filter', async () => {
    const p = promptFixture()
    const c = contextFixture()
    const {host} = await mountNode(
      <div>
        <PromptContextBody item={p} t={t} onlyChanges={false} />
        <PromptContextBody item={c} t={t} onlyChanges={true} />
      </div>,
    )
    const sections = [...host.querySelectorAll('[data-part="prompt-context-body"]')].map(el => el.textContent ?? '')
    assert.equal(sections.length, 2)
    assert.ok((sections[0] ?? '').includes('shared context line'))
    assert.ok((sections[1] ?? '').includes('fresh phrase added'))
    assert.ok(!(sections[1] ?? '').includes('shared context line'))
  })

  test('SkillBody renders desc diff, body diff, attachment chips, overlap tag and empty chips', async () => {
    const s = skillFixture({overlap: true})
    const {host} = await mountNode(<ChangeBody item={s} t={t} onlyChanges={false} />)
    const text = host.textContent ?? ''
    assert.ok(text.includes(t('change.skillDesc')))
    assert.ok(text.includes('Precise review skill'))
    assert.ok(text.includes('fresh phrase added'))
    assert.ok(text.includes(t('change.extraFiles')))
    assert.equal(host.querySelectorAll('[data-att-chip="added"]').length, 2)
    assert.equal(host.querySelectorAll('[data-att-chip="removed"]').length, 1)
    const overlapPill = host.querySelector('[data-part="overlap-pill"]')
    assert.ok(overlapPill !== null)
    assert.ok((overlapPill.textContent ?? '').includes(t('draft.overlapTag')))

    const {host: emptyChipsHost} = await mountNode(<SkillBody item={skillFixture({attachedAdded: [], attachedRemoved: []})} t={t} onlyChanges={true} />)
    assert.equal(emptyChipsHost.querySelectorAll('[data-att-chip]').length, 0)
    assert.ok(!(emptyChipsHost.textContent ?? '').includes('Skill summary'))
  })

  test('ResourceBody renders rows, resKind, bundled tag, and onlyChanges filtering', async () => {
    for (const resKind of ['file', 'dir', 'url'] as const) {
      const {host} = await mountNode(<ResourceBody item={resourceFixture({resKind, bundled: resKind === 'file'})} t={t} onlyChanges={false} />)
      assert.ok((host.querySelector('[data-part="res-kind"]')?.textContent ?? '').includes(resKind))
      const bundled = host.querySelector('[data-part="res-bundled"]')
      assert.ok(bundled !== null)
      assert.equal(bundled.getAttribute('data-bundled'), resKind === 'file' ? 'true' : 'false')
      assert.ok((bundled.textContent ?? '').includes(resKind === 'file' ? t('change.resourceBundled') : t('change.resourceExternal')))
      assert.equal(host.querySelectorAll('[data-res-label]').length, 3)
      assert.ok((host.textContent ?? '').includes('docs/new.md'))
      assert.ok(host.querySelector('[data-res-label="Mode"]') !== null)
    }

    const filtered = resourceFixture({
      rows: [
        {label: 'Same', oldText: 'keep', newText: 'keep'},
        {label: 'EmptyOld', oldText: '', newText: 'added now'},
        {label: 'EmptyNew', oldText: 'removed now', newText: ''},
      ],
    })
    const {host: onlyHost} = await mountNode(<ResourceBody item={filtered} t={t} onlyChanges={true} />)
    assert.equal(onlyHost.querySelectorAll('[data-res-label]').length, 2)
    assert.equal(onlyHost.querySelector('[data-res-label="Same"]'), null)
    assert.ok((onlyHost.textContent ?? '').includes(t('common.none')))

    const bothEmpty = resourceFixture({
      rows: [
        {label: 'BothEmpty', oldText: '', newText: ''},
        {label: 'Same2', oldText: 'x', newText: 'x'},
      ],
    })
    const {host: fullHost} = await mountNode(<ResourceBody item={bothEmpty} t={t} onlyChanges={false} />)
    assert.equal(fullHost.querySelectorAll('[data-res-label]').length, 2)
    assert.ok((fullHost.querySelector('[data-res-label="BothEmpty"]')?.textContent ?? '').includes(t('common.none')))
  })

  test('PermissionBody renders tool, from-to chips and allow/deny state', async () => {
    const denyItem = permissionFixture({tool: 'teammate_run', fromText: 'allow', toText: 'deny', toAllowed: false})
    const {host: denyHost} = await mountNode(<PermissionBody item={denyItem} t={t} />)
    assert.ok((denyHost.querySelector('[data-part="perm-tool"]')?.textContent ?? '').includes('teammate_run'))
    const flowText = denyHost.querySelector('[data-part="perm-flow"]')?.textContent ?? ''
    assert.ok(flowText.includes('allow'))
    assert.ok(flowText.includes('deny'))
    assert.ok(flowText.includes('->'))
    assert.equal(denyHost.querySelector('[data-allowed="false"]')?.textContent, t('change.deny'))

    const allowItem = permissionFixture({fromText: 'deny', toText: 'allow', toAllowed: true})
    const {host: allowHost} = await mountNode(<PermissionBody item={allowItem} t={t} />)
    assert.equal(allowHost.querySelector('[data-allowed="true"]')?.textContent, t('change.allow'))
  })

  test('ProfileFieldBody renders text, tags, and select fieldType variants', async () => {
    const {host: textHost} = await mountNode(<ProfileFieldBody item={profileFieldFixture('text')} t={t} />)
    assert.ok((textHost.textContent ?? '').includes('Display name'))
    assert.ok((textHost.textContent ?? '').includes('Old reviewer'))
    assert.ok((textHost.textContent ?? '').includes('Sharp reviewer'))

    const {host: tagsHost} = await mountNode(<ChangeBody item={profileFieldFixture('tags')} t={t} onlyChanges={false} />)
    assert.equal(tagsHost.querySelectorAll('[data-tag-chip="added"]').length, 2)
    assert.equal(tagsHost.querySelectorAll('[data-tag-chip="removed"]').length, 1)
    assert.ok((tagsHost.textContent ?? '').includes('beta'))
    assert.ok((tagsHost.textContent ?? '').includes('legacy'))

    const emptyTagsField = {...profileFieldDto('tags'), tagsAdded: [], tagsRemoved: []}
    const {host: zeroTagsHost} = await mountNode(<ProfileFieldBody item={{...profileFieldFixture('tags'), field: emptyTagsField}} t={t} />)
    assert.equal(zeroTagsHost.querySelectorAll('[data-tag-chip]').length, 0)

    const {host: selHost} = await mountNode(<ProfileFieldBody item={profileFieldFixture('select')} t={t} />)
    assert.ok((selHost.textContent ?? '').includes('Mineral hue'))
    assert.ok((selHost.textContent ?? '').includes('mist'))
    assert.ok((selHost.textContent ?? '').includes('celadon'))
    assert.ok((selHost.textContent ?? '').includes(t('version.current')))
    assert.ok((selHost.textContent ?? '').includes(t('change.targetText')))
  })

  test('ProfileBodyView renders DiffRows with onlyChanges true and false', async () => {
    const body = profileBodyFixture()
    const {host: fullHost} = await mountNode(<ProfileBodyView item={body} t={t} onlyChanges={false} />)
    assert.ok((fullHost.textContent ?? '').includes('shared context line'))
    const {host: onlyHost} = await mountNode(<ProfileBodyView item={body} t={t} onlyChanges={true} />)
    assert.ok(!(onlyHost.textContent ?? '').includes('shared context line'))
    assert.ok((onlyHost.textContent ?? '').includes('fresh phrase added'))
  })

  test('OverlapSection toggles three-way comparison and handles null/undefined fields', async () => {
    const rich = profileBodyFixture({overlap: true, baseText: 'BASE-RESUME-TEXT', currentText: 'CUR-RESUME-TEXT', targetText: 'TGT-RESUME-TEXT'})
    const {host} = await mountNode(<ChangeBody item={rich} t={t} onlyChanges={false} />)
    assert.ok(host.querySelector('[data-part="overlap-pill"]') !== null)
    assert.ok((host.querySelector('[data-part="base-details"]')?.textContent ?? '').includes('BASE-RESUME-TEXT'))
    assert.equal(host.querySelector('[data-part="three-grid"]'), null)
    const btn = host.querySelector<HTMLButtonElement>('[data-part="three-way-toggle"]')
    assert.ok(btn !== null)
    assert.equal(btn.textContent, t('diff.showThreeWay'))

    await act(async () => {
      btn.click()
    })
    assert.equal(btn.textContent, t('diff.hideThreeWay'))
    assert.equal(btn.getAttribute('aria-expanded'), 'true')
    const grid = host.querySelector('[data-part="three-grid"]')
    assert.ok(grid !== null)
    assert.ok((grid.textContent ?? '').includes('BASE-RESUME-TEXT'))
    assert.ok((grid.textContent ?? '').includes('CUR-RESUME-TEXT'))
    assert.ok((grid.textContent ?? '').includes('TGT-RESUME-TEXT'))
    assert.ok((grid.textContent ?? '').includes(t('change.baseText')))
    assert.ok((grid.textContent ?? '').includes(t('change.currentText')))
    assert.ok((grid.textContent ?? '').includes(t('change.targetText')))

    await act(async () => {
      btn.click()
    })
    assert.equal(host.querySelector('[data-part="three-grid"]'), null)
    assert.equal(btn.textContent, t('diff.showThreeWay'))

    const nulls = promptFixture({overlap: true, baseText: null, currentText: null, targetText: null})
    const {host: nullHost} = await mountNode(<OverlapSection item={nulls} t={t} />)
    assert.equal(nullHost.querySelector('[data-part="base-details"]'), null)
    const nullBtn = nullHost.querySelector<HTMLButtonElement>('[data-part="three-way-toggle"]')
    assert.ok(nullBtn !== null)
    await act(async () => {
      nullBtn.click()
    })
    assert.equal(nullHost.querySelectorAll('[data-part="three-grid"] pre').length, 3)
    assert.ok((nullHost.querySelector('[data-part="three-grid"]')?.textContent ?? '').split(t('common.none')).length >= 4)

    const undefTarget: ChangeItemDto = permissionFixture({overlap: true, baseText: null, currentText: 'cur', targetText: undefined})
    const {host: undefHost} = await mountNode(<OverlapSection item={undefTarget} t={t} />)
    const undefBtn = undefHost.querySelector<HTMLButtonElement>('[data-part="three-way-toggle"]')
    assert.ok(undefBtn !== null)
    await act(async () => {
      undefBtn.click()
    })
    assert.ok((undefHost.querySelector('[data-part="three-grid"]')?.textContent ?? '').includes('cur'))
    assert.ok((undefHost.querySelector('[data-part="three-grid"]')?.textContent ?? '').includes(t('common.none')))
  })

  test('ProfileAvatarBody renders all four oldSvg/newSvg null and non-null combinations safely', async () => {
    const combos: Array<[string | null, string | null]> = [
      [SAMPLE_SVG_A, SAMPLE_SVG_B],
      [null, SAMPLE_SVG_B],
      [SAMPLE_SVG_A, null],
      [null, null],
    ]
    for (const [oldSvg, newSvg] of combos) {
      const item = profileAvatarFixture(oldSvg, newSvg, {title: 'Avatar preview'})
      const {host} = await mountNode(<ChangeBody item={item} t={t} onlyChanges={false} />)
      if (oldSvg === null) {
        assert.equal(host.querySelector('[data-part="avatar-old-img"]'), null)
        assert.equal(host.querySelector('[data-part="avatar-old-empty"]')?.textContent, t('diff.added'))
      } else {
        const img = host.querySelector<HTMLImageElement>('[data-part="avatar-old-img"]')
        assert.ok(img !== null)
        assert.ok(img.src.startsWith('data:image/svg+xml;charset=utf-8,'))
        assert.ok(img.alt.includes('Avatar preview'))
      }
      if (newSvg === null) {
        assert.equal(host.querySelector('[data-part="avatar-new-img"]'), null)
        assert.equal(host.querySelector('[data-part="avatar-new-empty"]')?.textContent, t('diff.removed'))
      } else {
        const img = host.querySelector<HTMLImageElement>('[data-part="avatar-new-img"]')
        assert.ok(img !== null)
        assert.ok(img.src.startsWith('data:image/svg+xml;charset=utf-8,'))
      }
    }

    const dirty = profileAvatarFixture('<svg onload="evil()"><script>x()</script><circle r="4"/></svg>', null)
    const {host} = await mountNode(<ProfileAvatarBody item={dirty} t={t} />)
    const img = host.querySelector<HTMLImageElement>('[data-part="avatar-old-img"]')
    assert.ok(img !== null)
    const src = img.getAttribute('src') ?? ''
    const decoded = decodeURIComponent(src.slice(src.indexOf(',') + 1))
    assert.ok(!decoded.includes('<script'))
    assert.ok(!decoded.includes('evil()'))
  })
})
