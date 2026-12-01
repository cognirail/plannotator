#!/usr/bin/env bash
# 格式化：先 ESLint 白名单自动修复（只放行不改类型的规则，见 lint-batch.mjs），再 Prettier。范围是 git 跟踪的 JS/TS 源码，减去 ignore 里的路径。
# 每次同步上游后在新 main 上重跑，生成新的格式化提交。修不掉的 finding 按批写进报告目录，只统计不阻塞。
#
# ESLint 按前两级目录分批、默认 4 批并行（JUSTIN_LINT_JOBS）：类型感知 lint 每个进程都要建 TypeScript program，
# 整仓一个进程要 1 小时以上；--concurrency auto 每个线程各建一份整仓 program，会把内存撑到换页。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$here/node_modules/.bin"
reports="${JUSTIN_LINT_REPORTS:-${TMPDIR:-/tmp}/justin-lint-reports}"
cd "$here/../.."

list_files() {
  git ls-files -- '*.ts' '*.tsx' '*.js' '*.jsx' '*.mjs' '*.cjs' '*.mts' '*.cts'
}

# 单批：lint 以 $1 开头的文件（$1 是目录或单个文件）。ESLint 退出码 0/1 都算成功，2 是配置或运行错误。
if [ "${1:-}" = "--batch" ]; then
  batch="$2"
  files=()
  while IFS= read -r f; do files+=("$f"); done < <(list_files | awk -v p="$batch" 'index($0, p) == 1')
  status=0
  start=$(date +%s)
  node --max-old-space-size=8192 "$here/lint-batch.mjs" "$reports/$(echo "$batch" | tr / _).json" "${files[@]}" \
    || status=$?
  echo "$(date +%H:%M:%S) $batch ${#files[@]} 个文件 eslint 退出码 ${status}，$(($(date +%s) - start))s"
  [ "$status" -le 1 ] || exit 255
  exit 0
fi

# 批次按 workspace 依赖排序、依赖修完才开跑（见 run-batches.mjs）。JUSTIN_LINT_RESUME=1 时保留报告，接着上次跑。
[ "${JUSTIN_LINT_RESUME:-}" = 1 ] || rm -rf "$reports"
mkdir -p "$reports"
list_files | awk -F/ '{ print (NF > 2 ? $1 "/" $2 "/" : $0) }' | sort -u \
  | JUSTIN_LINT_REPORTS="$reports" node "$here/run-batches.mjs" "$here/format.sh"

files=()
while IFS= read -r f; do files+=("$f"); done < <(list_files)
"$bin/prettier" --config "$here/prettier.config.mjs" --ignore-path "$here/ignore.txt" \
  --write --log-level warn "${files[@]}"
echo "剩余 lint finding 报告目录：$reports"
