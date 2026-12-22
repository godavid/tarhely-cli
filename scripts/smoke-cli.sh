#!/bin/sh
# A buildelt CLI próbafutása a PATH-on lévő Node-dal: közvetlenül, és a bin-hez hasonló
# szimbolikus linken át. A CI `smoke` jobja hívja a package.json `engines` alsó határain.
# Helyben: pnpm build && sh scripts/smoke-cli.sh
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cli="$root/dist/cli.js"
version=$(cd "$root" && node -p 'require("./package.json").version')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ln -s "$cli" "$tmp/tarhely-cli"
chmod +x "$cli" # az npm a bin telepítésekor ugyanezt teszi
echo "smoke: node $(node -v)"

# $1: a stdout elvárt részlete, a többi: a futtatandó parancs.
check() {
  want=$1
  shift
  if ! out=$("$@"); then
    echo "smoke: hibás kilépési kód: $*" >&2
    exit 1
  fi
  case $out in
    *"$want"*) ;;
    *)
      echo "smoke: a stdout nem tartalmazza ezt: '$want' ($*)" >&2
      exit 1
      ;;
  esac
}

for run in "node $cli" "$tmp/tarhely-cli"; do
  check "$version" $run --version
  check "Használat:" $run --help
  check "Használat:" $run --no-extract --help
done
echo "smoke: ok"
