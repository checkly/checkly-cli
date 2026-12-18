const config = {
  projectName: 'Test Project (Skip deactivated checks)',
  logicalId: 'test-skip-deactivated-project',
  repoUrl: 'https://github.com/checkly/checkly-cli',
  cli: {
    skipDeactivated: process.env.SKIP_DEACTIVATED === 'true',
  },
}
export default config
