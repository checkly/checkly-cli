// A barrel re-exporting the declaring module, once under another name.
// It declares no construct, so evaluating it again would go unnoticed but
// for the marker.
console.error('evaluated src/shared/index.ts')

export * from './alerts.js'
export { ops as opsChannel } from './alerts.js'
