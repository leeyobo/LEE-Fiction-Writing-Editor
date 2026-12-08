const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const appPath = path.resolve(__dirname, "..", "app.js");
const source = fs.readFileSync(appPath, "utf8");
const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
assert.match(source, startup, "load the real application without starting services");
const script = new vm.Script(source.replace(startup, "\n"), { filename: appPath });
const nodeActions = ["note", "link", "unlink-chapter", "color", "settings"];

function createHarness() {
  const actions = Object.fromEntries([...nodeActions, "edit-edge", "delete", "clear"].map(action => [action, {
    hidden: false,
    textContent: "",
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
  }]));
  const palette = { hidden: false };
  const menu = {
    hidden: true,
    style: {},
    offsetWidth: 174,
    offsetHeight: 240,
    querySelector(selector) {
      const action = selector.match(/^\[data-context-action="([^"]+)"\]$/)?.[1];
      assert.ok(actions[action], `unexpected menu selector: ${selector}`);
      return actions[action];
    },
    querySelectorAll(selector) {
      assert.equal(selector, "[data-node-context]");
      return nodeActions.map(action => actions[action]);
    },
  };
  const viewport = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 1000, height: 700 }) };
  const elements = { "#canvasContextMenu": menu, "#quickColorPalette": palette, "#mapViewport": viewport };
  const context = vm.createContext({
    window: {},
    location: { hostname: "localhost", protocol: "http:" },
    localStorage: { getItem: () => null },
    document: {
      body: { classList: { toggle() {} } },
      querySelector(selector) {
        assert.ok(elements[selector], `unexpected document selector: ${selector}`);
        return elements[selector];
      },
    },
  });
  script.runInContext(context);
  const { state, showCanvasContextMenu } = vm.runInContext("({ state, showCanvasContextMenu })", context);
  state.project = { nodes: [{ id: "node-1" }, { id: "node-2", chapter_id: "chapter-1" }] };
  return { state, menu, actions, palette, show: () => showCanvasContextMenu(350, 250) };
}

test("blank canvas without a selection does not open a menu", () => {
  const { menu, show } = createHarness();
  show();
  assert.equal(menu.hidden, true);
});

test("empty project without a selection does not open a menu", () => {
  const { state, menu, show } = createHarness();
  state.project = null;
  show();
  assert.equal(menu.hidden, true);
});

test("right-click after deselection closes a previously opened menu", () => {
  const { state, menu, show } = createHarness();
  state.selectedNodeIds.add("node-1");
  show();
  assert.equal(menu.hidden, false);
  state.selectedNodeIds.clear();
  show();
  assert.equal(menu.hidden, true);
});

test("a selected node retains its actions and resets the color palette", () => {
  const { state, menu, actions, palette, show } = createHarness();
  state.selectedNodeIds.add("node-1");
  state.selectedNodeId = "node-1";
  show();
  assert.equal(menu.hidden, false);
  for (const action of ["note", "link", "color", "settings", "delete", "clear"]) {
    assert.equal(actions[action].hidden, false, action);
  }
  assert.equal(actions["edit-edge"].hidden, true);
  assert.equal(actions["unlink-chapter"].hidden, true);
  assert.equal(actions.link.textContent, "连接章节");
  assert.equal(actions.color.attributes["aria-expanded"], "false");
  assert.equal(palette.hidden, true);
  assert.deepEqual(menu.style, { left: "250px", top: "200px" });
});

test("a linked node retains its chapter actions", () => {
  const { state, actions, show } = createHarness();
  state.selectedNodeIds.add("node-2");
  show();
  assert.equal(actions.link.textContent, "更改章节");
  assert.equal(actions["unlink-chapter"].hidden, false);
});

test("a selected edge retains its editing and selection actions", () => {
  const { state, menu, actions, show } = createHarness();
  state.selectedEdgeIds.add("edge-1");
  state.selectedEdgeId = "edge-1";
  show();
  assert.equal(menu.hidden, false);
  for (const action of ["edit-edge", "delete", "clear"]) assert.equal(actions[action].hidden, false, action);
  for (const action of nodeActions) assert.equal(actions[action].hidden, true, action);
});

test("region selections retain batch actions when right-clicking blank canvas", () => {
  for (const selection of ["nodes", "edges", "mixed"]) {
    const { state, menu, actions, show } = createHarness();
    if (selection !== "edges") state.selectedNodeIds = new Set(["node-1", "node-2"]);
    if (selection !== "nodes") state.selectedEdgeIds = new Set(["edge-1", "edge-2"]);
    show();
    assert.equal(menu.hidden, false, selection);
    assert.equal(actions.delete.hidden, false, selection);
    assert.equal(actions.clear.hidden, false, selection);
    for (const action of [...nodeActions, "edit-edge"]) assert.equal(actions[action].hidden, true, action);
  }
});

test("single-selection fallback IDs still permit selection actions", () => {
  for (const key of ["selectedNodeId", "selectedEdgeId"]) {
    const { state, menu, actions, show } = createHarness();
    state[key] = "selected-id";
    show();
    assert.equal(menu.hidden, false, key);
    assert.equal(actions.delete.hidden, false, key);
    assert.equal(actions.clear.hidden, false, key);
  }
});