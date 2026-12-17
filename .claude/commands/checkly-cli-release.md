# Release the CLI

Release `checkly` and `create-checkly` as version `$ARGUMENTS` (a version, or `patch` / `minor` / `major` relative to the last stable release).

Publishing a GitHub release starts `.github/workflows/release.yml`, which publishes both packages to npm. `scripts/release.mjs` does the mechanical parts; it needs `pnpm install` and an authenticated `gh`.

## 1. See what the release contains

```bash
node scripts/release.mjs draft <version> --out <notes-file>
```

Put the notes file outside the repository. The script reports the pull requests since the last stable release, the target commit, possible release gates, breaking changes and people to credit, and writes a notes skeleton that already has the full pull request list.

- [ ] Read every pull request description, not only the lines the script picked out.
- [ ] Check the version step against the rules below. The script warns when the pull request titles contradict it, but titles can understate a change: judge by what the pull requests do.

| Version | When |
|---|---|
| Patch | Only bug fixes, and changes users cannot notice. |
| Minor | Anything that adds or changes functionality beyond fixing a bug, however small, also when its title says `fix`. |
| Major | Breaking changes. Majors are rare: never release one, or a release candidate for one, unless the user explicitly approved a major version. |

If the version the user asked for is too low for the changes, say so and propose the right one. If a release contains a breaking change and the user has not approved a major version, stop and ask. Do not move to a major version, or release the change in a minor one, on your own.

Confirm a major version separately even when the user asked for one, since a typo is enough to ask for it. One approval covers the release candidates and the stable release of that major version.

If the user asked to see the changes first, show them and wait for their go-ahead.

## 2. Confirm every release gate

Pull requests often depend on a backend change and say so ("do not merge or release before …"). That a pull request was merged does not prove its gate was met.

- [ ] Find the merge commit of the backend change each gate names.
- [ ] Find the newest production deploy of the backend that succeeded (the backend CD workflow of the private `checkly/monorepo` repository; ask the user if you have no access), and confirm it contains that commit (`git merge-base --is-ancestor <merge-commit> <deployed-commit>`). Check that the deploy's date is plausible: `gh run list` with a `--branch` filter can return an outdated list.
- [ ] If a gate is not met, or you cannot tell, stop and ask the user. Do not release.

## 3. Write the notes

Replace every `TODO:` in the skeleton. Keep the order of its sections; the previous release (`gh release view -R checkly/checkly-cli`) is a good example of the style, but these rules win where it differs.

- **Summary:** one sentence on what the release does for users, then one bullet per change they would notice.
- **Breaking changes:** say "This release has no breaking changes.", or add a `## Breaking changes` section with what to do about each. Include changes to exported types that can stop a user's code from compiling.
- **Features:** one section per feature, with an example where it helps.
- **Fixes:** one bullet per fix, describing what went wrong for the user.
- **Credit:** thank outside contributors where their change is described, also when a maintainer's pull request adopted their work. In the list, add `(adopts <url> by @user)` to such a pull request.
- **Leave out** of the prose whatever users cannot notice, such as dependency updates and refactoring. The pull request list still has them.

Write for users:

- Check claims against the code; descriptions can be outdated or overstated.
- Describe only what works once this version is out. If a feature waits for a later backend change, say so or leave it out.
- Write "CLI version 10", not "CLI 10".
- Do not mention customers, and do not link to Linear. Ticket IDs in pull request titles are fine.

For a stable release that follows release candidates, combine the candidates' notes into one document for users of the last stable version.

```bash
node scripts/release.mjs check <version> <notes-file> --target <target-commit>
```

The target commit is the one `draft` printed, also when `main` has moved on since. Fix everything the check reports. Do not publish notes that fail the check.

## 4. Publish the GitHub release

Only with the user's go-ahead to release; their request to release this version counts, except for a major version (see step 1).

```bash
gh release create <version> -R checkly/checkly-cli --target <target-commit> \
  --title <version> --notes-file <notes-file> --latest=false
```

- Use the target commit that `draft` printed, so that later merges are not released without being in the notes.
- The tag has no `v` prefix.
- `--latest=false` is right for stable releases too: the workflow marks the release as latest after npm has it.
- For a release candidate (`X.Y.Z-rc.N`), add `--prerelease`.

## 5. Get the manual approval

The workflow first publishes `<version>-prerelease-<sha>`, then **waits for a person to approve the `production` deployment**. npm does not get the version before that, so do not wait for it yet.

```bash
node scripts/release.mjs published <version> --wait 10
```

This stops as soon as the workflow waits for approval, and prints the link to the run. Give the user the link and the exact prerelease version, say whether anything has tested that prerelease, tell them the release needs their approval, and end your turn. Never approve it yourself.

Testing the prerelease and rolling back a bad one are described in `CONTRIBUTING.md` ("Releasing `checkly` packages" and "Catching issues in prerelease").

## 6. Confirm the publish

Once the user says it is approved, run the same command again. It exits 0 when npm serves both packages under the right dist-tag (`latest`, or `next` for a release candidate). npm can lag a few minutes behind a successful workflow. Do not use `npm view` in this repository: `devEngines` makes npm refuse to run.

- [ ] For a stable release, confirm that `gh release view -R checkly/checkly-cli --json tagName` names this version: the workflow marks the release as latest in its last job.
- [ ] Run `node scripts/release.mjs check <version>` without a file to check the notes as published.
- [ ] Report the release link, the published versions, and how each gate was confirmed.

To correct published notes, edit the file, check it (no `--target` needed once the tag exists), and run `gh release edit <version> -R checkly/checkly-cli --notes-file <notes-file>`.
