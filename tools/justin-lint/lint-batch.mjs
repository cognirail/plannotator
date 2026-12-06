// 单批 ESLint：报告按完整配置出，自动修复只放行白名单里的规则。
// 用法：node lint-batch.mjs <报告路径> <文件...>。退出码 0 无 error、1 有 error，其他是配置或运行错误。
// 白名单只收修复前后类型不变的纯语法改写：其余规则的修复会改出类型错误，例如删掉 strict 工程需要的 `!`、
// `a[i]` → `a.at(i)` 多出 undefined、`!!x` → `Boolean(x)` 不再收窄、引入高于包 lib 的 API。
// 改 import 形态的规则也不放：在 verbatimModuleSyntax 的包里，把 import / export 改成 import type / export type 或合并进去
// 会去掉模块求值（副作用 import 消失）。
import { writeFile } from 'node:fs/promises';

const FIXABLE_RULES = new Set([
  'curly',
  'prefer-const',
  'object-shorthand',
  '@typescript-eslint/array-type',
  'import-x/first',
  'import-x/newline-after-import',
  'import-x/order',
  'unicorn/numeric-separators-style',
]);

const [report, ...files] = process.argv.slice(2);
try {
  // 动态 import：ESLint 装不上时也落进下面的 catch，退出码 2 而不是 1。
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({
    overrideConfigFile: new URL('eslint.config.mjs', import.meta.url).pathname,
    fix: (message) => FIXABLE_RULES.has(message.ruleId),
    warnIgnored: false,
  });
  const results = await eslint.lintFiles(files);
  await ESLint.outputFixes(results);
  const formatter = await eslint.loadFormatter('json');
  await writeFile(report, await formatter.format(results));
  // 解析失败的文件（如不在任何 tsconfig 里）没做自动修复，只交给 Prettier；列出来，不当成运行错误。
  const fatal = results
    .filter((result) => result.fatalErrorCount > 0)
    .map((result) => result.filePath);
  if (fatal.length > 0) {
    console.log(`  ${fatal.length} 个文件解析失败，未自动修复：${fatal.join(' ')}`);
  }
  process.exitCode = results.some((result) => result.errorCount > 0) ? 1 : 0;
} catch (error) {
  // 退出码 1 只留给「有 finding」；运行异常用 2，format.sh 据此中止。
  console.error(error);
  process.exitCode = 2;
}
