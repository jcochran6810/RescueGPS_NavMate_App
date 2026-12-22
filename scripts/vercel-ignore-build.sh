#!/usr/bin/env bash
# Vercel "Ignored Build Step" for development-standards v1 (rule D2).
#
# Vercel semantics (vercel.com/docs/project-configuration/vercel-json, ignoreCommand):
#   exit 1  -> the build CONTINUES
#   exit 0  -> the build is IGNORED (skipped)
#
# Policy:
#   production deployments             -> always build
#   commit SUBJECT ends with [preview] -> build (intentional preview; a body that merely
#                                         mentions [preview] does not count)
#   dependabot/* branches              -> skip unless PREVIEW_DEPENDABOT=true
#   an open pull request               -> build unless PREVIEW_ON_PR=false
#   branch matches PREVIEW_BRANCHES    -> build (space-separated globs, e.g. "staging preview/*")
#   anything else                      -> skip (checkpoint pushes cost nothing)
#   unknown / missing environment      -> build (fail safe: never silently drop a deploy)
#
# Known gap: Vercel deploys on pushes, not when a pull request is opened. A PR opened AFTER
# its branch's last push has no preview until the next push. When a preview is needed for
# review, open the PR first and then push, or end the last commit's subject with [preview].
#
# Install: copy to scripts/vercel-ignore-build.sh in the project and set in vercel.json
#   "ignoreCommand": "bash scripts/vercel-ignore-build.sh"
# Optional project env vars (Vercel > Settings > Environment Variables, Preview scope):
#   PREVIEW_ON_PR=true|false   PREVIEW_DEPENDABOT=true|false   PREVIEW_BRANCHES="staging preview/*"

set -u
env_name="${VERCEL_ENV:-}"
ref="${VERCEL_GIT_COMMIT_REF:-}"
msg="${VERCEL_GIT_COMMIT_MESSAGE:-}"
pr="${VERCEL_GIT_PULL_REQUEST_ID:-}"

build() { echo "ignore-build-step: BUILD — $1"; exit 1; }
skip()  { echo "ignore-build-step: SKIP — $1"; exit 0; }

[ -z "$env_name" ] && build "VERCEL_ENV not set (fail safe)"
[ "$env_name" = "production" ] && build "production deployment"

subject="${msg%%$'\n'*}"                           # first line only
subject="${subject%"${subject##*[![:space:]]}"}"    # trim trailing whitespace
case "$subject" in *"[preview]") build "[preview] requested in commit subject" ;; esac

case "$ref" in
  dependabot/*)
    [ "${PREVIEW_DEPENDABOT:-false}" = "true" ] && build "dependabot preview enabled"
    skip "dependabot branch $ref (CI gate covers dependency PRs)" ;;
esac

if [ -n "$pr" ] && [ "${PREVIEW_ON_PR:-true}" = "true" ]; then
  build "pull request #$pr"
fi

for pattern in ${PREVIEW_BRANCHES:-}; do
  # shellcheck disable=SC2254
  case "$ref" in $pattern) build "branch $ref matches PREVIEW_BRANCHES" ;; esac
done

skip "preview not requested for branch '${ref:-unknown}' (end the commit subject with [preview] to build one)"
