#!/usr/bin/env bash
# 生成物だけの独立したブランチに追記する。競合時に上書きしない。
set -euo pipefail
dir=$(mktemp -d)
git init -q --initial-branch=status-data "$dir"
git -C "$dir" remote add origin "https://github.com/${GITHUB_REPOSITORY}.git"
if git -C "$dir" ls-remote --exit-code origin refs/heads/status-data >/dev/null; then
  git -C "$dir" fetch -q --depth=1 origin refs/heads/status-data
  git -C "$dir" switch -q -C status-data FETCH_HEAD
  # 旧形式からの移行時だけ履歴を取得する。以降は前回の JSON だけで更新できる。
  if ! grep -q '"monitoringGaps":' "$dir/status.json" && [[ $(git -C "$dir" rev-parse --is-shallow-repository) == true ]]; then
    git -C "$dir" fetch -q --unshallow origin refs/heads/status-data
  fi
else
  code=$?
  if [ "$code" != 2 ]; then exit "$code"; fi
fi
ruby scripts/status.rb "$dir/status.json"
git -C "$dir" add status.json
if git -C "$dir" diff --cached --quiet; then exit 0; fi
git -C "$dir" -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -qm "chore(status): 監視結果を公開する $CHECKED_AT [skip ci]"
git -C "$dir" -c credential.helper='!gh auth git-credential' push origin HEAD:refs/heads/status-data
