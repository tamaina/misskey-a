# 9k stable source releases

Beta/RC and release-target creation still use the upstream Release Manager.
For a stable release:

1. Ensure the stable branch is included in develop. Set the root and
   packages/misskey-js package.json versions to the exact stable version.
   Keep a matching changelog section and the ready PR titled Release: VERSION.
2. Push the version commit as a maintainer (or a GitHub App that triggers CI).
   Wait for the push Production build and release PR checks to pass.
3. Run **Release Manager [Dispatch]** from develop with **merge** enabled and
   **stable_pr** set to the release PR number. The job uses an ordinary merge and
   only tags and publishes after confirming the merged tree is identical to
   the tested develop tree. Re-run the same job if publication failed after
   merging; it does not replace an existing tag or release.

GitHub branch protection still applies. A rule restricting all updates on the
stable branch can block ordinary PR merges; allow PR merges while preserving
PR protection before retrying. This job does not use a ruleset-bypass App.

The built-in workflow token does not trigger the inherited Docker/npm publish
workflows. The GitHub release contains source only.
