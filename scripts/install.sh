#!/bin/sh
# Run explicitly with: sh scripts/install.sh
# Not an npm lifecycle hook: merely installing dependencies must never touch HOME.
set -eu

: "${HOME:?HOME must be set}"
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

if [ -n "${MAGPIE_BIN:-}" ]; then
  magpie_bin=$MAGPIE_BIN
elif command -v magpie >/dev/null 2>&1; then
  magpie_bin=$(command -v magpie)
elif [ -x /Applications/magpie.app/Contents/MacOS/magpie ]; then
  magpie_bin=/Applications/magpie.app/Contents/MacOS/magpie
else
  printf '%s\n' 'Magpie was not found. Install it or set MAGPIE_BIN to its executable.' >&2
  exit 1
fi

if ! command -v "$magpie_bin" >/dev/null 2>&1; then
  printf '%s\n' 'MAGPIE_BIN does not name an executable.' >&2
  exit 1
fi

# Agent plugins cannot chmod files in Magpie's embedded JS runtime.
# Magpie 0.1.6032 keeps an existing file's permissions, but creates new TOML
# files as 0644. Prepare a private file before any gateway key is written.
umask 077
config_dir=$HOME/.config/kaku
config=$config_dir/assistant.toml
mkdir -p "$config_dir"
if [ ! -e "$config" ]; then
  # noclobber also refuses dangling symlinks and a concurrent creation.
  (set -C; : > "$config")
fi
if [ ! -f "$config" ]; then
  printf '%s\n' 'Kaku assistant.toml must be a regular file (or a link to one).' >&2
  exit 1
fi
chmod 600 "$config"

"$magpie_bin" plugin add "$project_dir"
printf '%s\n' 'Plugin registered; no model selected. Choose a model under Kaku in Magpie, then restart Kaku.'
