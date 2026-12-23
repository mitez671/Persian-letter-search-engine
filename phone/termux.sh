#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

command=${1:-run}
shift "$(( $# > 0 ? 1 : 0 ))"
size=4
with_embedding=true
for flag in "$@"; do
  case "$flag" in
    --small) size=2 ;;
    --keyword-only) with_embedding=false ;;
    *) printf 'Unknown option: %s\n' "$flag" >&2; exit 2 ;;
  esac
done
case "$command" in setup|run) ;; *) printf 'Usage: bash phone/termux.sh {setup|run} [--small] [--keyword-only]\n' >&2; exit 2 ;; esac

model_dir=${BAKHSH_MODELS_DIR:-"$HOME/.local/share/bakhshnameh/models"}
chat_file="Qwen3.5-${size}B-Q4_K_M.gguf"
embed_file=Qwen3-Embedding-0.6B-Q8_0.gguf
chat_port=${BAKHSH_CHAT_PORT:-8788}
ui_port=${BAKHSH_PORT:-8787}
embed_port=${BAKHSH_EMBED_PORT:-8789}
threads=${BAKHSH_THREADS:-4}
llama=${BAKHSH_LLAMA_SERVER:-llama-server}

if [[ $size == 2 ]]; then
  chat_revision=f6d5376be1edb4d416d56da11e5397a961aca8ae
  chat_sha=aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223
else
  chat_revision=e87f176479d0855a907a41277aca2f8ee7a09523
  chat_sha=00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4
fi
embed_revision=370f27d7550e0def9b39c1f16d3fbaa13aa67728
embed_sha=06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439

download_model() {
  local url=$1 target=$2 checksum=$3
  if [[ -s $target ]] && printf '%s  %s\n' "$checksum" "$target" | sha256sum -c --status; then
    printf 'Already verified: %s\n' "$target"
    return
  fi
  # A stopped transfer leaves a .part file for the next setup run.
  if [[ ! -s "$target.part" ]] || ! printf '%s  %s\n' "$checksum" "$target.part" | sha256sum -c --status; then
    curl --fail --location --retry 2 --connect-timeout 20 --continue-at - --output "$target.part" "$url"
  fi
  if ! printf '%s  %s\n' "$checksum" "$target.part" | sha256sum -c --status; then
    mv -f -- "$target.part" "$target.bad"
    printf 'Checksum mismatch. Run setup again for %s\n' "$target" >&2
    return 1
  fi
  mv -f -- "$target.part" "$target"
}

if [[ $command == setup ]]; then
  if command -v pkg >/dev/null 2>&1; then
    packages=()
    command -v node >/dev/null || packages+=(nodejs-lts)
    command -v "$llama" >/dev/null || packages+=(llama-cpp)
    command -v curl >/dev/null || packages+=(curl)
    command -v sha256sum >/dev/null || packages+=(coreutils)
    if (( ${#packages[@]} )); then pkg install -y "${packages[@]}"; fi
  else
    printf 'On desktop, Node.js >= 22, curl, coreutils and llama-server must already be installed.\n'
  fi
  mkdir -p "$model_dir"
  download_model "https://huggingface.co/unsloth/Qwen3.5-${size}B-GGUF/resolve/$chat_revision/$chat_file" "$model_dir/$chat_file" "$chat_sha"
  if $with_embedding; then
    download_model "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/$embed_revision/$embed_file" "$model_dir/$embed_file" "$embed_sha"
  fi
  exit 0
fi

command -v "$llama" >/dev/null && command -v node >/dev/null || {
  printf 'Run setup first to install Node.js and llama-server.\n' >&2
  exit 1
}
[[ -s "$model_dir/$chat_file" && -s dist/bakhshnameh-search.html ]] || {
  printf 'Missing model or HTML. Run setup and use the full package.\n' >&2
  exit 1
}
if $with_embedding && [[ ! -s "$model_dir/$embed_file" ]]; then
  printf 'Missing embedding model. Run setup or use --keyword-only.\n' >&2
  exit 1
fi

pids=()
cleanup() {
  if (( ${#pids[@]} )); then
    kill "${pids[@]}" 2>/dev/null || true
    wait "${pids[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export BAKHSH_MODEL_TOKEN
BAKHSH_MODEL_TOKEN=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")

ctx_size=${BAKHSH_CTX:-2048}
embed_batch=${BAKHSH_EMBED_BATCH:-1024}

"$llama" --model "$model_dir/$chat_file" --alias bakhshnameh-chat --host 127.0.0.1 --port "$chat_port" \
  --api-key "$BAKHSH_MODEL_TOKEN" --jinja --ctx-size "$ctx_size" --parallel 1 --threads "$threads" --n-gpu-layers 0 &
pids+=("$!")

if $with_embedding; then
  "$llama" --model "$model_dir/$embed_file" --alias bakhshnameh-embedding --host 127.0.0.1 --port "$embed_port" \
    --api-key "$BAKHSH_MODEL_TOKEN" --embedding --pooling last --ctx-size "$ctx_size" --batch-size "$embed_batch" --ubatch-size "$embed_batch" \
    --parallel 1 --threads "$threads" --n-gpu-layers 0 &
  pids+=("$!")
  # Cache keys also reflect replacements of the local model at the same path.
  export BAKHSH_EMBED_KEY="qwen3-0.6b-q8-v1-$(stat -Lc '%s-%y' "$model_dir/$embed_file")"
else
  embed_port=0
fi

BAKHSH_PORT="$ui_port" BAKHSH_CHAT_PORT="$chat_port" BAKHSH_EMBED_PORT="$embed_port" node phone/server.mjs &
pids+=("$!")
printf '\nOpen in your Android browser: http://127.0.0.1:%s\n' "$ui_port"
printf 'Leave this Termux session open. Stop with Ctrl+C.\n\n'
wait -n "${pids[@]}"
