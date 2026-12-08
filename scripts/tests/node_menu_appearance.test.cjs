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

test("node icons stay centered and selection outlines follow the shape at different display scales", {
  skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the browser appearance check",
  timeout: 30000,
}, t => {
  const root = path.resolve(__dirname, "../..");
  const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
  const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
  const palette = html.match(/<div class="flow-palette"[\s\S]*?<\/div>/)?.[0];
  assert.ok(palette);
  const button = source.match(/<button class="node-menu-button"[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(button);
  const shapes = ["rectangle", "rounded", "diamond", "circle", "ellipse", "parallelogram", "hexagon", "document", "cylinder"];
  const nodes = shapes.map((shape, index) => `<article class="story-node shape-${shape} selected" data-shape="${shape}" style="left:${70 + index % 3 * 270}px;top:${65 + Math.floor(index / 3) * 235}px">
    ${button}<div class="node-inner"><span class="node-type">情节</span><strong class="node-label">${shape}</strong></div>
  </article>`).join("");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-menu-appearance-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const fixture = path.join(temporary, "appearance.html");
  fs.writeFileSync(fixture, `<!doctype html><meta charset="utf-8"><style>${styles}
    body { overflow: auto; } .test-scene { position: relative; width: 960px; height: 800px; }
    .flow-palette { justify-content: flex-start; padding: 18px; }
  </style>${palette}<div class="test-scene">${nodes}</div><pre id="result"></pre><script>
    const errors = [];
    let checks = 0;
    let outlineChecks = 0;
    let previewChecks = 0;
    for (const scale of [1, 1.25, 1.5, 2]) {
      document.documentElement.style.zoom = scale;
      document.body.style.fontSize = (12 * scale) + "px";
      const template = document.querySelector('.node-template[data-shape="hexagon"]');
      const preview = template.querySelector("svg.shape-preview.hexagon");
      const polygon = preview?.querySelector("polygon");
      if (!polygon) errors.push("hexagon preview is missing its closed vector outline");
      else {
        const points = [...polygon.points];
        const style = getComputedStyle(polygon);
        const stroke = parseFloat(style.strokeWidth);
        const viewBox = preview.viewBox.baseVal;
        if (points.length !== 6) errors.push("hexagon preview must have six vertices");
        if (style.stroke !== "rgb(37, 99, 235)" || stroke <= 0) errors.push("hexagon preview is missing the blue stroke");
        if (getComputedStyle(preview).clipPath !== "none") errors.push("hexagon preview stroke is clipped");
        for (let index = 0; index < points.length; index++) {
          const point = points[index];
          const next = points[(index + 1) % points.length];
          if (!polygon.isPointInStroke(new DOMPoint((point.x + next.x) / 2, (point.y + next.y) / 2))) errors.push("hexagon preview side " + index + " is missing its stroke");
          if (point.x - stroke / 2 < viewBox.x || point.x + stroke / 2 > viewBox.x + viewBox.width || point.y - stroke / 2 < viewBox.y || point.y + stroke / 2 > viewBox.y + viewBox.height) errors.push("hexagon preview stroke exceeds the viewport");
        }
        const bounds = preview.getBoundingClientRect();
        const label = template.querySelector("span").getBoundingClientRect();
        const button = template.getBoundingClientRect();
        if (bounds.bottom > label.top + .1 || bounds.top < button.top || bounds.bottom > button.bottom) errors.push("hexagon preview overlaps its label or button boundary");
        if (preview.getAttribute("aria-hidden") !== "true" || preview.getAttribute("focusable") !== "false") errors.push("decorative hexagon preview changes keyboard behavior");
      }
      previewChecks++;
      for (const node of document.querySelectorAll(".story-node")) {
        const button = node.querySelector(".node-menu-button");
        const svg = button.querySelector("svg");
        const circles = [...svg.querySelectorAll("circle")];
        const bounds = button.getBoundingClientRect();
        const dots = circles.map(circle => circle.getBoundingClientRect());
        const centerX = bounds.left + bounds.width / 2;
        const centerY = bounds.top + bounds.height / 2;
        const dotsX = (Math.min(...dots.map(dot => dot.left)) + Math.max(...dots.map(dot => dot.right))) / 2;
        const dotsY = (Math.min(...dots.map(dot => dot.top)) + Math.max(...dots.map(dot => dot.bottom))) / 2;
        const label = node.dataset.shape + " at " + scale;
        if (Math.abs(centerX - dotsX) > .15 || Math.abs(centerY - dotsY) > .15) errors.push(label + ": off-center dots");
        if (Math.abs(bounds.width - bounds.height) > .15 || Math.abs(bounds.width - 27 * scale) > .15) errors.push(label + ": changed button size");
        if (dots.some(dot => dot.left < bounds.left || dot.right > bounds.right || dot.top < bounds.top || dot.bottom > bounds.bottom)) errors.push(label + ": overflowing dots");
        if (getComputedStyle(button).padding !== "0px") errors.push(label + ": non-zero padding");
        if (getComputedStyle(svg).pointerEvents !== "none") errors.push(label + ": icon intercepts clicks");
        if (centerX < innerWidth && centerY < innerHeight && document.elementFromPoint(centerX, centerY) !== button) errors.push(label + ": button center is not clickable");
        checks++;
      }
      const parallelogram = document.querySelector(".shape-parallelogram");
      for (const color of ["blue", "violet", "green", "amber", "rose", "slate"]) {
        parallelogram.dataset.color = color;
        for (const height of [82, 126, 190]) {
          parallelogram.style.height = height + "px";
          parallelogram.classList.remove("selected");
          const before = parallelogram.getBoundingClientRect();
          const shapeBefore = getComputedStyle(parallelogram, "::before");
          const transformBefore = shapeBefore.transform;
          const radiusBefore = shapeBefore.borderRadius;
          if (shapeBefore.outlineStyle !== "none" && parseFloat(shapeBefore.outlineWidth) > 0) errors.push("unselected parallelogram has selection outline");
          parallelogram.classList.add("selected");
          const bounds = parallelogram.getBoundingClientRect();
          const outer = getComputedStyle(parallelogram);
          const shape = getComputedStyle(parallelogram, "::before");
          const label = "parallelogram " + color + " height " + height + " scale " + scale;
          if (outer.outlineWidth !== "0px" || outer.boxShadow !== "none") errors.push(label + ": rectangular selection outline remains");
          // Chromium snaps outline widths to device pixels at fractional zoom levels.
          if (Math.abs(parseFloat(shape.outlineWidth) - 3) > 1 / scale || shape.outlineStyle !== "solid") errors.push(label + ": missing shape selection outline (" + shape.outlineWidth + " " + shape.outlineStyle + ")");
          if (shape.borderTopColor !== outer.getPropertyValue("--node-color").trim()) {
            const probe = document.createElement("span");
            probe.style.color = outer.getPropertyValue("--node-color");
            parallelogram.append(probe);
            if (shape.borderTopColor !== getComputedStyle(probe).color) errors.push(label + ": border does not follow node color");
            probe.remove();
          }
          const transform = new DOMMatrix(shape.transform);
          if (shape.transform !== transformBefore || Math.abs(transform.c - Math.tan(-12 * Math.PI / 180)) > .00001) errors.push(label + ": outline no longer shares the shape skew");
          if (shape.borderRadius !== radiusBefore) errors.push(label + ": selection changes corner geometry");
          if (["x", "y", "width", "height"].some(key => Math.abs(before[key] - bounds[key]) > .01)) errors.push(label + ": selection changes layout and connection anchors");
          if (outer.overflow !== "visible" || outer.pointerEvents !== "auto") errors.push(label + ": menu or connection handles may be clipped or unclickable");
          outlineChecks++;
        }
      }
      parallelogram.style.removeProperty("height");
      delete parallelogram.dataset.color;
    }
    document.documentElement.style.zoom = 1;
    document.body.style.fontSize = "16px";
    document.getElementById("result").textContent = JSON.stringify({ checks, outlineChecks, previewChecks, errors });
  </script>`);
  const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    `--user-data-dir=${path.join(temporary, "profile")}`, "--window-size=1100,1000", "--dump-dom"];
  if (process.env.LEE_VISUAL_OUTPUT) {
    const screenshot = path.resolve(process.env.LEE_VISUAL_OUTPUT);
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    args.push(`--screenshot=${screenshot}`);
  }
  args.push(pathToFileURL(fixture).href);
  const result = spawnSync(browser, args, { encoding: "utf8", timeout: 20000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
  assert.ok(output, "the browser must report geometry measurements");
  const measurements = JSON.parse(output);
  assert.equal(measurements.checks, 36);
  assert.equal(measurements.outlineChecks, 72);
  assert.equal(measurements.previewChecks, 4);
  assert.deepEqual(measurements.errors, []);
});