#!/usr/bin/env bash
set -euo pipefail

sync_script="$(cd "$(dirname "$0")" && pwd)/sync-main.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Fixture GIT_COMMITTER_NAME=Fixture
export GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_EMAIL=fixture@example.invalid
export LC_ALL=C

source_repo="$scratch/source"
target="$scratch/target.git"
git init -q -b main "$source_repo"
git init -q --bare -b main "$target"
cd "$source_repo"
git commit -q --allow-empty -m first
first=$(git rev-parse HEAD)
git tag -a local-tag -m local-tag
git branch local-branch
git commit -q --allow-empty -m second
second=$(git rev-parse HEAD)
git switch -q --detach "$first"

target_main() { git --git-dir="$target" rev-parse refs/heads/main; }

bash "$sync_script" "$target" "$first"
[[ "$(target_main)" == "$first" ]]
[[ "$(git --git-dir="$target" for-each-ref --format='%(refname)')" == refs/heads/main ]]
echo "PASS initial sync: empty -> $first (only main)"

git switch -q --detach "$second"
bash "$sync_script" "$target" "$second"
[[ "$(target_main)" == "$second" ]]
echo "PASS fast-forward: $first -> $second"

bash "$sync_script" "$target" "$second"
[[ "$(target_main)" == "$second" ]]
echo "PASS repeat: $second unchanged"

git clone -q "$target" "$scratch/other"
git -C "$scratch/other" commit -q --allow-empty -m target-only
git -C "$scratch/other" push -q origin HEAD:refs/heads/main
diverged=$(target_main)
git commit -q --allow-empty -m source-only
third=$(git rev-parse HEAD)
if bash "$sync_script" "$target" "$third" > "$scratch/rejection.log" 2>&1; then
  echo 'A divergent push unexpectedly succeeded.' >&2
  exit 1
fi
grep -E '\[rejected\].*\((fetch first|non-fast-forward)\)' "$scratch/rejection.log"
[[ "$(target_main)" == "$diverged" ]]
echo "PASS divergence: refused $third, retained $diverged"
