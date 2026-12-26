# ai-hub

Centraliza proyectos, tareas y contexto de IA entre OpenCode, Copilot CLI y VS Code.

- **OpenCode** como orquestador: sesiones por directorio, worktrees y subagentes, guiado por la skill `orchestrator`.
- **Basic Memory (MCP)**: registro central y memoria compartida en Markdown (`memory/`), versionada en su propio repo git.

## Estructura

```
config/        Snippets MCP para OpenCode, Copilot CLI y VS Code
instructions/  Reglas globales para los agentes (leer/actualizar memoria)
memory/        Repo git aparte (ignorado aquí): proyecto Basic Memory "ai-hub", index.md + una nota por proyecto
scripts/       setup, sessions (sesiones por proyecto) y doctor
skills/        Skill "orchestrator" (enlazada en ~/.config/opencode/skills)
```

## Uso

```sh
./scripts/setup.sh      # registra la memoria, configura MCP y enlaza la skill
./scripts/sessions.sh   # sesiones recientes de OpenCode por proyecto registrado
./scripts/doctor.sh     # verifica la instalación
./scripts/install-autocommit.sh   # commit (y push) automático de memory/ cada 15 min
```

## Flujo

Habla con una sesión de OpenCode:
- "¿Qué tengo en marcha?" → lee el índice, las notas y las sesiones.
- "Retoma lo del deployer" → te da la ruta y la sesión, o mueve la sesión allí.
- "Abre una tarea en X para Y" → crea worktree/sesión y lo registra.
- Al terminar, el agente actualiza la nota del proyecto. `memory/` se commitea solo (launchd) y se sube a su remoto si lo tiene.

## Dashboard

Panel de solo lectura: `node scripts/dashboard.mjs` → http://localhost:4747 (JSON en `/api`).
