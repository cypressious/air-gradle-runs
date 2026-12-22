import {test, before, after} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync, existsSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";

const dir = mkdtempSync(join(tmpdir(), "gradle-runs-test-"));
const gradleHome = mkdtempSync(join(tmpdir(), "gradle-runs-home-"));
const hook = join(gradleHome, "init.d", "agent-build-progress.gradle");
const bundled = readFileSync(new URL("agent-build-progress.gradle", import.meta.url), "utf8");
const now = Date.now();
const fixture = (id, fields) => writeFileSync(join(dir, `${id}.json`), JSON.stringify({
  id, agent: "claude", rootDir: "/work/kotlin", tasks: [":a:test"], total: 10, done: 3, failed: [],
  pid: process.pid, startedAt: now - 60_000, updatedAt: now, endedAt: null, ...fields,
}));
fixture("live", {state: "running", startedAt: now - 1000, running: [":a:compileKotlin"], runningCount: 1});
fixture("dead", {state: "running", pid: 2 ** 30, startedAt: now - 2000});
fixture("ok", {state: "success", done: 10, endedAt: now, startedAt: now - 3000});
fixture("bad", {state: "failed", failed: [":a:test"], endedAt: now, startedAt: now - 4000});
fixture("old", {state: "success", updatedAt: now - 8 * 24 * 3600 * 1000, startedAt: now - 9 * 24 * 3600 * 1000});

let server;
let nextId = 1;
let refreshes = 0;
const waiting = new Map();
const rpc = (method, params = {}) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  server.stdin.write(`${JSON.stringify({jsonrpc: "2.0", id, method, params})}\n`);
});
const call = async (name, args = {}) => (await rpc("tools/call", {name, arguments: args})).result;

before(() => {
  server = spawn(process.execPath, [fileURLToPath(new URL("server.mjs", import.meta.url))], {
    env: {...process.env, GRADLE_RUNS_DIR: dir, GRADLE_RUNS_NO_AIR: "1", GRADLE_USER_HOME: gradleHome},
    stdio: ["pipe", "pipe", "inherit"],
  });
  createInterface({input: server.stdout}).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === "x-air-app/event") refreshes++;
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
});

after(() => {
  server.kill();
  rmSync(dir, {recursive: true, force: true});
  rmSync(gradleHome, {recursive: true, force: true});
});

test("initialize answers x-air-app", async () => {
  const {result} = await rpc("initialize", {protocolVersion: "2025-06-18", capabilities: {experimental: {"x-air-app": {}}}});
  assert.equal(result.serverInfo.name, "gradle-runs");
  assert.deepEqual(result.capabilities.experimental["x-air-app"], {version: "1.0.0"});
  assert.ok(result.capabilities.resources);
});

test("tools/list gives hints on each tool", async () => {
  const {result} = await rpc("tools/list");
  assert.deepEqual(result.tools.map((tool) => tool.name), ["runs", "open_session", "status", "open_run", "clear_finished", "install_hook", "uninstall_hook", "facts"]);
  for (const tool of result.tools) {
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean", tool.name);
    assert.equal(typeof tool.annotations.destructiveHint, "boolean", tool.name);
  }
});

test("resources/read gives the page", async () => {
  const {result} = await rpc("resources/read", {uri: "ui://gradle-runs/main"});
  assert.equal(result.contents[0].mimeType, "text/html;profile=mcp-app");
  assert.match(result.contents[0].text, /<title>Gradle Runs<\/title>/);
});

test("runs sorts running first, marks dead daemons lost and prunes old runs", async () => {
  const data = (await call("runs")).structuredContent;
  assert.deepEqual(data.runs.map((run) => `${run.id}:${run.state}`), ["live:running", "dead:lost", "ok:success", "bad:failed"]);
  assert.deepEqual(data.counts, {running: 1, finished: 3});
  assert.equal(data.runs[0].project, "kotlin");
  assert.ok(!readdirSync(dir).includes("old.json"));
});

test("facts describes the runs", async () => {
  const text = (await call("facts")).content[0].text;
  assert.match(text, /^The Gradle hook is missing/);
  assert.match(text, /^1 running, 3 finished/m);
  assert.match(text, /failed: :a:test/);
  assert.match(text, /running: :a:compileKotlin/);
});

