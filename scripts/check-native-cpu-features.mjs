#!/usr/bin/env node
// Reports CPU instruction-set extensions that native platform packages start
// to require when their version changes in pnpm-lock.yaml.
//
// A native binding compiled for a raised target CPU (for example x86-64-v3)
// crashes with SIGILL on older CPUs, and CI runners never notice because they
// have every modern extension. This script compares the binaries of every
// changed native package in the production dependency closure of the
// published packages with the binaries of the previous version, and fails
// when the new version uses an instruction family the old one did not, unless
// scripts/native-cpu-allowlist.json records that the version was verified.
//
// Usage: node scripts/check-native-cpu-features.mjs [--base <git-ref>]
//
// --base selects the lockfile to compare against (default HEAD); the working
// tree's pnpm-lock.yaml is the new one. Needs llvm-objdump (on macOS,
// /usr/bin/objdump from the Xcode command line tools is llvm-objdump), `tar`
// and network access to the npm registry.
//
// Exit codes: 0 no unverified regression, 1 regression or failure, 2 invalid
// arguments.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'

import semver from 'semver'
import { parseAllDocuments } from 'yaml'

const execFileAsync = promisify(execFile)

const ALLOWLIST_PATH = fileURLToPath(new URL('./native-cpu-allowlist.json', import.meta.url))

// The published packages; their `dependencies` are what users install.
export const PUBLISHED_IMPORTERS = ['packages/cli', 'packages/create-cli']

// Platforms whose CPUs matter: check runners, users' CI and users' machines.
// arm64 macOS and Windows on ARM are left out because every machine of those
// platforms is recent enough to have the extensions in question.
export const TARGETS = [
  { os: 'linux', cpu: 'x64', libc: 'glibc' },
  { os: 'linux', cpu: 'x64', libc: 'musl' },
  { os: 'linux', cpu: 'arm64', libc: 'glibc' },
  { os: 'linux', cpu: 'arm64', libc: 'musl' },
  { os: 'win32', cpu: 'x64' },
  { os: 'darwin', cpu: 'x64' },
]

