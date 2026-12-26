#!/usr/bin/env node
// Panel web de solo lectura con los proyectos de memory/index.md.
// Uso: node scripts/dashboard.mjs [puerto]   (por defecto 4747, solo localhost)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEMORY = path.join(ROOT, "memory");
const COPILOT_STATE = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot"), "session-state");
const PORT = Number(process.argv[2] || 4747);
const WORKING_MS = 5 * 60 * 1000;

const home = (p) => p.replace(/^~/, os.homedir());
const run = (cmd, args, cwd) => {
  try { return execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
};

function readIndex() {
  const text = fs.readFileSync(path.join(MEMORY, "index.md"), "utf8");
  return text.split("\n")
    .filter((l) => /^\|/.test(l) && !/^\|\s*(Proyecto|-)/.test(l))
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
    .map(([name, dir, status]) => ({ name, dir: home(dir), status }));
}

function section(md, title) {
  const m = md.match(new RegExp(`^## ${title}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m"));
  return m ? m[1].split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean) : [];
}

function readNote(name) {
  const f = path.join(MEMORY, "projects", `${name}.md`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
}

// Last non-empty assistant message, reading only the tail of a large events file.
function copilotSession(id) {
  const dir = path.join(COPILOT_STATE, id);
  const ev = path.join(dir, "events.jsonl");
  if (!fs.existsSync(ev)) return null;
  const { size, mtimeMs } = fs.statSync(ev);
  const len = Math.min(size, 3_000_000);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(ev, "r");
  fs.readSync(fd, buf, 0, len, size - len);
  fs.closeSync(fd);
  let last = "";
  for (const line of buf.toString("utf8").split("\n").slice(1)) {
    if (!line.includes('"assistant.message"')) continue;
    try { const c = JSON.parse(line).data?.content; if (c && c.trim()) last = c.trim(); } catch {}
  }
  const open = fs.readdirSync(dir).some((n) => n.startsWith("inuse.") && n.endsWith(".lock"));
  const meta = fs.existsSync(path.join(dir, "workspace.yaml")) ? fs.readFileSync(path.join(dir, "workspace.yaml"), "utf8") : "";
  const idle = Date.now() - mtimeMs;
  return {
    tool: "Copilot CLI", id, title: (meta.match(/^name:\s*(.*)$/m) || [])[1] || id,
    updated: mtimeMs, state: idle < WORKING_MS ? "working" : open ? "waiting" : "closed",
    last, resume: `copilot --resume ${id}`,
  };
}

function opencodeSessions(dir) {
  const out = run("opencode", ["session", "list", "--format", "json", "-n", "2"], dir);
  try {
    return JSON.parse(out || "[]").map((s) => ({
      tool: "OpenCode", id: s.id, title: s.title, updated: s.updated,
      state: Date.now() - s.updated < WORKING_MS ? "working" : "closed",
      last: "", resume: `cd ${dir} && opencode -s ${s.id}`,
    }));
  } catch { return []; }
}

function opencodeNoted(note) {
  const out = [];
  for (const m of note.matchAll(/cd (\S+) && opencode -s (ses_\w+)/g)) {
    const [, dir, id] = m;
    let list = [];
    try { list = JSON.parse(run("opencode", ["session", "list", "--format", "json", "-n", "50"], home(dir)) || "[]"); } catch {}
    const s = list.find((x) => x.id === id);
    if (s) out.push({ tool: "OpenCode", id, title: s.title, updated: s.updated,
      state: Date.now() - s.updated < WORKING_MS ? "working" : "closed", last: "", resume: `cd ${dir} && opencode -s ${id}` });
  }
  return out;
}

function progress(dir) {
  const f = path.join(dir, "docs/progress/STATUS.md");
  if (!fs.existsSync(f)) return [];
  const rows = fs.readFileSync(f, "utf8").split("\n").filter((l) => /^\| Total /.test(l));
  const pct = (l) => Number((l.match(/([\d.]+)%\s*\|\s*$/) || [])[1]);
  const out = [];
  if (rows[0]) { const c = rows[0].split("|").map((x) => x.trim()); out.push({ label: `Tickets (${c[5]}/${Number(c[7]) - Number(c[6])})`, pct: pct(rows[0]) }); }
  if (rows[1]) out.push({ label: "Paridad", pct: pct(rows[1]) });
  return out;
}

function git(dir) {
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  const branch = run("git", ["branch", "--show-current"], dir);
  const dirty = run("git", ["status", "--porcelain"], dir).split("\n").filter(Boolean).length;
  const worktrees = run("git", ["worktree", "list", "--porcelain"], dir).split("\n").filter((l) => l.startsWith("worktree ")).length - 1;
  return { branch, dirty, worktrees: Math.max(0, worktrees) };
}

function collect() {
  return readIndex().map((p) => {
    const note = readNote(p.name);
    const exists = fs.existsSync(p.dir);
    const copilot = [...note.matchAll(/copilot --resume ([0-9a-f-]{20,})/g)].map((m) => copilotSession(m[1])).filter(Boolean);
    const noted = opencodeNoted(note);
    const local = exists ? opencodeSessions(p.dir).filter((s) => !noted.some((n) => n.id === s.id)) : [];
    const sessions = [...copilot, ...noted, ...local].sort((a, b) => b.updated - a.updated);
    return {
      ...p, exists,
      pending: section(note, "Pendiente").slice(0, 3),
      progress: exists ? progress(p.dir) : [],
      git: exists ? git(p.dir) : null,
      sessions,
    };
  });
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "ahora" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`; };
const STATE = { working: ["Trabajando", "#1f9d55"], waiting: ["Parada, abierta", "#d97706"], closed: ["Inactiva", "#6b7280"] };

function render(projects) {
  const alerts = projects.flatMap((p) => p.sessions.filter((s) => s.state === "waiting").map((s) => ({ p, s })));
  const activity = projects.flatMap((p) => p.sessions.map((s) => ({ p, s }))).sort((a, b) => b.s.updated - a.s.updated).slice(0, 8);
  const card = (p) => {
    const main = p.sessions[0];
    return `<section class="card">
      <h2>${esc(p.name)} <span class="tag">${esc(p.status)}</span></h2>
      <div class="muted">${esc(p.dir)}${p.exists ? "" : " — <b>no existe</b>"}</div>
      ${p.progress.map((b) => `<div class="bar"><span>${esc(b.label)}</span><div><i style="width:${b.pct}%"></i></div><b>${b.pct}%</b></div>`).join("")}
      ${main ? `<div class="sess"><span class="dot" style="background:${STATE[main.state][1]}"></span>
        <b>${STATE[main.state][0]}</b> · ${esc(main.tool)} «${esc(main.title)}» · ${ago(main.updated)}
        ${main.last ? `<p class="last">${esc(main.last.slice(0, 280))}</p>` : ""}
        <button data-cmd="${esc(main.resume)}">Copiar comando para retomar</button></div>` : `<div class="muted">Sin sesiones</div>`}
      ${p.pending.length ? `<h3>Pendiente</h3><ul>${p.pending.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${p.git ? `<div class="muted">Rama <b>${esc(p.git.branch)}</b> · ${p.git.dirty} cambios sin guardar · ${p.git.worktrees} copias de trabajo</div>` : ""}
    </section>`;
  };
  return `<!doctype html><html lang="es"><meta charset="utf-8"><meta http-equiv="refresh" content="60">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Proyectos IA</title>
<style>
body{font:15px system-ui,sans-serif;margin:0;padding:24px;background:#f4f5f7;color:#111}
h1{margin:0 0 16px}.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(420px,1fr))}
.card,.box{background:#fff;border-radius:10px;padding:16px;box-shadow:0 1px 3px #0002}.box{margin-bottom:16px}
h2{margin:0 0 4px;font-size:18px}h3{font-size:14px;margin:12px 0 4px}.tag{font-size:12px;font-weight:normal;background:#e5e7eb;border-radius:6px;padding:2px 6px}
.muted{color:#6b7280;font-size:13px;margin:4px 0}.bar{display:grid;grid-template-columns:150px 1fr 56px;align-items:center;gap:8px;margin:6px 0}
.bar div{background:#e5e7eb;border-radius:4px;height:10px}.bar i{display:block;height:100%;background:#2563eb;border-radius:4px}
.sess{margin-top:10px}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}
.last{background:#f9fafb;border-left:3px solid #d1d5db;padding:6px 8px;margin:6px 0;font-size:13px}
button{cursor:pointer;border:1px solid #d1d5db;background:#fff;border-radius:6px;padding:4px 10px}.alert{border-left:4px solid #d97706}
ul{margin:4px 0;padding-left:20px}
</style>
<h1>Proyectos IA <span class="muted">actualizado ${new Date().toLocaleTimeString("es-ES")}</span></h1>
${alerts.length ? `<div class="box alert"><b>Esperando tu respuesta</b><ul>${alerts.map(({ p, s }) => `<li>${esc(p.name)}: «${esc(s.title)}» parada ${ago(s.updated)}</li>`).join("")}</ul></div>` : ""}
<div class="grid">${projects.map(card).join("")}</div>
<div class="box" style="margin-top:16px"><b>Actividad reciente</b><ul>${activity.map(({ p, s }) => `<li>${ago(s.updated)} · ${esc(p.name)} · ${esc(s.tool)} «${esc(s.title)}»</li>`).join("")}</ul></div>
<script>document.addEventListener("click",e=>{const c=e.target.dataset?.cmd;if(!c)return;navigator.clipboard.writeText(c);e.target.textContent="Copiado ✓";setTimeout(()=>e.target.textContent="Copiar comando para retomar",1500)})</script>
</html>`;
}

http.createServer((req, res) => {
  try {
    const data = collect();
    if (req.url === "/api") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(data)); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(render(data));
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(e.stack || e));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Panel en http://localhost:${PORT}`));
