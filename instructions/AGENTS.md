# Memoria compartida (AI Workspace Hub)

Tienes un MCP `basic-memory` (proyecto `ai-hub`): `index` lista los proyectos y hay una nota por proyecto en `projects/`.

## Al empezar (obligatorio, antes de la primera respuesta sobre un proyecto)
- Identifica el proyecto por la ruta actual o por lo que pida el usuario y lee su nota.
- Si no existe: créala a partir de `projects/_template`, añádela al `index` y díselo al usuario en una línea.

## Durante el trabajo (no esperes al final)
Actualiza la nota en cuanto ocurra cualquiera de estos hitos:
- un commit, merge o push;
- una tarea o ticket terminado, o un cambio de progreso;
- una decisión tomada (añádela a **Decisiones**);
- un bloqueo o algo que quede pendiente;
- una sesión nueva o retomada (id y comando para retomarla en **Sesiones**).

Qué actualizar: **Estado** (fecha AAAA-MM-DD + una línea), **Pendiente**, **Decisiones**, **Sesiones**,
y la columna Estado del `index` si cambia. Notas cortas, sin secretos.

## Al cerrar o cambiar de tema
Si el usuario dice "cierra", "lo dejo", "pausa" o cambia de proyecto: deja la nota al día y confirma en una línea qué guardaste.

## Otras reglas
- Si preguntan "¿dónde está X?", consulta la memoria antes de buscar en disco.
- Para gestionar varios proyectos y sesiones, usa la skill `orchestrator`.
