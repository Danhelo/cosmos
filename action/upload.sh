#!/usr/bin/env bash
# Upload step of the upload action (action.yml): run `cosmos upload` and set the `run-url` output.
#
# Inputs arrive as INPUT_* variables; EVENT_PR, EVENT_SHA and EVENT_BRANCH describe the triggering event.
# Without INPUT_TOKEN (or a COSMOS_TOKEN in the job's environment) the CLI uses GitHub's OIDC token.
set -euo pipefail

if [ -n "${INPUT_TOKEN:-}" ]; then
  echo "::add-mask::$INPUT_TOKEN"
  export COSMOS_TOKEN="$INPUT_TOKEN"
fi
if [ -n "${INPUT_URL:-}" ]; then
  export COSMOS_URL="$INPUT_URL"
fi
if [ -z "${COSMOS_URL:-}" ]; then
  echo "::error title=cosmos::no server: set the url input (or COSMOS_URL)" >&2
  exit 1
fi

dir="${INPUT_RUN_DIR:?the run-dir input is required}"
args=(upload "$dir")
if [ -z "${COSMOS_TOKEN:-}" ]; then
  # No token: GitHub's OIDC token (`permissions: id-token: write`), checked by the server's GitHub App.
  args+=(--github-oidc)
fi
pr="${INPUT_PR:-${EVENT_PR:-}}"
if [ -n "$pr" ]; then args+=(--pr "$pr"); fi
if [ -n "${INPUT_PROJECT:-}" ]; then args+=(--project "$INPUT_PROJECT"); fi
if [ -n "${INPUT_NAME:-}" ]; then args+=(--name "$INPUT_NAME"); fi
if [ -n "${INPUT_SHA:-}" ]; then
  args+=(--sha "$INPUT_SHA")
elif [ -n "${EVENT_SHA:-}" ] && [ ! -f "$dir/manifest.json" ]; then
  # Not GitHub's merge commit: the pull request's head, or the pushed commit.
  args+=(--sha "$EVENT_SHA")
  if [ -n "${EVENT_BRANCH:-}" ]; then args+=(--branch "$EVENT_BRANCH"); fi
fi

out="${RUNNER_TEMP:-/tmp}/cosmos-upload.out"
"$(uv tool dir --bin)/cosmos" "${args[@]}" | tee "$out"
url="$(tail -n 1 "$out")"
echo "run-url=$url" >> "$GITHUB_OUTPUT"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### cosmos run uploaded"
    echo "$url"
  } >> "$GITHUB_STEP_SUMMARY"
fi
