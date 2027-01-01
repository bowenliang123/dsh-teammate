// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {Avatar, hueVars, motifIndexForSlug} from '../../src/client/avatar'
import {HUES, HUE_PALETTE} from '../../src/client/hues'
import {ALL_ICON_NAMES, Icon, type IconName} from '../../src/client/icons'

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

describe('Icon', () => {
  test('renders every icon name with refined 16x16 1.5px stroke geometry and unique paths', async () => {
    assert.equal(ALL_ICON_NAMES.length, 40)
    assert.ok(ALL_ICON_NAMES.includes('medal'))
    const {host} = await mountNode(
      <div>
        {ALL_ICON_NAMES.map(name => (
          <Icon key={name} name={name} />
        ))}
      </div>,
    )
    const svgs = [...host.querySelectorAll('svg')]
    assert.equal(svgs.length, ALL_ICON_NAMES.length)
    const markups = new Set<string>()
    for (const svg of svgs) {
      assert.equal(svg.getAttribute('viewBox'), '0 0 16 16')
      assert.equal(svg.getAttribute('fill'), 'none')
      assert.equal(svg.getAttribute('stroke'), 'currentColor')
      assert.equal(svg.getAttribute('stroke-width'), '1.5')
      assert.equal(svg.getAttribute('stroke-linecap'), 'round')
      assert.equal(svg.getAttribute('stroke-linejoin'), 'round')
      assert.equal(svg.getAttribute('width'), '16')
      assert.equal(svg.getAttribute('height'), '16')
      assert.equal(svg.getAttribute('aria-hidden'), 'true')
      assert.ok(svg.innerHTML.length > 0)
      markups.add(svg.innerHTML)
    }
    assert.equal(markups.size, ALL_ICON_NAMES.length)
  })

  test('supports custom size, strokeWidth, className, and falls back to file glyph for unknown name', async () => {
    const {host} = await mountNode(
      <div>
        <Icon name="shield" size={24} strokeWidth={2} className="custom-icon" />
        <Icon name={'bogus-name' as IconName} />
        <Icon name="file" />
      </div>,
    )
    const svgs = [...host.querySelectorAll('svg')]
    assert.equal(svgs.length, 3)
    assert.equal(svgs[0].getAttribute('width'), '24')
    assert.equal(svgs[0].getAttribute('height'), '24')
    assert.equal(svgs[0].getAttribute('stroke-width'), '2')
    assert.equal(svgs[0].getAttribute('class'), 'custom-icon')
    assert.equal(svgs[1].innerHTML, svgs[2].innerHTML)
  })
})

