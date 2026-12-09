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

for (const width of [1920, 1440, 1288, 1176, 1024, 800, 640, 480, 360]) {
  test(`English map toolbar restores the Chinese styles at 88% at ${width}px without changing Chinese or canvas scale`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the toolbar browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const baseline = styles.replace(/\/\* English map toolbar only\. \*\/[\s\S]*?\/\* End English map toolbar\. \*\//g, "");
    assert.notEqual(styles, baseline);
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const toolbar = html.match(/<div class="map-toolbar">[\s\S]*?(?=\s*<div id="mapViewport")/)?.[0];
    assert.ok(toolbar);
    const catalog = JSON.parse(fs.readFileSync(path.join(root, "frontend/locales/en-US.json"), "utf8"));
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-map-default-toolbar-"));
    t.after(() => fs.rmSync(temporary, { recursive:true, force:true, maxRetries:5, retryDelay:100 }));
    const fixture = path.join(temporary, "toolbar.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="appStyles">${styles}</style><style>
        .test-workspace { display:grid; grid-template-columns:var(--sidebar) minmax(0,1fr); height:100dvh; }
        @media(max-width:680px) { .test-workspace { grid-template-columns:minmax(0,1fr); } .test-sidebar { display:none; } }
        .test-map { display:flex; flex-direction:column; min-width:0; min-height:0; overflow:hidden; }
        #canvasSample { width:168px; height:82px; font-size:14px; } #result { display:none; }
      </style><div class="test-workspace"><aside class="test-sidebar"></aside><main class="test-map">${toolbar}<div id="mapViewport" class="map-viewport"><div id="canvasSample">Canvas sample</div></div></main></div><pre id="result"></pre>
      <script>${localization}</script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const sheet = document.querySelector("#appStyles");
          const originalStyles = sheet.textContent;
          const baseline = ${JSON.stringify(baseline)};
          const originalToolbar = document.querySelector(".map-toolbar").outerHTML;
          const appearance = element => {
            const s = getComputedStyle(element);
            return { display:s.display, fontSize:s.fontSize, fontFamily:s.fontFamily, fontWeight:s.fontWeight, color:s.color,
              background:s.backgroundColor, gap:s.gap, wrap:s.flexWrap, grow:s.flexGrow, shrink:s.flexShrink, basis:s.flexBasis,
              justify:s.justifyContent, align:s.alignItems, padding:s.padding, margin:s.margin, minWidth:s.minWidth,
              border:s.border, radius:s.borderRadius, transform:s.transform, overflow:s.overflow };
          };
          const children = bar => [...bar.querySelectorAll("*")];
          const geometry = () => [...document.querySelectorAll(".map-toolbar, .map-toolbar *, #canvasSample")].map(element => {
            const rect = element.getBoundingClientRect();
            return { x:rect.x, y:rect.y, width:rect.width, height:rect.height, style:appearance(element) };
          });
          for (const zoom of [1, 1.25, 1.5]) {
            document.documentElement.style.zoom = zoom;
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              document.documentElement.lang = "zh-CN";
              document.querySelector(".map-toolbar").outerHTML = originalToolbar;
              sheet.textContent = baseline;
              const chineseBefore = geometry();
              sheet.textContent = originalStyles;
              check(JSON.stringify(geometry()) === JSON.stringify(chineseBefore), "Chinese toolbar and canvas are unchanged at " + zoom + "/night=" + night);
              window.fetch = async () => ({ ok:true, json:async () => (${JSON.stringify(catalog)}) });
              localStorage.setItem("motu.language", "en-US");
              await MotuI18n.init();
              const bar = document.querySelector(".map-toolbar");
              const heading = bar.querySelector(".map-toolbar-heading");
              const palette = bar.querySelector(".flow-palette");
              const hint = bar.querySelector(".palette-hint");
              document.querySelector("#activeMapTitle").textContent = "Story Map 1";
              const label = innerWidth + "/zoom=" + zoom + "/night=" + night;
              const elements = children(bar);
              // Compare the same English labels against the unmodified Chinese/shared stylesheet.
              sheet.textContent = baseline;
              // Keep scale equal for style comparison: Chromium snaps border widths at the effective zoom.
              bar.style.zoom = ".88";
              const sharedAppearance = elements.map(appearance);
              const reference = bar.cloneNode(true);
              reference.style.cssText = "position:fixed;visibility:hidden;width:max-content;zoom:1;";
              document.body.append(reference);
              const referenceButtons = [...reference.querySelectorAll("button")].map(button => button.getBoundingClientRect().toJSON());
              reference.remove();
              bar.style.removeProperty("zoom");
              sheet.textContent = originalStyles;
              const styleDifferences = elements.flatMap((element, index) => {
                const actual = appearance(element);
                return Object.keys(actual).filter(key => actual[key] !== sharedAppearance[index][key])
                  .map(key => ({ element:element.className.baseVal ?? element.className, property:key, actual:actual[key], expected:sharedAppearance[index][key] }));
              });
              check(styleDifferences.length === 0, label + ": all child styles match the unmodified Chinese stylesheet", styleDifferences);
              check(Math.abs(parseFloat(getComputedStyle(bar).zoom) - .88) < .001, label + ": complete toolbar is scaled to 88%");
              const buttons = [...bar.querySelectorAll("button")];
              check(buttons.length === 12, label + ": classic switch and all eleven tools remain present");
              buttons.forEach((button, index) => {
                const rect = button.getBoundingClientRect();
                const original = referenceButtons[index];
                check(Math.abs(rect.width - original.width * .88) < 1 && Math.abs(rect.height - original.height * .88) < 1, label + ": button dimensions shrink by 12%: " + button.textContent.trim(), { actual:rect.toJSON(), original });
              });
              check(hint.textContent.trim() === "Drag to canvas" && getComputedStyle(hint).display !== "none", label + ": translated drag hint uses the shared style");
              check(getComputedStyle(hint).paddingInlineStart === "0px" && getComputedStyle(hint).flexBasis === "auto", label + ": previous English-only hint offset and fixed width are removed");
              check(getComputedStyle(heading).display === "flex" && getComputedStyle(heading).gap === sharedAppearance[elements.indexOf(heading)].gap, label + ": heading uses the Chinese flex layout and spacing");
              check(getComputedStyle(palette).gap === "6px" && getComputedStyle(palette).flexGrow === "0", label + ": tool spacing and sizing use the Chinese values");
              const br = bar.getBoundingClientRect();
              const parent = document.querySelector(".test-map");
              const parentBounds = parent.getBoundingClientRect();
              check(Math.abs(br.left - parentBounds.left) < 1 && Math.abs(br.right - parentBounds.right) < 1, label + ": toolbar fills the view without widening it");
              check(parent.scrollWidth <= parent.clientWidth + 1, label + ": no page-wide horizontal overflow");
              const sample = document.querySelector("#canvasSample");
              check(Math.abs(sample.getBoundingClientRect().width - 168 * zoom) < 1 && getComputedStyle(sample).fontSize === "14px" && getComputedStyle(sample).zoom === "1", label + ": canvas and node typography are not scaled");
              check(Math.abs(document.querySelector("#mapViewport").getBoundingClientRect().top - br.bottom) < 1, label + ": canvas begins directly below the toolbar");
              for (const button of buttons) {
                button.scrollIntoView({ block:"nearest", inline:"nearest" });
                const rect = button.getBoundingClientRect();
                const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                check(hit === button || button.contains(hit), label + ": tool stays reachable: " + button.textContent.trim(), hit?.className);
              }
              bar.scrollLeft = palette.scrollLeft = parent.scrollLeft = parent.scrollTop = 0;
            }
          }
          document.documentElement.style.zoom = 1;
          document.body.classList.remove("night-mode");
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename:"map-toolbar-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_ENGLISH_TOOLBAR_VISUAL_OUTPUT && [1440, 1176, 640].includes(width)) {
      const requested = path.resolve(process.env.LEE_ENGLISH_TOOLBAR_VISUAL_OUTPUT);
      const screenshot = width === 1176 ? requested : requested.replace(/\.png$/i, `-${width}.png`);
      fs.mkdirSync(path.dirname(screenshot), { recursive:true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:3 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report map toolbar layout checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 180);
    assert.deepEqual(measurements.errors.slice(0, 12), [], measurements.errors.length + " failed toolbar checks");
  });
}