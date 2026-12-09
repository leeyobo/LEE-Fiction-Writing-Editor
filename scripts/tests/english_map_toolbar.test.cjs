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
  test(`English map toolbar uses available space and keeps its drag hint in one row at ${width}px without changing Chinese layout`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the toolbar browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const toolbar = html.match(/<div class="map-toolbar">[\s\S]*?(?=\s*<div id="mapViewport")/)?.[0];
    assert.ok(toolbar);
    const catalog = JSON.parse(fs.readFileSync(path.join(root, "frontend/locales/en-US.json"), "utf8"));
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-english-toolbar-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const fixture = path.join(temporary, "toolbar.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="appStyles">${styles}</style><style>
        .test-workspace { display:grid; grid-template-columns:var(--sidebar) minmax(0,1fr); height:100dvh; }
        @media(max-width:680px) { .test-workspace { grid-template-columns:minmax(0,1fr); } .test-sidebar { display:none; } }
        .test-map { min-width:0; } #result { display:none; }
      </style><div class="test-workspace"><aside class="test-sidebar"></aside><main class="test-map">${toolbar}</main></div><pre id="result"></pre>
      <script>${localization}</script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const originalStyles = document.querySelector("#appStyles").textContent;
          const unchangedChineseStyles = ${JSON.stringify(styles.replace(/\/\* English map toolbar only\. \*\/[\s\S]*?\/\* End English map toolbar\. \*\//g, ""))};
          const originalToolbar = document.querySelector(".map-toolbar").outerHTML;
          const snapshot = () => [...document.querySelectorAll(".map-toolbar, .map-toolbar-heading, .map-toolbar-heading > div, .map-mode-toggle, .flow-palette, .flow-palette button")].map(element => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return { x:rect.x, y:rect.y, width:rect.width, height:rect.height, display:style.display, gap:style.gap, fontSize:style.fontSize, wrap:style.flexWrap };
          });
          const firstChinese = snapshot();
          for (const zoom of [1, 1.25, 1.5]) {
            document.documentElement.style.zoom = zoom;
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              document.documentElement.lang = "zh-CN";
              document.querySelector(".map-toolbar").outerHTML = originalToolbar;
              document.querySelector("#appStyles").textContent = unchangedChineseStyles;
              const chineseBefore = snapshot();
              document.querySelector("#appStyles").textContent = originalStyles;
              check(JSON.stringify(snapshot()) === JSON.stringify(chineseBefore), "Chinese geometry and typography are unchanged at " + zoom + "/night=" + night);
              window.fetch = async () => ({ ok:true, json:async () => (${JSON.stringify(catalog)}) });
              localStorage.setItem("motu.language", "en-US");
              await MotuI18n.init();
              document.querySelector("#activeMapTitle").textContent = "Story Map 1";
              const bar = document.querySelector(".map-toolbar");
              const heading = document.querySelector(".map-toolbar-heading");
              const title = document.querySelector("#activeMapTitle");
              const toggle = document.querySelector("#classicInteractionToggle");
              const palette = document.querySelector(".flow-palette");
              const hint = palette.querySelector(".palette-hint");
              const buttons = [...palette.querySelectorAll("button")];
              const br = bar.getBoundingClientRect();
              const hr = heading.getBoundingClientRect();
              const pr = palette.getBoundingClientRect();
              const tr = toggle.getBoundingClientRect();
              const label = innerWidth + " / zoom " + zoom + " / night " + night;
              check(buttons.length === 11, label + ": all tools are present");
              const hintRect = hint.getBoundingClientRect();
              const hintText = document.createRange();
              hintText.selectNodeContents(hint);
              const shiftedTextRect = hintText.getBoundingClientRect();
              const shiftedLayout = snapshot();
              hint.style.paddingInlineStart = "0px";
              const unshiftedTextRect = hintText.getBoundingClientRect();
              const unshiftedLayout = snapshot();
              hint.style.removeProperty("padding-inline-start");
              check(Math.abs(shiftedTextRect.left - unshiftedTextRect.left - 24 * zoom) < 1, label + ": drag hint text uses a twenty-four-pixel right inset");
              check(JSON.stringify(shiftedLayout) === JSON.stringify(unshiftedLayout), label + ": moving hint text leaves heading and shape positions unchanged");
              const currentHintBasis = getComputedStyle(hint).flexBasis;
              hint.style.paddingInlineStart = "12px";
              hint.style.flexBasis = (parseFloat(currentHintBasis) - 12) + "px";
              const previousTextRect = hintText.getBoundingClientRect();
              hint.style.removeProperty("padding-inline-start");
              hint.style.removeProperty("flex-basis");
              check(Math.abs(shiftedTextRect.left - previousTextRect.left - 12 * zoom) < 1, label + ": hint text moves exactly twelve pixels right from the previous layout");
              check(Math.abs(shiftedTextRect.height - previousTextRect.height) < 1 && Math.abs(shiftedTextRect.width - previousTextRect.width) < 1, label + ": additional right shift preserves hint wrapping and readability");
              check(shiftedTextRect.right <= buttons[0].getBoundingClientRect().left + 1, label + ": shifted hint text stays clear of the first shape");
              check(hint.textContent.trim() === "Drag to canvas" && getComputedStyle(hint).display !== "none" && hintRect.width > 0 && hintRect.height > 0, label + ": translated drag-to-canvas hint is restored");
              check(hintRect.left >= pr.left - 1 && hintRect.right <= pr.right + 1, label + ": drag hint is visible before scrolling");
              check(pr.left - hr.right >= 0 && pr.left - hr.right <= 9 * zoom, label + ": no oversized blank gap between switch and tools", { gap:pr.left - hr.right });
              check(Math.abs(br.right - pr.right - 16 * zoom) < zoom + 1, label + ": tool area uses the remaining toolbar width");
              const shapeGap = parseFloat(getComputedStyle(palette).columnGap);
              check(shapeGap >= 4 && shapeGap <= 8, label + ": English shape spacing is tightened to four through eight pixels", shapeGap);
              check(buttons.slice(1).every((button, index) => Math.abs(button.getBoundingClientRect().left - buttons[index].getBoundingClientRect().right - shapeGap * zoom) < 1), label + ": visible button gaps match the tighter spacing");
              check(hintRect.right <= buttons[0].getBoundingClientRect().left + 1, label + ": drag hint does not overlap shapes");
              check(Math.abs(hr.top + hr.height / 2 - (tr.top + tr.height / 2)) < 1 && Math.abs(tr.top + tr.height / 2 - (pr.top + pr.height / 2)) < 1, label + ": title, switch and palette share one horizontal row", { heading:hr.toJSON(), toggle:tr.toJSON(), palette:pr.toJSON() });
              check(br.height <= 77 * zoom, label + ": toolbar does not grow into two rows", br.height);
              check(buttons.every(button => Math.abs(button.getBoundingClientRect().top - buttons[0].getBoundingClientRect().top) < 1), label + ": Clear stays on the same row as all other tools", buttons.map(button => ({ text:button.textContent.trim(), top:button.getBoundingClientRect().top })));
              check(hr.left >= br.left - 1 && hr.right <= br.right + 1 && pr.right <= br.right + 1 && pr.left >= br.left - 1, label + ": heading and palette stay inside toolbar");
              check(tr.left >= hr.left - 1 && tr.right <= hr.right + 1, label + ": classic switch is not squeezed outside heading", { heading:hr.toJSON(), toggle:tr.toJSON() });
              if (getComputedStyle(title.parentElement).display !== "none") check(title.getBoundingClientRect().right <= tr.left + 1, label + ": shrinking title never overlaps the switch");
              check(palette.scrollWidth <= palette.clientWidth + 1 || getComputedStyle(palette).overflowX === "auto", label + ": narrow layouts allow horizontal scrolling instead of clipping");
              if (${width} >= 1176 && zoom === 1) check(palette.scrollWidth <= palette.clientWidth + 1, label + ": desktop screenshot width shows every tool without scrolling", { scrollWidth:palette.scrollWidth, clientWidth:palette.clientWidth, heading:hr.toJSON(), palette:pr.toJSON(), tools:buttons.map(button => button.getBoundingClientRect().width) });
              check(document.querySelector(".test-map").scrollWidth <= document.querySelector(".test-map").clientWidth + 1, label + ": toolbar does not widen the page");
              check(pr.top >= hr.bottom - 1 || hr.right <= pr.left + 1, label + ": heading and tools never overlap");
              palette.scrollLeft = palette.scrollWidth;
              const clear = document.querySelector("#clearCanvasButton").getBoundingClientRect();
              // scrollLeft is rounded in CSS pixels, then multiplied by page zoom.
              check(clear.right <= pr.right + zoom + 1 && clear.left >= pr.left - zoom - 1, label + ": Clear remains reachable at narrow widths", { clear:clear.toJSON(), palette:pr.toJSON() });
              palette.scrollLeft = 0;
              check(buttons[0].getBoundingClientRect().left <= pr.right + 1, label + ": first shape is visible alongside the hint");
              title.textContent = "A very long user-created story map title that must not push the tools offscreen";
              check(bar.scrollWidth <= bar.clientWidth + 1 && toggle.getBoundingClientRect().right <= br.right + 1, label + ": long titles do not displace tools");
              const longHeading = heading.getBoundingClientRect();
              const longToggle = toggle.getBoundingClientRect();
              const longPalette = palette.getBoundingClientRect();
              check(longToggle.right <= longHeading.right + 1 && longToggle.left >= longHeading.left - 1 && longHeading.right <= longPalette.left + 1, label + ": long titles preserve switch containment and tool spacing");
              if (getComputedStyle(title.parentElement).display !== "none") check(title.getBoundingClientRect().right <= longToggle.left + 1, label + ": long title is truncated before the switch");
            }
          }
          document.documentElement.style.zoom = 1;
          document.body.classList.remove("night-mode");
          document.querySelector("#activeMapTitle").textContent = "Story Map 1";
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors, firstChinese });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename: "toolbar-browser-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_ENGLISH_TOOLBAR_VISUAL_OUTPUT && [1440, 1176, 640].includes(width)) {
      const requested = path.resolve(process.env.LEE_ENGLISH_TOOLBAR_VISUAL_OUTPUT);
      const screenshot = width === 1176 ? requested : requested.replace(/\.png$/i, `-${width}.png`);
      fs.mkdirSync(path.dirname(screenshot), { recursive: true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:2 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report toolbar layout checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 60);
    assert.deepEqual(measurements.errors, []);
  });
}