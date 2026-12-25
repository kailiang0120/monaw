<p align="center">
  <img src="frontend/src/assets/Logo.png" alt="Monaw Agent logo" width="128" />
</p>

<h1 align="center">Monaw Agent</h1>

<p align="center">
  <strong>A Windows assistant for files, browsers, and desktop workflows.</strong><br />
  Work on projects in chat, automate Windows apps, or try local inventory comparisons in the v1.3 beta.<br />
  Open source. Local storage. Your choice of model.
</p>

<p align="center">
  <a href="docs/installation.md"><img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Platform: Windows 10 and 11" /></a>
  <a href="#technology-stack"><img src="https://img.shields.io/badge/Electron-47848F?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Built with Electron" /></a>
  <a href="#technology-stack"><img src="https://img.shields.io/badge/React-20232A?style=flat-square&amp;logo=react&amp;logoColor=61DAFB" alt="Built with React" /></a>
  <a href="backend/.python-version"><img src="https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&amp;logo=python&amp;logoColor=white" alt="Python 3.11" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-689F38?style=flat-square" alt="License: Apache 2.0" /></a>
</p>

<p align="center">
  <a href="https://github.com/kailiang0120/monaw/releases/tag/v1.2.2"><strong>Windows stable · v1.2.2</strong></a> &middot;
  <a href="https://github.com/kailiang0120/monaw/releases/tag/v1.3.0-beta.1"><strong>Windows beta · v1.3.0-beta.1</strong></a> &middot;
  <a href="#getting-started">Getting started</a> &middot;
  <a href="#documentation">Documentation</a> &middot;
  <a href="#development">Development</a> &middot;
  <a href="https://github.com/kailiang0120/monaw/issues">Report an issue</a>
</p>

## Install for Windows

Choose a build for **Windows 10 or 11 (x64)**. Both installers include the backend. You can run Monaw without installing Python, Node.js, or Git.

