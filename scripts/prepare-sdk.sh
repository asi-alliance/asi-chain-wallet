#!/usr/bin/env bash
set -euo pipefail

wallet_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
sdk_dir="$wallet_dir/../asi-chain-wallet-sdk"
for executable in git jq npm; do
  command -v "$executable" >/dev/null || {
    printf 'Required executable is missing: %s\n' "$executable" >&2
    exit 1
  }
done
expected_commit=$(jq -er '.commit | select(test("^[0-9a-f]{40}$"))' "$wallet_dir/sdk-source.json")
actual_commit=$(git -C "$sdk_dir" rev-parse HEAD)
if [[ "$actual_commit" != "$expected_commit" ]]; then
  printf 'SDK revision mismatch. Required: %s. Actual: %s.\n' "$expected_commit" "$actual_commit" >&2
  exit 1
fi
if [[ -n $(git -C "$sdk_dir" -c core.fsmonitor=false status --porcelain --untracked-files=normal) ]]; then
  printf 'The SDK source must be clean before its pinned build.\n' >&2
  exit 1
fi
cd -- "$sdk_dir"
npm ci
npm run build
