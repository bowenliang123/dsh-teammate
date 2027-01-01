import assert from 'node:assert/strict'
import {homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {afterEach, describe, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {
  bumpMinor,
  bumpPatch,
  compareSemver,
  dedupeSortStrings,
  isPathInside,
  isSemver,
  isStrictlyGreaterSemver,
  isValidSkillName,
  isValidSlug,
  makeUniqueSlug,
  makeUniqueVersion,
  normalizeRelPath,
  resolveDataRoot,
} from '../../src/host/paths'

const expectRequestError = (fn: () => unknown): void => {
  assert.throws(fn, (err: unknown) => {
    if (!(err instanceof StoreError)) return false
    assert.equal(err.code, 'tm/invalid-request')
    return true
  })
}

const originalDshHome = process.env.DSH_HOME

afterEach(() => {
  if (originalDshHome === undefined) {
    delete process.env.DSH_HOME
  } else {
    process.env.DSH_HOME = originalDshHome
  }
})

describe('resolveDataRoot', () => {
  test('uses dshPath function when provided and passes data segments', () => {
    const calls: string[][] = []
    const root = resolveDataRoot((...segments: string[]) => {
      calls.push(segments)
      return join('X:\\virtual', ...segments)
    })
    assert.deepEqual(calls, [['data', 'dsh-teammate']])
    assert.equal(root, join('X:\\virtual', 'data', 'dsh-teammate'))
  })

  test('uses DSH_HOME from env at call time and falls back to homedir .dsh', () => {
    process.env.DSH_HOME = join('C:\\custom-dsh')
    assert.equal(resolveDataRoot(), join('C:\\custom-dsh', 'data', 'dsh-teammate'))
    process.env.DSH_HOME = ''
    assert.equal(resolveDataRoot(), join(homedir(), '.dsh', 'data', 'dsh-teammate'))
    delete process.env.DSH_HOME
    assert.equal(resolveDataRoot(), join(homedir(), '.dsh', 'data', 'dsh-teammate'))
  })
})

describe('slug and skill name validators', () => {
  test('isValidSlug accepts kebab slugs up to 48 chars and rejects invalid shapes', () => {
    assert.equal(isValidSlug('a'), true)
    assert.equal(isValidSlug('my-agent-2'), true)
    assert.equal(isValidSlug(`a${'0'.repeat(47)}`), true)
    assert.equal(isValidSlug(''), false)
    assert.equal(isValidSlug('A-b'), false)
    assert.equal(isValidSlug('1abc'), false)
    assert.equal(isValidSlug('a--b'), false)
    assert.equal(isValidSlug('a-'), false)
    assert.equal(isValidSlug('-a'), false)
    assert.equal(isValidSlug(`a${'0'.repeat(48)}`), false)
    assert.equal(isValidSlug(123), false)
    assert.equal(isValidSlug(null), false)
    assert.equal(isValidSlug(undefined), false)
  })

  test('isValidSkillName accepts kebab alnum starting with letter or digit', () => {
    assert.equal(isValidSkillName('skill1'), true)
    assert.equal(isValidSkillName('1skill'), true)
    assert.equal(isValidSkillName('my-skill-2'), true)
    assert.equal(isValidSkillName(''), false)
    assert.equal(isValidSkillName('My-Skill'), false)
    assert.equal(isValidSkillName('my--skill'), false)
    assert.equal(isValidSkillName('my-'), false)
    assert.equal(isValidSkillName('-my'), false)
    assert.equal(isValidSkillName(null), false)
  })
})

describe('semver helpers', () => {
  test('isSemver enforces numeric X.Y.Z without prerelease or build suffix', () => {
    assert.equal(isSemver('0.0.0'), true)
    assert.equal(isSemver('1.2.3'), true)
    assert.equal(isSemver('10.20.30'), true)
    assert.equal(isSemver('1.2'), false)
    assert.equal(isSemver('1.2.3-alpha'), false)
    assert.equal(isSemver('1.2.3+build'), false)
    assert.equal(isSemver('v1.2.3'), false)
    assert.equal(isSemver('1.2.3.4'), false)
    assert.equal(isSemver(''), false)
    assert.equal(isSemver(123), false)
  })

  test('compareSemver compares numeric major, minor, patch in order', () => {
    assert.equal(compareSemver('1.2.3', '1.2.3'), 0)
    assert.ok(compareSemver('1.9.9', '2.0.0') < 0)
    assert.ok(compareSemver('2.0.0', '1.9.9') > 0)
    assert.ok(compareSemver('1.2.9', '1.10.0') < 0)
    assert.ok(compareSemver('1.10.0', '1.2.9') > 0)
    assert.ok(compareSemver('1.2.3', '1.2.4') < 0)
    assert.ok(compareSemver('1.2.4', '1.2.3') > 0)
  })

  test('bumpMinor and bumpPatch bump fields and reject invalid semver', () => {
    assert.equal(bumpMinor('1.2.3'), '1.3.0')
    assert.equal(bumpMinor('0.0.0'), '0.1.0')
    assert.equal(bumpPatch('1.2.3'), '1.2.4')
    assert.equal(bumpPatch('1.2.9'), '1.2.10')
    expectRequestError(() => bumpMinor('bad'))
    expectRequestError(() => bumpPatch('1.2'))
  })

  test('isStrictlyGreaterSemver is true only for strictly greater versions', () => {
    assert.equal(isStrictlyGreaterSemver('1.2.4', '1.2.3'), true)
    assert.equal(isStrictlyGreaterSemver('1.2.3', '1.2.3'), false)
    assert.equal(isStrictlyGreaterSemver('1.2.2', '1.2.3'), false)
  })
})

describe('normalizeRelPath and isPathInside', () => {
  test('normalizes backslashes, dot segments and internal parent segments', () => {
    assert.equal(normalizeRelPath('a\\b\\c.md'), 'a/b/c.md')
    assert.equal(normalizeRelPath('./a/./b.md'), 'a/b.md')
    assert.equal(normalizeRelPath('a/sub/../b.md'), 'a/b.md')
    assert.equal(normalizeRelPath('a//b'), 'a/b')
  })

  test('rejects empty, NUL, absolute, drive letter, and escaping paths', () => {
    expectRequestError(() => normalizeRelPath(''))
    expectRequestError(() => normalizeRelPath('a\u0000b'))
    expectRequestError(() => normalizeRelPath('/etc/passwd'))
    expectRequestError(() => normalizeRelPath('\\\\server\\share'))
    expectRequestError(() => normalizeRelPath('C:\\x'))
    expectRequestError(() => normalizeRelPath('c:/x'))
    expectRequestError(() => normalizeRelPath('..'))
    expectRequestError(() => normalizeRelPath('../a'))
    expectRequestError(() => normalizeRelPath('a/..'))
    expectRequestError(() => normalizeRelPath('a/../../b'))
    expectRequestError(() => normalizeRelPath('.'))
  })

  test('isPathInside handles equal, child, parent, sibling and cross-drive targets', () => {
    assert.equal(isPathInside('/root/pkg', '/root/pkg'), true)
    assert.equal(isPathInside('/root/pkg', '/root/pkg/sub/file.md'), true)
    assert.equal(isPathInside('/root/pkg', '/root/pkg/sub/../file.md'), true)
    assert.equal(isPathInside('/root/pkg', '/root'), false)
    assert.equal(isPathInside('/root/pkg', '/root/other/file.md'), false)
    assert.equal(isPathInside(resolve('C:\\a'), resolve('C:\\b')), false)
    if (process.platform === 'win32') {
      assert.equal(isPathInside('C:\\a', 'D:\\b'), false)
    }
  })
})

describe('makeUniqueSlug, makeUniqueVersion, dedupeSortStrings', () => {
  test('makeUniqueSlug uses default rand and kebab-cases ASCII titles', () => {
    assert.equal(makeUniqueSlug('My Cool Agent', new Set()), 'my-cool-agent')
    assert.equal(
      makeUniqueSlug('  Hello,   World!  ', new Set(), () => 'ignored'),
      'hello-world',
    )
  })

  test('makeUniqueSlug appends numeric suffixes until unique', () => {
    assert.equal(
      makeUniqueSlug('My Agent', new Set(['my-agent', 'my-agent-2']), () => 'x'),
      'my-agent-3',
    )
    assert.equal(
      makeUniqueSlug('My Agent', new Set(['my-agent']), () => 'x'),
      'my-agent-2',
    )
  })

  test('makeUniqueSlug falls back to tm-rand for non-ASCII or digit-leading or empty titles', () => {
    assert.equal(
      makeUniqueSlug('安全审计员', new Set(), () => 'Ab12-Cd!'),
      'tm-ab12cd',
    )
    assert.equal(
      makeUniqueSlug('中文', new Set(), () => '!!!'),
      'tm-member',
    )
    assert.equal(
      makeUniqueSlug('123 Go', new Set(), () => 'q9'),
      'tm-q9',
    )
    assert.equal(
      makeUniqueSlug('', new Set(), () => 'z1'),
      'tm-z1',
    )
    const longSlug = makeUniqueSlug('a'.repeat(60), new Set(), () => 'x')
    assert.equal(longSlug.length, 48)
    assert.equal(isValidSlug(longSlug), true)
  })

  test('makeUniqueVersion returns unused semver, bumps minor on collision, handles non-semver base', () => {
    assert.equal(makeUniqueVersion('1.2.3', new Set(['2.0.0'])), '1.2.3')
    assert.equal(makeUniqueVersion('1.2.3', new Set(['1.2.3', '1.3.0'])), '1.4.0')
    assert.equal(makeUniqueVersion('latest', new Set()), '0.1.0')
    assert.equal(makeUniqueVersion('latest', new Set(['0.1.0'])), '0.2.0')
  })

  test('dedupeSortStrings dedupes and sorts without mutating input', () => {
    const input = ['b', 'a', 'b', 'c']
    assert.deepEqual(dedupeSortStrings(input), ['a', 'b', 'c'])
    assert.deepEqual(input, ['b', 'a', 'b', 'c'])
    assert.deepEqual(dedupeSortStrings([]), [])
  })
})
