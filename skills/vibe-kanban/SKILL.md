---
name: vibe-kanban
description: Orquestar tareas de agentes en Vibe Kanban vía su API REST local (registrar repos, lanzar tareas en worktrees aislados, consultar estado y logs, enviar correcciones, merge/PR). Úsala cuando el usuario pida crear, lanzar, revisar o gestionar tareas/workspaces en Vibe Kanban.
---

# Vibe Kanban: manual de orquestación

Vibe Kanban (VK) corre en local: `http://localhost:${VK_PORT:-3333}`. Todas las respuestas tienen la forma
`{"success": bool, "data": ..., "message": ...}`. Usa `curl -s` y extrae `data` (p. ej. con `node -e` o `jq`).

```sh
VK=http://localhost:${VK_PORT:-3333}/api
curl -s $VK/info          # comprobar que está vivo
```

## Conceptos

- **Repo**: repositorio git registrado en VK (`id`, `path`).
- **Workspace** (= tarea): worktree aislado en una rama `vk/<id>-<nombre>` sobre uno o varios repos.
- **Session**: conversación con un agente dentro de un workspace.
- **Execution process**: cada ejecución del agente (`status`: running | completed | failed | killed).

## Operaciones

### Repos
```sh
curl -s $VK/repos                                   # listar
curl -s -X POST $VK/repos -H 'Content-Type: application/json' \
  -d '{"path":"/ruta/absoluta/al/repo"}'            # registrar (devuelve id)
curl -s $VK/repos/<repo_id>/branches                # ramas
```

### Crear y lanzar una tarea
```sh
curl -s -X POST $VK/workspaces/start -H 'Content-Type: application/json' -d '{
  "name": "Título corto",
  "repos": [{"repo_id": "<repo_id>", "target_branch": "main"}],
  "prompt": "Instrucción completa para el agente",
  "executor_config": {"executor": "OPENCODE"},
  "linked_issue": null
}'
```
Guarda `data.workspace.id`, `data.workspace.branch`, `data.execution_process.id` y `data.execution_process.session_id`.

### Seguimiento
```sh
curl -s $VK/workspaces                              # todas las tareas (container_ref = ruta del worktree)
curl -s $VK/execution-processes/<process_id>        # .status, .exit_code, .completed_at
curl -s $VK/workspaces/<workspace_id>/git/status    # cambios en el worktree
```
Logs completos del agente (JSONL):
`~/Library/Application Support/ai.bloop.vibe-kanban/sessions/*/<session_id>/processes/<process_id>.jsonl`

### Corrección / siguiente mensaje
```sh
curl -s -X POST $VK/sessions/<session_id>/follow-up -H 'Content-Type: application/json' -d '{
  "prompt": "Corrección",
  "executor_config": {"executor": "OPENCODE"},
  "retry_process_id": null, "force_when_dirty": null, "perform_git_reset": null
}'
```

### Parar, integrar, limpiar
```sh
curl -s -X POST $VK/execution-processes/<process_id>/stop
curl -s -X POST $VK/workspaces/<workspace_id>/git/merge
curl -s -X POST $VK/workspaces/<workspace_id>/git/push
curl -s -X POST $VK/workspaces/<workspace_id>/execution/archive
```

### Perfiles de agente
```sh
curl -s $VK/profiles                                # JSON en data.content (string)
curl -s -X PUT $VK/profiles -H 'Content-Type: application/json' --data-binary @profiles.json
```

## Reglas para el orquestador

1. Antes de lanzar: consulta la nota del proyecto en Basic Memory (`ai-hub`) y añade el contexto relevante al `prompt`.
2. Un workspace por tarea; nombres cortos y descriptivos.
3. Tras lanzar, informa al usuario: tarea, rama y `process_id`.
4. Si `status=failed`, lee el log JSONL y reporta la causa antes de reintentar.
5. No hagas merge/push sin confirmación del usuario.
6. Al terminar una tarea, actualiza la nota del proyecto (Estado/Pendiente).

## Problemas conocidos

- VK descarga su propio OpenCode (1.x) incompatible con la BD de OpenCode 2.x: el perfil OPENCODE debe tener
  `"base_command_override": "/opt/homebrew/bin/opencode"` (lo aplica `scripts/configure-kanban.sh`).
- VK 0.1.48 + OpenCode 2.5.1: el agente falla con
  `Timed out waiting for OpenCode server to print listening URL` (cambio de formato de salida). Pendiente de solución.
- La API no está documentada oficialmente; los endpoints se extrajeron del frontend de VK 0.1.48 y pueden cambiar.
