import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  CheckError,
  classifyLine,
  diffTargets,
  disassemble,
  findDisassembler,
  findRegressions,
  isBinary,
  nativeTargets,
  parseLockfile,
  productionClosure,
  splitKey,
  stripPeerSuffix,
  tarballUrl,
  validateAllowlist,
  verifyIntegrity,
} from './check-native-cpu-features.mjs'

const families = (line, arch = 'x64') => {
  const result = classifyLine(line, arch)
  return result && [...result].sort()
}

describe('classifyLine', () => {
  it('ignores lines that are not instructions', () => {
    assert.equal(families(''), null)
    assert.equal(families('parser.node:\tfile format elf64-x86-64'), null)
    assert.equal(families('Disassembly of section .text:'), null)
    assert.equal(families('0000000000001000 <_init>:'), null)
    assert.equal(families('    1000: \t<unknown>'), null)
  })

  it('counts plain instructions without families', () => {
    assert.deepEqual(families('    1000: \tsubq\t$0x8, %rsp'), [])
    assert.deepEqual(families('    1004: \tlock\t\tcmpxchgq\t%rcx, (%rdx)'), [])
  })

  it('recognizes scalar families with and without AT&T size suffixes', () => {
    assert.deepEqual(families('  1000: \trorxl\t$0xd, %eax, %ecx'), ['bmi2'])
    assert.deepEqual(families('  1000: \tshlxq\t%rax, %rbx, %rcx'), ['bmi2'])
    assert.deepEqual(families('  1000: \tpdep\t%rax, %rbx, %rcx'), ['bmi2'])
    assert.deepEqual(families('  1000: \tandnq\t%rax, %rbx, %rcx'), ['bmi1'])
    assert.deepEqual(families('  1000: \tblsrl\t%eax, %ecx'), ['bmi1'])
    assert.deepEqual(families('  1000: \tlzcntq\t%rax, %rcx'), ['lzcnt'])
    assert.deepEqual(families('  1000: \tadcxq\t%rax, %rcx'), ['adx'])
    assert.deepEqual(families('  1000: \tmovbel\t(%rdi), %eax'), ['movbe'])
  })

  it('does not count tzcnt, which baseline compilers emit as rep bsf', () => {
    assert.deepEqual(families('  1000: \ttzcntl\t%eax, %ecx'), [])
  })

  it('recognizes vector families', () => {
    assert.deepEqual(families('  1000: \tvpxor\t%xmm0, %xmm0, %xmm0'), ['avx'])
    assert.deepEqual(families('  1000: \tvmovdqu\t(%rdi), %ymm1'), ['avx'])
    assert.deepEqual(families('  1000: \tvfmadd231ps\t%ymm2, %ymm1, %ymm0'), ['avx', 'fma'])
    assert.deepEqual(families('  1000: \tvcvtph2ps\t%xmm0, %ymm1'), ['avx', 'f16c'])
    assert.deepEqual(families('  1000: \tvmovdqu64\t%zmm0, (%rdi) {%k1}'), ['avx', 'avx512'])
    assert.deepEqual(families('  1000: \tkmovw\t%eax, %k1'), ['avx512'])
    assert.deepEqual(families('  1000: \tvmovdqa64\t%ymm17, %ymm0'), ['avx', 'avx512'])
    assert.deepEqual(families('  1000: \tvpxor\t%xmm1, %xmm2, %xmm3'), ['avx'])
    assert.deepEqual(families('  1000: \tsha256rnds2\t%xmm0, %xmm1, %xmm2'), ['sha'])
    assert.deepEqual(families('  1000: \tvaesenc\t%ymm1, %ymm2, %ymm3'), ['avx', 'vaes'])
    assert.deepEqual(families('  1000: \tvaesenc\t%xmm1, %xmm2, %xmm3'), ['avx'])
    assert.deepEqual(families('  1000: \tvpclmulqdq\t$0x0, %zmm1, %zmm2, %zmm3'), ['avx', 'avx512', 'vpclmulqdq'])
    assert.deepEqual(families('  1000: \tgf2p8affineqb\t$0x0, %xmm1, %xmm2'), ['gfni'])
  })

  it('does not treat virtualization or segment instructions as AVX', () => {
    assert.deepEqual(families('  1000: \tvmcall'), [])
    assert.deepEqual(families('  1000: \tverw\t%ax'), [])
  })

  it('ignores symbol names and comments', () => {
    assert.deepEqual(families('  1000: \tcallq\t0x2000 <sha1_compress_rorx>'), [])
    assert.deepEqual(families('  1000: \tleaq\t0x10(%rip), %rax  # 0x2010 <pdep_table>'), [])
    assert.deepEqual(families('  1000: \tbl\t0x2000 <za_init>', 'arm64'), [])
    assert.deepEqual(families('  1000: \tbl\t0x2000 <z0_p1>', 'arm64'), [])
  })

  it('recognizes arm64 SVE and SME', () => {
    assert.deepEqual(families('  1000: \tstp\tx29, x30, [sp, #-0x10]!', 'arm64'), [])
    assert.deepEqual(families('  1000: \tadd\tx0, x1, #0x10  // =16', 'arm64'), [])
    assert.deepEqual(families('  1000: \tld1d\t{ z0.d }, p0/z, [x0]', 'arm64'), ['sve'])
    assert.deepEqual(families('  1000: \tptrue\tp1.b', 'arm64'), ['sve'])
    assert.deepEqual(families('  1000: \tsmstart', 'arm64'), ['sme'])
    assert.deepEqual(families('  1000: \tzero\t{za}', 'arm64'), ['sme'])
  })

  it('applies only the families of the given architecture', () => {
    assert.deepEqual(families('  1000: \tsha256h\tq0, q1, v2.4s', 'arm64'), [])
    assert.deepEqual(families('  1000: \tpdep\t%rax, %rbx, %rcx', 'arm64'), [])
  })
})

