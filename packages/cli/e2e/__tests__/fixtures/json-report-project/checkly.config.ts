const config = {
  projectName: 'JSON Report Project',
  logicalId: process.env.PROJECT_LOGICAL_ID,
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    locations: ['us-east-1'],
    runtimeId: '2025.04',
  },
  cli: {
    runLocation: 'us-east-1',
  },
}
export default config
