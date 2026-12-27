// What a require of `checkly/constructs` loads when it goes by path, which skips
// the `exports` of package.json: through a tsconfig `baseUrl` or `paths` that
// points at node_modules, or a relative path. An ES module, like the whole
// package.
export * from './dist/constructs/index.js'