// Instruction families to look for. An instruction belongs to a family when
// its mnemonic matches `mnemonic` and its operands match `operands` (each test
// applies only when present). AT&T syntax may append an operand-size suffix
// (b, w, l, q) to a mnemonic.
//
// `dispatchable` marks vector families that libraries commonly select at run
// time after checking CPUID (Rust's memchr, for example): their presence alone
// does not prove the binary requires them. The scalar families are only
// emitted by a compiler targeting a raised CPU level, so their presence is a
// strong sign the binary requires them.
//
// tzcnt (BMI1) is deliberately not listed: compilers emit `rep bsf` for
// baseline x86-64, which has the same encoding and disassembles as tzcnt.
// lzcnt has no such baseline use: on CPUs without it, it runs as `bsr` and
// returns wrong results.
export const FAMILIES = [
  { name: 'bmi1', arch: 'x64', dispatchable: false, mnemonic: /^(andn|bextr|blsi|blsmsk|blsr)[bwlq]?$/ },
  { name: 'bmi2', arch: 'x64', dispatchable: false, mnemonic: /^(bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx)[bwlq]?$/ },
  { name: 'lzcnt', arch: 'x64', dispatchable: false, mnemonic: /^lzcnt[bwlq]?$/ },
  { name: 'adx', arch: 'x64', dispatchable: false, mnemonic: /^(adcx|adox)[bwlq]?$/ },
  { name: 'movbe', arch: 'x64', dispatchable: false, mnemonic: /^movbe[bwlq]?$/ },
  {
    name: 'avx',
    arch: 'x64',
    dispatchable: true,
    // VEX/EVEX-encoded SIMD, any register width. The excluded v-mnemonics are
    // segment verification and VMX/SVM virtualization instructions.
    mnemonic: new RegExp(`^v(?!(?:${[
      'err', 'erw', 'mcall', 'mlaunch', 'mresume', 'mxoff', 'mxon', 'mread', 'mwrite', 'mptrld', 'mptrst',
      'mclear', 'mfunc', 'mrun', 'mload', 'msave', 'mmcall', 'mgexit',
    ].join('|')})[bwlq]?$)[a-z0-9]+$`),
  },
  { name: 'fma', arch: 'x64', dispatchable: true, mnemonic: /^vf(n?madd|n?msub|maddsub|msubadd)/ },
  { name: 'f16c', arch: 'x64', dispatchable: true, mnemonic: /^vcvt(ph2ps|ps2ph)$/ },
  // zmm, opmask and the EVEX-only xmm16-31/ymm16-31 registers. AVX-512VL code
  // on low xmm/ymm registers with EVEX-only mnemonics is still counted as avx.
  { name: 'avx512', arch: 'x64', dispatchable: true, operands: /%zmm\d|%k[0-7]\b|%[xy]mm(1[6-9]|2\d|3[01])\b/ },
  { name: 'sha', arch: 'x64', dispatchable: true, mnemonic: /^sha(1|256)/ },
  // The AES-NI and PCLMULQDQ forms on 128-bit registers predate VAES and
  // VPCLMULQDQ; only the 256- and 512-bit forms need the newer extensions.
  { name: 'vaes', arch: 'x64', dispatchable: true, mnemonic: /^vaes/, operands: /%[yz]mm/ },
  { name: 'vpclmulqdq', arch: 'x64', dispatchable: true, mnemonic: /^vpclmul/, operands: /%[yz]mm/ },
  { name: 'gfni', arch: 'x64', dispatchable: true, mnemonic: /^v?gf2p8/ },
  // SVE vector (z0-z31) and predicate (p0-p15) registers.
  { name: 'sve', arch: 'arm64', dispatchable: false, operands: /\b(z([12]?\d|3[01])|p(1[0-5]|\d))\b/ },
  { name: 'sme', arch: 'arm64', dispatchable: false, mnemonic: /^smst(art|op)$/ },
  { name: 'sme', arch: 'arm64', dispatchable: false, operands: /\bza(\d+[hv]?)?(\.[bhsdq])?\b|\bzt0\b/ },
]

export const FAMILY_NAMES = [...new Set(FAMILIES.map(f => f.name))]

const X86_PREFIXES = new Set([
  'lock', 'rep', 'repe', 'repne', 'repz', 'repnz', 'notrack', 'bnd', 'xacquire', 'xrelease',
  'data16', 'data32', 'addr32', 'rex', 'rex64', 'cs', 'ds', 'es', 'fs', 'gs', 'ss',
  '{vex}', '{vex2}', '{vex3}', '{evex}', '{disp8}', '{disp32}',
])

export class CheckError extends Error {}

// ---------------------------------------------------------------------------
// Lockfile parsing
// ---------------------------------------------------------------------------

// Returns the main document of a lockfile as plain objects. pnpm 11+ writes
// a leading document for its own bootstrap (`packageManagerDependencies` with
// the pnpm executables), which is not part of the project's dependencies. The
// failsafe schema keeps every scalar a string, so versions never turn into
// numbers.
function mainDocument (text) {
  const docs = parseAllDocuments(text, { schema: 'failsafe' }).map(doc => {
    if (doc.errors.length) throw new CheckError(`Cannot parse pnpm-lock.yaml: ${doc.errors[0].message}`)
    return doc.toJS() ?? {}
  })
  const main = docs.filter(doc => doc.lockfileVersion !== undefined
    && !Object.values(doc.importers ?? {}).some(importer => importer?.packageManagerDependencies))
  if (main.length !== 1) {
    throw new CheckError(`Expected one main document in pnpm-lock.yaml, found ${main.length}`)
  }
  return main[0]
}

const versionsOf = deps => Object.fromEntries(Object.entries(deps ?? {}).map(([name, dep]) => [name, dep.version]))

