#!/usr/bin/env bash
# Install the cosmos CLI for the upload action (action.yml).
#
#   COSMOS_VERSION   a cosmos-evals release on PyPI; empty: this action's own version, read from the
#                    checkout it runs from (src/cosmos/__init__.py). A development version (`.devN`, an action
#                    used at a branch or commit) is not on PyPI, so the CLI is built from that checkout. So is
#                    the action's own release version while PyPI does not have it yet: the release commit
#                    itself, between the version bump and the tag that publishes it.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="${COSMOS_VERSION:-}"
own=false
if [ -z "$version" ]; then
  own=true
  version="$(sed -n 's/^__version__ = "\(.*\)"$/\1/p' "$root/src/cosmos/__init__.py")"
fi

case "$version" in
  "")
    echo "::error title=cosmos::cannot tell which cosmos CLI to install; set the cosmos-version input" >&2
    exit 1
    ;;
  *dev*)
    echo "cosmos $version is a development version: installing the CLI from $root"
    uv tool install --force "$root"
    ;;
  *)
    if ! uv tool install --force "cosmos-evals==$version"; then
      if [ "$own" != true ]; then
        exit 1
      fi
      echo "cosmos $version is not on PyPI yet: installing the CLI from $root"
      uv tool install --force "$root"
    fi
    ;;
esac
"$(uv tool dir --bin)/cosmos" --version