test("status shows the running build, then only updates the data", async () => {
  const [first] = (await call("status")).structuredContent.messages;
  assert.equal(first.createSurface.dataModel.label, "kotlin 3/10");
  assert.deepEqual(first.createSurface.dataModel.items.map((item) => item.group), ["Running", "Recent", "Recent", "Recent"]);
  assert.deepEqual(first.createSurface.dataModel.items.map((item) => item.badge), [undefined, "lost", undefined, "failed"]);
  const meta = {"x-air-app": {instance: "status:1", session: {status: "RENDERED", surface: {}}}};
  const {result} = await rpc("tools/call", {name: "status", arguments: {}, _meta: meta});
  assert.equal(result.structuredContent.messages[0].updateDataModel.value.label, "kotlin 3/10");
});

test("a change of a build refreshes the widget", async () => {
  // Let the first refresh after the start pass.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const before = refreshes;
  fixture("live", {state: "running", startedAt: now - 1000, done: 4, running: [":a:compileKotlin"], runningCount: 1});
  const end = Date.now() + 5000;
  while (refreshes === before && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(refreshes > before);
});

test("status shortens the tasks", async () => {
  const subtitle = async (tasks) => {
    fixture("live", {state: "running", startedAt: now - 1000, running: [], tasks});
    const [message] = (await call("status")).structuredContent.messages;
    return message.createSurface.dataModel.items[0].subtitle;
  };
  assert.equal(await subtitle([":compiler:jvm.tests:test", "--tests", "org.example.Test*"]), "kotlin · jvm.tests:test · 3/10");
  assert.equal(await subtitle([`:a:${"x".repeat(40)}:check`, ":b:test"]), "kotlin · check +1 · 3/10");
  assert.equal(await subtitle([]), "kotlin · default tasks · 3/10");
});

test("open_run refuses a build without a session", async () => {
  const answer = await rpc("tools/call", {name: "open_run", arguments: {id: "live"}});
  assert.equal(answer.error.code, -32602);
});

test("open_session refuses a bad id", async () => {
  const answer = await rpc("tools/call", {name: "open_session", arguments: {resource: "nope"}});
  assert.equal(answer.error.code, -32602);
});

test("clear_finished keeps the running build", async () => {
  const data = (await call("clear_finished")).structuredContent;
  assert.equal(data.removed, 3);
  assert.deepEqual(readdirSync(dir), ["live.json"]);
});

test("runs keeps the running build and the newest 200 finished runs", async () => {
  // The running build is the oldest, so only its state keeps it.
  fixture("live", {state: "running", startedAt: now - 1_000_000});
  for (let i = 0; i < 205; i++) fixture(`run-${i}`, {state: "success", endedAt: now, startedAt: now - i * 1000});
  const data = (await call("runs")).structuredContent;
  assert.deepEqual(data.counts, {running: 1, finished: 200});
  assert.equal(data.runs.length, 50);
  const names = new Set(readdirSync(dir));
  assert.equal(names.size, 201);
  assert.ok(names.has("live.json"));
  assert.ok(names.has("run-199.json"));
  assert.ok(!names.has("run-200.json"));
});

test("install_hook installs, detects an outdated copy and updates it", async () => {
  assert.equal((await call("runs")).structuredContent.hook.state, "missing");
  assert.equal((await call("install_hook")).structuredContent.hook.state, "installed");
  assert.equal(readFileSync(hook, "utf8"), bundled);
  writeFileSync(hook, bundled + "\n// changed\n");
  assert.equal((await call("runs")).structuredContent.hook.state, "outdated");
  assert.equal((await call("install_hook")).structuredContent.hook.state, "installed");
});

test("uninstall_hook removes the hook and keeps a foreign file", async () => {
  assert.equal((await call("uninstall_hook")).structuredContent.hook.state, "missing");
  assert.ok(!existsSync(hook));
  mkdirSync(join(gradleHome, "init.d"), {recursive: true});
  writeFileSync(hook, "// someone else's script\n");
  const answer = await rpc("tools/call", {name: "uninstall_hook", arguments: {}});
  assert.equal(answer.error.code, -32602);
  assert.ok(existsSync(hook));
});