// Reads the parts of a pnpm v9 lockfile this script needs: importers'
// dependencies (name to version), package metadata (platform fields and
// resolution) and the snapshot dependency graph.
export function parseLockfile (text) {
  const doc = mainDocument(text)
  const importers = {}
  for (const [importerPath, importer] of Object.entries(doc.importers ?? {})) {
    importers[importerPath] = {
      dependencies: versionsOf(importer?.dependencies),
      optionalDependencies: versionsOf(importer?.optionalDependencies),
      devDependencies: versionsOf(importer?.devDependencies),
    }
  }
  const packages = {}
  for (const [key, meta] of Object.entries(doc.packages ?? {})) {
    packages[key] = {
      cpu: meta?.cpu,
      os: meta?.os,
      libc: meta?.libc,
      integrity: meta?.resolution?.integrity,
      tarball: meta?.resolution?.tarball,
    }
  }
  const snapshots = {}
  for (const [key, snapshot] of Object.entries(doc.snapshots ?? {})) {
    snapshots[key] = {
      dependencies: snapshot?.dependencies ?? {},
      optionalDependencies: snapshot?.optionalDependencies ?? {},
    }
  }
  return { importers, packages, snapshots }
}

// Removes a peer-dependency suffix such as `(eslint@10.16.0(jiti@2.7.0))` from
// a snapshot key or version, which pnpm appends to tell apart copies of a
// package resolved against different peers.
export function stripPeerSuffix (s) {
  const start = s.indexOf('(')
  if (start === -1) return s
  let depth = 0
  for (let i = start; i < s.length; i++) {
    if (s[i] === '(') {
      depth++
    } else if (s[i] === ')') {
      depth--
      if (depth < 0) break
    } else if (depth === 0) {
      throw new CheckError(`Malformed peer suffix in pnpm-lock.yaml: ${s}`)
    }
  }
  if (depth !== 0) throw new CheckError(`Malformed peer suffix in pnpm-lock.yaml: ${s}`)
  return s.slice(0, start)
}

// Splits `name@version` (scoped names start with `@`).
export function splitKey (key) {
  const at = key.indexOf('@', 1)
  if (at === -1) throw new CheckError(`Unexpected package key in pnpm-lock.yaml: ${key}`)
  return { name: key.slice(0, at), version: key.slice(at + 1) }
}

// Turns a dependency entry into the snapshot key it refers to. Returns null for
// workspace links, which are not installed from the registry.
function snapshotKey (name, version) {
  if (version.startsWith('link:')) return null
  // An aliased dependency (`alias: real-name@1.0.0`) names the real package.
  if (stripPeerSuffix(version).includes('@')) return version
  return `${name}@${version}`
}

// Returns the snapshot keys reachable from the published importers'
// production dependencies.
export function productionClosure (lockfile, importerPaths = PUBLISHED_IMPORTERS) {
  const seen = new Set()
  const queue = []
  const add = (name, version) => {
    const key = snapshotKey(name, version)
    if (key && !seen.has(key)) {
      seen.add(key)
      queue.push(key)
    }
  }
  for (const importerPath of importerPaths) {
    const importer = lockfile.importers[importerPath]
    if (!importer) throw new CheckError(`Importer ${importerPath} not found in pnpm-lock.yaml`)
    for (const [name, version] of Object.entries(importer.dependencies ?? {})) add(name, version)
    for (const [name, version] of Object.entries(importer.optionalDependencies ?? {})) add(name, version)
  }
  while (queue.length) {
    const key = queue.shift()
    const snapshot = lockfile.snapshots[key]
    if (!snapshot) throw new CheckError(`Snapshot ${key} not found in pnpm-lock.yaml`)
    for (const [name, version] of Object.entries(snapshot.dependencies)) add(name, version)
    for (const [name, version] of Object.entries(snapshot.optionalDependencies)) add(name, version)
  }
  return seen
}

function listMatches (list, value) {
  const positive = list.filter(v => !v.startsWith('!'))
  if (positive.length) return positive.includes(value)
  return !list.includes(`!${value}`)
}

