import assert from 'node:assert/strict'
import {existsSync, mkdirSync, symlinkSync, writeFileSync, type Stats} from 'node:fs'
import {mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, describe, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {
  atomicWriteBytes,
  atomicWriteJson,
  atomicWriteText,
  cloneTree,
  emptyTree,
  hashBytes,
  hashTree,
  listRelativeFiles,
  readJsonFile,
  removeQuietly,
  readTreeFromDir,
  removeDir,
  renameWithRetry,
  syncWorkingDir,
  treeToTextRecord,
  writeSnapshotDir,
  type CapabilityTree,
  type RenameImpl,
} from '../../src/host/fsTree'

const encoder = new TextEncoder()

const bytes = (text: string): Uint8Array => encoder.encode(text)

const tempDirs: string[] = []

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-teammate-t3-fs-'))
  tempDirs.push(dir)
  return dir
}

const statOrNull = async (target: string): Promise<Stats | null> => {
  try {
    return await stat(target)
  } catch {
    return null
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, {recursive: true, force: true})
  }
})

describe('fsTree hashing and cloning', () => {
  test('hashBytes and hashTree produce deterministic order-independent sha256 digests', () => {
    assert.equal(hashBytes(bytes('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    assert.equal(hashBytes(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    const t1: CapabilityTree = {'b.md': bytes('two'), 'a.md': bytes('one')}
    const t2: CapabilityTree = {'a.md': bytes('one'), 'b.md': bytes('two')}
    assert.equal(hashTree(t1), hashTree(t2))
    assert.notEqual(hashTree(t1), hashTree({'a.md': bytes('one'), 'b.md': bytes('two!')}))
    assert.notEqual(hashTree({a: bytes('bc')}), hashTree({ab: bytes('c')}))
    assert.equal(hashTree(emptyTree()), hashBytes(new Uint8Array(0)))
    assert.deepEqual(emptyTree(), {})
    assert.match(hashTree(t1), /^[0-9a-f]{64}$/)
  })

  test('cloneTree deep-copies bytes and treeToTextRecord decodes UTF-8 text', () => {
    const original: CapabilityTree = {'TEAMMATE.md': bytes('你好 world'), 'bin.dat': new Uint8Array([0, 255, 128, 10])}
    const copy = cloneTree(original)
    assert.notEqual(copy, original)
    assert.notEqual(copy['bin.dat'], original['bin.dat'])
    assert.deepEqual(copy, original)
    copy['bin.dat'][1] = 0
    assert.equal(original['bin.dat'][1], 255)
    assert.deepEqual(treeToTextRecord(original), {'TEAMMATE.md': '你好 world', 'bin.dat': new TextDecoder().decode(original['bin.dat'])})
  })
})

describe('renameWithRetry and atomic writes', () => {
  test('renameWithRetry succeeds immediately, retries retryable codes, and sleeps 15ms', async () => {
    const directCalls: string[] = []
    const directSleeps: number[] = []
    const okRename: RenameImpl = (src, dest) => {
      directCalls.push(`${src}->${dest}`)
      return Promise.resolve()
    }
    const recordSleep = (ms: number): Promise<void> => {
      directSleeps.push(ms)
      return Promise.resolve()
    }
    await renameWithRetry('a.tmp', 'a', okRename, recordSleep)
    assert.deepEqual(directCalls, ['a.tmp->a'])
    assert.deepEqual(directSleeps, [])

    const attempts: number[] = []
    const sleeps: number[] = []
    const codes = ['EPERM', 'EBUSY', 'EACCES']
    const flakyRename: RenameImpl = () => {
      const index = attempts.length
      attempts.push(index)
      if (index < 3) {
        return Promise.reject(Object.assign(new Error('locked'), {code: codes[index]}))
      }
      return Promise.resolve()
    }
    await renameWithRetry('b.tmp', 'b', flakyRename, ms => {
      sleeps.push(ms)
      return Promise.resolve()
    })
    assert.equal(attempts.length, 4)
    assert.deepEqual(sleeps, [15, 15, 15])
  })

  test('renameWithRetry throws non-retryable errors immediately and exhausts after 4 retries', async () => {
    const nonRetryCalls: number[] = []
    const enoent = Object.assign(new Error('missing'), {code: 'ENOENT'})
    const nonRetrySleeps: number[] = []
    await assert.rejects(
      renameWithRetry(
        'x.tmp',
        'x',
        () => {
          nonRetryCalls.push(1)
          return Promise.reject(enoent)
        },
        ms => {
          nonRetrySleeps.push(ms)
          return Promise.resolve()
        },
      ),
      err => err === enoent,
    )
    assert.equal(nonRetryCalls.length, 1)
    assert.deepEqual(nonRetrySleeps, [])

    const plainError = new Error('no code')
    let plainCalls = 0
    await assert.rejects(
      renameWithRetry(
        'p.tmp',
        'p',
        () => {
          plainCalls += 1
          return Promise.reject(plainError)
        },
        () => Promise.resolve(),
      ),
      err => err === plainError,
    )
    assert.equal(plainCalls, 1)

    let busyCalls = 0
    const busySleeps: number[] = []
    const ebusy = Object.assign(new Error('busy'), {code: 'EBUSY'})
    await assert.rejects(
      renameWithRetry(
        'z.tmp',
        'z',
        () => {
          busyCalls += 1
          return Promise.reject(ebusy)
        },
        ms => {
          busySleeps.push(ms)
          return Promise.resolve()
        },
      ),
      err => err === ebusy,
    )
    assert.equal(busyCalls, 5)
    assert.deepEqual(busySleeps, [15, 15, 15, 15])
  })

  test('atomicWriteBytes, atomicWriteText and atomicWriteJson write files and readJsonFile reads them', async () => {
    const root = await makeTempDir()
    const nested = join(root, 'a', 'b', 'payload.bin')
    await atomicWriteBytes(nested, new Uint8Array([1, 2, 3, 4]))
    assert.deepEqual(new Uint8Array(await readFile(nested)), new Uint8Array([1, 2, 3, 4]))
    await atomicWriteBytes(nested, new Uint8Array([9]))
    assert.deepEqual(new Uint8Array(await readFile(nested)), new Uint8Array([9]))
    assert.deepEqual(await readdir(dirname(nested)), ['payload.bin'])

    const textPath = join(root, 'notes', 'greet.txt')
    await atomicWriteText(textPath, 'héllo\n世界')
    assert.equal(await readFile(textPath, 'utf8'), 'héllo\n世界')

    const jsonPath = join(root, 'json', 'data.json')
    const value = {name: 'alpha', tags: ['x', 'y'], count: 3}
    await atomicWriteJson(jsonPath, value)
    const raw = await readFile(jsonPath, 'utf8')
    assert.ok(raw.endsWith('\n'))
    assert.equal(raw, `${JSON.stringify(value)}\n`)
    const parsed = await readJsonFile<typeof value>(jsonPath)
    assert.deepEqual(parsed, value)
    assert.equal(parsed.name, 'alpha')

    const nullJsonPath = join(root, 'json', 'undef.json')
    await atomicWriteJson(nullJsonPath, undefined)
    assert.equal(await readFile(nullJsonPath, 'utf8'), 'null\n')

    const badJsonPath = join(root, 'json', 'bad.json')
    await writeFile(badJsonPath, '{broken')
    await assert.rejects(readJsonFile(badJsonPath))
    await assert.rejects(readJsonFile(join(root, 'missing.json')))
  })

  test('atomicWriteBytes cleans up temp file and rethrows when rename fails', async () => {
    const root = await makeTempDir()
    const targetDir = join(root, 'occupied')
    await mkdir(targetDir, {recursive: true})
    await writeFile(join(targetDir, 'keep.txt'), 'untouched')
    await assert.rejects(atomicWriteBytes(targetDir, bytes('new content')))
    assert.equal(await readFile(join(targetDir, 'keep.txt'), 'utf8'), 'untouched')
    const entries = await readdir(root)
    assert.deepEqual(
      entries.filter(name => name.includes('.tmp-')),
      [],
    )
  })
})

describe('listRelativeFiles and readTreeFromDir', () => {
  test('returns sorted POSIX paths skipping dotfiles, tmp files and symlinks', async () => {
    const root = await makeTempDir()
    const outside = await makeTempDir()
    const files = ['TEAMMATE.md', 'context/a.md', 'prompts/02-b.md', 'prompts/01-a.md', 'skills/s1/SKILL.md', 'skills/s1/bin/run.sh']
    for (const rel of files) {
      const full = join(root, ...rel.split('/'))
      await mkdir(dirname(full), {recursive: true})
      await writeFile(full, `content:${rel}`)
    }
    await writeFile(join(root, 'bin.dat'), new Uint8Array([1, 2, 0, 254]))
    const expected = [...files, 'bin.dat'].sort()

    await mkdir(join(root, '.hidden'), {recursive: true})
    await writeFile(join(root, '.hidden', 'secret.md'), 'hidden')
    await writeFile(join(root, '.env'), 'dot')
    await writeFile(join(root, 'prompts', '.draft.md'), 'dot')
    await writeFile(join(root, 'TEAMMATE.md.tmp-123-abcd'), 'tmp')
    await writeFile(join(root, 'prompts', '01-a.md.tmp-99-xyz'), 'tmp')
    await mkdir(join(root, 'empty-dir'), {recursive: true})
    await writeFile(join(outside, 'outside.md'), 'outside')

    let symlinksCreated = true
    try {
      symlinkSync(join(outside, 'outside.md'), join(root, 'linkfile.md'))
      symlinkSync(outside, join(root, 'linkdir'), 'junction')
    } catch {
      symlinksCreated = false
    }

    const listed = await listRelativeFiles(root)
    assert.deepEqual(listed, expected)
    assert.ok(listed.every(rel => !rel.startsWith('/') && !rel.includes('\\')))
    if (symlinksCreated) {
      assert.equal((await stat(join(root, 'linkdir'))).isDirectory(), true)
    }

    const tree = await readTreeFromDir(root)
    assert.deepEqual(Object.keys(tree).sort(), expected)
    for (const rel of files) {
      assert.equal(new TextDecoder().decode(tree[rel]), `content:${rel}`)
    }
    assert.deepEqual(tree['bin.dat'], new Uint8Array([1, 2, 0, 254]))

    const emptyDir = await makeTempDir()
    assert.deepEqual(await listRelativeFiles(emptyDir), [])
    assert.deepEqual(await readTreeFromDir(emptyDir), {})
  })
})

describe('writeSnapshotDir and removeDir', () => {
  test('writes immutable tree and meta.json into fresh target directories', async () => {
    const root = await makeTempDir()
    const target = join(root, 'versions', 'slug-a', '0.1.0')
    const meta = {version: '0.1.0', createdAt: 1234, note: 'first', origin: 'create'}
    const tree: CapabilityTree = {'TEAMMATE.md': bytes('# Team\n'), 'prompts/01-intro.md': bytes('intro'), 'skills/s/bin.dat': new Uint8Array([7, 8, 9])}
    await writeSnapshotDir(target, tree, meta)
    const readBack = await readTreeFromDir(join(target, 'tree'))
    assert.deepEqual(readBack, tree)
    assert.deepEqual(await readJsonFile(join(target, 'meta.json')), meta)
    assert.deepEqual(await readdir(join(root, 'versions', 'slug-a')), ['0.1.0'])

    const emptyTarget = join(root, 'versions', 'slug-a', '0.2.0')
    await writeSnapshotDir(emptyTarget, emptyTree(), {version: '0.2.0'})
    assert.deepEqual(await readTreeFromDir(join(emptyTarget, 'tree')), {})
    assert.deepEqual(await readdir(join(emptyTarget, 'tree')), [])
  })

  test('rejects existing targetDir with StoreError tm/version-exists without touching it', async () => {
    const root = await makeTempDir()
    const target = join(root, 'versions', '0.1.0')
    await mkdir(target, {recursive: true})
    await writeFile(join(target, 'marker.txt'), 'original')
    const tree: CapabilityTree = {'TEAMMATE.md': bytes('new')}
    await assert.rejects(writeSnapshotDir(target, tree, {version: '0.1.0'}), err => err instanceof StoreError && err.code === 'tm/version-exists')
    assert.equal(await readFile(join(target, 'marker.txt'), 'utf8'), 'original')
    assert.equal(existsSync(join(target, 'meta.json')), false)
  })

  test('cleans staging dir when commit fails and never overwrites existing targetDir', async () => {
    const root = await makeTempDir()
    const parent = join(root, 'versions')
    await mkdir(parent, {recursive: true})
    const target = join(parent, '0.3.0')
    const tree: CapabilityTree = {'TEAMMATE.md': bytes('snapshot')}
    const sabotaged = new Proxy(tree, {
      ownKeys: () => {
        mkdirSync(join(target, 'nested'), {recursive: true})
        writeFileSync(join(target, 'nested', 'keep.txt'), 'existing')
        return []
      },
    })
    await assert.rejects(writeSnapshotDir(target, sabotaged, {version: '0.3.0'}))
    assert.deepEqual((await readdir(parent)).sort(), ['0.3.0'])
    assert.deepEqual(await readdir(target), ['nested'])
    assert.equal(await readFile(join(target, 'nested', 'keep.txt'), 'utf8'), 'existing')
  })

  test('removeDir deletes nested directories recursively and ignores missing paths', async () => {
    const root = await makeTempDir()
    const nested = join(root, 'a', 'b', 'c')
    await mkdir(nested, {recursive: true})
    await writeFile(join(nested, 'file.txt'), 'data')
    await removeDir(join(root, 'a'))
    assert.equal(await statOrNull(join(root, 'a')), null)
    await removeDir(join(root, 'a'))
  })
})

describe('syncWorkingDir', () => {
  test('writes new and changed files with TEAMMATE.md last and removes only managed files and empty dirs', async () => {
    const root = await makeTempDir()
    const target = join(root, 'members', 'alpha')
    const initialTree: CapabilityTree = {
      'TEAMMATE.md': bytes('---\nversion: 0.1.0\n---\nv1'),
      'avatar.svg': bytes('<svg>v1</svg>'),
      'prompts/keep.md': bytes('aaaa'),
      'skills/shared/SKILL.md': bytes('shared-skill'),
      'context/a.md': bytes('ctx-unchanged'),
    }
    await syncWorkingDir(target, initialTree)
    assert.deepEqual(await readTreeFromDir(target), initialTree)

    const fixedDate = new Date('2020-01-02T03:04:05.000Z')
    await utimes(join(target, 'context', 'a.md'), fixedDate, fixedDate)
    await writeFile(join(target, 'prompts', 'keep.md'), 'aaab')
    await writeFile(join(target, 'prompts', 'stale.md'), 'remove me')
    await mkdir(join(target, 'skills', 'doomed', 'scripts'), {recursive: true})
    await writeFile(join(target, 'skills', 'doomed', 'SKILL.md'), 'doomed')
    await writeFile(join(target, 'skills', 'doomed', 'scripts', 'deep.sh'), 'deep')
    await writeFile(join(target, 'skills', 'shared', 'obsolete.txt'), 'obsolete')
    await mkdir(join(target, 'context', 'sub'), {recursive: true})
    await writeFile(join(target, 'context', 'sub', 'old.md'), 'old')
    await writeFile(join(target, 'notes.txt'), 'keep unknown')
    await mkdir(join(target, 'custom'), {recursive: true})
    await writeFile(join(target, 'custom', 'keep.md'), 'custom keep')
    await writeFile(join(target, '.env'), 'SECRET=1')
    await mkdir(join(target, '.hidden'), {recursive: true})
    await writeFile(join(target, '.hidden', 'inner.md'), 'dot keep')

    const nextTree: CapabilityTree = {
      'context/a.md': bytes('ctx-unchanged'),
      'prompts/keep.md': bytes('aaac'),
      'skills/shared/SKILL.md': bytes('shared-skill'),
      'prompts/z-new.md': bytes('new prompt'),
      'TEAMMATE.md': bytes('---\nversion: 0.2.0\n---\nv2'),
    }
    await syncWorkingDir(target, nextTree)

    const mainExpected = nextTree['TEAMMATE.md']
    assert.equal(await readFile(join(target, 'TEAMMATE.md'), 'utf8'), mainExpected === undefined ? '' : new TextDecoder().decode(mainExpected))
    assert.equal(await readFile(join(target, 'prompts', 'keep.md'), 'utf8'), 'aaac')
    assert.equal(await readFile(join(target, 'prompts', 'z-new.md'), 'utf8'), 'new prompt')
    assert.equal(await readFile(join(target, 'skills', 'shared', 'SKILL.md'), 'utf8'), 'shared-skill')
    assert.equal(await readFile(join(target, 'context', 'a.md'), 'utf8'), 'ctx-unchanged')

    const mainStat = await stat(join(target, 'TEAMMATE.md'))
    const promptStat = await stat(join(target, 'prompts', 'z-new.md'))
    assert.ok(mainStat.mtimeMs >= promptStat.mtimeMs)
    const unchangedStat = await stat(join(target, 'context', 'a.md'))
    assert.equal(unchangedStat.mtimeMs, fixedDate.getTime())

    assert.equal(await statOrNull(join(target, 'prompts', 'stale.md')), null)
    assert.equal(await statOrNull(join(target, 'avatar.svg')), null)
    assert.equal(await statOrNull(join(target, 'skills', 'doomed', 'scripts', 'deep.sh')), null)
    assert.equal(await statOrNull(join(target, 'skills', 'doomed', 'scripts')), null)
    assert.equal(await statOrNull(join(target, 'skills', 'doomed')), null)
    assert.equal(await statOrNull(join(target, 'skills', 'shared', 'obsolete.txt')), null)
    assert.notEqual(await statOrNull(join(target, 'skills', 'shared')), null)
    assert.equal(await statOrNull(join(target, 'context', 'sub')), null)
    assert.notEqual(await statOrNull(join(target, 'context')), null)

    assert.equal(await readFile(join(target, 'notes.txt'), 'utf8'), 'keep unknown')
    assert.equal(await readFile(join(target, 'custom', 'keep.md'), 'utf8'), 'custom keep')
    assert.equal(await readFile(join(target, '.env'), 'utf8'), 'SECRET=1')
    assert.equal(await readFile(join(target, '.hidden', 'inner.md'), 'utf8'), 'dot keep')

    await syncWorkingDir(target, emptyTree())
    assert.equal(await statOrNull(join(target, 'TEAMMATE.md')), null)
    assert.equal(await statOrNull(join(target, 'prompts', 'keep.md')), null)
    assert.equal(await readFile(join(target, 'notes.txt'), 'utf8'), 'keep unknown')
  })
})

test('removeQuietly deletes existing temp file and swallows remove failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tm-rq-'))
  try {
    const file = join(dir, 'tmp-file')
    await writeFile(file, 'x')
    await removeQuietly(file)
    assert.equal(existsSync(file), false)
    await removeQuietly(file, () => Promise.reject(new Error('locked')))
  } finally {
    await rm(dir, {recursive: true, force: true})
  }
})
