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

# $1: sh-minta, amelyre a teljes stdoutnak illeszkednie kell, a többi: a futtatandó parancs.
check() {
  want=$1
  shift
  if ! out=$("$@"); then
    echo "smoke: hibás kilépési kód: $*" >&2
    exit 1
  fi
  # A $want idézőjel nélkül áll, hogy a `case` mintaként olvassa; `*` nélkül a teljes egyezés kell.
  case $out in
    $want) ;;
    *)
      echo "smoke: a stdout nem illeszkedik erre: '$want' ($*)" >&2
      exit 1
      ;;
  esac
}

# $@: a CLI-t indító parancs, argumentumonként, hogy a szóközös útvonal egyben maradjon.
smoke() {
  check "$version" "$@" --version
  check "*Használat:*" "$@" --help
  check "*Használat:*" "$@" --no-extract --help
}

smoke node "$cli"
smoke "$tmp/tarhely-cli"
echo "smoke: ok"
