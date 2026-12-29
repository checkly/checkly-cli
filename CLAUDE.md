# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Also read `AGENTS.md` for shared agent conventions that apply across coding
assistants, especially CLI command shape and output consistency rules, and the
`## Evidence` comment every PR gets before review.

## Build and Development

This is a **pnpm monorepo** with two packages: `packages/cli` (the main `checkly` CLI) and `packages/create-cli` (the `create-checkly` scaffolding tool). Both are ESM-only TypeScript.

The repo uses pnpm 12, pinned exactly by `devEngines.packageManager` in the root `package.json`; CI's `pnpm/action-setup` reads the same pin, and `engines.pnpm` makes pnpm 10 and older refuse to install. pnpm settings (`allowBuilds`, `trustPolicy`, `saveExact`, ...) live in `pnpm-workspace.yaml`; pnpm 11+ ignores the `pnpm` field in `package.json` and non-auth `.npmrc` settings.

```bash
# Install dependencies
pnpm install

# Build everything (clean + compile + AI context)
pnpm --filter checkly run prepare
pnpm --filter create-checkly run prepare

# Watch mode for CLI development
pnpm --filter checkly run watch
```

## Testing

Unit tests use **Vitest**. The CLI package requires `pnpm pack` before running tests (the test script handles this) because the test sandbox installs the CLI from a tarball.

```bash
# Run all unit tests (both packages)
pnpm test

# Run a single test file (pnpm pack must have run first; `pnpm --filter checkly test` does this)
pnpm --filter checkly exec vitest --run src/services/check-parser/__tests__/parser.spec.ts

# Run tests matching a pattern
pnpm --filter checkly exec vitest --run -t "pattern"

# Repo maintenance scripts' tests (scripts/*.test.mjs, node:test)
pnpm run test:scripts

# E2E tests (require CHECKLY_ACCOUNT_ID and CHECKLY_API_KEY)
pnpm --filter checkly run test:e2e

# E2E against local backend (localhost:3000)
pnpm --filter checkly run test:e2e:local
```

Unit tests live alongside source in `src/**/*.spec.ts`. E2E tests are in `e2e/__tests__/**/*.spec.ts` with a 15-second timeout.

**Test sandbox**: Tests that exercise CLI behavior use `FixtureSandbox` (from `src/testing/fixture-sandbox.ts`), which creates isolated temp directories with `checkly` installed from the packed tarball. Templates (`bare`, `playwright`, etc.) are pre-built in `global-setup.ts` and reused across tests.

## Linting

```bash
pnpm lint        # check
pnpm lint:fix    # auto-fix
```

Key ESLint rules enforced by `@stylistic` recommended + custom config:
- **No semicolons** (stylistic recommended default)
- **Space before function parens**: `function ()`, `method ()`, `async ()` — not `function()`
- **Arrow parens as-needed**: `x => x + 1` not `(x) => x + 1`
- No enums (use union types), no `console` outside commands/reporters
- Max 120 char lines, `require-await`, 1TBS brace style, always-multiline trailing commas, `object-shorthand: always`
- Operator line-breaks go before the operator (except `=`, `+=`)

## Commits

Conventional commits enforced by commitlint (max 100 char header). Pre-commit hook runs lint-staged on `*.{ts,js,mjs}` files.

## Architecture

### Constructs (the resource model)

The core abstraction is the `Construct` base class (`src/constructs/construct.ts`). Every Checkly resource (check, alert channel, dashboard, etc.) extends `Construct` and implements:
- `validate(diagnostics)` — reports configuration errors
- `bundle(bundler)` — prepares for deployment (e.g., packaging scripts into tarballs)
- `synthesize()` — produces the API-ready payload

`Project` (`src/constructs/project.ts`) is the root construct. It holds a typed map (`ProjectData`) of all resources keyed by type and logical ID.

`Session` is a static class on `Project` that carries global context during check file loading: the current project, available runtimes, check defaults, file loaders, and the path of the currently-loading check file.

Properties a construct does not have, and values of the wrong kind, are errors in `checkly validate` and warnings elsewhere (`src/constructs/internal/property-validation.ts`). The list of valid ones is read off the props types and `ChecklyConfig` by `prepare:dist` (`scripts/known-properties-collector.ts`, into `dist/constructs/internal/known-properties.json`), so rebuild after changing them. A class directly below `Construct` must call `this.recordProps(props)`, and so must one that adds to the props it passes to `super()`.

To add a new construct, use `/checkly-cli-new-monitor` or `/checkly-cli-new-alert-channel` for step-by-step checklists. To update the monorepo's dependencies within the supported Node range, use `/checkly-cli-update-dependencies`. To release the CLI or write release notes, use `/checkly-cli-release`.

### Check discovery and loading

