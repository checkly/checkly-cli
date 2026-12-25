/* eslint-disable no-console */
import config from 'config'
import axios from 'axios'
import { DateTime, Duration } from 'luxon'
import { expect } from 'vitest'

import Projects from '../src/rest/projects'
import { FixtureSandbox, RunOptions } from '../src/testing/fixture-sandbox'
import { checklyEnv } from './run-checkly'

export async function cleanupProjects (projectLogicalId?: string) {
  const baseURL: string = config.get('baseURL')
  const accountId: string = config.get('accountId')
  const apiKey: string = config.get('apiKey')
  // Why create an axios client rather than using the one in rest/api?
  // The rest/api client is configured based on the NODE_ENV and CLI config file, which isn't suitable for e2e tests.
  const api = axios.create({
    baseURL,
    headers: {
      'x-checkly-account': accountId,
      'Authorization': `Bearer ${apiKey}`,
    },
  })
  const projectsApi = new Projects(() => api)
  if (projectLogicalId) {
    await projectsApi.deleteProject(projectLogicalId)
    return
  }
  // The untargeted sweep reclaims projects leaked by runs that died between
  // beforeEach and afterEach (e.g. a CI timeout). It is an opportunistic safety
  // net running inside beforeAll/afterAll hooks, so it must never fail the
  // suite: warn and move on instead of letting errors propagate out of the
  // hook. Note this axios client has none of the rest/api interceptors, so API
  // errors stay raw AxiosErrors — deleteProject's ConflictError-based
  // wait-for-predecessor loop never engages here, and a concurrent shard's 409
  // fails fast instead of blocking the hook for up to 30 minutes.
  try {
    const { data: projects } = await projectsApi.getAll()
    // Each delete submits an async deletion and streams it to completion, so
    // draining a backlog can take a while. A hook timeout aborts from outside
    // this function where no catch can run — stop deleting well before it and
    // let later runs reclaim the rest.
    const deadline = Date.now() + 60_000
    let matched = 0
    let deleted = 0
    let leftUndone = 0
    for (const project of projects) {
      if (!project.logicalId.startsWith('e2e-test-deploy-project-')) {
        continue
      }
      matched++
      const createdAt = DateTime.fromISO(project.created_at)
      if (!createdAt.isValid) {
        // An invalid timestamp compares false silently, which would quietly
        // disable the sweep — the failure mode that kept it dead for years.
        // Make it loud instead.
        console.warn(`Leftover-project sweep: ${project.logicalId} has unparseable created_at`
          + ` ${JSON.stringify(project.created_at)}, skipping`)
        continue
      }
      // The 20-minute age guard keeps the sweep safe against concurrent jobs: a
      // live test project only exists for the duration of a single test, so
      // nothing another job is still using is ever 20 minutes old.
      if (createdAt >= DateTime.now().minus(Duration.fromObject({ minutes: 20 }))) {
        continue
      }
      if (Date.now() >= deadline) {
        leftUndone++
        continue
      }
      // deleteProject streams the async deletion to completion and this client
      // sets no request timeout, so a single slow delete could otherwise outlive
      // the hook timeout, which aborts from outside any catch. Bound it by the
      // remaining budget instead; a raced-out delete keeps running detached,
      // which is harmless — its rejection is handled inline below, and a late
      // server-side completion is the desired outcome anyway.
      let budgetTimer: NodeJS.Timeout | undefined
      const outcome = await Promise.race([
        projectsApi.deleteProject(project.logicalId).then(
          () => ({ ok: true as const }),
          (err: unknown) => ({ ok: false as const, err }),
        ),
        new Promise<'out-of-budget'>(resolve => {
          budgetTimer = setTimeout(resolve, deadline - Date.now(), 'out-of-budget')
        }),
      ])
      clearTimeout(budgetTimer)
      if (outcome === 'out-of-budget') {
        console.warn(`Leftover-project sweep: time budget ran out while deleting ${project.logicalId};`
          + ' the deletion continues server-side')
        continue
      }
      if (!outcome.ok) {
        console.warn(`Leftover-project sweep: failed to delete ${project.logicalId}:`, outcome.err)
        continue
      }
      deleted++
      console.log(`Leftover-project sweep: deleted ${project.logicalId} (created ${project.created_at})`)
    }
    if (leftUndone > 0) {
      console.warn(`Leftover-project sweep: time budget exhausted with ${leftUndone} candidate(s) left;`
        + ' a later run will reclaim them')
    }
    // Always log a summary: a sweep with nothing to reclaim must be
    // distinguishable from a sweep that is silently broken.
    console.log(`Leftover-project sweep: scanned ${projects.length}, matched ${matched}, deleted ${deleted}`)
  } catch (err) {
    console.warn('Leftover-project sweep failed:', err)
  }
}

export async function runDeploy (fixt: FixtureSandbox, args: string[], options?: RunOptions) {
  const result = await fixt.run('pnpm', [
    'checkly',
    'deploy',
    ...args,
  ], {
    timeout: 120_000,
    ...options,
    env: {
      ...checklyEnv(),
      ...options?.env,
    },
  })

  if (result.exitCode !== 0) {
    console.error('stderr', result.stderr)
    console.error('stdout', result.stdout)
  }

  expect(result.exitCode).toBe(0)

  return result
}

// A successful deploy may print warnings (construct diagnostics) to stderr —
// that is their stream under the CLI's output contract — but never an error
// report. log-symbols renders the error glyph as ✖ on POSIX and × on Windows.
export function expectStderrWithoutErrors (stderr: string): void {
  // eslint-disable-next-line no-control-regex
  const plain = stderr.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
  expect(plain).not.toMatch(/^[✖×]/m)
}

/**
 * A regex for consecutive rows of the plan's overview table, one per
 * `[marker, type, logicalId]`, whatever the column padding. A row ends with
 * the note given, or with the source file column when the run has one (a
 * project inside a git repository) and nothing when it has not.
 */
export function tableRows (rows: Array<[string, string, string]>, note?: string): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tail = note === undefined ? '(?: +\\S+)?' : ` +${escape(note)}`
  return new RegExp(rows.map(([marker, type, id]) => `^ {2}${escape(marker)} ${escape(type)} +${escape(id)}${tail}$`).join('\n'), 'm')
}
