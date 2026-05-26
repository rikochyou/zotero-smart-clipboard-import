# Zotero Smart Clipboard Import

[![zotero target version](https://img.shields.io/badge/Zotero-7-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![License](https://img.shields.io/badge/License-AGPL--3.0-orange?style=flat-square)](./LICENSE)

[English](../README.md) | [简体中文](./README-zhCN.md)

一个 Zotero 7 插件，从剪贴板智能导入参考文献。粘贴原始文本 — DOI、URL、BibTeX 条目或纯文本引文 — 即可通过多个学术数据源获取结构化元数据，并可选择使用 LLM 作为兜底解析。

## 功能特性

- **智能内容检测** — 自动识别剪贴板中的 DOI、URL、BibTeX 条目和纯文本引文
- **批量导入** — 智能拆分多条目剪贴板内容（编号列表、多个 DOI、BibTeX 块、空行分隔）
- **多源元数据** — 并行查询 doi.org、Crossref、Semantic Scholar 和 OpenAlex 解析引文
- **LLM 兜底解析** — 传统数据源无结果时，使用任何 OpenAI 兼容 API 将引文解析为结构化元数据
- **交互式预览** — 导入前在表格中查看、搜索、筛选、排序和编辑解析结果
- **字段质量检查** — 自动验证并标记缺失标题、可疑年份、不完整作者名等问题
- **Semantic Scholar 作者导入** — 按姓名或 ID 搜索作者并批量导入其所有论文
- **任务持久化** — 批处理状态在 Zotero 重启后保留，可从任务中心恢复中断的导入
- **快捷键** — `Ctrl+Alt+V` 在 Zotero 中随时触发导入

## 安装

从 [Releases](https://github.com/rikochyou/zotero-smart-clipboard-import/releases) 下载最新的 `.xpi` 文件，通过 Zotero 的 工具 → 插件 → "从文件安装插件..." 安装。

## 使用方法

1. 将参考文献文本（DOI、URL、BibTeX 或引文字符串）复制到剪贴板
2. 在 Zotero 中按 `Ctrl+Alt+V`，或点击工具栏按钮，或右键点击分类 → "粘贴并导入参考文献"
3. 在预览表格中查看解析结果 — 可编辑字段、切换解析方式重新解析、按置信度筛选
4. 选中需要导入的条目，点击导入

### LLM 配置（可选）

前往 工具 → Smart Clipboard Import → 设置 进行配置：

- **Endpoint** — OpenAI 兼容的 Chat Completions API 地址
- **API Key** — 你的 API 密钥
- **Model** — 模型名称（默认：`gpt-4o-mini`）

点击"测试连接"验证配置。

## 开发

### 环境要求

- [Zotero 7](https://www.zotero.org/support/beta_builds)
- [Node.js LTS](https://nodejs.org/zh-cn/download)
- [Git](https://git-scm.com/)

### 安装依赖

```bash
npm install
cp .env.example .env
# 编辑 .env 设置 Zotero 可执行文件路径和 profile
```

### 开发服务器

```bash
npm start
```

启动 Zotero 并从 build 目录加载插件，源码修改后自动编译和热重载。

### 构建

```bash
npm run build
```

在 `.scaffold/build/` 中生成 `.xpi` 安装包。

### 发布

```bash
npm run release
```

升级版本号、提交、打标签并推送，GitHub Actions 将自动构建并发布。

## 许可协议

[AGPL-3.0-or-later](../LICENSE)

本项目基于 [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) 和 [zotero-plugin-scaffold](https://github.com/northword/zotero-plugin-scaffold) 构建。

[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)
