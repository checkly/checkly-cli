import { ApiCheck, BrowserCheck, RetryStrategyBuilder, TcpMonitor } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'Pull API',
  retryStrategy: RetryStrategyBuilder.fixedStrategy(),
  request: { url: 'https://api.checklyhq.com', method: 'GET' },
})

new BrowserCheck('browser', {
  name: 'Pull Browser',
  retryStrategy: RetryStrategyBuilder.fixedStrategy(),
  code: { content: 'console.log(1)' },
})

new TcpMonitor('tcp', {
  name: 'Pull TCP',
  retryStrategy: RetryStrategyBuilder.fixedStrategy(),
  request: { hostname: 'api.checklyhq.com', port: 443 },
})