// Returns the CPU architectures (`x64`, `arm64`) of the TARGETS a package's
// platform fields match, or an empty array when it is not a native target. A
// package without `libc` serves both glibc and musl.
export function targetArchs (meta) {
  if (!meta?.os || !meta?.cpu) return []
  const archs = new Set()
  for (const t of TARGETS) {
    if (!listMatches(meta.os, t.os) || !listMatches(meta.cpu, t.cpu)) continue
    if (t.libc && meta.libc && !listMatches(meta.libc, t.libc)) continue
    archs.add(t.cpu)
  }
  return [...archs]
}

// Collects the native target packages of a lockfile: `inScope` are those in the
// production closure, `outOfScope` the remaining ones (dev-only).
export function nativeTargets (lockfile) {
  const closure = new Set([...productionClosure(lockfile)].map(stripPeerSuffix))
  const inScope = []
  const outOfScope = []
  for (const [key, meta] of Object.entries(lockfile.packages)) {
    const archs = targetArchs(meta)
    if (!archs.length) continue
    const { name, version } = splitKey(key)
    const target = { name, version, archs, integrity: meta.integrity, tarball: meta.tarball }
    if (closure.has(key)) inScope.push(target)
    else outOfScope.push(target)
  }
  return { inScope, outOfScope }
}

function groupByName (targets) {
  const byName = new Map()
  for (const t of targets) {
    if (!byName.has(t.name)) byName.set(t.name, [])
    byName.get(t.name).push({ version: t.version, integrity: t.integrity, tarball: t.tarball })
  }
  return byName
}

// Compares the native targets of the new lockfile with the base lockfile's
// production closure. A target whose name@version is in that closure is
// unchanged. Otherwise it is changed, compared against the highest version of
// the same name in that closure. A target whose name is not in that closure is
// new, even when the base used it in development: users never installed a
// dev-only copy, so it is no baseline.
export function diffTargets (newTargets, baseLockfile) {
  const baseProduction = groupByName(nativeTargets(baseLockfile).inScope)
  const changed = []
  const added = []
  let unchanged = 0
  for (const target of newTargets) {
    const versions = baseProduction.get(target.name) ?? []
    if (versions.some(v => v.version === target.version)) {
      unchanged++
    } else if (versions.length) {
      const old = versions.toSorted((a, b) => semver.rcompare(a.version, b.version))[0]
      changed.push({ ...target, old: { name: target.name, ...old } })
    } else {
      added.push(target)
    }
  }
  return { changed, added, unchanged }
}

// ---------------------------------------------------------------------------
// Disassembly
// ---------------------------------------------------------------------------

