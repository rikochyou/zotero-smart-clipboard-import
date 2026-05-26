# Zotero Smart Clipboard Import

[![zotero target version](https://img.shields.io/badge/Zotero-7-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![License](https://img.shields.io/badge/License-AGPL--3.0-orange?style=flat-square)](./LICENSE)

[English](README.md) | [简体中文](doc/README-zhCN.md)

A Zotero 7 plugin that intelligently imports references from your clipboard. Paste raw text — DOIs, URLs, BibTeX entries, or plain-text citations — and get structured Zotero items with metadata from multiple academic sources, with optional LLM fallback parsing.

## Features

- **Smart content detection** — Automatically identifies DOIs, URLs, BibTeX entries, and plain-text citations from clipboard content
- **Batch import** — Splits multi-entry clipboard content intelligently (numbered lists, multiple DOIs, BibTeX blocks, blank-line separated)
- **Multi-source metadata** — Resolves citations via doi.org, Crossref, Semantic Scholar, and OpenAlex in parallel
- **LLM fallback parsing** — When traditional sources fail, uses any OpenAI-compatible API to parse citations into structured metadata
- **Interactive preview** — Review, search, filter, sort, and edit parsed entries in a table before importing
- **Field quality checks** — Automatic validation flags missing titles, suspicious years, incomplete author names, and more
- **Semantic Scholar author import** — Search authors by name or ID and bulk-import all their papers
- **Task persistence** — Batch state survives Zotero restarts; resume interrupted imports from the Task Center
- **Keyboard shortcut** — `Ctrl+Alt+V` to trigger import from anywhere in Zotero

## Installation

Download the latest `.xpi` file from [Releases](https://github.com/rikochyou/zotero-smart-clipboard-import/releases) and install it via Zotero's Tools → Add-ons → "Install Add-on From File...".

## Usage

1. Copy reference text (DOIs, URLs, BibTeX, or citation strings) to your clipboard
2. Press `Ctrl+Alt+V` in Zotero, or click the toolbar button, or right-click a collection → "Paste and Import Reference"
3. Review the parsed entries in the preview table — edit fields, re-parse with different methods, or filter by confidence
4. Select the entries you want and click Import

### LLM Configuration (optional)

Go to Tools → Smart Clipboard Import → Settings to configure:

- **Endpoint** — OpenAI-compatible Chat Completions URL
- **API Key** — Your API key
- **Model** — Model name (default: `gpt-4o-mini`)

Click "Test Connection" to verify your settings.

## Development

### Prerequisites

- [Zotero 7](https://www.zotero.org/support/beta_builds)
- [Node.js LTS](https://nodejs.org/)
- [Git](https://git-scm.com/)

### Setup

```bash
npm install
cp .env.example .env
# Edit .env to set your Zotero binary path and profile
```

### Dev Server

```bash
npm start
```

Starts Zotero with the plugin loaded from the build directory. Source file changes trigger automatic rebuild and reload.

### Build

```bash
npm run build
```

Produces a `.xpi` package in `.scaffold/build/`.

### Release

```bash
npm run release
```

Bumps version, commits, tags, and pushes. GitHub Actions will build and publish the release.

## License

[AGPL-3.0-or-later](./LICENSE)

This project is built with [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit) and [zotero-plugin-scaffold](https://github.com/northword/zotero-plugin-scaffold).

[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)
