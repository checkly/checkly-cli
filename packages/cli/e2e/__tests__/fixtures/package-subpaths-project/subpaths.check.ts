/* eslint-disable no-new */
import { BrowserCheck } from 'checkly/constructs'

for (const runtimeId of ['2024.09', '2025.04', '2026.04', '2027.01']) {
  new BrowserCheck(`subpaths-${runtimeId}`, {
    name: `Clerk and protobufjs on ${runtimeId}`,
    runtimeId,
    code: { entrypoint: './clerk-protobufjs.spec.ts' },
  })
}

// csv-parse is not in the runtimes before 2026.04.
for (const runtimeId of ['2026.04', '2027.01']) {
  new BrowserCheck(`csv-parse-${runtimeId}`, {
    name: `csv-parse on ${runtimeId}`,
    runtimeId,
    code: { entrypoint: './csv-parse.spec.js' },
  })
}
