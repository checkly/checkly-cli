const config = {
  projectName: 'Pull Project',
  logicalId: process.env.PROJECT_LOGICAL_ID,
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    // Deactivated, so the checks never run.
    activated: false,
    frequency: 60,
    locations: ['eu-west-1'],
    tags: [process.env.PROJECT_LOGICAL_ID],
  },
}
export default config
