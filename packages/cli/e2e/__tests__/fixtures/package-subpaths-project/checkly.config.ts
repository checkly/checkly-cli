const config = {
  projectName: 'Package Subpaths Project',
  logicalId: process.env.PROJECT_LOGICAL_ID,
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    locations: ['us-east-1'],
  },
  cli: {
    runLocation: 'us-east-1',
  },
}
export default config
