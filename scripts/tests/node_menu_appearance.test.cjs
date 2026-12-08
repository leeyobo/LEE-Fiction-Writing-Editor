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

test("vector menu dots remain centered on all shapes and at different display scales", {
  skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the browser appearance check",
  timeout: 30000,
}, t => {
  const root = path.resolve(__dirname, "../..");
  const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
  const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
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
  </style><div class="test-scene">${nodes}</div><pre id="result"></pre><script>
    const errors = [];
    let checks = 0;
    for (const scale of [1, 1.25, 1.5, 2]) {
      document.documentElement.style.zoom = scale;
      document.body.style.fontSize = (12 * scale) + "px";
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
    }
    document.documentElement.style.zoom = 1;
    document.body.style.fontSize = "16px";
    document.getElementById("result").textContent = JSON.stringify({ checks, errors });
  </script>`);
  const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    `--user-data-dir=${path.join(temporary, "profile")}`, "--window-size=1100,900", "--dump-dom"];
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
  assert.deepEqual(measurements.errors, []);
});