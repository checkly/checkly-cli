import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { collectKnownProperties } from './known-properties-collector'

// Read by src/constructs/internal/known-properties.ts.
const OUTPUT_PATH = join(__dirname, '../dist/constructs/internal/known-properties.json')

async function main () {
  const knownProperties = collectKnownProperties(join(__dirname, '../src'))
  await mkdir(dirname(OUTPUT_PATH), { recursive: true })
  await writeFile(OUTPUT_PATH, JSON.stringify(knownProperties), 'utf8')
  // eslint-disable-next-line no-console
  console.log(`Wrote ${OUTPUT_PATH}`)
}

main().catch(err => {
  // eslint-disable-next-line no-console
  console.error(err)
  process.exit(1)
})
