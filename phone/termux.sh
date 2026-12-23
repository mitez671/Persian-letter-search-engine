#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

command=${1:-run}
llama=${BAKHSH_LLAMA_SERVER:-llama-server}

case "$command" in
  setup)
    if command -v pkg >/dev/null 2>&1; then
      packages=()
      command -v node >/dev/null || packages+=(nodejs-lts)
      command -v "$llama" >/dev/null || packages+=(llama-cpp)
      if (( ${#packages[@]} )); then pkg install -y "${packages[@]}"; fi
    else
      printf 'On desktop, Node.js >= 18 and llama-server must be installed.\n'
    fi
    printf 'Setup complete. Run: bash phone/termux.sh\n'
    printf 'Then open http://127.0.0.1:%s to download/select/enable models from HTML.\n' "${BAKHSH_PORT:-8787}"
    ;;
  run)
    command -v node >/dev/null || {
      printf 'Node.js is missing. Run: bash phone/termux.sh setup\n' >&2
      exit 1
    }
    [[ -s dist/bakhshnameh-search.html ]] || {
      printf 'Missing dist/bakhshnameh-search.html. Run: node build.mjs\n' >&2
      exit 1
    }
    exec node phone/server.mjs
    ;;
  *)
    printf 'Usage: bash phone/termux.sh [setup|run]\n' >&2
    exit 2
    ;;
esac