`project-parser.ts` orchestrates discovery: it resolves glob patterns from `checkly.config.ts` (`checkMatch`, `browserCheckMatch`, `multiStepCheckMatch`), dynamically imports each matching file, and the constructs self-register with the `Session`/`Project` during import. File loading uses a pluggable `FileLoader` system (`src/loader/`): `NativeFileLoader` (Node's native TS support), `JitiFileLoader` (jiti), or `MixedFileLoader` (tries both in sequence).

### Check bundling and parsing

`src/services/check-parser/` handles dependency analysis and packaging:
- `parser.ts` — uses Acorn/TypeScript ESTree to extract imports and resolve npm dependencies
- `bundler.ts` — creates tar.gz archives of check code + dependencies, uploads to Checkly storage
- `playwright-config-expander.ts` — parses Playwright configs to extract test projects and patterns

### Command framework

Built on **oclif**. Commands live in `src/commands/`. `BaseCommand` provides engine-check and version headers. `AuthCommand` extends it for authenticated operations. Commands declare static metadata: `coreCommand`, `readOnly`, `destructive`, `idempotent`.

### Deploy flow

`deploy.ts` → load config → parse project (discover + instantiate) → bundle all constructs → validate → diff against remote state → create/update/delete resources via REST API.

### Test/trigger flow

`test.ts` → parse + bundle → `TestRunner.scheduleChecks()` → API creates a test session → results stream back over MQTT → reporters format output (`list`, `dot`, `ci`, `github`, `json`).

### REST client

Axios-based, in `src/rest/`. One API class per resource type. Request interceptor adds auth headers and CLI metadata. Base URL determined by `CHECKLY_API_URL` or `CHECKLY_ENV` (production/staging/local).

### AI context pipeline

Source in `src/ai-context/`, built during `prepare`. Generates examples from fixtures, produces public skills in `dist/ai-context/public-skills/`. The published copy at `skills/checkly/SKILL.md` must stay in sync — CI checks this. After modifying AI context sources, run the full prepare step, then `pnpm run sync:skills` from the repo root.

## Key Environment Variables

- `CHECKLY_ACCOUNT_ID`, `CHECKLY_API_KEY` — authentication
- `CHECKLY_ENV` — target environment (`production`, `staging`, `development`, `local`)
- `CHECKLY_API_URL` — override API base URL (used when `CHECKLY_ENV=local`)
- `CHECKLY_E2E_CLI_VERSION` — e2e/local-development override of the version the CLI reports to the API (`x-checkly-cli-version` header); for `create-checkly` it also selects the banner version and the template git tag. It never changes which CLI version runs
- `CHECKLY_AUTH_URL` — override the Auth0 host used by `checkly login` (only when `CHECKLY_ENV=local`; e2e tests point it at a fake)
- `CHECKLY_CLI_MODE` — force the CLI mode (`interactive`, `agent` or `ci`) instead of detecting it; an explicit `interactive` also lets `checkly login` show its code without a detected terminal (e2e harness, terminals Node doesn't recognise). The mode also sets the `x-checkly-source` header: `agent` reports `AGENT`, which changes how the backend classifies the requests (see `requestInterceptor` in `src/rest/api.ts`)
- `CHECKLY_NO_BROWSER` — set to `1` so `checkly login` prints the login URL without trying to open a browser
- `CHECKLY_NO_DELEGATION` — set to `1` to stop the CLI from handing every command to the project's own `node_modules/checkly` (searched upwards from the `--config`/`-c` file's directory, or the working directory) when that is a different install (`bin/launch.cjs`, `src/services/project-cli.ts`). Useful when running a dev checkout in a project that has its own `checkly`; constructs then fail to register unless the project resolves `checkly` to the same install
- `CHECKLY_NO_ERROR_REPORTING` — set to `1` (or set `DO_NOT_TRACK=1`) to stop the CLI from reporting crashes in its own code to Checkly. Only release builds report: the release workflow writes the DSN from the `CHECKLY_CLI_ERROR_DSN` repository variable to `packages/cli/error-reporting.json`. Only TypeError, ReferenceError and RangeError raised in the CLI's own files are sent (also when wrapped as a `cause`, or printed by a command that catches it: `BaseCommand.finally` sends what `noteCliError` kept), once per run, without arguments or environment; the message loses Checkly API keys, auth tokens, URL passwords and the CLI, project and home paths (`src/services/error-reporting/`)
- `CHECKLY_CACHE_DIR` — override the CLI's cache directory (embedded-package tarball downloads)
- `CHECKLY_SKIP_NODE_VERSION_CHECK` — set to `1` to bypass the bin's hard Node version preflight (unsupported Node may then fail in unexpected ways); must be set in the shell environment — the preflight runs before `.env` is loaded
- `CHECKLY_LOCKFILE_PRUNE` — set to `0` to disable pruning the bundled lockfile to the code bundle's contents; when a lockfile is bundled this also disables `bundle.packages.prune` (the manifest rewrite rolls back)
- `CHECKLY_LOCKFILE_PRUNE_TIMEOUT` — lockfile prune time budget in seconds (default 30; `0` disables the timeout); invalid values are ignored
