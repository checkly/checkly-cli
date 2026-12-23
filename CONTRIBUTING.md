# checkly-cli

### Dependencies

The repo uses pnpm 12, pinned by `devEngines.packageManager` in the root `package.json` (pnpm 11 or newer downloads and runs the pinned version automatically; pnpm 10 and older refuse to install, so upgrade them first with `npm install -g pnpm@latest`). Install the dependencies for both packages (cli and create-cli):

```bash
pnpm install
```

## Creating CLI project locally

To run a build with TS for type checking, run:
```bash
pnpm --filter create-checkly run prepare
```

When running commands from the `packages/create-cli` directory, the `--filter create-checkly` flag isn't necessary.

## Running locally

Set the `CHECKLY_E2E_CLI_VERSION` environment variable to override the version the CLI reports to the Checkly API (the `x-checkly-cli-version` header). It is an e2e/local-development hook only and does not change which CLI version runs.

You can configure the stage (`production`, `staging`, `development` or `local`) using `CHECKLY_ENV` environment variable. Use `CHECKLY_ENV=local` if you want to point the API URL to your local backend `http://localhost:3000`.

Also, you can use the `watch` mode to compile during your coding. You can use the following command to start your local environment:

```bash
export CHECKLY_ACCOUNT_ID=<YOUR_LOCAL_BACKEND_ACCOUNTID>
export CHECKLY_API_KEY=<YOUR_LOCAL_BACKEND_API_KEY>
export CHECKLY_ENV=local
pnpm --filter checkly run watch
```

### Running E2E test locally

To run the E2E tests pointing to your local backend use the `pnpm --filter checkly run test:e2e:local`

Remember that the `--filter checkly` flag isn't necessary when running commands from the `packages/cli` directory.


## Running from source in another project

You can use any branch of the code and `npm link` it so you can use the latest version in any other repo / project as if
you are using the installed NPM package

1. Go to the packages `./packages/cli` and `./packages/create-cli` directories and run `npm link`
2. Go to your other project and run `npm link checkly` and `npm link create-checkly`

Make sure you are on the same NodeJS version if you are using `nvm` or `fnm`

## Running from source in a local folder

You can use the current branch of the code against any examples in the `/examples` directory for developing and debugging.

1. Go the `~/your_local_path` directory.
2. Run `npm create checkly -- --template boilerplate-project`
3. Just use `npx checkly` as normal.

## AI context and agent skills

The CLI ships agent skills (`skills/checkly/SKILL.md`) and serves reference docs via `npx checkly skills`. The source files live in `packages/cli/src/ai-context/` and are processed at build time.

When modifying AI context sources (`src/ai-context/skill.md`, `src/ai-context/references/`, or `src/ai-context/context.ts`):

1. Run the full prepare step:
   ```bash
   pnpm --filter checkly run prepare
   ```
   This compiles TypeScript, generates examples from fixtures, and runs `prepare-ai-context.ts` to produce the output in `dist/ai-context/`.

2. Copy the generated public skill to the tracked location:
   ```bash
   cp packages/cli/dist/ai-context/public-skills/checkly/SKILL.md skills/checkly/SKILL.md
   ```

3. Commit both your source changes and the updated `skills/checkly/SKILL.md`.

The `skills/checkly/SKILL.md` file is the published copy that agents load. If you forget to regenerate it, CI will flag it as out of date.

Users install the skill from `main`, so a broken skill reaches them on merge, not on release. CI installs it with the skills CLI on every PR that can affect it. Run the same check locally with `pnpm run check:skill-install`.

## Pull request review: Ship / Show / Ask

