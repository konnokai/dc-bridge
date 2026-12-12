// DSH 工具名清单扫描器：从**已安装的 DSH 包/插件**里抽取真实注册的工具名，
// 与指定守卫的 restrict 名单对账（默认 dc-tool-restrict）。
//
// 为什么要有这个脚本（而不是把清单抄死在注释里）
// ----------------------------------------------
// `tools.restrict({ deny: [name] })` 对**不存在的工具名会抛错**，而守卫是逐个
// try/catch 的 ⇒ 拼错/过期的名字 = 静默 no-op，安全边界无声地少一层。
// 反过来，DSH 每个版本都会新增工具，守卫漏掉新名字 = 该隐藏的能力留在
// 仿真会话的 schema 里。两类漂移都只能靠「拿安装包重新对账」发现。
//
// 抽取逻辑在 scripts/dsh-tool-names.mjs（唯一实现，测试与扫描器共用）；
// 本文件只是 CLI：打印、分类、给退出码。
//
// 本脚本是**只读**的：不改任何文件。
//
// 用法：
//   node scripts/scan-dsh-tool-names.mjs            # 对账并打印全部候选
//   node scripts/scan-dsh-tool-names.mjs --missing  # 只打印值得补进守卫的名字
//   node scripts/scan-dsh-tool-names.mjs --guard plugins/dc-agent-presets/dc-tool-restrict.mjs
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  collectDshToolNames, dshPackagesDir, DANGER_TOOL_RE, SAFE_MODEL_TOOLS, TOOL_NAME_RE,
} from './dsh-tool-names.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { names, packages } = collectDshToolNames();
const guardArg = process.argv.indexOf('--guard');
const guardValue = guardArg >= 0 ? process.argv[guardArg + 1] : undefined;
if (guardArg >= 0 && (guardValue === undefined || guardValue.startsWith('--'))) {
  console.error('❌ --guard 需要一个模块路径');
  process.exit(2);
}
const guardPath = guardValue
  ? path.resolve(ROOT, guardValue)
  : path.join(ROOT, 'plugins', 'dc-agent-presets', 'dc-tool-restrict.mjs');
const guard = await import(pathToFileURL(guardPath).href);
if (!Array.isArray(guard.RESTRICTED_TOOL_NAMES) || guard.RESTRICTED_TOOL_NAMES.length === 0) {
  console.error(`❌ ${path.relative(ROOT, guardPath)} 没有导出 RESTRICTED_TOOL_NAMES`);
  process.exit(2);
}
const guarded = new Set(guard.RESTRICTED_TOOL_NAMES);
// 0.2.1 起 Codex / Claude Code 改為按需安裝的可選外掛：這組名字預設掃不到，
// 不能算「拼錯假名」（裝上組合包後它們就回來了）。舊版本才註冊的名字同理；
// DSH_0_3_0_TOOL_NAMES 是 0.3.0 才註冊（掃 0.2.2 時缺席），LEGACY_0_2_2_TOOL_NAMES
// 是 0.3.0 已移除（掃 0.3.0 時缺席），兩版對賬時都不算假名。
const optional = new Set([
  ...(guard.OPTIONAL_BUNDLE_TOOL_NAMES ?? []),
  ...(guard.LEGACY_0_2_1_TOOL_NAMES ?? []),
  ...(guard.DSH_0_3_0_TOOL_NAMES ?? []),
  ...(guard.LEGACY_0_2_2_TOOL_NAMES ?? []),
]);

const sorted = [...names.keys()].sort();
const onlyFlag = process.argv.includes('--missing');

console.log(`DSH 包目录：${dshPackagesDir()}`);
console.log(`扫描包数：${packages.length}；抽到工具名候选：${sorted.length}`);
console.log(`守卫：${path.relative(ROOT, guardPath)}\n`);

/** ① 守卫名单里的名字必须真实存在，否则 restrict 抛错被吞、限制静默失效。 */
const fabricated = [...guarded]
  .filter((n) => TOOL_NAME_RE.test(n) && !n.startsWith('dev_') && !optional.has(n) && !names.has(n));
console.log('=== ① 守卫名单里、但安装包中找不到的名字（restrict 会抛错并静默失效） ===');
console.log(fabricated.length ? fabricated.map((n) => `  ${n}`).join('\n') : '  (无)');
if (optional.size) {
  console.log(`  （另：${[...optional].join(', ')} 属于按需安装或旧版本才有的名字，默认扫不到但仍在名单里）`);
}

/** ② 安装包里有、守卫没覆盖的危险语义名字（可能是新版本新增的能力）。 */
const missing = sorted.filter((n) => DANGER_TOOL_RE.test(n) && !guarded.has(n) && !SAFE_MODEL_TOOLS.has(n));
console.log('\n=== ② 安装包里有、守卫名单里没有的「危险语义」名字（可能漏隐藏） ===');
console.log(missing.length ? missing.map((n) => `  ${n}  ← ${[...names.get(n)].join(', ')}`).join('\n') : '  (无)');

if (!onlyFlag) {
  console.log('\n=== ③ 全部候选名字（含来源包） ===');
  for (const n of sorted) {
    console.log(`  ${guarded.has(n) ? '[在名单]' : '[      ]'} ${n}  ← ${[...names.get(n)].join(', ')}`);
  }
}

console.log(`\n守卫名单 ${guarded.size} 个名字；其中悬空（假名）${fabricated.length} 个；候选里未覆盖的危险名 ${missing.length} 个。`);
process.exitCode = (fabricated.length === 0 && missing.length === 0) ? 0 : 1;
