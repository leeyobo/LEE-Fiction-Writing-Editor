const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const browser = process.env.LEE_BROWSER_EXECUTABLE || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(filename => fs.existsSync(filename));

test("Ctrl+wheel zoom anchors the pointer and preserves map editing, navigation and page layout", {
  skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the browser zoom check",
  timeout: 30000,
}, t => {
  const root = path.resolve(__dirname, "../..");
  const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
  const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
  assert.match(source, startup);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-canvas-zoom-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const scriptPath = path.join(temporary, "test-app.js");
  fs.writeFileSync(scriptPath, source.replace(startup, "\n") + String.raw`
    (async () => {
      const results = [];
      const check = (name, condition, actual) => results.push({ name, passed: Boolean(condition), actual });
      const near = (a, b, tolerance = .1) => Math.abs(a - b) <= tolerance;
      const frames = [];
      window.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
      window.cancelAnimationFrame = () => {};
      const flushFrames = () => { while (frames.length) frames.shift()(); };
      // Synthetic pointer events do not acquire native pointer capture.
      Element.prototype.setPointerCapture = () => {};
      Element.prototype.releasePointerCapture = () => {};
      const requests = [];
      let generated = 0;
      api = async (url, options) => {
        const payload = JSON.parse(options.body);
        requests.push({ url, payload });
        return options.method === "POST"
          ? { ...payload, id: "created-" + (++generated), map_id: state.activeMapId, pending: false }
          : payload;
      };
      toast = () => {};
      setSaveState = () => {};
      renderStoryMaps = () => {};
      renderLinkedNodes = () => {};
      state.project = {
        id: "project-test", title: "缩放测试", maps: [{ id: "map-1", title: "主故事线" }, { id: "map-2", title: "支线" }],
        chapters: [], notes: [], volumes: [],
        nodes: [
          { id: "a", map_id: "map-1", x: 80, y: 90, shape: "rectangle", label: "开始", node_type: "plot", color: "blue" },
          { id: "b", map_id: "map-1", x: 400, y: 200, shape: "hexagon", label: "分支", node_type: "plot", color: "blue" },
        ],
        edges: [{ id: "ab", map_id: "map-1", source_id: "a", target_id: "b", source_port: "right", target_port: "left", label: "下一步", color: "blue", line_style: "dashed" }],
      };
      state.activeMapId = "map-1";
      bindEvents();
      renderMap();
      flushFrames();
      const viewport = $("#mapViewport");
      const viewportRect = viewport.getBoundingClientRect();
      check("real application viewport is measurable", viewportRect.width > 500 && viewportRect.height > 300, viewportRect.toJSON());
      const wheel = (target, options = {}) => {
        const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: viewportRect.left + 300, clientY: viewportRect.top + 180, deltaY: -120, ctrlKey: true, ...options });
        target.dispatchEvent(event);
        return event;
      };
      const pointer = (target, type, x, y, options = {}) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0,
        buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, ...options,
      }));
      const anchor = { x: viewportRect.left + 300, y: viewportRect.top + 180 };
      const pageWidth = document.documentElement.clientWidth;
      const toolbarWidth = $(".map-toolbar").getBoundingClientRect().width;
      const projectBefore = JSON.stringify(state.project);
      const worldBefore = canvasClientPointToWorld(anchor.x, anchor.y);
      const firstWheel = wheel(viewport);
      const worldAfter = canvasClientPointToWorld(anchor.x, anchor.y);
      check("Ctrl+wheel cancels browser page zoom", firstWheel.defaultPrevented);
      check("wheel up zooms in", state.canvasZoom > 1, state.canvasZoom);
      check("the world point under the cursor does not move", near(worldBefore.x, worldAfter.x) && near(worldBefore.y, worldAfter.y));
      wheel(viewport, { deltaY: 120 });
      check("wheel down zooms out symmetrically", near(state.canvasZoom, 1, 1e-10), state.canvasZoom);
      check("zoom alone does not write or change map data", !requests.length && JSON.stringify(state.project) === projectBefore);
      check("toolbars and page are not scaled", document.documentElement.clientWidth === pageWidth && near($(".map-toolbar").getBoundingClientRect().width, toolbarWidth));
      for (const [mode, delta] of [[0, -16], [1, -1]]) {
        zoomCanvasAt(1);
        wheel(viewport, { deltaMode: mode, deltaY: delta });
        check("pixel and line wheel deltas are normalized " + mode, near(state.canvasZoom, Math.exp(.032), 1e-10), state.canvasZoom);
      }
      zoomCanvasAt(1);
      wheel(viewport, { deltaMode: 2, deltaY: -1 });
      check("page wheel deltas stay bounded", state.canvasZoom > 1 && state.canvasZoom <= Math.exp(.48));
      const beforePan = { ...state.camera };
      const beforePanZoom = state.canvasZoom;
      wheel(viewport, { ctrlKey: false, deltaX: 22, deltaY: 35 });
      check("ordinary wheel still pans in screen pixels", near(state.camera.x, beforePan.x - 22) && near(state.camera.y, beforePan.y - 35) && state.canvasZoom === beforePanZoom);
      for (const target of [$("#minimapSvg"), $("#canvasZoomReset"), $("#canvasContextMenu")]) {
        const zoom = state.canvasZoom;
        const event = wheel(target);
        check("map overlays do not accidentally zoom the map or page", event.defaultPrevented && state.canvasZoom === zoom);
      }
      const dragZoom = state.canvasZoom;
      wheel(viewport, { buttons: 1 });
      check("zoom does not interrupt a held-button drag", state.canvasZoom === dragZoom);
      zoomCanvasAt(100);
      check("maximum zoom is limited to 250%", state.canvasZoom === 2.5 && $("#canvasZoomIn").disabled && $("#canvasZoomReset").textContent === "250%");
      wheel(viewport, { deltaY: -100000 });
      check("wheel at maximum remains bounded", state.canvasZoom === 2.5);
      zoomCanvasAt(.001);
      check("minimum zoom is limited to 25%", state.canvasZoom === .25 && $("#canvasZoomOut").disabled && $("#canvasZoomReset").textContent === "25%");
      wheel(viewport, { deltaY: 100000 });
      check("wheel at minimum remains bounded", state.canvasZoom === .25);
      zoomCanvasAt(NaN);
      check("invalid zoom values cannot corrupt the camera", state.canvasZoom === .25 && Number.isFinite(state.camera.x));
      $("#canvasZoomReset").click();
      check("percentage button restores 100%", state.canvasZoom === 1 && !$("#canvasZoomIn").disabled && !$("#canvasZoomOut").disabled);
      $("#canvasZoomIn").click();
      check("plus button zooms in", near(state.canvasZoom, 1.2));
      $("#canvasZoomOut").click();
      check("minus button zooms out", near(state.canvasZoom, 1));

      for (const zoom of [.25, .5, 1, 1.5, 2.5]) {
        state.canvasZoom = zoom;
        state.camera = { x: 25, y: 30 };
        const pointerWorld = canvasClientPointToWorld(anchor.x, anchor.y);
        wheel(viewport, { deltaY: zoom === 2.5 ? 50 : -50 });
        const pointerWorldAfter = canvasClientPointToWorld(anchor.x, anchor.y);
        check("cursor anchoring also works on a panned, scaled map " + zoom, near(pointerWorld.x, pointerWorldAfter.x) && near(pointerWorld.y, pointerWorldAfter.y));
        zoomCanvasAt(zoom, anchor.x, anchor.y);
        state.project.nodes[0].x = 80; state.project.nodes[0].y = 90;
        state.project.nodes[1].x = 400; state.project.nodes[1].y = 200;
        state.selectedNodeIds = new Set(["a", "b"]);
        state.selectedNodeId = null;
        state.selectedEdgeIds.clear();
        state.selectedEdgeId = null;
        renderMap(); flushFrames();
        const nodeA = document.querySelector('.story-node[data-node-id="a"]');
        const nodeB = document.querySelector('.story-node[data-node-id="b"]');
        const a = nodeA.getBoundingClientRect();
        const b = nodeB.getBoundingClientRect();
        const edge = document.querySelector("#edgeLayer .edge-line");
        const start = edge.getPointAtLength(0);
        const end = edge.getPointAtLength(edge.getTotalLength());
        check("node position and dimensions scale " + zoom, near(a.left - viewportRect.left, 25 + 80 * zoom) && near(a.width, 168 * zoom) && near(b.width, 168 * zoom));
        check("connection source stays on the visible node " + zoom, near(start.x, a.right - viewportRect.left) && near(start.y, a.top + a.height / 2 - viewportRect.top));
        check("connection target stays on the visible node " + zoom, near(end.x, b.left - viewportRect.left) && near(end.y, b.top + b.height / 2 - viewportRect.top));
        check("connection line and label scale with the map " + zoom, near(parseFloat(getComputedStyle(edge).strokeWidth), 2.2 * zoom) && near(parseFloat(getComputedStyle(document.querySelector(".edge-label")).fontSize), 11 * zoom));
        check("connection label offset scales with its font " + zoom, near(+document.querySelector(".edge-label").getAttribute("y"), (start.y + end.y) / 2 - 7 * zoom));
        const scaledCurve = connectorPath({ x: 10 * zoom, y: 20 * zoom }, { x: 310 * zoom, y: 150 * zoom }, "right", "left").match(/-?\d+(?:\.\d+)?/g).map(Number);
        // Compare with the same world geometry at 100%, not with twice-scaled control limits.
        const currentZoom = state.canvasZoom;
        state.canvasZoom = 1;
        const referenceCurve = connectorPath({ x: 10, y: 20 }, { x: 310, y: 150 }, "right", "left").match(/-?\d+(?:\.\d+)?/g).map(Number);
        state.canvasZoom = currentZoom;
        check("connection curve shape scales uniformly " + zoom, scaledCurve.length === referenceCurve.length && scaledCurve.every((coordinate, index) => near(coordinate / zoom, referenceCurve[index])));
        check("connection hit area stays usable at every scale " + zoom, near(parseFloat(getComputedStyle(document.querySelector(".edge-hit")).strokeWidth), 16));
        check("grid scales with the map " + zoom, near(parseFloat(viewport.style.backgroundSize), 24 * zoom));
        const world = canvasClientPointToWorld(a.left + a.width / 2, a.top + a.height / 2);
        check("client to world conversion stays accurate " + zoom, near(world.x, 164) && near(world.y, 90 + a.height / zoom / 2));
        const mini = $("#minimapViewportRect");
        check("navigation rectangle covers the actual visible world " + zoom, near(+mini.getAttribute("width"), viewport.clientWidth / zoom) && near(+mini.getAttribute("height"), viewport.clientHeight / zoom) && near(+mini.getAttribute("x"), -25 / zoom));
        pointer(nodeA, "pointerdown", a.left + a.width / 2, a.top + a.height / 2);
        pointer(nodeA, "pointermove", a.left + a.width / 2 + 40, a.top + a.height / 2 + 20);
        const dragged = nodeA.getBoundingClientRect();
        check("node follows the pointer without jumping " + zoom, near(dragged.left - a.left, 40) && near(dragged.top - a.top, 20));
        check("group dragging keeps world spacing " + zoom, near(state.project.nodes[0].x, 80 + 40 / zoom) && near(state.project.nodes[1].x - state.project.nodes[0].x, 320));
        pointer(nodeA, "pointerup", a.left + a.width / 2 + 40, a.top + a.height / 2 + 20);
        await Promise.resolve();
        check("saved drag coordinates are world units " + zoom, requests.some(request => request.url === "/api/nodes/a" && near(request.payload.x, 80 + 40 / zoom)));
        const port = nodeB.querySelector('[data-port="left"]');
        const pr = port.getBoundingClientRect();
        const snap = updateConnectionTarget(pr.left + pr.width / 2, pr.top + pr.height / 2, "a", viewportRect);
        check("connection snapping uses visible ports " + zoom, snap?.targetId === "b" && snap.targetPort === "left" && near(snap.pointer.x, pr.left + pr.width / 2 - viewportRect.left));
        clearConnectionTargets();
        const sourcePort = nodeA.querySelector('[data-port="right"]');
        const sourcePortRect = sourcePort.getBoundingClientRect();
        pointer(sourcePort, "pointerdown", sourcePortRect.left + sourcePortRect.width / 2, sourcePortRect.top + sourcePortRect.height / 2);
        pointer(window, "pointermove", pr.left + pr.width / 2, pr.top + pr.height / 2);
        flushFrames();
        check("port drag preview snaps to the scaled target " + zoom, state.portDrag?.snapTarget?.targetId === "b" && near(state.portDrag.pointer.x, snap.pointer.x) && Boolean(document.querySelector(".edge-preview")));
        const zoomDuringPortDrag = state.canvasZoom;
        wheel(viewport);
        check("wheel does not disrupt a port connection " + zoom, state.canvasZoom === zoomDuringPortDrag);
        pointer(window, "pointerup", pr.left + pr.width / 2, pr.top + pr.height / 2);
        await Promise.resolve();
        check("port drag still creates the intended connection " + zoom, state.portDrag === null && requests.some(request => request.url.endsWith("/edges") && request.payload.source_id === "a" && request.payload.target_id === "b" && request.payload.target_port === "left"));
        const selected = nodeA.getBoundingClientRect();
        pointer(viewport, "pointerdown", selected.left - 4, selected.top - 4, { shiftKey: true });
        pointer(window, "pointermove", selected.right + 4, selected.bottom + 4, { shiftKey: true });
        pointer(window, "pointerup", selected.right + 4, selected.bottom + 4, { shiftKey: true });
        flushFrames();
        check("region selection still selects scaled nodes " + zoom, state.selectedNodeIds.has("a"));
        const originCamera = { ...state.camera };
        pointer(viewport, "pointerdown", viewportRect.left + 10, viewportRect.top + 10);
        pointer(window, "pointermove", viewportRect.left + 35, viewportRect.top + 25);
        pointer(window, "pointerup", viewportRect.left + 35, viewportRect.top + 25);
        check("dragging blank space remains screen-pixel panning " + zoom, near(state.camera.x, originCamera.x + 25) && near(state.camera.y, originCamera.y + 15));
        centerCanvasOnWorldPoint(300, 240);
        check("centering a world point respects scale " + zoom, near(state.camera.x + 300 * zoom, viewport.clientWidth / 2) && near(state.camera.y + 240 * zoom, viewport.clientHeight / 2));
        const svg = $("#minimapSvg");
        const sr = svg.getBoundingClientRect();
        const cb = { ...state.canvasBounds };
        const targetX = cb.minX + .6 * (cb.maxX - cb.minX);
        const targetY = cb.minY + .4 * (cb.maxY - cb.minY);
        pointer(svg, "pointerdown", sr.left + sr.width * .6, sr.top + sr.height * .4);
        pointer(window, "pointerup", sr.left + sr.width * .6, sr.top + sr.height * .4);
        check("navigation click centers the chosen world point " + zoom, near(state.camera.x + targetX * zoom, viewport.clientWidth / 2) && near(state.camera.y + targetY * zoom, viewport.clientHeight / 2));
        const miniBefore = { ...state.camera };
        const miniBounds = { ...state.canvasBounds };
        pointer($("#minimapViewportRect"), "pointerdown", sr.left + sr.width / 2, sr.top + sr.height / 2);
        pointer(window, "pointermove", sr.left + sr.width / 2 + 10, sr.top + sr.height / 2 + 8);
        pointer(window, "pointerup", sr.left + sr.width / 2 + 10, sr.top + sr.height / 2 + 8);
        check("navigation dragging uses zoomed screen translation " + zoom, near(state.camera.x, miniBefore.x - 10 * (miniBounds.maxX - miniBounds.minX) / sr.width * zoom) && near(state.camera.y, miniBefore.y - 8 * (miniBounds.maxY - miniBounds.minY) / sr.height * zoom));
        const menuNode = document.querySelector('.story-node[data-node-id="a"]');
        const menuNodeRect = menuNode.getBoundingClientRect();
        menuNode.querySelector(".node-menu-button").click(); flushFrames();
        const menu = $("#canvasContextMenu");
        const menuX = Math.max(8, Math.min(viewportRect.width - menu.offsetWidth - 8, menuNodeRect.left + menuNodeRect.width / 2 - viewportRect.left));
        const menuY = Math.max(8, Math.min(viewportRect.height - menu.offsetHeight - 8, menuNodeRect.top + menuNodeRect.height / 2 - viewportRect.top));
        check("three-dot menus keep their screen-space node anchor " + zoom, !menu.hidden && near(parseFloat(menu.style.left), menuX) && near(parseFloat(menu.style.top), menuY));
        menu.hidden = true;
      }

      zoomCanvasAt(.5);
      rememberActiveMapView();
      const saved = { camera: { ...state.camera }, zoom: state.canvasZoom };
      restoreMapView("map-2");
      check("a new map starts at 100%", state.canvasZoom === 1 && state.camera.x === 0 && state.camera.y === 0);
      restoreMapView("map-1");
      check("returning to a map restores its own zoom and camera", state.canvasZoom === saved.zoom && state.camera.x === saved.camera.x && state.camera.y === saved.camera.y);
      applyCamera();
      const template = document.querySelector('.node-template[data-shape="rectangle"]');
      const templateBounds = template.getBoundingClientRect();
      const dropX = viewportRect.left + 430, dropY = viewportRect.top + 240;
      const dropWorld = canvasClientPointToWorld(dropX, dropY);
      pointer(template, "pointerdown", templateBounds.left + 10, templateBounds.top + 10);
      pointer(template, "pointermove", dropX, dropY);
      pointer(template, "pointerup", dropX, dropY);
      await Promise.resolve(); flushFrames();
      const dropRequest = requests.find(request => request.url.endsWith("/nodes") && request.payload.x !== undefined);
      check("palette drop creates a node at the cursor in world units", dropRequest && near(dropRequest.payload.x, dropWorld.x - 80) && near(dropRequest.payload.y, dropWorld.y - 40), dropRequest);
      const centeredWorld = canvasViewportPointToWorld(viewport.clientWidth / 2, viewport.clientHeight / 2);
      await addNode("plot", "rectangle"); flushFrames();
      const latest = requests[requests.length - 1].payload;
      check("click-added nodes stay near the visible center", Math.abs(latest.x + 84 - centeredWorld.x) <= 50 && Math.abs(latest.y + 50 - centeredWorld.y) <= 40);
      zoomCanvasAt(.25);
      state.camera = { x: 1e9, y: -1e9 };
      applyCamera();
      const visible = visibleCanvasWorldBounds();
      check("camera limits remain in world units when zoomed out", visible.left >= state.canvasAnchor.x - MAX_CANVAS_RADIUS - .1 && visible.bottom <= state.canvasAnchor.y + MAX_CANVAS_RADIUS + .1);
      zoomCanvasAt(1);
      centerCanvasOnAnchor();
      check("return to center respects the original anchor", near(state.camera.x + state.canvasAnchor.x * state.canvasZoom, viewport.clientWidth / 2));
      const finalEdge = document.querySelector('#edgeLayer .edge-line[data-edge-id="ab"]');
      const finalA = document.querySelector('.story-node[data-node-id="a"]').getBoundingClientRect();
      const finalB = document.querySelector('.story-node[data-node-id="b"]').getBoundingClientRect();
      const screenStart = finalEdge.getPointAtLength(0).matrixTransform(finalEdge.getScreenCTM());
      const screenEnd = finalEdge.getPointAtLength(finalEdge.getTotalLength()).matrixTransform(finalEdge.getScreenCTM());
      check("final SVG screen transform still aligns the source", near(screenStart.x, finalA.right) && near(screenStart.y, finalA.top + finalA.height / 2), { point: { x: screenStart.x, y: screenStart.y }, box: finalA.toJSON(), viewport: viewport.getBoundingClientRect().toJSON() });
      check("final SVG screen transform still aligns the target", near(screenEnd.x, finalB.left) && near(screenEnd.y, finalB.top + finalB.height / 2), { point: { x: screenEnd.x, y: screenEnd.y }, box: finalB.toJSON() });
      document.querySelector("#zoomTestResult").textContent = JSON.stringify({ results });
    })().catch(error => { document.querySelector("#zoomTestResult").textContent = JSON.stringify({ error: error.stack }); });
  `);
  const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
    .replace(/<link\b[^>]*>/g, "")
    .replace('class="startup-loading"', 'class=""')
    .replace("</head>", `<style>${styles}\n#startupScreen { display:none !important; } #zoomTestResult { display:none; }</style></head>`)
    .replace("</body>", `<pre id="zoomTestResult"></pre><script src="${pathToFileURL(scriptPath).href}"></script></body>`);
  const fixture = path.join(temporary, "zoom.html");
  fs.writeFileSync(fixture, html);
  const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    `--user-data-dir=${path.join(temporary, "profile")}`, "--window-size=1440,1000", "--dump-dom"];
  if (process.env.LEE_ZOOM_VISUAL_OUTPUT) {
    const screenshot = path.resolve(process.env.LEE_ZOOM_VISUAL_OUTPUT);
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    args.push(`--screenshot=${screenshot}`);
  }
  args.push(pathToFileURL(fixture).href);
  const result = spawnSync(browser, args,
  { encoding: "utf8", timeout: 20000, windowsHide: true, maxBuffer: 3 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.match(/<pre id="zoomTestResult">([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(output, "the browser must report zoom checks");
  const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  assert.equal(measurements.error, undefined, measurements.error);
  assert.ok(measurements.results.length > 90);
  assert.deepEqual(measurements.results.filter(item => !item.passed), []);
});