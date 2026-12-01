#!/usr/bin/env bash
# 上游同步后重建 justin-main-fmt 与 justin-main。在检出 justin-main-fmt、工作区干净的 worktree 里跑：
#   tools/justin-lint/sync.sh [新 main，默认 origin/main]
# 1. justin-main-fmt 去掉末尾的格式化提交，其余提交（fix、工具、测试适配）rebase 到新 main，再跑 format.sh 生成新的格式化提交。
# 2. justin-main 在旧 justin-main-fmt 之上的提交逐个 cherry-pick 到新 justin-main-fmt，改到的 JS/TS 文件再格式化一遍。
# 3. 全部成功才移动两个本地分支；不推送，最后打印强推命令。
# 中途冲突会停在 detached HEAD，两个分支都没动；按提示处理或 abort 后重跑。
# 变量一律写成 ${x}：紧跟的中文标点在部分 locale 下会被 bash 读进变量名。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "${here}/../.."

fmt=justin-main-fmt
dev=justin-main
new_main="$(git rev-parse --verify "${1:-origin/main}^{commit}")"

die() { echo "sync.sh: $*" >&2; exit 1; }
[ "$(git symbolic-ref -q --short HEAD)" = "${fmt}" ] || die "要在检出 ${fmt} 的 worktree 里跑"
[ -z "$(git status --porcelain)" ] || die "工作区不干净"
old_fmt="$(git rev-parse "${fmt}")"
old_dev="$(git rev-parse "${dev}")"
style_msg="$(git log -1 --format=%B "${old_fmt}")"
case "${style_msg}" in "style: 全仓格式化"*) ;; *) die "${fmt} 末尾不是格式化提交" ;; esac
git merge-base --is-ancestor "${old_fmt}" "${old_dev}" || die "${dev} 不在 ${fmt} 之上，先把它 rebase 上去"
old_main="$(git merge-base "${old_fmt}" "${new_main}")"
# justin-main 检出在别的 worktree 时，结尾用 reset --keep 移它；那个 worktree 要干净，移动前再核一次它没变。
dev_wt="$(git worktree list --porcelain | awk -v b="branch refs/heads/${dev}" '/^worktree /{w=substr($0,10)} $0==b{print w}')"
dev_wt_ok() {
  [ "$(git -C "${dev_wt}" symbolic-ref -q --short HEAD)" = "${dev}" ] \
    && [ "$(git -C "${dev_wt}" rev-parse HEAD)" = "${old_dev}" ] \
    && [ -z "$(git -C "${dev_wt}" status --porcelain)" ]
}
[ -z "${dev_wt}" ] || dev_wt_ok || die "${dev} 检出在 ${dev_wt}，那里要干净且停在 ${old_dev}"

trap 'echo "sync.sh: 中止于 $(git rev-parse --short HEAD)。分支未动：${fmt}=${old_fmt} ${dev}=${old_dev}。处理冲突或 git rebase/cherry-pick --abort 后 git checkout ${fmt} 再重跑。" >&2' ERR

echo "== 1/3 ${fmt}：rebase 到 $(git rev-parse --short "${new_main}") 并重新格式化"
git checkout -q --detach "${old_fmt}~1"
git rebase -q --onto "${new_main}" "${old_main}"
bun install --frozen-lockfile
[ -d "${here}/node_modules" ] || pnpm --dir "${here}" install --frozen-lockfile
"${here}/format.sh"
git commit -q -a -m "${style_msg}"
new_fmt="$(git rev-parse HEAD)"

# 先取进变量：rev-list 失败时由 set -e 中止，不会当成 0 个提交继续。
dev_commits="$(git rev-list --reverse "${old_fmt}..${old_dev}")"
echo "== 2/3 ${dev}：$(echo "${dev_commits}" | grep -c .) 个提交放到新 ${fmt} 上"
for c in ${dev_commits}; do
  git cherry-pick "${c}"
  files=()
  while IFS= read -r f; do files+=("${f}"); done < <(git diff --name-only --diff-filter=AMR HEAD~1 HEAD -- \
    '*.ts' '*.tsx' '*.js' '*.jsx' '*.mjs' '*.cjs' '*.mts' '*.cts')
  [ ${#files[@]} -gt 0 ] || continue
  # 退出码 1 是有剩余 finding，不阻塞；2 是运行错误。
  node --max-old-space-size=8192 "${here}/lint-batch.mjs" "${TMPDIR:-/tmp}/justin-sync-lint.json" "${files[@]}" \
    || [ $? -eq 1 ]
  "${here}/node_modules/.bin/prettier" --config "${here}/prettier.config.mjs" --ignore-path "${here}/ignore.txt" \
    --write --log-level warn "${files[@]}"
  git diff --quiet || git commit -q -a --amend --no-edit
done
new_dev="$(git rev-parse HEAD)"

echo "== 3/3 移动分支"
if [ -n "${dev_wt}" ]; then
  dev_wt_ok || die "${dev_wt} 在同步期间变了，分支未动；新结果 ${fmt}=${new_fmt} ${dev}=${new_dev}"
  git -C "${dev_wt}" reset -q --keep "${new_dev}"
  git update-ref "refs/heads/${fmt}" "${new_fmt}" "${old_fmt}"
else
  printf 'start\nupdate refs/heads/%s %s %s\nupdate refs/heads/%s %s %s\ncommit\n' \
    "${fmt}" "${new_fmt}" "${old_fmt}" "${dev}" "${new_dev}" "${old_dev}" | git update-ref --stdin
fi
git checkout -q "${fmt}"
trap - ERR

cat <<EOF
完成。先跑类型检查和测试，通过后两个分支一起推送（任一 lease 不符则都不推）：
  git push --atomic --force-with-lease=${fmt}:${old_fmt} --force-with-lease=${dev}:${old_dev} origin ${fmt} ${dev}
EOF
