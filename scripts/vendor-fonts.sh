#!/usr/bin/env bash
# ステータスページの書体を assets/fonts/ へ写す。
#
# p5stage と同じ書体 (ADR 0048: M PLUS U / M PLUS 1 Code) を、p5stage と同じ
# fontsource の可変フォントの分割ファイルのまま配る。@font-face の unicode-range で、
# ブラウザは表示する文字を含むファイルだけを取りに行く。
#
# 使い方:
#   scripts/vendor-fonts.sh                     # npm から VERSION の版を取って写す
#   scripts/vendor-fonts.sh <dir>               # <dir>/@fontsource-variable から写す
#                                               # (例: p5stage の node_modules)
#
# 版は p5stage の apps/web/package.json に合わせる。
set -euo pipefail

VERSION="5.3.2"
FAMILIES=(m-plus-u m-plus-1-code)

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$repo_root/assets/fonts"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [[ $# -ge 1 ]]; then
  src="$1/@fontsource-variable"
else
  src="$work/pkgs"
  mkdir -p "$src"
  for family in "${FAMILIES[@]}"; do
    (cd "$work" && npm pack --silent "@fontsource-variable/$family@$VERSION" >/dev/null)
    mkdir -p "$src/$family"
    tar -xzf "$work/fontsource-variable-$family-$VERSION.tgz" -C "$src/$family" --strip-components=1
  done
fi

mkdir -p "$dest"
for family in "${FAMILIES[@]}"; do
  pkg="$src/$family"
  actual="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$pkg/package.json")"
  if [[ "$actual" != "$VERSION" ]]; then
    echo "$family の版が $actual で、期待する $VERSION と違う" >&2
    exit 1
  fi
  rm -rf "${dest:?}/$family" "$dest/$family.css"
  cp -R "$pkg/files" "$dest/$family"
  cp "$pkg/LICENSE" "$dest/$family/LICENSE"
  sed 's#\./files/#./'"$family"'/#g' "$pkg/wght.css" >"$dest/$family.css"
done

echo "assets/fonts/ に ${FAMILIES[*]} ($VERSION) を写した"
