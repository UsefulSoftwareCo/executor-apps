#!/usr/bin/env bash
# Records that a pull request's change was reviewed by someone who did not write it. Merging to
# main publishes to everyone, so main requires this record and a green `gate` (README.md).
# Usage: scripts/review.sh <pull request> --commit <reviewed commit> --author <who> --reviewer <who>
#        scripts/review.sh <pull request> --text-only    (only .md files changed)
# The record is the commit status `review`, so a new push needs a new one. When only main moved,
# record it again with the commit that was reviewed: it is accepted if the change is identical.
set -euo pipefail
repo="UsefulSoftwareCo/executor-apps"
stop() { echo "NOT RECORDED: $1" >&2; exit 1; }
[ $# -ge 2 ] || { sed -n '2,8p' "$0" >&2; exit 2; }
number="$1"; shift
commit="" author="" reviewer="" text=no
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) commit="${2:-}"; shift 2 ;;
    --author) author="${2:-}"; shift 2 ;;
    --reviewer) reviewer="${2:-}"; shift 2 ;;
    --text-only) text=yes; shift ;;
    *) stop "unknown option $1" ;;
  esac
done
[[ "$number" =~ ^[0-9]+$ ]] || stop "the pull request must be a number"
pull="$(gh api "repos/$repo/pulls/$number")"
[ "$(jq -r '.state + " " + .base.ref' <<<"$pull")" = "open main" ] || stop "#$number is not open against main"
head="$(jq -r .head.sha <<<"$pull")"

if [ "$text" = yes ]; then
  other="$(gh api --paginate "repos/$repo/pulls/$number/files" --jq '.[] | .filename, (.previous_filename // empty)' | grep -v '\.md$' || true)"
  [ -z "$other" ] || stop "#$number changes more than text: $(head -n 3 <<<"$other" | tr '\n' ' ')"
  description="Text only, no review needed"
else
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || stop "--commit must be the full commit that was reviewed"
  [ -n "$author" ] && [ -n "$reviewer" ] || stop "name both --author and --reviewer"
  same() { tr '[:upper:]' '[:lower:]' <<<"$1" | tr -d ' ._-'; }
  [ "$(same "$author")" != "$(same "$reviewer")" ] || stop "$reviewer wrote the change, so someone else must review it"
  if [ "$commit" != "$head" ]; then
    git fetch -q "https://github.com/$repo.git" main "$commit" "$head" || stop "could not read both commits"
    main="$(git ls-remote "https://github.com/$repo.git" refs/heads/main | cut -f1)"
    change() { git diff --full-index --binary "$(git merge-base "$main" "$1")" "$1"; }
    reviewed="$(change "$commit" | sha256sum)" && current="$(change "$head" | sha256sum)" || stop "could not compare both commits"
    [ "$reviewed" = "$current" ] || stop "the change is not the one reviewed at ${commit:0:10}; review ${head:0:10}"
  fi
  description="Reviewed by someone who did not write it"
fi
gh api -X POST "repos/$repo/statuses/$head" -f state=success -f context=review -f "description=$description" >/dev/null
echo "review recorded for #$number at ${head:0:10}"
