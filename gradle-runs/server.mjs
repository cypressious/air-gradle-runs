// Gradle Runs: shows the progress of the Gradle builds that agents start.
// The init script ~/.gradle/init.d/agent-build-progress.gradle writes one JSON file for each such build.
// stdout is the MCP protocol, so logs go to stderr.
import {execFile} from "node:child_process";
import {mkdir, readdir, readFile, rm, stat, writeFile} from "node:fs/promises";
import {existsSync, readdirSync, statSync} from "node:fs";
import {homedir} from "node:os";
import {basename, join} from "node:path";
import {createInterface} from "node:readline";

const PAGE = "ui://gradle-runs/main";
const MIME = "text/html;profile=mcp-app";
// How many runs the page and the facts show, and how many finished runs stay on disk.
const MAX_RUNS = 50;
const MAX_SAVED_RUNS = 200;
const PRUNE_AFTER_MS = 7 * 24 * 3600 * 1000;
const SESSIONS_TTL_MS = 10_000;
const HOOK_NAME = "agent-build-progress.gradle";
const HOOK_MARKER = 'for the Air app "Gradle Runs"';
const BUNDLED_HOOK = new URL(HOOK_NAME, import.meta.url);

function hookPath() {
  const gradleHome = process.env.GRADLE_USER_HOME || join(homedir(), ".gradle");
  return join(gradleHome, "init.d", HOOK_NAME);
}

const normalize = (text) => text.replace(/\r\n/g, "\n");

// missing: no hook. installed: the hook of this app. outdated: an older or changed copy of it.
async function hookStatus() {
  const path = hookPath();
  let installed;
  try {
    installed = await readFile(path, "utf8");
  }
  catch {
    return {state: "missing", path};
  }
  const bundled = await readFile(BUNDLED_HOOK, "utf8");
  return {state: normalize(installed) === normalize(bundled) ? "installed" : "outdated", path};
}

async function installHook() {
  const path = hookPath();
  await mkdir(join(path, ".."), {recursive: true});
  await writeFile(path, await readFile(BUNDLED_HOOK, "utf8"));
}

async function uninstallHook() {
  const path = hookPath();
  let installed;
  try {
    installed = await readFile(path, "utf8");
  }
  catch {
    return;
  }
  // A file of the same name that this app did not write stays.
  if (!installed.includes(HOOK_MARKER)) throw {code: -32602, message: `${path} is not the hook of Gradle Runs, so it stays.`};
  await rm(path, {force: true});
}

function runsDir() {
  if (process.env.GRADLE_RUNS_DIR) return process.env.GRADLE_RUNS_DIR;
  const home = homedir();
  let base;
  if (process.platform === "win32") base = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
  else if (process.platform === "darwin") base = join(home, "Library", "Application Support");
  else base = process.env.XDG_STATE_HOME || join(home, ".local", "state");
  return join(base, "gradle-runs", "runs");
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  }
  catch (error) {
    return error.code === "EPERM";
  }
}

// air-ide is on the PATH of the app process. If not, take the newest one that the IDE installed.
function airIdeCommand() {
  if (process.env.GRADLE_RUNS_NO_AIR) return null;
  if (process.platform !== "win32") return "air-ide";
  const jetbrains = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "JetBrains");
  let best = null;
  try {
    for (const ide of readdirSync(jetbrains)) {
      const bin = join(jetbrains, ide, "air", "bin");
      if (!existsSync(bin)) continue;
      for (const dir of readdirSync(bin)) {
        const exe = join(bin, dir, "air-ide.exe");
        if (!existsSync(exe)) continue;
        const time = statSync(exe).mtimeMs;
        if (best === null || time > best.time) best = {exe, time};
      }
    }
  }
  catch {
    // No install folder: fall back to the PATH.
  }
  return best?.exe ?? "air-ide";
}

const AIR_IDE = airIdeCommand();