// Classifies one line of `llvm-objdump -d --no-show-raw-insn` output. Returns
// null for lines that are not instructions, otherwise the families the
// instruction belongs to (possibly none).
export function classifyLine (line, arch) {
  const m = /^\s*[0-9a-f]+:\s+(.*)$/.exec(line)
  if (!m) return null
  let rest = m[1].trim()
  if (!rest || rest.startsWith('<unknown>')) return null
  // Symbol names (`<sha1_compress>`) and comments are not part of the
  // instruction. x86 comments start with `#`, while AArch64 uses `#` for
  // immediates and `//` for comments.
  rest = rest.replace(/<[^>]*>/g, '')
  rest = arch === 'x64' ? rest.replace(/\s#\s.*$/, '') : rest.replace(/\s\/\/.*$/, '')
  const tokens = rest.split(/\s+/)
  let i = 0
  if (arch === 'x64') {
    while (i < tokens.length - 1 && X86_PREFIXES.has(tokens[i])) i++
  }
  const mnemonic = tokens[i]
  const operands = tokens.slice(i + 1).join(' ')
  const families = new Set()
  for (const f of FAMILIES) {
    if (f.arch !== arch) continue
    if (f.mnemonic && !f.mnemonic.test(mnemonic)) continue
    if (f.operands && !f.operands.test(operands)) continue
    families.add(f.name)
  }
  return families
}

export async function findDisassembler () {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const candidates = []
  for (const dir of dirs) {
    let names
    try {
      names = await fs.readdir(dir)
    } catch {
      continue
    }
    for (const name of names) {
      const m = /^llvm-objdump(?:-(\d+))?$/.exec(name)
      if (m) candidates.push({ file: path.join(dir, name), rank: m[1] ? Number(m[1]) : Infinity })
    }
  }
  candidates.sort((a, b) => b.rank - a.rank)
  // On macOS the Xcode command line tools' objdump is llvm-objdump.
  candidates.push({ file: 'objdump' })
  for (const { file } of candidates) {
    try {
      const version = execFileSync(file, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      if (/LLVM/.test(version)) return file
    } catch {
      // Not runnable; try the next candidate.
    }
  }
  throw new CheckError('llvm-objdump not found. Install LLVM (e.g. `apt-get install llvm`) '
    + 'or, on macOS, the Xcode command line tools.')
}

// Disassembles a binary and counts the instructions of each family.
export function disassemble (objdump, file, arch) {
  return new Promise((resolve, reject) => {
    const child = spawn(objdump, ['-d', '--no-show-raw-insn', file], { stdio: ['ignore', 'pipe', 'pipe'] })
    const counts = Object.fromEntries(FAMILY_NAMES.map(n => [n, 0]))
    let instructions = 0
    let stderr = ''
    child.stderr.on('data', d => {
      stderr += d
    })
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', line => {
      const families = classifyLine(line, arch)
      if (!families) return
      instructions++
      for (const f of families) counts[f]++
    })
    child.on('error', reject)
    child.on('close', code => {
      const problem = code !== 0
        ? `exited with code ${code}`
        : /can't disassemble|unknown architecture|not a recognized|error:/i.test(stderr)
          ? 'reported a problem'
          : instructions === 0
            ? 'produced no instructions'
            : null
      if (problem) {
        reject(new CheckError(`${path.basename(objdump)} ${problem} for ${file}${stderr ? `:\n${stderr.trim()}` : ''}`))
      } else {
        resolve({ instructions, counts })
      }
    })
  })
}

// Recognizes ELF, PE and (thin) Mach-O objects by their magic bytes.
export function isBinary (header) {
  if (header.length < 4) return false
  if (header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) return true
  const magic = header.readUInt32BE(0)
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true
  if (header[0] === 0x4d && header[1] === 0x5a && header.length >= 0x40) {
    const peOffset = header.readUInt32LE(0x3c)
    return peOffset + 4 <= header.length && header.readUInt32BE(peOffset) === 0x50450000
  }
  return false
}

async function findBinaries (dir) {
  const binaries = []
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const handle = await fs.open(file)
    try {
      const { size } = await handle.stat()
      const header = Buffer.alloc(Math.min(size, 4096))
      await handle.read(header, 0, header.length, 0)
      if (isBinary(header)) binaries.push(file)
    } finally {
      await handle.close()
    }
  }
  return binaries.sort()
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export function tarballUrl ({ name, version, tarball }) {
  if (tarball) return tarball
  const basename = name.startsWith('@') ? name.split('/')[1] : name
  return `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`
}

export function verifyIntegrity (data, integrity, label) {
  if (!integrity) throw new CheckError(`${label}: pnpm-lock.yaml records no integrity`)
  const [algorithm, expected] = integrity.split(/-(.*)/s)
  if (algorithm !== 'sha512') throw new CheckError(`${label}: unsupported integrity algorithm ${algorithm}`)
  const actual = createHash('sha512').update(data).digest('base64')
  if (actual !== expected) {
    throw new CheckError(`${label}: integrity mismatch (expected sha512-${expected}, got sha512-${actual})`)
  }
}

