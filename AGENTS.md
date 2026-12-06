# AGENTS.md — 项目工作约定

本仓库执行 [`GLOBAL-DEVELOPMENT-DISCIPLINE.md`](GLOBAL-DEVELOPMENT-DISCIPLINE.md)（下称《纪律》）。效力：**用户当次指令 > 《纪律》 > 项目约定**；《纪律》中的「必须 / 禁止」为硬性条款，不因任务大小或工具限制豁免。

## 接手前（硬性）

1. 读 `docs/STATUS.md`、`docs/handoff/` 最近 3 条、相关 `docs/DECISIONS.md`；未读禁止改文件。
2. 记录基线：分支、提交、工作区状态、未决问题。

## 收尾前（硬性）

1. 写 handoff（`docs/handoff/YYYY-MM-DD.md`，12 项必填，按时间追加，禁止改写历史）。
2. 按《纪律》§4 同步 `STATUS / TASKS / VERIFICATION / DECISIONS / RUNBOOK / PROJECT`。
3. 报告「做了什么 / 验证结果 / 还差什么 / 下一步」。
4. 过《纪律》§6 交付前自检。

## 硬约束

- 禁止无 handoff 的操作；禁止把未验证写成已验证；禁止写入密钥、令牌、密码。
- 凭据与日志脱敏；`data/`、`creds/`、`.env`、本机凭据文件一律不入库。
- `engine/src/protocol/` 保持 vendor 原样（含注释与命名），仅在文件头标注来源与版本，便于上游 diff。
- 新增逻辑不得写入 `protocol/*`，一律放 `pool/`、`credentials/`、`http/`。
- 提交信息：`<scope>: <summary>`，scope ∈ `engine|server|web|deploy|docs`。
- 破坏性操作先备份并记录路径；范围扩大先补 handoff 再继续。

## 文档地图

| 文件 | 职责 | 更新时机 |
|---|---|---|
| `docs/PROJECT.md` | 目标、非目标、使用方、约束、成功标准、架构、运行方式 | 立项；目标/范围/架构变化 |
| `docs/STATUS.md` | 阶段、已完成、进行中、阻塞、已知差异、下一步 | 每次操作后 |
| `docs/DECISIONS.md` | 决策编号、背景、候选、结论、影响、复审条件 | 每次决策 |
| `docs/RUNBOOK.md` | 环境、启动、构建、测试、部署、回滚、常见故障 | 流程或命令变化 |
| `docs/VERIFICATION.md` | 验证项、命令、预期、实际、结论 | 每次验证后 |
| `docs/TASKS.md` | 任务、验收标准、阻塞原因 | 每次操作后 |
| `docs/handoff/` | 操作交接日志与快照 | 每次操作 |
</content>
