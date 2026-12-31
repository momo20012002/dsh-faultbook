# dsh-faultbook

**DeepSeek Harness 的故障手册**：出错时，直接查用户已确认的根因与修复步骤。

![版本：v0.1.1](https://img.shields.io/badge/%E7%89%88%E6%9C%AC-v0.1.1-blue) ![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg) ![DSH 0.3.0-rc.5](https://img.shields.io/badge/DSH-0.3.0--rc.5-4d6bfe)

[修改记录](./CHANGELOG.md) · [许可](./LICENSE)

## 概述

dsh-faultbook 为 AI 排错提供一本故障手册，仅收录用户已确认的结论，每条包含原始报错、根因与修复步骤。同一错误再次出现时，AI 可先查询手册；命中后按其中步骤处理，无需重新阅读日志或重新推理。

- 不预置条目：手册从空开始，由实际遇到并解决的故障逐步积累。
- 条目以原始错误为准；同一故障的多种说法可分行写入同一条目。

## 安装

**方式一：客户端界面安装（推荐）**

左侧边栏 → 插件 → 右上角「添加插件」→ 输入 `dsh-faultbook@latest` → 安装 → 点「立即启用」→ 重启 DSH 并刷新页面。

**方式二：命令行安装**

```sh
dsh plugin --profile web add dsh-faultbook@latest
```

**方式三：从本地目录安装（开发调试用）**

```sh
dsh plugin --profile web add link:/path/to/dsh-faultbook
```

安装完成后，重启 `dsh web` 并刷新页面。`dsh plugin add` 会自动把插件登记到 `dsh.profile.bundles`，无需手动修改。

重启后，右侧栏出现「故障手册」页签，模型侧注册 `faultbook_lookup`、`faultbook_propose`、`faultbook_maintain` 三个工具。首次打开会提示尚未创建手册，点「创建」后建立一本空手册。

| 依赖 | 要求 |
|---|---|
| Node.js | ≥ 24 |
| pnpm | ≥ 10 |
| DeepSeek Harness | 0.3.0-rc.5 |

## 基本用法

- **查询**：让 AI 用 `faultbook_lookup` 查手册，命中即返回根因与修复步骤。
- **提交**：AI 用 `faultbook_propose` 提交的新条目或修改，先进入「待审核建议」；确认后写入手册，也可忽略。
- **补充**：未命中的问法会记入「无结果查询」；双击该问法，在编辑框中补全答案并保存，即成为已确认结论。
- **管理**：面板支持创建、编辑、按字段筛选、批量删除或移入回收站；回收站中的条目可恢复。

## 设置

点击面板右上角的齿轮图标打开设置：

| 设置项 | 说明 |
|---|---|
| 每页显示条数 | 列表每页显示的条目数 |
| 条目数下限 | 默认 30。已确认结论少于该值时，未命中只返回 `warming`（`have`/`need`，如 `0/30`），不返回候选；设为 0 关闭 |
| 自动保存条数 | 待审核建议达到该条数时自动保存为已确认结论（配合待审核建议标题旁的「自动保存」开关） |
| 超长提醒 | 答案超过该字数时提示模型精简（默认 800 字，设为 0 关闭） |
| 挂载方式 | 内置右侧栏 / `dsh-better-sidebar` |

此外，「无结果查询」区块标题行有一个「记录查询」开关；关闭后不再记录未命中的问法。

## 数据

- 手册是一个 SQLite 文件，默认位于 `<工作区>/.dsh-faultbook/faultbook.db`。如需多个项目共用一本，在「更多 → 存储」中把路径指向同一个文件。
- 卸载插件不会删除已有手册；换机器时直接复制 `.db` 文件即可。
- 「更多 → 提交历史」把当前手册保存为一个版本（存放在手册旁的 `history/` 目录），可一键回退。回退前会自动生成 `faultbook.db.bak`，仅在手册无法打开时需手工使用。

## 许可

MIT 许可，见 [`LICENSE`](./LICENSE)。
