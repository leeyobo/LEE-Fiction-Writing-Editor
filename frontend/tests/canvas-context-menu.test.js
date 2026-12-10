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
  const layer = { listeners: {}, addEventListener(type, handler) { this.listeners[type] = handler; } };
  const elements = { "#canvasContextMenu": menu, "#quickColorPalette": palette, "#mapViewport": viewport, "#nodeLayer": layer };
  const context = vm.createContext({
    window: {},
    location: { hostname: "localhost", protocol: "http:" },
    localStorage: { getItem: () => null },
    document: {
      body: { classList: { toggle() {} } },
      querySelectorAll() { return []; },
      querySelector(selector) {
        assert.ok(elements[selector], `unexpected document selector: ${selector}`);
        return elements[selector];
      },
    },
  });
  script.runInContext(context);
  const { state, showCanvasContextMenu, bindNodeInteractions } = vm.runInContext("({ state, showCanvasContextMenu, bindNodeInteractions })", context);
  state.project = { nodes: [{ id: "node-1" }, { id: "node-2", chapter_id: "chapter-1" }] };
  bindNodeInteractions();
  const emptyRect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  const clickNodeMenu = (nodeId, rect, { nestedIcon = false } = {}) => {
    let detached = false;
    // Selecting a node re-renders the layer: old DOM elements then have zero-sized bounds.
    context.window.onRenderMap = () => { detached = true; };
    vm.runInContext("renderMap = () => window.onRenderMap();", context);
    const node = { dataset: { nodeId }, getBoundingClientRect: () => detached ? emptyRect : rect };
    const button = {
      getBoundingClientRect: () => detached ? emptyRect : { ...rect, width: 27, height: 27 },
      closest(selector) {
        if (selector === ".story-node") return node;
        if (selector === ".node-menu-button") return button;
        return null;
      },
    };
    const target = nestedIcon ? { closest: selector => button.closest(selector) } : button;
    layer.listeners.click({ target });
    assert.equal(detached, true, "the real node selection must re-render the layer");
  };
  return { state, menu, actions, palette, viewport, clickNodeMenu, show: () => showCanvasContextMenu(350, 250) };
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

test("the three-dot menu opens down and right from the node center after selection replaces its DOM", () => {
  const { state, menu, clickNodeMenu } = createHarness();
  state.selectedEdgeIds.add("edge-1");
  clickNodeMenu("node-1", { left: 450, top: 300, width: 180, height: 90 });
  assert.equal(state.selectedNodeId, "node-1");
  assert.equal(state.selectedEdgeIds.size, 0);
  assert.equal(menu.hidden, false);
  assert.deepEqual(menu.style, { left: "440px", top: "295px" });
});

test("the three-dot menu follows different shapes and their screen positions after panning", () => {
  const { menu, clickNodeMenu } = createHarness();
  clickNodeMenu("node-1", { left: 400, top: 290, width: 180, height: 90 });
  assert.deepEqual(menu.style, { left: "390px", top: "285px" });
  clickNodeMenu("node-2", { left: 750, top: 280, width: 170, height: 150 });
  assert.deepEqual(menu.style, { left: "735px", top: "305px" });
  clickNodeMenu("node-2", { left: 630, top: 350, width: 170, height: 150 });
  assert.deepEqual(menu.style, { left: "615px", top: "375px" });
});

test("menu size does not shift the node-center anchor when there is enough room", () => {
  const { menu, clickNodeMenu } = createHarness();
  menu.offsetWidth = 210;
  menu.offsetHeight = 280;
  clickNodeMenu("node-2", { left: 450, top: 300, width: 180, height: 90 });
  assert.deepEqual(menu.style, { left: "440px", top: "295px" });
});

test("node menus stay within every edge of the canvas", () => {
  for (const [left, top, expectedLeft, expectedTop] of [
    [100, 50, "8px", "8px"],
    [1090, 50, "818px", "8px"],
    [100, 740, "8px", "452px"],
    [1090, 740, "818px", "452px"],
  ]) {
    const { menu, clickNodeMenu } = createHarness();
    clickNodeMenu("node-1", { left, top, width: 10, height: 10 });
    assert.deepEqual(menu.style, { left: expectedLeft, top: expectedTop });
  }
});

test("node menus near the canvas boundary account for the actual menu size", () => {
  const { menu, clickNodeMenu } = createHarness();
  menu.offsetWidth = 210;
  menu.offsetHeight = 280;
  clickNodeMenu("node-2", { left: 1000, top: 650, width: 180, height: 90 });
  assert.deepEqual(menu.style, { left: "782px", top: "412px" });
});

test("clicks inside the new menu icon retain node selection and menu positioning", () => {
  const { state, menu, actions, clickNodeMenu } = createHarness();
  clickNodeMenu("node-2", { left: 450, top: 300, width: 180, height: 90 }, { nestedIcon: true });
  assert.equal(state.selectedNodeId, "node-2");
  assert.equal(menu.hidden, false);
  assert.equal(actions["unlink-chapter"].hidden, false);
  assert.deepEqual(menu.style, { left: "440px", top: "295px" });
});

test("the menu button uses symmetric vector dots rather than font-dependent text", () => {
  const markup = source.match(/<button class="node-menu-button"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(markup);
  assert.match(markup, /aria-label="节点操作"/);
  assert.match(markup, /<svg[^>]*viewBox="0 0 18 18"[^>]*aria-hidden="true"/);
  const dots = [...markup.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)]
    .map(match => match.slice(1).map(Number));
  assert.equal(dots.length, 3);
  assert.equal(dots[1][0], 9, "middle dot must be horizontally centered");
  assert.equal(dots[0][0] + dots[2][0], 18, "outer dots must be symmetric");
  assert.equal(dots[1][0] - dots[0][0], dots[2][0] - dots[1][0], "dots must be evenly spaced");
  for (const [, y, radius] of dots) {
    assert.equal(y, 9, "dots must be vertically centered");
    assert.equal(radius, dots[0][2], "dots must have the same size");
  }
  assert.doesNotMatch(markup, /•••/);
});