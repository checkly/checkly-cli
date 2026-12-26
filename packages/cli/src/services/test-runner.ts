import * as uuid from 'uuid'

import { testSessions } from '../rest/api.js'
import AbstractCheckRunner, { RunLocation, SequenceId } from './abstract-check-runner.js'
import { GitInformation } from './util.js'
import { Check } from '../constructs/check.js'
import { RetryStrategy, Session, SharedFile } from '../constructs/index.js'
import { ProjectBundle, ResourceDataBundle } from '../constructs/project-bundle.js'
import { pullSnapshots, stripContentHashes } from '../services/snapshot-service.js'

export default class TestRunner extends AbstractCheckRunner {
  projectBundle: ProjectBundle
  checkBundles: ResourceDataBundle<Check>[]
  sharedFiles: SharedFile[]
  location: RunLocation
  shouldRecord: boolean
  repoInfo: GitInformation | null
  environment: string | null
  updateSnapshots: boolean
  testRetryStrategy: RetryStrategy | null
  streamLogs: boolean
  refreshCache: boolean

  constructor (
    accountId: string,
    projectBundle: ProjectBundle,
    checkBundles: ResourceDataBundle<Check>[],
    sharedFiles: SharedFile[],
    location: RunLocation,
    timeout: number,
    verbose: boolean,
    shouldRecord: boolean,
    repoInfo: GitInformation | null,
    environment: string | null,
    updateSnapshots: boolean,
    testRetryStrategy: RetryStrategy | null,
    streamLogs?: boolean,
    refreshCache?: boolean,
    detach?: boolean,
    maxFailures?: number,
  ) {
    super(accountId, timeout, verbose, detach ?? false, maxFailures)
    this.projectBundle = projectBundle
    this.checkBundles = checkBundles
    this.sharedFiles = sharedFiles
    this.location = location
    this.shouldRecord = shouldRecord
    this.repoInfo = repoInfo
    this.environment = environment
    this.updateSnapshots = updateSnapshots
    this.testRetryStrategy = testRetryStrategy
    this.streamLogs = streamLogs ?? false
    this.refreshCache = refreshCache ?? false
  }

  async scheduleChecks (
    checkRunSuiteId: string,
  ): Promise<{
    testSessionId?: string
    schedulingId?: string
    checks: Array<{ check: any, sequenceId: SequenceId }>
  }> {
    const checkRunJobs = this.checkBundles.map(({ construct: check, bundle }) => {
      const groupId = check.groupId
      // A group referenced by ID (CheckGroupV2.fromId()) synthesizes to null,
      // and must be sent as null: an empty object reads as a nameless group.
      const group = groupId
        ? this.projectBundle.data['check-group'][groupId.ref].bundle.synthesize()
        : undefined

      return {
        // The content hashes describe uploads for a deploy to compare; a run
        // has no use for them and a run route may not accept them.
        ...stripContentHashes(bundle.synthesize()),
        testRetryStrategy: this.testRetryStrategy,
        group: group ? stripContentHashes(group) : group,
        sourceInfo: {
          checkRunSuiteId,
          checkRunId: uuid.v4(),
          updateSnapshots: this.updateSnapshots,
        },
        logicalId: check.logicalId,
        filePath: check.getSourceFile(),
      }
    })

    if (!checkRunJobs.length) {
      throw new Error('Unable to find checks to run.')
    }
    const { data } = await testSessions.run({
      name: this.projectBundle.project.name,
      checkRunJobs,
      project: { logicalId: this.projectBundle.project.logicalId },
      sharedFiles: this.sharedFiles,
      runLocation: this.location,
      repoInfo: this.repoInfo,
      environment: this.environment,
      shouldRecord: this.shouldRecord,
      streamLogs: this.streamLogs,
      refreshCache: this.refreshCache,
    })
    const { testSessionId, schedulingId, sequenceIds } = data
    const checks = this.checkBundles.map(({ construct: check }) => {
      return { check, sequenceId: sequenceIds?.[check.logicalId] }
    })
    return { testSessionId, schedulingId, checks }
  }

  async processCheckResult (result: any) {
    await super.processCheckResult(result)
    if (this.updateSnapshots) {
      // Snapshot paths are relative to the base path, which is not always the config directory.
      await pullSnapshots(Session.basePath!, result.assets?.snapshots)
    }
  }
}
