# ai-hub

Centralises projects, tasks and AI context across OpenCode, Copilot CLI and VS Code.

- **OpenCode** as orchestrator: sessions per directory, worktrees and subagents, driven by the `orchestrator` skill.
- **Basic Memory (MCP)**: central registry and shared memory in Markdown (`memory/`), versioned in its own git repo.

## Layout

```
assets/        Dashboard font (Geist, OFL)
config/        MCP snippets for OpenCode, Copilot CLI and VS Code
instructions/  Global rules for the agents (read/update memory)
memory/        Separate git repo (ignored here): Basic Memory project "ai-hub", index.md + one note per project
scripts/       setup, doctor, sessions, dashboard and memory autocommit
skills/        "orchestrator" skill (linked into ~/.config/opencode/skills)
```

## Usage

```sh
./scripts/setup.sh                # registers the memory, configures MCP, links the skill, installs the autocommit
./scripts/sessions.sh             # recent OpenCode sessions per registered project
./scripts/doctor.sh               # checks the installation
./scripts/install-autocommit.sh   # commit (and push) memory/ every 15 min via launchd
./scripts/install-dashboard.sh    # keep the dashboard running (launchd, starts at login, restarts on crash)
node scripts/lint-notes.mjs       # check project notes follow the format the dashboard expects
```

## Workflow

Talk to an OpenCode session:
- "What do I have in progress?" → reads the index, the notes and the sessions.
- "Resume the deployer work" → gives you the path and session, or moves the session there.
- "Open a task in X to do Y" → creates a worktree/session and records it.
- When done, the agent updates the project note. `memory/` is committed automatically (launchd) and pushed to its remote.

A project note can declare where the dashboard reads its data:

```md
- **Progress:** docs/progress/STATUS.md
- **Tasks:** docs/backlog/*.yaml
- **Repos:** web, web-v2, mobile   # multi-repo project: folders under Path
```

Work inside a project is grouped in epics (in the note):

```md
## Epics

### Web v2
- Goal: rebuild the web portal and launch it
- [x] Parity slices S1-S11
- [~] Auth redesign
  - [x] Mockups and design choice
  - [~] User review of the implementation
  - [ ] Push and open PR
- [ ] Launch
```

Hierarchy: epic (`###`) → task (checklist item) → subtask (indented checklist item).
Tasks that belong to no epic go under `## Tasks` with the same format. An epic is a collection of related tasks, not a repo or an app.

Markers: `[ ]` to do, `[~]` in progress, `[x]` done, `[!]` blocked, `[-]` dropped.

## Dashboard

Read-only dashboard at http://localhost:4747 (JSON under `/api`), kept running by launchd (`scripts/install-dashboard.sh`; log `~/Library/Logs/com.ai-hub.dashboard.log`).
Pages: `/` projects, `/p/<project>` project detail, `/p/<project>/t/<id>` task detail.
