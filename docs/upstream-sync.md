# 上游同步（upstream-sync）

> 关联：`PROJECT.md` §4.3、实现文档 §9.3、决策 D-008。
> 禁止直接 `git merge` 上游仓库：目录结构与宿主契约已变，必须人工移植。

## 基线

| 项 | 值 | 采集时间 |
|---|---|---|
| 仓库 | `magpie-community/plugins`（`packages/trae`） | 2026-12-06 |
| 版本 | v0.2.65 | 2026-12-06 |
| 提交 | `4f57605344c812f104e42cb4e525ad883a22be8f` | 2026-12-06 |
| 协议文件 | `index.mjs` 5,375 行 / 285,723 字节（去掉本地头后 SHA-256 与上游一致） | 2026-12-06 |
| 测试 | 31 个 `*.test.mjs`，运行时报 405 用例（静态 `test(` 369 处，差额为循环动态生成），全部通过 | 2026-12-06 |

## 巡检流程（每周或发版前）

1. 拉取上游元数据（不检出全部）：

   ```powershell
   git ls-remote https://github.com/magpie-community/plugins.git refs/heads/main
   ```

2. 与基线提交比较 `packages/trae` 的提交列表：

   ```powershell
   git clone --filter=blob:none --no-checkout https://github.com/magpie-community/plugins.git <tmp>
   cd <tmp>; git sparse-checkout set packages/trae scripts
   git log --oneline 4f57605..origin/main -- packages/trae
   ```

3. 逐条判断影响面：`sites / auth / login / chat / stream / tools / models / usage / checkin`。
4. 仅当触及 `protocol/*` 时执行移植：
   - 重新复制文件（保留本地文件头）；
   - 按字节校验正文（去头 SHA-256 与上游一致）；
   - 跑 `npm run test:protocol`，要求 0 fail；
   - 跑真实账号冒烟（有条件时）。
5. 在本文件「移植日志」追加一行：日期、上游 commit、影响、处理方式、回归结果。

## 移植日志

| 日期 | 上游 commit | 版本 | 影响 | 处理 | 回归 |
|---|---|---|---|---|---|
| 2026-12-06 | `4f57605` | v0.2.65 | 初始 vendor（含 31 测试文件） | 整文件复制 + 文件头；正文 SHA-256 校验一致 | 405/405 通过 |

## 已知上游噪声

- 上游约每日变更；`packages/trae` 三天四版属常态（详见可行性报告 §3.1）。
- 上游测试数随版本增长（0.2.65 运行时 405 用例；实现文档记载的 367 为更早版本口径）。
