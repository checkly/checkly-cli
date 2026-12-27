// No repoUrl on purpose: with one, the CLI has a repository to report even
// outside Git, and the test would not cover the metadata on its own.
const config = {
  projectName: 'Git Metadata Project',
  logicalId: process.env.EXECUTION_ID,
}
export default config