function airIde(args) {
  return new Promise((resolve, reject) => {
    if (AIR_IDE === null) return reject(new Error("air-ide is off."));
    execFile(AIR_IDE, args, {timeout: 10_000, windowsHide: true}, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
  });
}

let sessionsCache = {at: 0, byAgentSession: new Map()};

async function sessions() {
  if (Date.now() - sessionsCache.at < SESSIONS_TTL_MS) return sessionsCache.byAgentSession;
  const byAgentSession = new Map();
  try {
    const {items} = JSON.parse(await airIde(["session", "list", "--all", "--json"]));
    for (const item of items ?? []) {
      const meta = item._meta?.["x-air-ij"] ?? {};
      if (meta.agentSessionId) {
        byAgentSession.set(meta.agentSessionId, {resource: item.resource, title: item.title ?? "", activity: meta.activity ?? null});
      }
    }
  }
  catch (error) {
    console.error(`No session list: ${error.message}`);
  }
  sessionsCache = {at: Date.now(), byAgentSession};
  return byAgentSession;
}

async function readRuns() {
  const dir = runsDir();
  let names;
  try {
    names = await readdir(dir);
  }
  catch {
    return [];
  }
  const now = Date.now();
  const running = [];
  const finished = [];
  for (const name of names) {
    const path = join(dir, name);
    if (name.endsWith(".tmp")) {
      // A temp file that a killed build left.
      const info = await stat(path).catch(() => null);
      if (info && now - info.mtimeMs > 60_000) await rm(path, {force: true});
      continue;
    }
    if (!name.endsWith(".json")) continue;
    let run;
    try {
      run = JSON.parse(await readFile(path, "utf8"));
    }
    catch {
      continue;
    }
    if (run.state === "running" && !isAlive(run.pid)) run.state = "lost";
    if (run.state !== "running" && now - (run.updatedAt ?? 0) > PRUNE_AFTER_MS) {
      await rm(path, {force: true});
      continue;
    }
    if (run.state === "running") running.push(run);
    else finished.push({path, run});
  }
  finished.sort((a, b) => (b.run.startedAt ?? 0) - (a.run.startedAt ?? 0));
  for (const {path} of finished.splice(MAX_SAVED_RUNS)) await rm(path, {force: true});
  return [...running, ...finished.map(({run}) => run)];
}

const RUNNING_FIRST = (a, b) => (a.state === "running") === (b.state === "running") ? b.startedAt - a.startedAt : a.state === "running" ? -1 : 1;

async function runsData() {
  const all = (await readRuns()).sort(RUNNING_FIRST);
  const bySession = await sessions();
  const runs = all.slice(0, MAX_RUNS).map((run) => ({
    id: run.id,
    state: run.state,
    agent: run.agent ?? null,
    rootDir: run.rootDir ?? null,
    project: run.rootDir ? basename(run.rootDir) : null,
    tasks: Array.isArray(run.tasks) ? run.tasks : [],
    total: run.total ?? null,
    done: run.done ?? 0,
    upToDate: run.upToDate ?? 0,
    fromCache: run.fromCache ?? 0,
    skipped: run.skipped ?? 0,
    failed: Array.isArray(run.failed) ? run.failed : [],
    lastTask: run.lastTask ?? null,
    running: Array.isArray(run.running) ? run.running : [],
    runningCount: run.runningCount ?? 0,
    startedAt: run.startedAt ?? null,
    updatedAt: run.updatedAt ?? null,
    endedAt: run.endedAt ?? null,
    session: (run.claudeSessionId && bySession.get(run.claudeSessionId)) || null,
  }));
  const running = all.filter((run) => run.state === "running").length;
  return {runs, counts: {running, finished: all.length - running}, hook: await hookStatus(), now: Date.now()};
}

const result = (data, text) => ({content: [{type: "text", text: text ?? JSON.stringify(data)}], structuredContent: data});

function describe(run) {
  const progress = run.total ? `${Math.min(run.done, run.total)}/${run.total} tasks` : `${run.done} tasks`;
  const session = run.session ? ` from session "${run.session.title}"` : "";
  const failed = run.failed.length ? `, failed: ${run.failed.join(", ")}` : "";
  const now = run.state === "running" && run.running.length ? `, running: ${run.running.join(", ")}` : "";
  return `- ${run.state}: gradle ${run.tasks.join(" ")} in ${run.project ?? "?"}${session}, ${progress}${now}${failed}`;
}

const tools = [
  {
    name: "runs",
    description: "Lists the Gradle builds that agents started, newest first, with their progress, failed tasks and session.",
    inputSchema: {type: "object", properties: {}},
    annotations: {readOnlyHint: true, destructiveHint: false},
  },
  {
    name: "open_session",
    description: "Opens the Air session that started a build.",
    inputSchema: {type: "object", properties: {resource: {type: "string"}}, required: ["resource"]},
    annotations: {readOnlyHint: false, destructiveHint: false},
    _meta: {ui: {visibility: ["app"]}},
  },
  {
    name: "clear_finished",
    description: "Deletes the records of the builds that no longer run.",
    inputSchema: {type: "object", properties: {}},
    annotations: {readOnlyHint: false, destructiveHint: true},
    _meta: {ui: {visibility: ["app"]}},
  },
  {
    name: "install_hook",
    description: "Installs or updates the Gradle init script that records the builds of agents, in the init.d folder of the Gradle user home.",
    inputSchema: {type: "object", properties: {}},
    annotations: {readOnlyHint: false, destructiveHint: true},
    _meta: {ui: {visibility: ["app"]}},
  },
  {
    name: "uninstall_hook",
    description: "Removes the Gradle init script of this app. The recorded builds stay.",
    inputSchema: {type: "object", properties: {}},
    annotations: {readOnlyHint: false, destructiveHint: true},
    _meta: {ui: {visibility: ["app"]}},
  },
  {
    name: "facts",
    description: "Gives the Gradle builds of agents as short text: state, tasks, project, session and progress.",
    inputSchema: {type: "object", properties: {}},
    annotations: {readOnlyHint: true, destructiveHint: false},
  },
];

async function callTool(name, args) {
  switch (name) {
    case "runs":
      return result(await runsData());
    case "open_session": {
      if (typeof args.resource !== "string" || !args.resource.startsWith("air:s:")) {
        throw {code: -32602, message: "resource must be an air:s: session id."};
      }
      await airIde(["session", "open", args.resource]);
      return result({opened: args.resource});
    }
    case "clear_finished": {
      const dir = runsDir();
      let removed = 0;
      for (const run of await readRuns()) {
        if (run.state === "running") continue;
        await rm(join(dir, `${run.id}.json`), {force: true});
        removed++;
      }
      return result({...(await runsData()), removed});
    }
    case "install_hook":
      await installHook();
      return result(await runsData());
    case "uninstall_hook":
      await uninstallHook();
      return result(await runsData());
    case "facts": {
      const data = await runsData();
      const hook = data.hook.state === "installed" ? "" : `The Gradle hook is ${data.hook.state}, so new builds may not be recorded.\n`;
      const text = hook + (data.runs.length === 0
        ? "No Gradle build of an agent is recorded."
        : `${data.counts.running} running, ${data.counts.finished} finished.\n${data.runs.map(describe).join("\n")}`);
      return result(data, text);
    }
    default:
      throw {code: -32602, message: `Unknown tool ${name}. The tools are ${tools.map((tool) => tool.name).join(", ")}.`};
  }
}

async function answer(method, params) {
  switch (method) {
    case "initialize": {
      const offered = params.capabilities?.experimental?.["x-air-app"] !== undefined;
      return {
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: {tools: {}, resources: {}, ...(offered ? {experimental: {"x-air-app": {version: "1.0.0"}}} : {})},
        serverInfo: {name: "gradle-runs", version: "1"},
        instructions: "Call facts to see the Gradle builds that agents started, with their progress and failed tasks.",
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return {tools};
    case "tools/call":
      return callTool(params.name, params.arguments ?? {});
    case "resources/list":
      return {resources: [{uri: PAGE, name: "Gradle Runs", mimeType: MIME}]};
    case "resources/read": {
      if (params.uri !== PAGE) throw {code: -32602, message: `No resource ${params.uri}. The resource is ${PAGE}.`};
      const text = await readFile(new URL("page.html", import.meta.url), "utf8");
      return {contents: [{uri: PAGE, mimeType: MIME, text}]};
    }
    default:
      throw {code: -32601, message: `Unknown method ${method}.`};
  }
}

const send = (message) => process.stdout.write(`${JSON.stringify({jsonrpc: "2.0", ...message})}\n`);

createInterface({input: process.stdin}).on("line", async (line) => {
  if (line.trim() === "") return;
  let message;
  try {
    message = JSON.parse(line);
  }
  catch {
    send({id: null, error: {code: -32700, message: "The line is no JSON."}});
    return;
  }
  if (typeof message.method !== "string" || message.id === undefined) return;
  try {
    send({id: message.id, result: await answer(message.method, message.params ?? {})});
  }
  catch (error) {
    if (error instanceof Error) console.error(error);
    send({id: message.id, error: {code: error.code ?? -32603, message: error.message ?? String(error)}});
  }
});