| Build | Download | What's included |
| --- | --- | --- |
| Stable **v1.2.2** | [Windows installer under Assets](https://github.com/kailiang0120/monaw/releases/tag/v1.2.2) | Chat, browser and Windows automation, desktop playbooks, and scheduled tasks. [Stable notes](docs/v1.2.2-release-notes.md) |
| Prerelease **v1.3.0-beta.1** | [Download the x64 beta installer (.exe)](https://github.com/kailiang0120/monaw/releases/download/v1.3.0-beta.1/Monaw-Setup-1.3.0-beta.1-x64.exe) | Adds inventory comparisons and reusable report workflows. [Beta release and checksum](https://github.com/kailiang0120/monaw/releases/tag/v1.3.0-beta.1) · [Beta notes](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/v1.3.0-beta.1-release-notes.md) |

**Install the beta manually.** The in-app updater checks for stable releases. Both builds share the same local profile by default. Close Monaw and [back up your data and workspaces](docs/installation.md#backup-before-changing-versions) before switching versions. The installers are unsigned. [Check the SHA-256 checksum](docs/installation.md#install) on the matching release page before running the file.

## Compare inventory reports in the v1.3 beta

Find items your shop still lists as available when the warehouse has run out. Monaw compares two local CSV or XLSX exports by SKU and location, shows the original rows, and flags uncertain matches for review. It leaves the input files and store inventory unchanged. No model key, store login, or browser extension is required.

1. In a new chat, open **Compare reports**. Keep **Two-day sample** and **Day 1** selected, then click **Compare reports**.
2. Expand **PEN-04**. The shop lists eight units while the warehouse has zero. For **TEA-06**, enter `6` units per case and choose **Remember rule**.
3. Choose **Save as workflow** and save the first version. Select **Run day 2** to see **PEN-04** recover, **LIN-02** run out, and the saved conversion apply to three cases.

Switch to **Local files** to try your own exports. **Verified CSV** means Monaw checked the saved file against the calculated result. Review any unresolved rows before acting on it. After verifying two distinct business dates with the same configuration, you can schedule that workflow version.

[Report walkthrough, export history, and Undo](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/report-workflows.md) · [Two-day practice files and pilot guide (中文)](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/pilots/monaw-v1.3/README.md)

## Background workflows and playbooks

Monaw can open an unfocused Chrome window for a task. In an active browser task, choose **Preview** in the reply to see a read-only view of the background page. Collapse it to stop refreshing.

In Windows apps, Monaw reads the UI Automation control tree first so it can use controls without moving the pointer. It takes a window screenshot when no usable controls are available or visual detail is needed. After a successful run, open **More reply actions** to check whether the steps can be saved as a playbook.

<details>
<summary>Watch the background Chrome preview demo</summary>

![An isolated browser editor beside a Monaw reply with the browser preview expanded](docs/assets/phantom-demo.gif)

The demo replays frames from an isolated Chromium session in a sample Monaw reply while a script types in a separate window. It illustrates browser preview. The inventory workflow above reads local files directly.

Recreate the demo with `uv run --project backend python scripts/capture-phantom-demo.py` after installing the frontend dependencies and the Playwright Chromium browser. See [browser automation](docs/browser-automation.md) and [desktop playbooks](docs/computer-use.md#desktop-playbooks) for setup and supported actions.

</details>

## What you can do

| Capability | What it means for you |
| --- | --- |
| **Keep Monaw nearby** | Open the [mascot companion](docs/companion.md) from the app bar for compact chat and on-demand screen help. |
| **Work with files and code** | Read and edit project files, run shell commands, and give each conversation its own workspace and `AGENTS.md` instructions. Review Git-tracked changes and Undo from the [Changes page](docs/file-changes.md). |
| **Use your browser and desktop** | Automate Chrome through the Monaw extension and interact with Windows apps. [Browser automation](docs/browser-automation.md) · [Computer use](docs/computer-use.md) |
| **Choose your model** | Connect an OpenAI API key, sign in with your ChatGPT account, or use a Google Gemini API key. Switch providers and models from the chat composer. |
| **Keep context across tasks** | Save global preferences and workspace memory, and steer or stop an active task. [Memory guide](docs/memory.md) |
| **Connect and automate** | Add MCP tools, schedule tasks, and optionally send tasks through Telegram. [MCP](docs/mcp.md) · [Scheduling](docs/scheduling.md) · [Telegram](docs/telegram.md) |
| **Control how actions run** | Choose Default, Full Access, Auto Review, or Custom permissions, with separate sandbox settings. [Permissions](docs/permissions.md) · [Sandboxing](docs/sandboxing.md) |

Monaw stores chat history, settings, memory, and artifacts locally. Model requests go to your selected provider. Browser automation needs Google Chrome **125+**. Docker Desktop is optional for isolated shell execution.

## Getting started

Open **Monaw** from the Windows Start menu. For the [beta inventory sample](#compare-inventory-reports-in-the-v13-beta), you can skip model setup. For AI chat, follow the steps below.

### 1. Connect a model

Open **Settings > Connections** and choose how you want to connect. Then select the provider, model, and reasoning effort in the chat composer.

| Connection | Setup |
| --- | --- |
| **ChatGPT account** | Choose **Continue with ChatGPT** and complete sign-in. Uses your ChatGPT plan, separately from API-key billing. |
| **OpenAI API** | Save your OpenAI API key. Uses your OpenAI API account. |
| **Google Gemini API** | Save your Google API key. Uses your Google API account. |
| **Local models** | Connect Ollama, LM Studio, llama.cpp, or another OpenAI-compatible server on your computer. See [local models](docs/local-models.md). |

Configure connections in the app; no `.env` editing is required. Voice input needs an OpenAI or Google API key, even when chat uses a ChatGPT account.

### 2. Choose a workspace and permissions

In a **new chat**, click **Default workspace** above the message box to choose the folder Monaw should work in. The selector is hidden after the chat starts; create a new chat to choose another folder. Choose **Default**, **Full Access**, **Auto Review**, or **Custom** permissions in Settings or the composer. See [permissions](docs/permissions.md) for how approvals work; sandbox settings are configured separately.

### 3. Try a first task

Use **Get started** in a new chat to check your connection, workspace, and permissions. Try a request such as:

> Look through this workspace and summarize what the project does without changing any files.

While Monaw works, press **Enter** to steer the current task or **Tab** to queue a message. The send button changes to **Pause**, then **Continue** when paused. You can still stop the run. When **Needs your input** appears, reply to continue in the same task. Complete sign-in directly in Chrome and choose **Done in Chrome**.

To use a connected app, type `/`, select the app's row, and enter your task beside its connector chip. Manage connections under **Settings > Tools > Connectors**. For browser tasks, set up the Monaw Chrome extension under **Settings > Browser**.

### Optional integrations

| Service | Used for | Configuration |
| --- | --- | --- |
| **Tavily API** | Web search. | Tavily API key in Settings > Connections. |
| **Keenable API** (optional) | Web search when no Tavily key is set. Tavily stays first. | Keenable API key in Settings > Connections > Web search, or `KEENABLE_API_KEY` environment variable / `.env`. Keenable logs search requests under its default data policy; see [data and privacy](https://docs.keenable.ai/data-privacy). |
| **Telegram Bot API** | Remote task input and results. | Bot token and allowed users/chats in Settings. |
| **MCP servers** | Additional local or remote tools. | Settings > Tools > MCP; supports stdio and Streamable HTTP. |

Browser profiles and allowed domains are configured under **Settings > Browser**. See the [documentation](#documentation) for memory, scheduling, Telegram, and other workflows.

## Workspaces, Memory, and Local Data

Each conversation can use its own project folder, selected before its first message. Chats without a selected project work directly in `Documents\monaw\YYYY-MM-DD` (using your Windows Documents location, including redirection). Chats created on the same local date share that working folder and appear under **Default workspace**. The saved workspace determines relative file paths, command locations, and project `AGENTS.md` instructions. Existing chats keep their saved workspace and files. Chat history stays in `.monaw\runtime\agent.db`.

Memory has two scopes: **global** for your preferences and **workspace** for project context. Turn it on or off and search what is saved under **Settings > Identity**; ask Monaw in chat to change or forget something. See the [memory guide](docs/memory.md).

Your data lives under `%USERPROFILE%\.monaw` by default, separately from the installed app. This includes conversations, settings, memory, logs, and artifacts. Saved provider keys and the Telegram token are encrypted using Windows data protection. Your Chrome profile stays in Chrome's own folder.

Use **Settings > Storage** to inspect and manage local data. See [operations](docs/operations.md) for backups, data-folder overrides, retention, and security details.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Windows warns about the installer | The installer is unsigned. Check the release checksum and follow the [installation guide](docs/installation.md#install). |
| **Compare reports** is missing | Check **Settings > About**. The feature requires the [v1.3 beta](#install-for-windows). Open a new chat or go to **Playbooks > Report workflows**. |
| The installed app does not start | Check `%USERPROFILE%\.monaw\runtime\backend.log` and the [startup troubleshooting guide](docs/installation.md#if-monaw-does-not-start). |
| Browser automation cannot connect | Check the extension status in **Settings > Browser** and that it is enabled at `chrome://extensions`. See [browser automation](docs/browser-automation.md). |
| You need to report a problem | Prepare a report under **Settings > Activity log > Support report**. Review it for sensitive data before attaching it to a [GitHub issue](https://github.com/kailiang0120/monaw/issues). |

For source setup and launcher errors, see [development troubleshooting](#development-troubleshooting).

<a id="setup-and-start"></a>

## Development

Run from source to change Monaw or try work that has not shipped in a release. The installed Windows app opens directly from the Start menu; the batch files below belong to a source checkout.

The detailed [Windows source setup and startup guide](docs/source-setup.md) covers every script stage, manual installation, daily use, code updates, custom paths and ports, logs, and failure recovery.

### Set up the source checkout

You need Windows 10 or 11, **Git**, and an internet connection. [setup.bat](setup.bat) can install missing **uv** and a supported **Node.js LTS** through Windows Package Manager (`winget`); uv installs the pinned **Python 3.11** runtime. If `winget` is unavailable, install uv and Node.js manually first.

```powershell
git clone https://github.com/kailiang0120/monaw.git
cd monaw
.\setup.bat
```

To use the exact beta source in a fresh checkout, replace the clone command above with `git clone --branch v1.3.0-beta.1 https://github.com/kailiang0120/monaw.git`. This checks out the release tag. The source app shares the installed app's profile by default. [Back up your data](docs/installation.md#backup-before-changing-versions) before switching versions.

When setup completes, launch the development app.

```powershell
.\start.bat
```

| Script | When to use it | What it does |
| --- | --- | --- |
| [setup.bat](setup.bat) | First setup, or after dependencies change. | Closes running Monaw processes from this checkout, checks prerequisites, syncs `backend/.venv` from `uv.lock`, runs `npm ci`, and verifies the Electron executable. Shows command output live and records a setup log. |
| [start.bat](start.bat) | Each time you run the source checkout. | Checks dependencies and configuration, starts Vite and Electron, waits for the local backend to be ready, and exits after successful startup. |

Supported Node.js versions are **20.19+ within 20.x**, **22.13+ within 22.x**, and **24.x**, with npm. Setup and launch enforce the policy in [frontend/package.json](frontend/package.json).

### Checks and packaging

Run backend and frontend checks together from the repository root:

```powershell
.\scripts\verify.ps1
```

Build the Windows installer:

```powershell
.\scripts\package-windows.ps1
```

The installer is written to `frontend/release/Monaw-Setup-<version>-x64.exe`. See [packaging](docs/packaging.md) for build options and release checks.

For manual dependency setup and launcher recovery, see the [source setup guide](docs/source-setup.md). For separate frontend/backend commands and the module map, see the [development guide](docs/development.md).

### Development troubleshooting

| Problem | What to check |
| --- | --- |
| Setup fails | `%USERPROFILE%\.monaw\runtime\setup\setup.log`; confirm Git and winget are available, or install uv and Node.js manually. |
| Source app does not open | Run `setup.bat` again if dependencies changed; check `runtime\launcher\vite.log` and `runtime\launcher\electron.log` under the Monaw data folder. |
| Backend dependencies are missing | Run `uv sync --locked` inside `backend`; check `runtime\backend.log` under the Monaw data folder. |
| Node engine or frontend dependency errors | Install a supported Node.js version, then run `npm ci` inside `frontend`. |
| A development port is occupied | Check Vite port `5275` and backend port `8435`; the launcher reports conflicts. |

For a custom uv installation, set `AGENT_UV_PATH` to the full path of `uv.exe` before launching from source.

## Technology Stack

| Layer | Technologies and role |
| --- | --- |
| Desktop | **Electron** hosts the application, manages the backend, and provides a restricted preload/IPC bridge. |
| Interface | **React 18**, **TypeScript**, **Vite**, and **Tailwind CSS** provide chat, settings, workspace selection, and task controls. |
| Backend | **Python 3.11**, **FastAPI**, **Uvicorn**, and **Pydantic** implement the local HTTP API, validation, and streamed events. |
| Inventory reports (v1.3 beta) | Python's **csv** module and **openpyxl** read local exports. The backend applies saved rules and verifies the output without a model call. |
| Agent orchestration | A **custom Python runtime and turn loop** assemble prompts, call models, authorize actions, execute tools, and process observations. Skills and the tool registry expose capabilities to the model. |
| Model clients | **OpenAI Python SDK** (with an API key or a ChatGPT sign-in) and **Google GenAI SDK** provide the model connection routes. |
| Browser and desktop automation | The **Monaw Chrome extension** controls the user's Chrome profile; **Scrapling** fetches pages. **pywinauto**, **pywin32**, and **mss** support Windows controls and screenshots. |
| Tool integrations | The **MCP Python SDK** connects built-in and user-configured MCP servers. |
| Storage and credentials | **SQLite** stores conversations, runs, and app state. **Markdown** stores global and workspace memory. Electron **safeStorage** encrypts saved provider keys and the Telegram token using the OS. |
| Dependencies and tests | **uv** manages Python and its lockfile; **npm** manages the frontend. Checks use **pytest**, **Vitest**, Node's test runner, and TypeScript. |

## Architecture

Monaw has an Electron desktop frontend and a local Python backend. Electron manages the backend process, session authentication, and encrypted credentials. The React UI sends HTTP requests to FastAPI and receives progress, tool activity, and responses through Server-Sent Events (SSE).

<details>
<summary>Explore the system architecture and agent runtime</summary>

### System Architecture

```mermaid
%%{init: {"theme": "base", "fontFamily": "Arial", "themeVariables": {"fontSize": "16px", "primaryTextColor": "#172c40", "lineColor": "#64748b", "edgeLabelBackground": "#ffffff", "clusterBkg": "#f8fafc", "clusterBorder": "#cbd5e1"}, "flowchart": {"curve": "basis", "nodeSpacing": 28, "rankSpacing": 55, "padding": 18}}}%%
flowchart TB
  accTitle: Monaw system architecture
  accDescr: Electron manages a local FastAPI backend. The shared agent runtime uses context management, permission-controlled skills, MCP tools and local persistence. Configured model providers, web services and Telegram are external connections.

  subgraph PC["WINDOWS PC / LOCAL APPLICATION"]
    direction TB
    subgraph DESKTOP["DESKTOP EXPERIENCE"]
      direction LR
      UI("<b>React + TypeScript</b><br/>Chat / attachments / steering<br/>Settings / schedules / workspaces")
      MAIN("<b>Electron main + preload</b><br/>Backend lifecycle / session tokens<br/>OS-encrypted credential vault")
      UI <-->|IPC| MAIN
    end

    subgraph BACKEND["PYTHON BACKEND / SHARED CONTROL PLANE"]
      direction TB
      API("<b>FastAPI</b><br/>Authenticated localhost API<br/>HTTP requests + SSE events")
      RUN("<b>Agent runtime</b><br/>Turn loop / model client / run state<br/>Conversation workspace + AGENTS.md")
      CONTEXT("<b>Memory + context</b><br/>History / retrieval / compaction<br/>Live context-budget management")
      GATE("<b>Execution controls</b><br/>Permissions / approvals<br/>Access grants / tool policies")
      REGISTRY("<b>Skill + tool registry</b><br/>Built-in and user skills<br/>Tool discovery + reflected MCP schemas")
      JOBS("<b>Task scheduler</b><br/>Recurring + one-time runs")
      TG("<b>Telegram bridge</b><br/>Optional remote task entry")
      STORE[("<b>Local Monaw data</b><br/>SQLite conversations / runs / traces<br/>Settings / Markdown memory / artifacts")]

      API --> RUN
      JOBS --> RUN
      TG --> RUN
      RUN <--> CONTEXT
      RUN -->|Requested actions| GATE
      GATE -->|Authorized calls| REGISTRY
    end

    subgraph TOOLS["EXECUTION / AUTOMATION"]
      direction LR
      FILES("<b>Files + shell</b><br/>Selected project workspace<br/>Shell sandbox / optional Docker")
      APPS("<b>Windows computer use</b><br/>UI Automation first<br/>Screenshot fallback")
      MCP("<b>MCP bridge</b><br/>Built-in browser server<br/>Custom stdio + HTTP servers")
      WEB("<b>Web tools</b><br/>Scrapling page fetch<br/>Tavily search")
      CHROME[("<b>Your Chrome profile</b><br/>Existing logins + bookmarks")]
      MCP -->|Monaw extension| CHROME
    end

    DESKTOP <-->|Authenticated HTTP / SSE| BACKEND
    BACKEND -->|Authorized tool dispatch| TOOLS
    FILES ~~~ APPS ~~~ MCP ~~~ WEB
    CONTEXT <--> STORE
    RUN -.->|History + checkpoints + tool ledger| STORE
    JOBS <--> STORE
  end

  subgraph SERVICES["CONFIGURED EXTERNAL CONNECTIONS"]
    direction LR
    MODELS("<b>Model providers</b><br/>OpenAI API / ChatGPT plan<br/>Google Gemini API<br/>Local OpenAI-compatible server")
    REMOTE("<b>Connected services</b><br/>Websites / search / remote MCP")
    BOT("<b>Telegram Bot API</b><br/>Messages + run results")
  end

  PC <-->|Model and integration requests / responses| SERVICES
  MODELS ~~~ REMOTE ~~~ BOT

  classDef desktop fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a,stroke-width:2px
  classDef agent fill:#172c40,stroke:#172c40,color:#ffffff,stroke-width:2px
  classDef runtime fill:#ecfdf5,stroke:#10b981,color:#064e3b,stroke-width:2px
  classDef tools fill:#f5f3ff,stroke:#8b5cf6,color:#4c1d95,stroke-width:2px
  classDef local fill:#fff7ed,stroke:#f59e0b,color:#78350f,stroke-width:2px
  classDef external fill:#f1f5f9,stroke:#94a3b8,color:#334155,stroke-width:1.5px
  class UI,MAIN desktop
  class RUN agent
  class API,CONTEXT,GATE,REGISTRY,JOBS,TG runtime
  class FILES,APPS,MCP,WEB tools
  class STORE,CHROME local
  class MODELS,REMOTE,BOT external
  style PC fill:#f8fafc,stroke:#cbd5e1,stroke-width:2px
  style DESKTOP fill:#f0f6ff,stroke:#bfdbfe
  style BACKEND fill:#f0fdf8,stroke:#a7f3d0
  style TOOLS fill:#faf7ff,stroke:#ddd6fe
  style SERVICES fill:#f8fafc,stroke:#cbd5e1,stroke-dasharray:6 4
```

Electron handles startup, credentials, and the authentication bridge; the React renderer calls FastAPI directly. Desktop chat, scheduled runs, and Telegram all enter the same agent runtime. Solid arrows show calls or data exchange; dashed arrows show lifecycle and persistence.

### Agent Design

The agent repeats **update context → fit context → call model → authorize → execute → observe**. Observations feed the next iteration. A complete answer exits from the model stage; denied actions return feedback without execution, and pending approvals wait for resolution.

[![Monaw agent loop: a clockwise cycle from working context and budget checks through model calls, authorization, tool execution, and observations. A completed answer exits the loop, pending approvals return to authorization, and denied actions bypass execution.](docs/assets/monaw-agent-loop.png)](docs/assets/monaw-agent-loop.png)

| Alongside the loop | What happens |
| --- | --- |
| **Context and tool discovery** | The runtime combines workspace `AGENTS.md`, skill instructions, history, attachments, and retrieved memory. Tool search can expose deferred schemas for later model calls. |
| **Authorization** | Default, Full Access, Auto Review, and Custom modes determine action handling. Pending approvals or access grants wait for resolution; blocked actions return feedback, and repeated denials can pause the turn. |
| **Execution** | Compatible tool calls can overlap. Workers enforce timeouts, cooperative cancellation, and resource conflict checks. Shell commands use the configured sandbox policy; Chrome automation goes through the Monaw extension on the user's own profile. |
| **User control and recovery** | Steering enters at model or tool boundaries. Stop, exhausted budgets, or failures can end or pause a turn; history, checkpoints, and the tool ledger support recovery. A message may use 5 million model tokens by default (**Settings > Model**): Monaw says so at 80% and pauses at the limit until you continue. |
| **Persistence and observability** | Conversation history, results, run status, usage, latency, and failure evidence are recorded locally. Progress and tool events stream back to the caller. |

See [docs/development.md](docs/development.md) for the module map and implementation details.

</details>

## Documentation

| Topic | Guide |
| --- | --- |
| Release notes | [v1.2.2 stable](docs/v1.2.2-release-notes.md) · [v1.3.0-beta.1](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/v1.3.0-beta.1-release-notes.md) |
| Inventory comparison (v1.3 beta) | [Report workflows](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/report-workflows.md) · [Pilot kit (中文)](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/pilots/monaw-v1.3/README.md) |
| Architecture, modules, and testing | [Development](docs/development.md) |
| Source checkout: setup, startup, updates, and troubleshooting | [Windows source setup](docs/source-setup.md) |
| Browser and Windows automation | [Browser automation](docs/browser-automation.md) / [Computer use](docs/computer-use.md) |
| Memory and workspaces | [Memory](docs/memory.md) |
| Models on your own computer | [Local models](docs/local-models.md) |
| Connected apps and accounts | [GitHub connector](docs/github-connector.md) / [Composio setup](docs/composio.md) / [Connector architecture](docs/connectors.md) |
| Skills, tool integrations, and remote tasks | [Skills and plugins](docs/skills.md) / [MCP](docs/mcp.md) / [Telegram](docs/telegram.md) / [Scheduling](docs/scheduling.md) |
| Action approval and execution isolation | [Permissions](docs/permissions.md) / [Sandboxing](docs/sandboxing.md) |
| Runtime operations and HTTP endpoints | [Operations](docs/operations.md) / [API reference](docs/api.md) |
| Windows installer: install, upgrade, build | [Installation](docs/installation.md) / [Packaging](docs/packaging.md) |
| Planned work | [Roadmap](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/roadmap.md) · [v1.3 实施计划](https://github.com/kailiang0120/monaw/blob/v1.3.0-beta.1/docs/v1.3-implementation-plan.md) |

This repository is intended for cloning, local use, and code review. External contributions are not being accepted yet.

## License

Apache License 2.0. See [LICENSE](LICENSE).
