// 跑 ESLint 批次：stdin 每行一个批次（format.sh 按前两级目录切），argv[2] 是单批命令（format.sh）。
// 底层包先修：上层的类型感知 lint 读底层的类型，底层先变会让上层白修一遍。所以一个批次要等它依赖的批次都修完才开跑；
// 不按层同步，依赖齐了就跑，免得一层里剩一个大包时其余进程空等。
// 依赖来自 package.json 的 @plannotator/* 依赖，加上 vendor.sh 复制进 generated/ 的包。环（server ↔ t3-code）按 DFS 回边去掉。
// 非 workspace 批次（tests/、scripts/、根文件等）依赖全部 workspace 批次。
// JUSTIN_LINT_RESUME=1：报告已存在、且比它依赖的批次的报告都新的批次跳过；依赖要重跑的一律重跑。
// 报告还没有、但已有进程在跑同一批（上次中断后留下的），等它跑完，不重复启动。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const batchCommand = process.argv[2];
const reports = process.env.JUSTIN_LINT_REPORTS;
const resume = process.env.JUSTIN_LINT_RESUME === '1';
const jobs = Number(process.env.JUSTIN_LINT_JOBS ?? 4);
if (!Number.isInteger(jobs) || jobs < 1) {
  throw new Error(`JUSTIN_LINT_JOBS 须为正整数，收到 ${process.env.JUSTIN_LINT_JOBS}`);
}

const batches = readFileSync(0, 'utf8').split('\n').filter(Boolean);
const dirByName = new Map();
const depsByDir = new Map();
for (const root of ['packages', 'apps']) {
  for (const entry of readdirSync(root)) {
    const manifest = join(root, entry, 'package.json');
    if (!existsSync(manifest)) {
      continue;
    }
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const dir = `${root}/${entry}/`;
    dirByName.set(pkg.name, dir);
    const deps = Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
    });
    const vendor = join(root, entry, 'vendor.sh');
    if (existsSync(vendor)) {
      for (const m of readFileSync(vendor, 'utf8').matchAll(/\.\.\/\.\.\/(packages\/[\w-]+)/g)) {
        deps.push(`dir:${m[1]}/`);
      }
    }
    depsByDir.set(dir, deps);
  }
}
const directDeps = (dir) =>
  (depsByDir.get(dir) ?? [])
    .map((name) => (name.startsWith('dir:') ? name.slice(4) : dirByName.get(name)))
    .filter((d) => d && d !== dir);

const level = new Map();
const onStack = new Set();
const visit = (dir) => {
  if (level.has(dir)) {
    return level.get(dir);
  }
  onStack.add(dir);
  let value = 0;
  for (const dep of directDeps(dir)) {
    if (!onStack.has(dep)) {
      value = Math.max(value, visit(dep) + 1);
    }
  }
  onStack.delete(dir);
  level.set(dir, value);
  return value;
};
for (const dir of depsByDir.keys()) {
  visit(dir);
}

const batchSet = new Set(batches);
const workspaceBatches = batches.filter((b) => depsByDir.has(b));
const depsOf = new Map(
  batches.map((b) => [
    b,
    depsByDir.has(b)
      ? directDeps(b).filter((d) => batchSet.has(d) && level.get(d) < level.get(b))
      : workspaceBatches,
  ]),
);
const rank = (b) => (depsByDir.has(b) ? level.get(b) : Infinity);
const ordered = [...batches].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

const reportOf = (b) => join(reports, `${b.replaceAll('/', '_')}.json`);
const mtime = (b) => (existsSync(reportOf(b)) ? statSync(reportOf(b)).mtimeMs : -1);
const pending = new Set();
for (const b of ordered) {
  const fresh =
    resume && mtime(b) >= 0 && depsOf.get(b).every((d) => !pending.has(d) && mtime(d) <= mtime(b));
  if (!fresh) {
    pending.add(b);
  }
}
const bigTotal = [...pending].filter((b) => depsByDir.has(b)).length;
console.log(
  `${new Date().toTimeString().slice(0, 8)} 待跑 ${pending.size} 批（workspace 包 ${bigTotal} 批），并行 ${jobs}`,
);

const running = new Map();
const done = new Set(batches.filter((b) => !pending.has(b)));
let failed = false;
let bigDone = 0;
const runningElsewhere = (b) => {
  try {
    execFileSync('pgrep', ['-f', `format.sh --batch ${b}$`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const finish = (b, code) => {
  if (!running.has(b)) {
    return;
  } // error 之后还可能再来 exit
  running.delete(b);
  pending.delete(b);
  if (code === 0) {
    done.add(b);
  } else {
    failed = true;
  }
  if (depsByDir.has(b)) {
    console.log(`  workspace 包进度 ${(bigDone += 1)}/${bigTotal}`);
  }
  tick();
};
function tick() {
  if (failed) {
    if (running.size === 0) {
      process.exit(1);
    }
    return;
  }
  if (pending.size === 0 && running.size === 0) {
    process.exit(0);
  }
  for (const b of ordered) {
    if (running.size >= jobs) {
      break;
    }
    if (!pending.has(b) || running.has(b) || !depsOf.get(b).every((d) => done.has(d))) {
      continue;
    }
    if (runningElsewhere(b)) {
      console.log(`${new Date().toTimeString().slice(0, 8)} ${b} 已有进程在跑，等它结束`);
      running.set(b, 'adopted');
      const wait = setInterval(() => {
        if (runningElsewhere(b)) {
          return;
        }
        clearInterval(wait);
        finish(b, existsSync(reportOf(b)) ? 0 : 1);
      }, 5000);
      continue;
    }
    const child = spawn(batchCommand, ['--batch', b], { stdio: 'inherit' });
    running.set(b, child);
    child.on('error', (error) => {
      console.error(`${b} 启动失败：${error.message}`);
      finish(b, 1);
    });
    child.on('exit', (code) => finish(b, code));
  }
}
tick();
