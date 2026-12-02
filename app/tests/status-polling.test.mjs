// Run with Node 24: node --experimental-vm-modules --test app/tests/status-polling.test.mjs
// Updated by: OpenAI-Codex_Source_Code
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";

const source = stripTypeScriptTypes(await readFile(new URL("../src/main.ts", import.meta.url), "utf8"));
const status = state => ({ state, detection: { methods: [], lastBiteSecondsAgo: null } });
const events = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => ({
  id: first + i, time: "12:00", text: "event " + (first + i),
}));

class Element {
  children = [];
  dataset = {};
  listeners = {};
  addEventListener(name, fn) { this.listeners[name] = fn; }
  replaceChildren(...nodes) { this.children = nodes; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(node) { this.children.unshift(node); node.remove = () => this.children.splice(this.children.indexOf(node), 1); }
  get lastElementChild() { return this.children.at(-1); }
}

async function openApp(overrides = {}) {
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const document = { body: new Element(), getElementById: element, createElement: () => new Element(), querySelectorAll: () => [] };
  let poll;
  const backend = {
    appInfo: async () => ({ version: "1.0.4" }),
    getSettings: async () => ({ introSeen: true, checkUpdates: false, saveLogs: false }),
    status: async () => status("idle"), logSince: async () => [],
    ...overrides,
  };
  const context = vm.createContext({ backend, document, setInterval(fn, delay) { assert.equal(delay, 250); poll = fn; } });
  const imports = {
    "./backend": "export const createBackend = () => backend;",
    "./i18n": "export const setLanguage = () => {}, t = key => key;",
    "./update": "export const checkForUpdate = () => { throw Error('unexpected update check'); };",
    "./style.css": "", "./fonts.css": "",
  };
  const main = new vm.SourceTextModule(source, { context });
  await main.link(name => {
    assert.ok(Object.hasOwn(imports, name), name);
    return new vm.SourceTextModule(imports[name], { context });
  });
  await main.evaluate();
  await setImmediate();
  return { element, backend, body: document.body, tick: async () => { poll(); await setImmediate(); } };
}

test("slow event reads do not duplicate rows or rewind the cursor", async () => {
  const cursors = [];
  const pending = [];
  const app = await openApp({ logSince(id) {
    cursors.push(id);
    if (id === 0) return events(1, 1);
    const read = Promise.withResolvers();
    pending.push(read);
    return read.promise;
  } });
  assert.deepEqual(cursors, [0]);
  await app.tick();
  await app.tick(); // A second 250 ms interval elapsed before the first read returned.
  for (const read of pending.slice(1)) read.resolve(events(2, 3));
  await setImmediate();
  pending[0].resolve(events(2, 2));
  await setImmediate();
  const rows = () => app.element("events").children.map(li => li.children[1].trim());
  assert.deepEqual(rows(), ["event 2", "event 1"]);
  await app.tick();
  assert.deepEqual(cursors, [0, 1, 2]);
  pending.at(-1).resolve(events(3, 54));
  await setImmediate();
  assert.deepEqual(rows(), events(5, 54).reverse().map(entry => entry.text));
  await app.tick();
  assert.equal(cursors.at(-1), 54);
});

test("a slow status read finishes before the next status request starts", async () => {
  const slow = Promise.withResolvers();
  const app = await openApp();
  let reads = 0;
  app.backend.status = async () => ++reads === 1 ? slow.promise : status("waiting");
  await app.tick();
  await app.tick();
  assert.equal(reads, 1);
  slow.resolve(status("casting"));
  await setImmediate();
  assert.equal(app.body.dataset.state, "casting");
  await app.tick();
  assert.equal(app.body.dataset.state, "waiting");
});

for (const [action, before, after] of [["start", "idle", "starting"], ["stop", "waiting", "idle"]]) {
  test(action + " is not overwritten by an older poll", async () => {
    const app = await openApp({ [action]: async () => status(after) });
    const old = Promise.withResolvers();
    app.backend.status = () => old.promise;
    await app.tick();
    await app.element(action).listeners.click();
    assert.equal(app.body.dataset.state, after);
    old.resolve(status(before));
    await setImmediate();
    assert.equal(app.body.dataset.state, after);
  });
}

test("Stop remains responsive during Start and polling resumes after a failed command", async () => {
  const start = Promise.withResolvers();
  const stop = Promise.withResolvers();
  const app = await openApp({ start: () => start.promise, stop: () => stop.promise });
  let polls = 0;
  app.backend.status = async () => { polls++; return status("idle"); };
  const starting = app.element("start").listeners.click();
  const stopping = app.element("stop").listeners.click();
  await app.tick();
  assert.equal(polls, 0);
  stop.reject(Error("stop failed"));
  await stopping;
  start.resolve(status("starting"));
  await starting;
  assert.match(app.element("error").textContent, /stop failed/);
  await app.tick();
  assert.equal(polls, 1);
  assert.equal(app.element("error").hidden, true);
  assert.equal(app.body.dataset.state, "idle");
});

test("startup and log read errors are shown and subsequent polls retry from the last event", async () => {
  const app = await openApp({ status: async () => { throw Error("status unavailable"); } });
  const error = app.element("error");
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /status unavailable/);
  app.backend.status = async () => status("waiting");
  const cursors = [];
  app.backend.logSince = id => {
    cursors.push(id);
    if (cursors.length === 2) throw Error("log unavailable");
    return events(id + 1, cursors.length === 1 ? 5 : 6);
  };
  await app.tick();
  assert.equal(app.body.dataset.state, "waiting");
  await app.tick();
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /log unavailable/);
  await app.tick();
  assert.equal(error.hidden, true);
  assert.deepEqual(cursors, [0, 5, 5]);
  await app.tick();
  assert.equal(cursors.at(-1), 6);
});
