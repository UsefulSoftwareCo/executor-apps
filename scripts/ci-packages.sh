#!/usr/bin/env bash
# Checks the packages a pull request changes: check.sh for each, then a test deploy of all of them
# to one throwaway Executor. A failure is tried once more, because many packages read their API
# description from the service itself. One that remains counts, unless the base commit fails with
# exactly the same output: then the change did not cause it, and it is only reported.
# Usage: scripts/ci-packages.sh <base commit> <package>...
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
base="$1"; shift
wait="${CI_RETRY_SECONDS:-20}"
work="$(mktemp -d "${TMPDIR:-/tmp}/ci-packages.XXXXXX")" || exit 1
trap 'git -C "$root" worktree remove --force "$work/base" >/dev/null 2>&1; rm -rf "$work"' EXIT

at_base() { # The same step on the base commit, with that commit's own scripts and dependencies.
  local step="$1" name="$2"
  if [ ! -d "$work/base" ]; then
    git -C "$root" worktree add --detach "$work/base" "$base" >/dev/null 2>&1 || return 1
    (cd "$work/base" && bun install --frozen-lockfile) >/dev/null 2>&1 || return 1
  fi
  [ -d "$work/base/packages/$name" ] || return 1
  "$step" "$work/base" "$name"
}
# A base commit from before --no-deploy deploys as well, which only makes it slower.
static() (
  cd "$1" || exit 1
  if grep -q -- --no-deploy scripts/check.sh; then scripts/check.sh --no-deploy "$2"; else scripts/check.sh "$2"; fi
)
deployed() (cd "$1" && scripts/deploy.sh "$2")

failed=()
# Runs one step for one package. Prints its output, and remembers a failure that counts.
attempt() {
  local step="$1" name="$2" before
  "$step" "$root" "$name" >"$work/out" 2>&1 && { cat "$work/out"; return 0; }
  sleep "$wait"
  "$step" "$root" "$name" >"$work/out" 2>&1 && { cat "$work/out"; return 0; }
  cat "$work/out"
  if before="$(at_base "$step" "$name" 2>&1)"; then before=""; fi
  if [ -n "$before" ] && [ "$before" = "$(cat "$work/out")" ]; then
    echo "::warning title=$name::fails the same way without this change, so it does not block it: $(tail -n 1 "$work/out" | cut -c1-300)"
    return 1
  fi
  echo "::error title=$name::$(tail -n 1 "$work/out" | cut -c1-300)"
  failed+=("$name")
  return 1
}

ready=()
for name in "$@"; do attempt static "$name" && ready+=("$name"); done
if [ "${#ready[@]}" -gt 0 ] && ! "$root/scripts/deploy.sh" "${ready[@]}" >"$work/all" 2>&1; then
  for name in "${ready[@]}"; do
    grep -qxF "$name: deployed to a throwaway Executor" "$work/all" || attempt deployed "$name"
  done
fi
[ ! -f "$work/all" ] || grep -F ": deployed to a throwaway Executor" "$work/all"
if [ "${#failed[@]}" -gt 0 ]; then echo "failed: ${failed[*]}"; exit 1; fi
echo "checked $# packages"
