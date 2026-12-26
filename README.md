# AI Workspace Hub (PoC)

Centraliza proyectos, tareas y contexto de IA entre OpenCode, Copilot CLI y VS Code.

- **Vibe Kanban**: tablero de tareas; cada tarea = repo + worktree + agente.
- **Basic Memory (MCP)**: memoria compartida en Markdown (`memory/`), versionada en este repo.

## Estructura

```
config/        Snippets MCP para OpenCode, Copilot CLI y VS Code
instructions/  Reglas globales para los agentes (leer/actualizar memoria)
memory/        Proyecto de Basic Memory (notas por proyecto, versionadas)
scripts/       setup, arranque de Vibe Kanban (puerto 3333) y comprobaciones
skills/        Manual para la IA (skill vibe-kanban, enlazada en ~/.config/opencode/skills)
```

## Uso

```sh
./scripts/setup.sh          # registra memoria + configura MCP (hace backup de configs)
./scripts/start-kanban.sh   # abre Vibe Kanban en http://localhost:3333
./scripts/configure-kanban.sh # usa el OpenCode instalado como agente
./scripts/doctor.sh         # verifica la instalación
```

Después: añade cada repo como proyecto en Vibe Kanban y crea su nota con
`cp memory/projects/_template.md memory/projects/<proyecto>.md`.

## Flujo

1. Crea/lanza tareas desde Vibe Kanban (worktree aislado por tarea).
2. El agente consulta la nota del proyecto vía MCP al empezar y la actualiza al terminar.
3. Haz commit de `memory/` para respaldar el contexto.
