const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const vm = require("node:vm");

const browser = process.env.LEE_BROWSER_EXECUTABLE || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(filename => fs.existsSync(filename));

for (const width of [1440, 1176, 800, 640, 360]) {
  test(`English minimap text shrinks by 12% at ${width}px without scaling its diagram, controls or Chinese text`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the minimap browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const baseline = styles.replace(/\/\* English minimap text only\. \*\/[\s\S]*?\/\* End English minimap text\. \*\//g, "");
    assert.notEqual(styles, baseline);
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const minimap = html.match(/<aside id="minimapPanel"[\s\S]*?<\/aside>/)?.[0];
    assert.ok(minimap, "use the actual minimap markup");
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const catalog = JSON.parse(fs.readFileSync(path.join(root, "frontend/locales/en-US.json"), "utf8"));
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-minimap-text-"));
    t.after(() => fs.rmSync(temporary, { recursive:true, force:true, maxRetries:5, retryDelay:100 }));
    const fixture = path.join(temporary, "minimap.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="appStyles">${styles}</style><style>
        #mapViewport { position:relative; width:100%; height:100dvh; }
        #canvasSample { width:168px; height:82px; font-size:14px; }
      </style><body><div id="mapViewport" class="map-viewport"><div id="canvasSample">Canvas sample</div>${minimap}</div><pre id="result" hidden></pre>
      <script>${localization}</script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const sheet = document.querySelector("#appStyles");
          const baseline = ${JSON.stringify(baseline)};
          const originalStyles = sheet.textContent;
          const panel = document.querySelector("#minimapPanel");
          panel.classList.remove("hidden");
          // CSS zoom alone does not recalculate vh like browser page zoom does.
          const setZoom = zoom => {
            document.documentElement.style.zoom = zoom;
            document.querySelector("#mapViewport").style.height = innerHeight / zoom + "px";
          };
          const svg = document.querySelector("#minimapSvg");
          svg.setAttribute("viewBox", "0 0 800 600");
          svg.innerHTML = '<g class="minimap-nodes"><rect x="90" y="180" width="168" height="82" rx="12" fill="#60a5fa"/></g><rect class="minimap-viewport-rect" x="30" y="40" width="700" height="500"/>';
          const text = [...panel.querySelectorAll(".minimap-handle strong, .minimap-handle span, .minimap-actions button")];
          const buttons = [...panel.querySelectorAll("button")];
          const snapshot = () => [...panel.querySelectorAll("*"), panel, document.querySelector("#canvasSample")].map(element => {
            const rect = element.getBoundingClientRect();
            const s = getComputedStyle(element);
            return { x:rect.x, y:rect.y, width:rect.width, height:rect.height, font:s.fontSize, zoom:s.zoom, color:s.color, padding:s.padding, gap:s.gap };
          });
          for (const zoom of [1, 1.25, 1.5]) {
            setZoom(zoom);
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              sheet.textContent = baseline;
              const chineseBefore = snapshot();
              sheet.textContent = originalStyles;
              check(JSON.stringify(snapshot()) === JSON.stringify(chineseBefore), "Chinese minimap unchanged at " + zoom + "/night=" + night);
            }
          }
          window.fetch = async () => ({ ok:true, json:async () => (${JSON.stringify(catalog)}) });
          localStorage.setItem("motu.language", "en-US");
          await MotuI18n.init();
          check(JSON.stringify(text.map(element => element.textContent.trim())) === JSON.stringify(["Canvas Navigation", "Drag here to move the minimap", "Lock hand tool", "Return to center"]), "real English translations cover all four minimap labels");
          for (const zoom of [1, 1.25, 1.5]) {
            setZoom(zoom);
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              for (const active of [false, true]) {
                buttons[0].classList.toggle("active", active);
                buttons[0].setAttribute("aria-pressed", String(active));
                const label = innerWidth + "/zoom=" + zoom + "/night=" + night + "/active=" + active;
                sheet.textContent = baseline;
                const before = text.map(element => ({ font:parseFloat(getComputedStyle(element).fontSize), color:getComputedStyle(element).color }));
                const panelWidth = panel.getBoundingClientRect().width;
                const diagram = svg.getBoundingClientRect();
                const controls = buttons.map(button => button.getBoundingClientRect());
                sheet.textContent = originalStyles;
                text.forEach((element, index) => {
                  const s = getComputedStyle(element);
                  check(Math.abs(parseFloat(s.fontSize) - before[index].font * .88) < .001, label + ": font is exactly 88%: " + element.textContent.trim(), s.fontSize);
                  check(s.zoom === "1" && s.transform === "none" && s.color === before[index].color, label + ": only text size changes, not element scale or color");
                });
                check(getComputedStyle(panel).zoom === "1" && Math.abs(panel.getBoundingClientRect().width - panelWidth) < .1, label + ": minimap width and overall scale stay unchanged");
                const diagramAfter = svg.getBoundingClientRect();
                check(Math.abs(diagram.width - diagramAfter.width) < .1 && Math.abs(diagram.height - diagramAfter.height) < .1, label + ": navigation diagram dimensions stay unchanged");
                buttons.forEach((button, index) => {
                  const rect = button.getBoundingClientRect();
                  check(Math.abs(rect.width - controls[index].width) < .1 && Math.abs(rect.height - controls[index].height) < .1, label + ": button hit area stays unchanged");
                  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                  check(hit === button || button.contains(hit), label + ": minimap button remains clickable");
                });
                const sample = document.querySelector("#canvasSample");
                check(getComputedStyle(sample).fontSize === "14px" && Math.abs(sample.getBoundingClientRect().width - 168 * zoom) < 1, label + ": canvas and node typography are unchanged");
                check(document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1, label + ": no page-wide horizontal overflow");
              }
            }
          }
          setZoom(1);
          document.body.classList.remove("night-mode");
          buttons[0].classList.remove("active");
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></body></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename:"minimap-text-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_MINIMAP_TEXT_VISUAL_OUTPUT && width === 1176) {
      const screenshot = path.resolve(process.env.LEE_MINIMAP_TEXT_VISUAL_OUTPUT);
      fs.mkdirSync(path.dirname(screenshot), { recursive:true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:3 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result" hidden="">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report minimap text checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 190);
    assert.deepEqual(measurements.errors.slice(0, 12), [], measurements.errors.length + " failed minimap checks");
  });
}