This repo supports the [Ship / Show / Ask](https://martinfowler.com/articles/ship-show-ask.html)
strategy. Signal your intent by ending the **PR title** with a tag (case-insensitive), e.g.
`feat: add retries [ship]`:

- **`[ship]`** — No review needed. `github-actions[bot]` auto-approves the PR; merge it yourself
  once CI is green. Use for low-risk changes you're confident in.
- **`[show]`** — Merge now, review after the fact. Also auto-approved; open it for visibility and
  merge once CI passes, inviting comments for follow-up.
- **`[ask]`** or **no tag** — Normal review. The PR waits for a human approval before it can merge.

Notes:

- **Auto-approval is limited to PRs opened from a branch in this repository** (i.e. members and
  collaborators with push access). Pull requests from forks are **never** auto-approved and always
  require manual review, regardless of the title tag.
- The tag only counts at the very end of the title. A `[ship]`/`[show]` elsewhere in the title is
  ignored — so e.g. a GitHub-generated revert title (`Revert "feat: x [ship]"`) still gets manual
  review.
- If you tag a PR `[ship]`/`[show]` and later change the title to `[ask]` (or drop the tag), the
  earlier auto-approval is dismissed so the PR returns to manual review.
- Dismissing the bot's approval by hand doesn't stick: while the title still ends with
  `[ship]`/`[show]`, the next push (or other PR update) re-approves. To durably demand review on a
  tagged PR, submit a **Request changes** review or retitle the PR to `[ask]`.
- A draft PR tagged `[ship]`/`[show]` is approved only once it's marked ready for review.
- This only adds an approving review; merging still respects branch protection (passing CI, etc.).
  It does not auto-merge.

The behavior lives in [`.github/workflows/ship-show-ask.yml`](.github/workflows/ship-show-ask.yml).
It depends on two GitHub settings outside this repo: **Allow GitHub Actions to create and approve
pull requests** must be enabled, and branch protection on `main` must require an approving review
(a review count — not a Code Owners review, which a bot can't satisfy).

## Canary builds

To publish an experimental build of a branch, dispatch the release workflow on that branch:

```bash
gh workflow run release.yml --ref <branch>
```

Pass `-f tag=<dist-tag>` to use a dist-tag other than the default `experimental`; the job refuses `latest`, `next` and `prerelease`, which belong to real releases. The same thing can be done from the Actions UI: open "Publish Package to npmjs", click "Run workflow" and pick the branch. The run shows up as `Canary build - <branch>`.

The `canary` job publishes both `checkly` and `create-checkly` as `0.0.0-canary.<short-sha>` under the chosen dist-tag. The run summary shows the exact version and the install commands.

To test the `checkly` package:

```bash
npm install checkly@0.0.0-canary.<short-sha>   # or checkly@experimental
```

To test `create-checkly`:

```bash
CHECKLY_E2E_CLI_VERSION=<branch> npm create checkly@0.0.0-canary.<short-sha>
```

`CHECKLY_E2E_CLI_VERSION` is a git ref of this repository from which `create-checkly` fetches the project templates in `examples/`. The canary version is not a git ref, so the variable must be set; using the branch under test picks up any template changes on it. The scaffolded project pins `checkly@latest`, so to test a canary `checkly` inside it, edit the project's `package.json`.

Canary builds authenticate to npm the same way releases do; see [NPM authentication](#npm-authentication).

## Releasing

### NPM authentication

All publishing (`release.yml`: prerelease, release and canary jobs) uses [npm trusted publishing](https://docs.npmjs.com/generating-provenance-statements) with GitHub OIDC — no long-lived npm token is needed. GitHub Actions mints a short-lived OIDC token that npm validates against the trusted publisher configuration on npmjs.com.

Both `checkly` and `create-checkly` packages have trusted publishing configured for `checkly/checkly-cli` / `release.yml`. npm allows only one trusted publisher (repository + workflow file) per package, which is why the canary job lives in `release.yml` rather than in a separate workflow. There is no secret to rotate for releases, and no workflow in this repository uses an npm token.

### Releasing `checkly` packages

Both packages [checkly](https://www.npmjs.com/package/checkly) and [create-cli](https://www.npmjs.com/package/create-checkly) are built and published by the corresponding GitHub action [here](https://github.com/checkly/checkly-cli/actions/workflows/release.yml).

With Claude Code, `/checkly-cli-release <version>` runs this process. The command file, [`.claude/commands/checkly-cli-release.md`](.claude/commands/checkly-cli-release.md), also describes the release notes format and how to check release gates; read it when releasing by hand too.

Patch versions are for pure bug fixes only. Anything that adds or changes functionality beyond that needs a minor version. Major versions are rare and need explicit approval from a maintainer.

To release packages to NPM:

1. Run `node scripts/release.mjs draft <version> --out <file>` to list what the release contains, anything that must be live before it, and to get a notes skeleton with the full pull request list. Finish the notes and verify them with `node scripts/release.mjs check <version> <file> --target <commit>`, with the target commit that `draft` printed.
2. Publish a GitHub Release with a valid tag `#.#.#` (do **not** include a `v` prefix) and the finished notes, with the commit that `draft` printed as the target. Under **Release label**, select **None** (not "Latest") — the workflow will mark it as latest automatically.
3. When release is published the GitHub action is triggered. It builds and publishes `#.#.#-prerelease` prereleases (for both packages).
4. Test the prerelease version to make sure that it's working.
    * To test `npm create checkly`, run `CHECKLY_E2E_CLI_VERSION=4.6.2 npm create checkly@4.6.2-prerelease-c6e8165` (substituting `4.6.2` and `4.6.2-prerelease` for your versions, which you can find at https://www.npmjs.com/package/checkly?activeTab=versions). `CHECKLY_E2E_CLI_VERSION` is needed since the `create-checkly` package looks up the corresponding tag on GitHub to pull project templates. Published `create-checkly` versions older than the one that introduced `CHECKLY_E2E_CLI_VERSION` (9.0.0 and earlier) read the former name `CHECKLY_CLI_VERSION` instead.
    * Ensure your project `package.json` has `"checkly": "4.6.2-prerelease-c6e8165"`
5. A `production` deployment will be waiting for approval. After it's approved, the `#.#.#` version will be published. The workflow will then automatically mark the GitHub Release as latest (if the version is higher than the current latest).

### Catching issues in prerelease

If you notice an issue when testing the prerelease you can still roll everything back. Simply delete the GitHub release, and delete the corresponding tags from the GitHub UI (both `#.#.#` and `v#.#.#`).

After resolving the issues, you can create another GitHub release and go through the process again.

### Release candidates

To publish a release candidate, follow the same steps with a tag of the form `#.#.#-rc.#` (e.g. `10.0.0-rc.1`; use `rc.1`, not `rc1`, so that `rc.10` sorts after `rc.9`) and check **Set as a pre-release**. The workflow refuses an RC tag without the pre-release flag, and a stable tag with it.

Release candidates are published under the `next` dist-tag (`npm install checkly@next`), so `latest` keeps pointing at the newest stable release, and the GitHub Release is never marked as latest. A scaffolded project still pins `checkly@latest`; to test the RC inside it, set `"checkly": "10.0.0-rc.1"` in its `package.json`.

The notes of an RC, and of the stable release that follows it, cover everything since the last stable release; `scripts/release.mjs` compares with that one by default. Shipping the stable release does not move `next`; it keeps pointing at the last RC until the next one is published.

## Style Guide

#### Enums vs. Union Types

In general, prefer to use Union Types rather than Enums.

Rather than:
```
enum BodyType {
  JSON = 'JSON',
  FORM = 'FORM',
  RAW = 'RAW',
}
```

use:
```
type BodyType = 'JSON' | 'FORM' | 'RAW'
```

This is especially important in public facing code (the `constructs` directory). The main goal is consistency for users. This rule is enforced by ESLint.

If an enum makes sense for a particular use case (internal code), you can explicitly disable the ESLint rule by adding:
```
// eslint-disable-next-line no-restricted-syntax
```

#### Synthesized payloads

A construct's `synthesize()` sends every property with an explicit value, the default included, so that a deploy is a complete description of the resource; see "Construct Conventions" in `AGENTS.md` for the rule and why omission may not preserve what the account holds.

## ESLint rules and commit messages

Projects are configured to check code linting for staged files before each commit. Also, the commit message must follow config conventions.
`pnpm install` installs the `git` hooks; before each commit, `lint-staged` and `commitlint` check that everything is fine.

If you have a work-in-progress commit, you can bypass the checks using the `--no-verify` flag, for example: `git commit -m "WIP commit" --no-verify`.
