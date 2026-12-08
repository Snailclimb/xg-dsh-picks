#!/usr/bin/env bash
set -euo pipefail

destination=${1:?Missing destination repository}
tested_sha=${2:?Missing tested commit SHA}
if [[ ! "$tested_sha" =~ ^[0-9a-f]{40}$ || "$(git rev-parse --verify HEAD)" != "$tested_sha" ]]; then
  echo 'Checkout does not match the tested commit.' >&2
  exit 1
fi

# An explicit, non-forced refspec lets Git check ancestry and detect concurrent updates.
git -c credential.helper= -c http.followRedirects=false push --no-follow-tags -- \
  "$destination" "$tested_sha:refs/heads/main"
target_ref=$(git -c credential.helper= -c http.followRedirects=false ls-remote --exit-code --refs -- "$destination" refs/heads/main)
if [[ "$target_ref" != "$tested_sha"$'\trefs/heads/main' ]]; then
  echo 'Destination main did not match the tested commit after push.' >&2
  exit 1
fi
printf 'Verified destination main at %s\n' "$tested_sha"
