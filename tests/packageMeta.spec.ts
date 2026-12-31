import assert from 'node:assert/strict'
import {readFile, readdir} from 'node:fs/promises'
import {describe, test} from 'vitest'

interface PackageManifest {
  name: string
  version: string
  icon: string
  main: string
  exports: Record<string, string>
  files: string[]
  engines: {dsh: string}
  dsh: {bundle: {patch: string}; client: {inject: string[]; platform: string}}
}

interface LocaleFile {
  meta?: {title?: unknown; description?: unknown; detail?: unknown}
}

const manifest = JSON.parse(await readFile('package.json', 'utf8')) as PackageManifest
const expectedLocales = ['de.json', 'en.json', 'es.json', 'fr.json', 'ja.json', 'pt.json', 'ru.json', 'zh.json']

describe('package manifest and bundle metadata', () => {
  test('package identity, exports, files, and dsh declarations match the bundle layout', () => {
    assert.equal(manifest.name, 'dsh-teammate')
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/u)
    assert.equal(manifest.main, 'lib/index.js')
    assert.equal(manifest.icon, 'icon.svg')
    assert.equal(manifest.exports['.'], './lib/index.js')
    assert.equal(manifest.exports['./client'], './lib/client.js')
    assert.equal(manifest.exports['./package.json'], './package.json')
    assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
    assert.equal(manifest.exports['./icon'], './icon.svg')
    for (const shipped of ['icon.svg', 'locale/*.json', 'README*.md', 'lib/client.js', 'lib/index.js', 'cordis.patch.yml', 'LICENSE']) {
      assert.ok(manifest.files.includes(shipped), `${shipped} ships in the npm tarball`)
    }
    assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
    assert.equal(manifest.dsh.client.platform, 'web')
    assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'))
    assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
    assert.ok(manifest.engines.dsh.startsWith('>=0.3.0-rc.5'))
  })

  test('cordis patch and README target dsh-teammate only', async () => {
    const patch = await readFile('cordis.patch.yml', 'utf8')
    assert.ok(patch.includes('id: dsh-teammate'))
    assert.ok(patch.includes('name: dsh-teammate'))
    assert.ok(!patch.includes('dsh-context'))
    const readme = await readFile('README.md', 'utf8')
    assert.ok(readme.includes('dsh-teammate'))
    assert.ok(readme.includes('hello dsh-teamate'))
  })

  test('every supported locale ships well-formed meta pointing at README.md', async () => {
    const names = (await readdir('locale')).filter(name => name.endsWith('.json')).sort()
    assert.deepEqual(names, expectedLocales)
    const en = JSON.parse(await readFile('locale/en.json', 'utf8')) as {meta: Record<string, string>}
    for (const name of names) {
      const parsed = JSON.parse(await readFile(`locale/${name}`, 'utf8')) as LocaleFile
      const meta = parsed.meta
      assert.ok(meta, `${name}: meta present`)
      assert.deepEqual(Object.keys(meta).sort(), Object.keys(en.meta).sort(), `${name}: meta keys match en`)
      assert.equal(typeof meta.title, 'string')
      assert.equal(typeof meta.description, 'string')
      assert.ok(typeof meta.title === 'string' && meta.title.length > 0, `${name}: non-empty title`)
      assert.ok(typeof meta.description === 'string' && meta.description.length > 0, `${name}: non-empty description`)
      assert.equal(meta.detail, 'README.md', `${name}: meta.detail`)
      if (name !== 'en.json') assert.notEqual(meta.description, en.meta.description, `${name}: description translated`)
    }
  })
})