const BOOT_DOCUMENT = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: 12.27.0
        version: 12.27.0

packages:

  '@pnpm/exe.linux-x64@12.27.0':
    resolution: {integrity: sha512-boot}
    cpu: [x64]
    os: [linux]

snapshots:

  '@pnpm/exe.linux-x64@12.27.0':
    optional: true

  pnpm@12.27.0:
    optionalDependencies:
      '@pnpm/exe.linux-x64': 12.27.0
`

function lockfile ({ nativeVersion = '1.0.0', devNativeVersion = '2.0.0', extraPackages = '' } = {}) {
  return `${BOOT_DOCUMENT}
---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    devDependencies:
      tool:
        specifier: ^2.0.0
        version: 2.0.0(peer@1.0.0(other@3.0.0))

  packages/cli:
    dependencies:
      parser:
        specifier: ${nativeVersion}
        version: ${nativeVersion}
      helper:
        specifier: ^1.0.0
        version: 1.0.0(peer@1.0.0(other@3.0.0))(typescript@6.0.3)
      sibling:
        specifier: workspace:*
        version: link:../sibling

  packages/create-cli:
    dependencies:
      string-width-cjs:
        specifier: npm:string-width@4.2.3
        version: string-width@4.2.3

packages:

  '@parser/binding-linux-x64-gnu@${nativeVersion}':
    resolution: {integrity: sha512-gnu${nativeVersion}}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@parser/binding-linux-arm64-musl@${nativeVersion}':
    resolution: {integrity: sha512-armmusl${nativeVersion}}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@parser/binding-darwin-arm64@${nativeVersion}':
    resolution: {integrity: sha512-darwinarm}
    cpu: [arm64]
    os: [darwin]

  '@parser/binding-linux-s390x@${nativeVersion}':
    resolution: {integrity: sha512-s390x}
    cpu: [s390x]
    os: [linux]

  '@other/binary-win32-x64@1.0.0':
    resolution: {integrity: sha512-win, tarball: https://example.test/binary.tgz}
    cpu: [x64]
    os: [win32]

  '@dev/native-linux-x64@${devNativeVersion}':
    resolution: {integrity: sha512-dev}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [linux]

  helper@1.0.0:
    resolution: {integrity: sha512-helper}
    peerDependencies:
      peer: '*'

  other@3.0.0:
    resolution: {integrity: sha512-other}

  parser@${nativeVersion}:
    resolution: {integrity: sha512-parser}

  peer@1.0.0:
    resolution: {integrity: sha512-peer}

  string-width@4.2.3:
    resolution: {integrity: sha512-sw}

  tool@2.0.0:
    resolution: {integrity: sha512-tool}
    hasBin: true
${extraPackages}
snapshots:

  '@dev/native-linux-x64@${devNativeVersion}':
    optional: true

  '@other/binary-win32-x64@1.0.0': {}

  '@parser/binding-darwin-arm64@${nativeVersion}':
    optional: true

  '@parser/binding-linux-arm64-musl@${nativeVersion}':
    optional: true

  '@parser/binding-linux-s390x@${nativeVersion}':
    optional: true

  '@parser/binding-linux-x64-gnu@${nativeVersion}':
    optional: true

  helper@1.0.0(peer@1.0.0(other@3.0.0))(typescript@6.0.3):
    dependencies:
      peer: 1.0.0(other@3.0.0)
    transitivePeerDependencies:
      - supports-color

  other@3.0.0:
    optionalDependencies:
      '@other/binary-win32-x64': 1.0.0

  parser@${nativeVersion}:
    optionalDependencies:
      '@parser/binding-darwin-arm64': ${nativeVersion}
      '@parser/binding-linux-arm64-musl': ${nativeVersion}
      '@parser/binding-linux-s390x': ${nativeVersion}
      '@parser/binding-linux-x64-gnu': ${nativeVersion}

  peer@1.0.0(other@3.0.0):
    dependencies:
      other: 3.0.0

  string-width@4.2.3: {}

  tool@2.0.0(peer@1.0.0(other@3.0.0)):
    dependencies:
      '@dev/native-linux-x64': ${devNativeVersion}
      peer: 1.0.0(other@3.0.0)
`
}

describe('lockfile parsing', () => {
  it('reads the main document and ignores the pnpm boot document', () => {
    const parsed = parseLockfile(lockfile())
    assert.equal(parsed.packages['@pnpm/exe.linux-x64@12.27.0'], undefined)
    assert.deepEqual(Object.keys(parsed.importers), ['.', 'packages/cli', 'packages/create-cli'])
    assert.equal(parsed.importers['packages/cli'].dependencies.helper, '1.0.0(peer@1.0.0(other@3.0.0))(typescript@6.0.3)')
    assert.deepEqual(parsed.packages['@parser/binding-linux-x64-gnu@1.0.0'], {
      integrity: 'sha512-gnu1.0.0',
      tarball: undefined,
      cpu: ['x64'],
      os: ['linux'],
      libc: ['glibc'],
    })
    assert.equal(parsed.packages['@other/binary-win32-x64@1.0.0'].tarball, 'https://example.test/binary.tgz')
  })

  it('fails when there is no main document', () => {
    assert.throws(() => parseLockfile(BOOT_DOCUMENT), /Expected one main document/)
  })

  it('follows dependencies and optionalDependencies from the published importers only', () => {
    const closure = productionClosure(parseLockfile(lockfile()))
    assert.deepEqual([...closure].sort(), [
      '@other/binary-win32-x64@1.0.0',
      '@parser/binding-darwin-arm64@1.0.0',
      '@parser/binding-linux-arm64-musl@1.0.0',
      '@parser/binding-linux-s390x@1.0.0',
      '@parser/binding-linux-x64-gnu@1.0.0',
      'helper@1.0.0(peer@1.0.0(other@3.0.0))(typescript@6.0.3)',
      'other@3.0.0',
      'parser@1.0.0',
      'peer@1.0.0(other@3.0.0)',
      'string-width@4.2.3',
    ])
  })

  it('selects native targets and leaves dev-only ones out of scope', () => {
    const { inScope, outOfScope } = nativeTargets(parseLockfile(lockfile()))
    assert.deepEqual(inScope.map(t => `${t.name}@${t.version} ${t.archs}`).sort(), [
      '@other/binary-win32-x64@1.0.0 x64',
      '@parser/binding-linux-arm64-musl@1.0.0 arm64',
      '@parser/binding-linux-x64-gnu@1.0.0 x64',
    ])
    // Without a libc field the package serves both glibc and musl.
    assert.deepEqual(outOfScope.map(t => `${t.name}@${t.version} ${t.archs}`), ['@dev/native-linux-x64@2.0.0 x64'])
  })

  it('strips nested peer suffixes', () => {
    assert.equal(stripPeerSuffix('1.0.0'), '1.0.0')
    assert.equal(stripPeerSuffix('@commitlint/cli@21.3.0(conventional-commits-parser@7.1.2)(typescript@6.0.3)'),
      '@commitlint/cli@21.3.0')
    assert.equal(stripPeerSuffix('@eslint-community/eslint-utils@4.10.1(eslint@10.16.0(jiti@2.7.0)(supports-color@8.1.1))'),
      '@eslint-community/eslint-utils@4.10.1')
    assert.throws(() => stripPeerSuffix('a@1.0.0(b@1.0.0'), /Malformed/)
    assert.throws(() => stripPeerSuffix('a@1.0.0(b@1.0.0)x'), /Malformed/)
  })

  it('splits scoped and unscoped keys', () => {
    assert.deepEqual(splitKey('@scope/name@1.2.3'), { name: '@scope/name', version: '1.2.3' })
    assert.deepEqual(splitKey('name@1.2.3'), { name: 'name', version: '1.2.3' })
  })
})

describe('diffTargets', () => {
  const targets = text => nativeTargets(parseLockfile(text)).inScope

  it('reports changed and unchanged packages', () => {
    const base = parseLockfile(lockfile({ nativeVersion: '1.0.0' }))
    const { changed, added, unchanged } = diffTargets(targets(lockfile({ nativeVersion: '1.1.0' })), base)
    assert.deepEqual(changed.map(t => `${t.name} ${t.old.version} → ${t.version}`).sort(), [
      '@parser/binding-linux-arm64-musl 1.0.0 → 1.1.0',
      '@parser/binding-linux-x64-gnu 1.0.0 → 1.1.0',
    ])
    assert.equal(changed[0].old.integrity, `sha512-${changed[0].name.includes('musl') ? 'armmusl' : 'gnu'}1.0.0`)
    assert.deepEqual(added, [])
    assert.equal(unchanged, 1)
  })

  it('ignores packages only the base has', () => {
    const base = parseLockfile(lockfile())
    const text = lockfile().replace(`  other@3.0.0:
    optionalDependencies:
      '@other/binary-win32-x64': 1.0.0
`, '  other@3.0.0: {}\n')
    const { changed, added, unchanged } = diffTargets(targets(text), base)
    assert.deepEqual([changed, added, unchanged], [[], [], 2])
  })

  it('reports nothing when the versions are the same', () => {
    const text = lockfile()
    const { changed, added, unchanged } = diffTargets(targets(text), parseLockfile(text))
    assert.deepEqual([changed, added, unchanged], [[], [], 3])
  })

  it('reports packages the base does not have as new', () => {
    const base = parseLockfile(lockfile())
    const extraPackages = `
  '@new/native-darwin-x64@1.0.0':
    resolution: {integrity: sha512-new}
    cpu: [x64]
    os: [darwin]
`
    const text = lockfile({ extraPackages }).replace('  string-width@4.2.3: {}\n', `  string-width@4.2.3:
    optionalDependencies:
      '@new/native-darwin-x64': 1.0.0

  '@new/native-darwin-x64@1.0.0': {}
`)
    const { added } = diffTargets(targets(text), base)
    assert.deepEqual(added.map(t => `${t.name}@${t.version}`), ['@new/native-darwin-x64@1.0.0'])
  })

  it('compares against the highest base production version when the base has several', () => {
    const extraPackages = `
  '@parser/binding-linux-x64-gnu@1.10.0':
    resolution: {integrity: sha512-gnu1.10.0}
    cpu: [x64]
    os: [linux]
    libc: [glibc]
`
    const baseText = lockfile({ nativeVersion: '1.9.0', extraPackages }).replace(`        version: string-width@4.2.3
`, `        version: string-width@4.2.3
      '@parser/binding-linux-x64-gnu':
        specifier: 1.10.0
        version: 1.10.0
`).replace(`  helper@1.0.0(`, `  '@parser/binding-linux-x64-gnu@1.10.0':
    optional: true

  helper@1.0.0(`)
    const base = parseLockfile(baseText)
    assert.deepEqual(nativeTargets(base).inScope.filter(t => t.name === '@parser/binding-linux-x64-gnu')
      .map(t => t.version).sort(), ['1.10.0', '1.9.0'])
    const { changed } = diffTargets(targets(lockfile({ nativeVersion: '2.0.0' })), base)
    const gnu = changed.find(t => t.name === '@parser/binding-linux-x64-gnu')
    assert.equal(gnu.old.version, '1.10.0')
  })

  it('does not let a dev-only copy at the new version hide a production bump', () => {
    const extraPackages = `
  '@parser/binding-linux-x64-gnu@1.1.0':
    resolution: {integrity: sha512-devcopy}
    cpu: [x64]
    os: [linux]
    libc: [glibc]
`
    const baseText = lockfile({ extraPackages }).replace(`      '@dev/native-linux-x64': 2.0.0
`, `      '@dev/native-linux-x64': 2.0.0
      '@parser/binding-linux-x64-gnu': 1.1.0
`).replace(`  helper@1.0.0(`, `  '@parser/binding-linux-x64-gnu@1.1.0':
    optional: true

  helper@1.0.0(`)
    const base = parseLockfile(baseText)
    assert.deepEqual(nativeTargets(base).outOfScope.map(t => `${t.name}@${t.version}`).sort(),
      ['@dev/native-linux-x64@2.0.0', '@parser/binding-linux-x64-gnu@1.1.0'])
    const { changed } = diffTargets(targets(lockfile({ nativeVersion: '1.1.0' })), base)
    const gnu = changed.find(t => t.name === '@parser/binding-linux-x64-gnu')
    assert.equal(gnu?.old.version, '1.0.0')
  })

  it('treats a package that was dev-only in the base as new', () => {
    const extraPackages = `
  '@dev/native-linux-x64@3.0.0-rc.9':
    resolution: {integrity: sha512-rc9}
    cpu: [x64]
    os: [linux]

  '@dev/native-linux-x64@3.0.0-rc.10':
    resolution: {integrity: sha512-rc10}
    cpu: [x64]
    os: [linux]
`
    const base = parseLockfile(lockfile({ extraPackages }))
    const text = lockfile({ devNativeVersion: '3.0.0' }).replace(`      helper:
        specifier: ^1.0.0`, `      '@dev/native-linux-x64':
        specifier: 3.0.0
        version: 3.0.0
      helper:
        specifier: ^1.0.0`)
    const { changed, added } = diffTargets(targets(text), base)
    assert.equal(changed.find(t => t.name === '@dev/native-linux-x64'), undefined)
    assert.deepEqual(added.map(t => `${t.name}@${t.version}`), ['@dev/native-linux-x64@3.0.0'])
  })
})

describe('findRegressions', () => {
  const counts = values => ({ bmi1: 0, bmi2: 0, avx: 0, avx512: 0, ...values })
  const pkg = { name: '@parser/binding-linux-x64-gnu', version: '1.1.0' }

  it('flags families a changed package did not use before', () => {
    const regressions = findRegressions({
      ...pkg,
      counts: counts({ bmi2: 98, avx: 400 }),
      oldCounts: counts({ avx: 266 }),
    }, [])
    assert.deepEqual(regressions, [{ family: 'bmi2', count: 98, allowlisted: null }])
  })

  it('flags new dispatchable families of a changed package', () => {
    const regressions = findRegressions({ ...pkg, counts: counts({ avx512: 3 }), oldCounts: counts() }, [])
    assert.deepEqual(regressions.map(r => r.family), ['avx512'])
  })

  it('flags only non-dispatchable families of a new package', () => {
    const regressions = findRegressions({ ...pkg, counts: counts({ bmi1: 2, avx: 300 }), oldCounts: null }, [])
    assert.deepEqual(regressions.map(r => r.family), ['bmi1'])
  })

  it('marks regressions an allowlist entry covers', () => {
    const entry = { package: pkg.name, version: '1.1.0', family: 'bmi2', reason: 'loads under qemu -cpu IvyBridge' }
    const unrelated = { ...entry, version: '1.0.0' }
    const regressions = findRegressions({
      ...pkg,
      counts: counts({ bmi1: 1, bmi2: 98 }),
      oldCounts: counts(),
    }, [unrelated, entry])
    assert.deepEqual(regressions, [
      { family: 'bmi1', count: 1, allowlisted: null },
      { family: 'bmi2', count: 98, allowlisted: entry },
    ])
  })

  it('validates allowlist entries', () => {
    assert.deepEqual(validateAllowlist([]), [])
    assert.throws(() => validateAllowlist({}), /JSON array/)
    assert.throws(() => validateAllowlist([{ package: 'a', version: '1', family: 'bmi2' }]), /"reason"/)
    assert.throws(() => validateAllowlist([{ package: 'a', version: '1', family: 'avx3', reason: 'x' }]),
      /unknown family/)
  })
})

describe('helpers', () => {
  it('builds registry tarball URLs', () => {
    assert.equal(tarballUrl({ name: '@scope/name', version: '1.0.0' }),
      'https://registry.npmjs.org/@scope/name/-/name-1.0.0.tgz')
    assert.equal(tarballUrl({ name: 'name', version: '1.0.0' }), 'https://registry.npmjs.org/name/-/name-1.0.0.tgz')
    assert.equal(tarballUrl({ name: 'name', version: '1.0.0', tarball: 'https://example.test/x.tgz' }),
      'https://example.test/x.tgz')
  })

  it('recognizes binaries by their magic', () => {
    const pe = Buffer.alloc(0x100)
    pe.write('MZ', 0)
    pe.writeUInt32LE(0x80, 0x3c)
    pe.write('PE\0\0', 0x80, 'latin1')
    assert.equal(isBinary(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1])), true)
    assert.equal(isBinary(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0])), true)
    assert.equal(isBinary(pe), true)
    assert.equal(isBinary(Buffer.from('MZ is also how this text file starts, padded to be long enough. '.repeat(2))),
      false)
    assert.equal(isBinary(Buffer.from('{"name":"x"}')), false)
  })
})

const objdump = await findDisassembler().catch(() => null)

describe('hard errors', () => {
  const data = Buffer.from('package contents')
  const sha512 = `sha512-${createHash('sha512').update(data).digest('base64')}`

  it('accepts a matching integrity', () => {
    assert.doesNotThrow(() => verifyIntegrity(data, sha512, 'pkg@1.0.0'))
  })

  it('rejects a mismatched, missing or unsupported integrity', () => {
    const other = `sha512-${createHash('sha512').update('other').digest('base64')}`
    assert.throws(() => verifyIntegrity(data, other, 'pkg@1.0.0'), err => err instanceof CheckError
      && /integrity mismatch/.test(err.message))
    assert.throws(() => verifyIntegrity(data, undefined, 'pkg@1.0.0'), /records no integrity/)
    const sha1 = `sha1-${createHash('sha1').update(data).digest('base64')}`
    assert.throws(() => verifyIntegrity(data, sha1, 'pkg@1.0.0'), /unsupported integrity algorithm sha1/)
  })

  it('fails to disassemble a file that is not an object', { skip: !objdump && 'llvm-objdump not found' }, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'native-cpu-test-'))
    try {
      const file = path.join(dir, 'not-an-object.node')
      await fs.writeFile(file, 'just text\n')
      await assert.rejects(disassemble(objdump, file, 'x64'), CheckError)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
