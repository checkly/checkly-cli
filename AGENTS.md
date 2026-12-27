# Agent Guidelines

This repo has a lot of historical CLI surface area. Consistency still matters:
when existing commands disagree, do not copy the first nearby example blindly.
Identify the closest current precedent, make the choice explicit in the PR, and
add tests that lock in the intended shape.

## CLI Command Conventions

- New commands live under `packages/cli/src/commands/` and should follow the
  existing `AuthCommand` / oclif metadata pattern: `hidden`, `readOnly`,
  `destructive`, and `idempotent` must be intentional.
- Prefer the newest command with the same interaction model as the precedent.
  For cursor-paginated list commands, use `status-pages list` as the canonical
  current example.
- Do not invent compact table encodings that require users to know column order
  or hidden semantics. Prefer explicit columns and readable labels, even if the
  table is wider.
- If a command depends on a backend/API PR that is not merged yet, call that out
  in the PR body with a direct link and state whether the CLI PR is blocked from
  merge or release.

## List Command JSON Output

List commands should expose JSON in a stable CLI envelope instead of leaking
whatever shape the backing endpoint happens to return.

- Offset-paginated lists should use:
  `{ data, pagination: { page, limit, total, totalPages } }`
- Cursor-paginated lists should use:
  `{ data, pagination: { nextId, length } }`
- `data` should contain the list entries, not the full API response object.
- Returning the raw API body is appropriate for `get`/detail commands where the
  command is intentionally exposing one resource payload.

If an older command does not follow this yet, do not spread the inconsistency to
new commands. Either follow the canonical shape above or explain the deviation
in the PR.

## Output Streams

stdout carries the command's result only; stderr carries everything else:
progress, spinners, banners, warnings, info, hints, prompts, and
human-readable errors. The full contract, including envelope shapes and the
exit-code table, lives in `docs/output-contract.md`.

- Results go to stdout: `this.log`, `printLn`, `style.shortSuccess` /
  `style.longSuccess`, and JSON-mode error envelopes (`style.longError` /
  `style.shortError` with `style.outputFormat = 'json'`).
- Everything else goes to stderr: `this.logToStderr`, `printLnErr`,
  `style.actionStart` (spinner), `style.stepSuccess` (a step that went well,
  not the result), `style.comment`, `style.shortInfo` /
  `style.longInfo`, `style.shortWarning` / `style.longWarning`,
  `style.fatal`, and human-mode `style.longError` / `style.shortError`.
- Ask questions with `prompt` from `helpers/prompts.ts` (it renders on
  stderr), never the `prompts` package directly. Decide whether a person can
  answer from stdin and stderr, not stdout.
- Never print anything to stdout around a `--output json` document. A failure
  oclif raises leaves stdout empty; see the contract's exit codes.
- Invalid input exits 2, other failures 1. Validation helpers throw
  `InvalidInputError`; a catch block that reports the error itself sets
  `process.exitCode = exitCodeFor(err)` rather than a literal 1.
- Terminal users see both streams, so moving chatter to stderr does not change
  the interactive experience — that is the default for new output.

## Construct Conventions

- Every property of a construct is synthesized with an explicit value, the
  default included: a property the code leaves unset is sent as its default
  (`null`, `[]`, the documented default), never left out of the payload. A
  deploy is a complete description of the resource, and a project destroyed
  and deployed again must come back as it was. Do not make omission mean
  "keep whatever the account holds", for any property, even deliberately: a
  value set in the web app on a property the code does not set is drift, which
  the deploy plan reports and offers to write back, not something the deploy
  steps around. Relations assigned through their own resources (alert channel
  subscriptions, private location assignments) are not properties of the
  payload and are not meant here. If an existing construct still leaves a key
  out on purpose, treat it as a defect to fix or ticket, and explain any
  deviation a PR has to keep in the PR.

## Account Data for Plans and Generated Code

- Code that renders a plan or writes code from one (deploy previews, `checkly
  pull`, the deploy's write-back, `checkly import`) gets the account data it
  needs about resources the plan does not carry itself (names, slugs, versions
  of alert channels, private locations, status pages, snippets) as
  **auxiliary resources** in the plan's own response: `auxiliaryTypes` on the
  request, `auxiliary` on the response (`ProjectPreviewResponse.auxiliary`,
  `changes.auxiliary` on import plans). The data then comes from the same
  snapshot as the plan, in the same request.
- Do not add REST requests to look such data up on the side. When the
  response lacks what you need, add an auxiliary type (or more fields on an
  existing one) to the backend endpoint, which ignores types it does not know,
  so an older API simply returns none and the CLI degrades without them.
- Auxiliary payloads carry only what the CLI needs: never secrets (webhook
  URLs, keys) a plan would otherwise redact.

## Review Checklist for CLI Additions

- Compare flag names, default limits, pagination behavior, JSON shape, and table
  layout against the closest current command before implementing.
- Add tests for REST parameter mapping, JSON output shape, empty/error paths,
  and any generated follow-up commands shown to users.
- Run focused lint, focused Vitest, `prepare:dist`, `prepack`, and a help-output
  smoke test for the new command when feasible.

## Evidence Comment on Pull Requests

`[ship]` and `[show]` PRs are approved automatically, so a reviewer may never
run your change. Before asking for review or adding one of those tags, post one
PR conversation comment that starts with `## Evidence` and shows what you
checked. Post it from the PR author's account or a teammate's, not from a bot
account. After every push that changes behaviour, edit it or post a new one that
names the new head.

This repo is public, and so is the comment. Leave out API keys, account names
and IDs, customer names, and links to internal tools.

- Line after the heading: the head SHA it was verified at, machine/OS/arch, and Node and
  pnpm versions.
- Each command you ran, with its result in numbers, for example `pnpm lint`:
  clean; `pnpm -r run test -- --run`: 1234/1234 passed in `checkly`, 56/56 in
  `create-checkly`. Use the commands from `CLAUDE.md`: the CLI's tests need
  `pnpm pack` first (`pnpm --filter checkly test` does it), and a single file
  runs with `pnpm --filter checkly exec vitest --run <file>`.
- When the change affects what the CLI sends to Checkly or what it does with the
  answer, an end-to-end run against a real test account, before and after the
  change. Tests against a stand-in API do not replace it. Delete what the run
  created, and nothing else. If you have access to the backend code, also check
  that the change fits it, and say what you compared.
- When the change touches packaging or dependencies, a smoke test: `pnpm pack`
  the CLI, install the tarball into an empty project, and run a few commands.
- `Not tested`: what you did not run and why, for example no end-to-end run
  because you had no test account, or Windows is covered only by CI's Windows
  jobs.
- A line starting with `Review:`: have an independent reviewer agent read the
  diff, not your own conclusions. List each round, what it asked for, what you fixed, and any
  finding left open with the reason. Say which reviewers you did not run.
  A docs-only PR can skip the review; say so on this line.
- Mark assumptions as assumptions. Do not report CI results that have not
  finished.
