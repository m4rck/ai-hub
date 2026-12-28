# Shared memory (ai-hub)

You have a `basic-memory` MCP (project `ai-hub`): `index` lists the projects and there is one note per project in `projects/`.

## At the start (mandatory, before the first answer about a project)
- Identify the project from the current path or from what the user asks, and read its note.
- If it does not exist: create it from `projects/_template`, add it to `index`, and tell the user in one line.

## While working (do not wait until the end)
Update the note as soon as any of these milestones happens:
- a commit, merge or push;
- a task or ticket finished, or a change in progress;
- a decision taken (add it to **Decisions**);
- a blocker or something left pending;
- a new or resumed session (id and resume command under **Sessions**).

Work is organised as **epic → task → subtask** (`## Epics` in the note). An epic is a big goal (e.g. "Web v2"),
one `### <epic>` with an optional `- Goal:` line. Tasks are checklist items under it (e.g. "Auth redesign"), and a task's
steps are subtasks indented two spaces under it. Markers: `- [ ]` to do, `- [~]` in progress, `- [x]` done, `- [!]` blocked, `- [-]` dropped.
A task that belongs to no epic goes in `## Tasks` with the same checklist format (and subtasks). Only create an epic
for a real collection of related tasks; never use an epic for a repo, an app or the project itself.
Keep lines short (one line each); put long detail under `## Details`, not in the checklist.
When you start, finish or block a task or subtask, update its checkbox. New piece of work = new task in the right epic (or a new epic).

The dashboard (http://localhost:4747) reads the note, so keep this shape: front matter with `title`, then the fields
`- **Path:**` (absolute or ~ path), optionally `- **Repos:** a, b` (sub-folders of Path for multi-repo projects),
`- **Progress:** <path to STATUS.md>` and `- **Tasks:** <glob of backlog YAML>` (projects with their own backlog), and the
sections `## Status`, `## Epics`, `## Pending`, `## Decisions`, `## Sessions`. Every project note has a row in `index`.
Check the format with `node ~/git/src/github.com/ai-hub/scripts/lint-notes.mjs` after editing notes.

What to update: **Status** (date YYYY-MM-DD + one line), **Pending**, **Decisions**, **Sessions**,
and the Status column of `index` if it changes. Keep notes short, write them in English, no secrets.

## Keep the note current and lean
A note is the current state of the project, not a log; git history (memory autocommit) keeps everything removed.
- When a fact changes, fix or delete every line that now contradicts it (task text, **Details**, **Pending**), not just add a new one.
- No point-in-time snapshots ("as of 21:50: nothing pushed"); state the fact and rewrite it when it changes.
- Do not copy what can be read live (branches, commits, PR state, file contents); keep ids, links and paths.
- Budget: the note under 6 KB; **Status** at most 5 lines (fold older ones into one summary line);
  **Decisions** only those still in force; **Pending** only open items.
- When a task is done, drop its done subtasks. Remove sessions that are superseded or will not be resumed.

## Editing notes with the MCP
`bm_edit` commands: `append`/`prepend` add to the end/start of the whole note and take no `section`;
`replace_section`, `insert_before_section`, `insert_after_section` take `section` (a heading, e.g. "Decisions");
`find_replace` takes `find_text`. To add a line to a section: `bm_read` the section, then `replace_section` with the
section's full new content (or `find_replace` on a nearby line). Never `append` to add to a section.

## When closing or switching topic
If the user says "close", "I'm done", "pause" or switches project: bring the note up to date, apply the lean rules above,
and confirm in one line what you saved.

## Other rules
- Commit messages are always in English.
- If asked "where is X?", check memory before searching the disk.
- To manage several projects and sessions, use the `orchestrator` skill.