// Downloads, verifies and unpacks a package, then disassembles its binaries.
async function analyzePackage (pkg, objdump, arch) {
  const label = `${pkg.name}@${pkg.version}`
  const url = tarballUrl(pkg)
  let response
  try {
    response = await fetch(url)
  } catch (err) {
    throw new CheckError(`${label}: download of ${url} failed: ${err.cause?.message ?? err.message}`)
  }
  if (!response.ok) {
    throw new CheckError(`${label}: registry answered ${response.status} ${response.statusText} for ${url}`)
  }
  const data = Buffer.from(await response.arrayBuffer())
  verifyIntegrity(data, pkg.integrity, label)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'native-cpu-'))
  try {
    const archive = path.join(dir, 'package.tgz')
    const root = path.join(dir, 'package')
    await fs.writeFile(archive, data)
    await fs.mkdir(root)
    try {
      await execFileAsync('tar', ['-xzf', archive, '-C', root])
    } catch (err) {
      throw new CheckError(`${label}: unpacking ${archive} failed: ${err.stderr?.trim() || err.message}`)
    }
    const binaries = []
    for (const file of await findBinaries(root)) {
      const result = await disassemble(objdump, file, arch)
      binaries.push({ path: path.relative(root, file), ...result })
    }
    return binaries
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

export function sumCounts (binaries) {
  const counts = Object.fromEntries(FAMILY_NAMES.map(n => [n, 0]))
  for (const b of binaries) {
    for (const [family, n] of Object.entries(b.counts)) counts[family] += n
  }
  return counts
}

function isDispatchable (family) {
  return FAMILIES.some(f => f.name === family && f.dispatchable)
}

// Decides which families of a package are regressions. A changed package
// regresses on any family it now uses and the previous version did not. A new
// package regresses only on non-dispatchable families, since dispatchable
// vector code is near-universal and usually guarded by a CPUID check.
export function findRegressions ({ name, version, counts, oldCounts }, allowlist) {
  const regressions = []
  for (const [family, n] of Object.entries(counts)) {
    if (n === 0) continue
    const regressed = oldCounts ? oldCounts[family] === 0 : !isDispatchable(family)
    if (!regressed) continue
    const entry = allowlist.find(a => a.package === name && a.version === version && a.family === family)
    regressions.push({ family, count: n, allowlisted: entry ?? null })
  }
  return regressions
}

export function validateAllowlist (allowlist) {
  if (!Array.isArray(allowlist)) throw new CheckError('The allowlist must be a JSON array')
  for (const entry of allowlist) {
    for (const field of ['package', 'version', 'family', 'reason']) {
      if (typeof entry?.[field] !== 'string' || !entry[field]) {
        throw new CheckError(`Allowlist entry ${JSON.stringify(entry)} needs a non-empty "${field}" string`)
      }
    }
    if (!FAMILY_NAMES.includes(entry.family)) {
      throw new CheckError(`Allowlist entry ${JSON.stringify(entry)} names unknown family "${entry.family}"`)
    }
  }
  return allowlist
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function formatCounts (counts) {
  const parts = Object.entries(counts).filter(([, n]) => n > 0).map(([f, n]) => `${f} ${n}`)
  return parts.length ? parts.join(', ') : 'none'
}

// Runs fn over items with at most `limit` in flight. After the first failure
// no further items start, so a failing run ends once the running ones finish.
async function pool (items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  let aborted = false
  const worker = async () => {
    while (!aborted && next < items.length) {
      const i = next++
      try {
        results[i] = await fn(items[i])
      } catch (err) {
        aborted = true
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function main () {
  let args
  try {
    args = parseArgs({ options: { base: { type: 'string', default: 'HEAD' } } }).values
  } catch {
    args = null
  }
  if (!args?.base) {
    console.error('Usage: node scripts/check-native-cpu-features.mjs [--base <git-ref>]')
    process.exitCode = 2
    return
  }

  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const newText = await fs.readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8')
  let baseText
  try {
    baseText = execFileSync('git', ['show', `${args.base}:pnpm-lock.yaml`], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    throw new CheckError(`Cannot read pnpm-lock.yaml at ${args.base}: ${err.stderr?.toString().trim() || err.message}`)
  }
  const allowlist = validateAllowlist(JSON.parse(await fs.readFile(ALLOWLIST_PATH, 'utf8')))

  const newLockfile = parseLockfile(newText)
  const baseLockfile = parseLockfile(baseText)
  const { inScope, outOfScope } = nativeTargets(newLockfile)
  const { changed, added, unchanged } = diffTargets(inScope, baseLockfile)

  console.log(`Native platform packages in the published packages' production dependencies: ${inScope.length} `
    + `(${changed.length} changed, ${added.length} new, ${unchanged} unchanged since ${args.base}).`)
  console.log(`Out of scope: ${outOfScope.length} native platform packages used only in development.`)

  const toCheck = [...changed, ...added]
  if (!toCheck.length) {
    console.log('Nothing to check.')
    return
  }

  const objdump = await findDisassembler()
  const results = await pool(toCheck, 4, async target => {
    if (target.archs.length !== 1) {
      throw new CheckError(`${target.name}@${target.version} targets several architectures: ${target.archs.join(', ')}`)
    }
    const [arch] = target.archs
    const binaries = await analyzePackage(target, objdump, arch)
    // A native platform package without a recognized binary means the check
    // cannot see what the package runs (for example a universal Mach-O, which
    // is not recognized), so it must not pass silently.
    if (!binaries.length) {
      throw new CheckError(`${target.name}@${target.version}: no ELF, PE or thin Mach-O binary found in the package`)
    }
    const oldBinaries = target.old ? await analyzePackage(target.old, objdump, arch) : null
    if (oldBinaries && !oldBinaries.length) {
      throw new CheckError(`${target.name}@${target.old.version} (previous version): `
        + 'no ELF, PE or thin Mach-O binary found in the package')
    }
    return { target, binaries, oldBinaries }
  })

  let binaryCount = 0
  let failed = false
  const dispatchableSeen = new Set()
  for (const { target, binaries, oldBinaries } of results) {
    binaryCount += binaries.length + (oldBinaries?.length ?? 0)
    const counts = sumCounts(binaries)
    const oldCounts = oldBinaries ? sumCounts(oldBinaries) : null
    const regressions = findRegressions({ ...target, counts, oldCounts }, allowlist)
    for (const [family, n] of Object.entries(counts)) {
      if (n > 0 && isDispatchable(family)) dispatchableSeen.add(family)
    }

    console.log('')
    console.log(target.old
      ? `${target.name} ${target.old.version} → ${target.version} (${target.archs.join(', ')})`
      : `${target.name} ${target.version} (new, ${target.archs.join(', ')})`)
    for (const b of binaries) {
      const old = oldBinaries?.find(o => o.path === b.path)
      console.log(`  ${b.path}: ${b.instructions} instructions; ${formatCounts(b.counts)}`)
      if (old) console.log(`    previously: ${old.instructions} instructions; ${formatCounts(old.counts)}`)
    }
    for (const o of oldBinaries ?? []) {
      if (!binaries.some(b => b.path === o.path)) {
        console.log(`  ${o.path} (previous version only): ${o.instructions} instructions; ${formatCounts(o.counts)}`)
      }
    }
    for (const r of regressions) {
      if (r.allowlisted) {
        console.log(`  ALLOWLISTED ${r.family} (${r.count} instructions): ${r.allowlisted.reason}`)
      } else {
        failed = true
        console.log(`  REGRESSION ${r.family} (${r.count} instructions)`
          + `${target.old ? `, none in ${target.old.version}` : ''}`)
      }
    }
  }

  console.log('')
  console.log(`Checked ${toCheck.length} packages, ${binaryCount} binaries.`)
  if (dispatchableSeen.size) {
    console.log(`Vector families seen (often selected at run time): ${[...dispatchableSeen].sort().join(', ')}.`)
  }
  if (failed) {
    console.error('Unverified instruction-set regressions found. Hold the package at its previous version, or verify '
      + 'the new version under emulation of an older CPU and record it in scripts/native-cpu-allowlist.json.')
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(err => {
    console.error(err instanceof CheckError ? `Error: ${err.message}` : err)
    process.exitCode = 1
  })
}