describe('Avatar', () => {
  test('motifIndexForSlug is deterministic, bounded, and covers all 6 motif indices', () => {
    assert.equal(motifIndexForSlug(''), 0)
    assert.equal(motifIndexForSlug('research-lead'), motifIndexForSlug('research-lead'))
    const seen = new Set<number>()
    const slugsByIndex = new Map<number, string>()
    for (let i = 0; i < 200; i += 1) {
      const slug = `member-role-${i}`
      const idx = motifIndexForSlug(slug)
      assert.ok(idx >= 0 && idx < 6)
      seen.add(idx)
      if (!slugsByIndex.has(idx)) slugsByIndex.set(idx, slug)
    }
    assert.equal(seen.size, 6)
    assert.equal(slugsByIndex.size, 6)
    assert.ok(motifIndexForSlug('首席-审查员') >= 0)
  })

  test('renders enamel squircle SVG emblem for every hue with palette gradients, ivory glyph, and gold accent', async () => {
    for (const hue of HUES) {
      const {host} = await mountNode(<Avatar slug={`slug-${hue}`} hue={hue} title={`Title ${hue}`} />)
      const span = host.querySelector('span')
      assert.ok(span !== null)
      assert.equal(span.style.getPropertyValue('--tm-hue-rgb'), HUE_PALETTE[hue].rgb)
      assert.equal(span.style.getPropertyValue('--tm-rgb'), HUE_PALETTE[hue].rgb)
      const svg = span.querySelector('svg')
      assert.ok(svg !== null)
      assert.equal(svg.getAttribute('width'), '40')
      assert.equal(svg.getAttribute('height'), '40')
      assert.equal(svg.getAttribute('role'), 'img')
      assert.equal(svg.getAttribute('aria-label'), `Title ${hue}`)
      assert.equal(svg.querySelector('title')?.textContent, `Title ${hue}`)
      const stops = [...svg.querySelectorAll('radialGradient stop')].map(s => s.getAttribute('stop-color'))
      assert.deepEqual(stops, [HUE_PALETTE[hue].pair[0], HUE_PALETTE[hue].pair[1]])
      assert.ok(svg.innerHTML.includes('linearGradient'))
      assert.ok(svg.innerHTML.includes('#FBF6EC'))
      assert.ok(svg.innerHTML.includes('#F5D38B'))
      const glyph = svg.querySelector('g')
      assert.ok(glyph !== null)
      const {host: customHost} = await mountNode(<Avatar slug="x" hue={hue} title="Custom" size={64} className="extra-cls" />)
      const customSvg = customHost.querySelector('svg')
      assert.ok(customSvg !== null)
      assert.equal(customSvg.getAttribute('width'), '64')
      assert.equal(customSvg.getAttribute('height'), '64')
      assert.ok(customSvg.parentElement?.className.includes('extra-cls') ?? false)
      assert.deepEqual(hueVars(hue)['--tm-art-a'], HUE_PALETTE[hue].pair[0])
    }
  })

  test('renders 6 distinct emblem motifs across slugs with unique gradient ids', async () => {
    const slugs: string[] = []
    const seenIdx = new Set<number>()
    for (let i = 0; slugs.length < 6 && i < 500; i += 1) {
      const idx = motifIndexForSlug(`m-${i}`)
      if (!seenIdx.has(idx)) {
        seenIdx.add(idx)
        slugs.push(`m-${i}`)
      }
    }
    assert.equal(slugs.length, 6)
    const {host} = await mountNode(
      <div>
        {slugs.map((slug, i) => (
          <Avatar key={slug} slug={slug} hue={HUES[i % HUES.length]} title={slug} />
        ))}
      </div>,
    )
    const glyphs = new Set([...host.querySelectorAll('g')].map(g => g.innerHTML))
    assert.equal(glyphs.size, 6)
    const grads = [...host.querySelectorAll('radialGradient')].map(g => g.id)
    assert.equal(new Set(grads).size, 6)
  })

  test('customSrc renders img, falls back to SVG on error, and resets on customSrc prop change', async () => {
    const {host, root} = await mountNode(<Avatar slug="writer" hue="celadon" title="Writer" customSrc="https://example.test/a.png" />)
    const img1 = host.querySelector('img')
    assert.ok(img1 !== null)
    assert.equal(img1.getAttribute('src'), 'https://example.test/a.png')
    assert.equal(img1.getAttribute('alt'), 'Writer')
    assert.equal(img1.getAttribute('width'), '40')
    assert.equal(host.querySelector('svg'), null)
    await act(async () => {
      img1.dispatchEvent(new Event('error'))
    })
    assert.equal(host.querySelector('img'), null)
    assert.ok(host.querySelector('svg') !== null)
    await act(async () => {
      root.render(<Avatar slug="writer" hue="celadon" title="Writer" size={56} customSrc="https://example.test/b.png" />)
    })
    const img2 = host.querySelector('img')
    assert.ok(img2 !== null)
    assert.equal(img2.getAttribute('src'), 'https://example.test/b.png')
    assert.equal(img2.getAttribute('width'), '56')
    await act(async () => {
      img2.dispatchEvent(new Event('error'))
    })
    assert.equal(host.querySelector('img'), null)
    assert.ok(host.querySelector('svg') !== null)
    await act(async () => {
      root.render(<Avatar slug="writer" hue="celadon" title="Writer" customSrc="https://example.test/b.png" />)
    })
    assert.equal(host.querySelector('img'), null)
  })
})

describe('base and hue CSS modules', () => {
  test('CSS files have no blank lines, single-line rules, and required class selectors', () => {
    const base = readFileSync('src/client/styles/base.module.css', 'utf8')
    const hues = readFileSync('src/client/styles/hues.module.css', 'utf8')
    for (const text of [base, hues]) {
      const lines = text.trimEnd().split('\n')
      assert.ok(lines.every(line => line.length > 0 && line.includes('{') && line.trimEnd().endsWith('}')))
      assert.ok(!text.includes('--dsw-alias-nonexistent'))
    }
    for (const cls of [
      'btn',
      'btnPrimary',
      'btnOutline',
      'btnSm',
      'btnMd',
      'tag',
      'tagNeutral',
      'tagHue',
      'tagDraft',
      'tagLive',
      'mono',
      'iconBtn',
      'pill',
      'segPills',
      'segPill',
      'segPillActive',
      'card',
      'eyebrow',
    ]) {
      assert.ok(base.includes(`.${cls}{`) || base.includes(`.${cls}:`) || base.includes(`.${cls} `), cls)
    }
    for (const cls of ['swatch', 'dot', 'wash', 'hueTag']) {
      assert.ok(hues.includes(`.${cls}{`), cls)
    }
  })
})
