---
name: orchestrator
description: Orchestrator for AI projects and sessions. Use it when the user asks what they have in progress, where a project is, wants to resume a task, open a new task in another repo, or close/update a project's status.
---

# Orchestrator (OpenCode + Basic Memory)

Source of truth: Basic Memory, project `ai-hub`.
- `index` (`index.md`): table with every project (name, path, status).
- `projects/<name>`: one note per project (path, repo, stack, commands, Status, Epics, Pending, Decisions, Sessions).
- A project groups its work as **epic → task → subtask**: `### <epic>` under `## Epics`, tasks as checklist items, subtasks indented two spaces under their task (`[ ]` todo, `[~]` doing, `[x]` done, `[!]` blocked, `[-]` dropped). A task with no epic goes under `## Tasks` (same format). An epic is a collection of related tasks, never a repo, an app or the project.

## Operations

### "What do I have in progress?"
1. Read `index` and the notes of the active projects.
2. Run `~/git/src/github.com/ai-hub/scripts/sessions.sh` to see recent OpenCode sessions per project.
3. Summarise: project, status, pending, last session (id and date).

### "Where is X?"
Search memory (`bm_search`) before searching the disk. If you find it on disk and it was not registered, register it.

### Register a project
1. Create `projects/<name>` from `projects/_template` (absolute path, remote repo, stack, key commands).
2. Add the row to `index`.

### Resume a task
1. Read the project note (Status/Pending and the Sessions section).
2. Tell the user how to continue: `cd <path> && opencode -s <session_id>`
   (or `opencode -c` for the directory's last session).
3. If it should continue in this same session, move it with `tools.opencode.session.move({ directory: "<path>" })`.

### New task in another repo
- Parallel and isolated: `tools.opencode.worktree_create({ name })` from the repo and work there, or launch
  `cd <path> && opencode run --title "<title>" -w <name> "<instruction>"` in the background.
- Delegated: use a subagent with the full context of the project note.
- Record in the note: session/worktree created, branch and goal.

### New task or epic
Add the task as a checklist line under the right epic (create the epic if none fits). Mark it `[~]` when work starts.

### Close or pause
Update the note: **Status** (date + summary), **Pending**, **Decisions**, and the session id under **Sessions**.
Update the Status column of `index`.

## Rules
- Never merge, push or delete worktrees without confirmation.
- Dates as YYYY-MM-DD.
- Notes short, actionable and in English; no secrets.
- Notes hold current state, not a log: fix stale lines, keep the size and Status budget from AGENTS.md.
- Commit messages in English.
