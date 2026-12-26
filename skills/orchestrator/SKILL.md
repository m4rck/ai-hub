---
name: orchestrator
description: Orquestador de proyectos y sesiones de IA. Úsala cuando el usuario pregunte qué tiene en marcha, dónde está un proyecto, quiera retomar una tarea, abrir una tarea nueva en otro repo, o cerrar/actualizar el estado de un proyecto.
---

# Orquestador (OpenCode + Basic Memory)

Fuente de verdad: Basic Memory, proyecto `ai-hub`.
- `index` (`index.md`): tabla con todos los proyectos (nombre, ruta, estado).
- `projects/<nombre>`: nota por proyecto (ruta, repo, stack, comandos, Estado, Pendiente, Decisiones, Sesiones).

## Operaciones

### "¿Qué tengo en marcha?"
1. Lee `index` y las notas de los proyectos activos.
2. Ejecuta `~/git/src/github.com/ai-workspace-hub/scripts/sessions.sh` para ver las sesiones recientes de OpenCode por proyecto.
3. Resume: proyecto, estado, pendiente, última sesión (id y fecha).

### "¿Dónde está X?"
Busca en memoria (`bm_search`) antes de buscar en disco. Si lo encuentras en disco y no estaba, regístralo.

### Registrar un proyecto
1. Crea `projects/<nombre>` a partir de `projects/_template` (ruta absoluta, repo remoto, stack, comandos clave).
2. Añade la fila al `index`.

### Retomar una tarea
1. Lee la nota del proyecto (Estado/Pendiente y sección Sesiones).
2. Indica al usuario cómo continuar: `cd <ruta> && opencode -s <session_id>`
   (o `opencode -c` para la última sesión del directorio).
3. Si debe continuar en esta misma sesión, muévela con `tools.opencode.session.move({ directory: "<ruta>" })`.

### Nueva tarea en otro repo
- En paralelo y aislada: `tools.opencode.worktree_create({ name })` desde el repo y trabaja ahí, o lanza
  `cd <ruta> && opencode run --title "<título>" -w <nombre> "<instrucción>"` en background.
- Delegada: usa un subagente con todo el contexto de la nota del proyecto.
- Registra en la nota: sesión/worktree creado, rama y objetivo.

### Cerrar o pausar
Actualiza la nota: **Estado** (fecha + resumen), **Pendiente**, **Decisiones**, y en **Sesiones** el id de la sesión.
Actualiza la columna Estado del `index`.

## Reglas
- Nunca hagas merge, push ni borres worktrees sin confirmación.
- Fechas en formato AAAA-MM-DD.
- Notas cortas y accionables; nada de secretos.
