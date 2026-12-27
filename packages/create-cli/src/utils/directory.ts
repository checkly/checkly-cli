import * as fs from 'fs'
import * as path from 'path'
import { uniqueNamesGenerator, colors, animals } from 'unique-names-generator'
import { loadFile } from './fileloader.js'

export const PLAYWRIGHT_CONFIG_FILES = ['playwright.config.ts', 'playwright.config.js']

export interface PackageJson {
  name?: string
  devDependencies: {
    [key: string]: string
  }
}

export function hasPackageJsonFile (dirPath: string) {
  return fs.existsSync(path.join(dirPath, 'package.json'))
}

export function getPlaywrightConfig (dirPath: string): string | undefined {
  return PLAYWRIGHT_CONFIG_FILES.find(config => fs.existsSync(path.join(dirPath, config)))
}

export function readPackageJson (dirPath: string): PackageJson {
  return JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8'))
}

export function loadPlaywrightConfig (playwrightConfigPath: string) {
  if (!fs.existsSync(playwrightConfigPath)) {
    return Promise.resolve(null)
  }
  if (/\.[mc]?(js|ts)$/.test(playwrightConfigPath)) {
    return loadFile(playwrightConfigPath)
  } else {
    throw new Error('Unable to load the config file. '
      + `Please use a .js, .mjs, .cjs, .ts, .mts or .cts file instead.\n${playwrightConfigPath}`)
  }
}

export function isValidProjectDirectory (dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    return true
  }
  // allow already initiated projects directory
  if (hasPackageJsonFile(dirPath)) {
    return true
  }
  // only allow non initiated directory if it's empty
  return fs.readdirSync(dirPath).length === 0
}

export function hasGitDir (dirPath: string) {
  return fs.existsSync(path.join(dirPath, './.git'))
}

export function checkFilesToKeep (filesToKeep: string[], dirPath: string) {
  if (filesToKeep.some(file =>
    fs.existsSync(path.join(dirPath, file)))) {
    process.stderr.write('It looks like you already have "__checks__" folder or "checkly.config.ts". '
      + 'Please, remove them and try again.' + '\n')
    process.exit(1)
  }
}

export function copyTemporaryFiles (filesToKeep: string[], dirPath: string, tempPath: string) {
  for (const file of filesToKeep) {
    fs.renameSync(`${tempPath}/${file}`, path.join(dirPath, file))
  }
  fs.rmSync(tempPath, { recursive: true })
}

// Mirrors the logical IDs the CLI accepts.
const LOGICAL_ID_PATTERN = /^[A-Za-z0-9_\-/#.]+$/

function toLogicalId (name: string): string {
  if (LOGICAL_ID_PATTERN.test(name)) {
    return name
  }
  // Same result as `checkly init`, e.g. acme-web for @acme/web.
  return name.replace(/[^A-Za-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '') || generateProjectName()
}

export function usePackageName (dirPath: string, packageName: string | undefined) {
  // A package.json needs no name; the folder name stands in, as for `npm init`.
  const name = String(packageName || path.basename(path.resolve(dirPath)) || generateProjectName())
  const filePath = path.join(dirPath, 'checkly.config.ts')
  const checklyConfig = fs.readFileSync(filePath, 'utf-8')

  fs.writeFileSync(filePath, checklyConfig
    // The ID goes first: it cannot contain the other placeholder, but the name can.
    .replace(/boilerplate-project/, () => toLogicalId(name))
    .replace(/Boilerplate Project/, () => name.replace(/[\\']/g, '\\$&')),
  )
}

export function hasGitIgnore (dirPath: string) {
  return fs.existsSync(path.join(dirPath, '.gitignore'))
}

export function isValidUrl (string: string) {
  try {
    const url = new URL(string)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function generateProjectName (): string {
  return uniqueNamesGenerator({
    dictionaries: [colors, animals],
    separator: '-',
    length: 2,
    style: 'lowerCase',
  })
}

// Recursively find config files matching the given suffixes, excluding node_modules and dot-prefixed dirs.
// Results are sorted by path depth, then suffix priority (first suffix wins), then alphabetically.
export function collectConfigPaths (dir: string, suffixes: string[]): string[] {
  const entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  const results = entries
    .filter(e => e.isFile() && suffixes.some(s => e.name.endsWith(s)))
    .map(e => path.join(e.parentPath, e.name))
    .filter(p => {
      const rel = path.relative(dir, p)
      return !rel.split(path.sep).some(seg => seg === 'node_modules' || seg.startsWith('.'))
    })
  const segmentCount = (p: string) => path.relative(dir, p).split(path.sep).length
  const suffixPriority = (p: string) => suffixes.findIndex(s => p.endsWith(s))
  return results.sort((a, b) =>
    segmentCount(a) - segmentCount(b)
    || suffixPriority(a) - suffixPriority(b)
    || a.localeCompare(b),
  )
}
