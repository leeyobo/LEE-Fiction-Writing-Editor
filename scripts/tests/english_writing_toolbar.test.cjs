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

for (const width of [1920, 1440, 1280, 1176, 1024, 800, 640, 360]) {
  test(`English writing toolbar scales to 88% at ${width}px without changing Chinese or manuscript typography`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the writing toolbar browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const unchangedStyles = styles.replace(/\/\* English writing toolbar only\. \*\/[\s\S]*?\/\* End English writing toolbar\. \*\//g, "");
    assert.notEqual(styles, unchangedStyles, "the English-only toolbar styles must be isolated");
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const writeSection = html.match(/<section id="writeView"[\s\S]*?(?=<section id="mapView")/)?.[0];
    assert.ok(writeSection, "use the actual writing view, toolbar, paper, panels and split view");
    const catalog = JSON.parse(fs.readFileSync(path.join(root, "frontend/locales/en-US.json"), "utf8"));
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-writing-toolbar-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const fixture = path.join(temporary, "toolbar.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="appStyles">${styles}</style><body class="startup-ready"><div class="app-shell"><header class="topbar">Writing workspace</header>
      <main class="workspace"><aside class="chapter-panel">Manuscript</aside>${writeSection}</main></div><pre id="result" hidden></pre>
      <script>${localization}</script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const styleSheet = document.querySelector("#appStyles");
          const originalStyles = styleSheet.textContent;
          const unchangedStyles = ${JSON.stringify(unchangedStyles)};
          const view = document.querySelector("#writeView");
          const toolbar = view.querySelector(".editor-toolbar");
          const paper = view.querySelector(".paper");
          const editor = document.querySelector("#chapterContent");
          const splitPane = document.querySelector("#splitPane");
          const resizer = document.querySelector("#splitPaneResizer");
          view.classList.add("active", "mobile-active");
          document.querySelector("#chapterTitleInput").value = "Chapter 1";
          editor.innerHTML = "<p>Writing toolbar appearance regression.</p>";
          const snapshot = () => [...view.querySelectorAll(".editor-toolbar, .editor-toolbar *, .paper, .paper *, .split-pane, .split-pane-resizer")].map(element => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return { x:rect.x, y:rect.y, width:rect.width, height:rect.height, font:style.fontSize, display:style.display, zoom:style.zoom, gap:style.gap };
          });
          // Compare the entire Chinese writing view with and without the new block.
          for (const zoom of [1, 1.25, 1.5]) {
            document.documentElement.style.zoom = zoom;
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              for (const split of [false, true]) {
                view.classList.toggle("split-active", split);
                splitPane.hidden = resizer.hidden = !split;
                styleSheet.textContent = unchangedStyles;
                const before = snapshot();
                styleSheet.textContent = originalStyles;
                check(JSON.stringify(snapshot()) === JSON.stringify(before), "Chinese writing view is completely unchanged at " + zoom + "/night=" + night + "/split=" + split);
              }
            }
          }
          window.fetch = async () => ({ ok:true, json:async () => (${JSON.stringify(catalog)}) });
          localStorage.setItem("motu.language", "en-US");
          await MotuI18n.init();
          document.querySelector("#chapterWords").textContent = "0 words";
          for (const zoom of [1, 1.25, 1.5]) {
            document.documentElement.style.zoom = zoom;
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              for (const split of [false, true]) {
                view.classList.toggle("split-active", split);
                splitPane.hidden = resizer.hidden = !split;
                view.scrollLeft = view.scrollTop = toolbar.scrollLeft = 0;
                const label = innerWidth + "/zoom=" + zoom + "/night=" + night + "/split=" + split;
                // Compare at the same layout width before zoom, including natural label wrapping.
                const reference = toolbar.cloneNode(true);
                reference.style.cssText = "position:fixed;visibility:hidden;zoom:1;width:" + toolbar.getBoundingClientRect().width / (.88 * zoom) + "px;";
                document.body.append(reference);
                // Native scrollbar thickness is not multiplied by CSS zoom in Chromium.
                // Match the usable CSS width too, so wrapped labels have the same constraints.
                reference.style.width = (parseFloat(reference.style.width) + toolbar.clientWidth - reference.clientWidth) + "px";
                const controls = [...toolbar.querySelectorAll("button")];
                const referenceControls = [...reference.querySelectorAll("button")];
                const referenceHeight = reference.getBoundingClientRect().height;
                const referenceEditorStyle = getComputedStyle(editor);
                const manuscriptFont = referenceEditorStyle.fontSize;
                const chapterFont = getComputedStyle(document.querySelector("#chapterTitleInput")).fontSize;
                for (const [index, control] of controls.entries()) {
                  const rect = control.getBoundingClientRect();
                  const unscaled = referenceControls[index].getBoundingClientRect();
                  if (getComputedStyle(control).display === "none") continue;
                  const text = document.createRange();
                  text.selectNodeContents(control);
                  const unscaledText = document.createRange();
                  unscaledText.selectNodeContents(referenceControls[index]);
                  const line = text.getClientRects()[0];
                  const unscaledLine = unscaledText.getClientRects()[0];
                  // Automatic-height labels can wrap at different subpixel word boundaries.
                  // Measure the rendered text line itself, not the number of wrapped lines.
                  const fixedHeightMatches = !control.closest(".format-tools") || Math.abs(rect.height - unscaled.height * .88) < 1;
                  // Font ascent/descent are separately snapped at each zoom level (notably icon fallback fonts).
                  const fontPixelsMatch = Math.abs(line.height - unscaledLine.height * .88) <= 2 * zoom;
                  check(Math.abs(rect.width - unscaled.width * .88) < 1 && fixedHeightMatches && fontPixelsMatch, label + ": control dimensions and text shrink by 12% within native font rasterization rounding: " + control.textContent.trim(), { actual:rect.toJSON(), unscaled:unscaled.toJSON(), textHeight:line.height, unscaledTextHeight:unscaledLine.height });
                }
                reference.remove();
                const tr = toolbar.getBoundingClientRect();
                const vr = view.getBoundingClientRect();
                const pr = paper.getBoundingClientRect();
                check(Math.abs(parseFloat(getComputedStyle(toolbar).zoom) - .88) < .001, label + ": toolbar scale is 88%");
                check(Math.abs(tr.height - referenceHeight * .88) < 1 || toolbar.scrollWidth > toolbar.clientWidth, label + ": toolbar height scales or allows a local scrollbar");
                check(Math.abs(tr.left - vr.left) < 1 && Math.abs(tr.right - vr.right) <= 18 * zoom + 1, label + ": toolbar still fills the writing view width", { toolbar:tr.toJSON(), view:vr.toJSON() });
                check(view.scrollWidth <= view.clientWidth + 1, label + ": toolbar does not create page-wide horizontal scrolling", { scrollWidth:view.scrollWidth, clientWidth:view.clientWidth });
                const formatRect = toolbar.querySelector(".format-tools").getBoundingClientRect();
                const metaRect = toolbar.querySelector(".editor-meta").getBoundingClientRect();
                check(formatRect.right <= metaRect.left + 1, label + ": tools and metadata never overlap");
                check(controls.length === 14 && document.querySelector("#undoButton").disabled && document.querySelector("#redoButton").disabled, label + ": tools and disabled history states are preserved");
                if (${width} >= 1440 && zoom === 1) check(toolbar.scrollWidth <= toolbar.clientWidth + 1, label + ": wide desktop toolbar fits without scrolling", { scrollWidth:toolbar.scrollWidth, clientWidth:toolbar.clientWidth });
                check(getComputedStyle(editor).fontSize === manuscriptFont && getComputedStyle(document.querySelector("#chapterTitleInput")).fontSize === chapterFont && getComputedStyle(editor).zoom === "1", label + ": manuscript and chapter title are not scaled");
                check(pr.top >= tr.bottom - 1 && pr.top <= tr.bottom + 1, label + ": writing paper starts directly below the scaled toolbar", { toolbar:tr.toJSON(), paper:pr.toJSON() });
                if (split) {
                  check(Math.abs(splitPane.getBoundingClientRect().top - tr.bottom) < 1, label + ": reference pane starts below the scaled toolbar");
                  if (getComputedStyle(resizer).display !== "none") check(Math.abs(resizer.getBoundingClientRect().top - tr.bottom) < 1, label + ": split resizer aligns with scaled toolbar");
                }
                for (const control of controls.filter(control => !control.disabled && getComputedStyle(control).display !== "none")) {
                  control.scrollIntoView({ block:"nearest", inline:"nearest" });
                  const rect = control.getBoundingClientRect();
                  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                  check(hit === control || control.contains(hit), label + ": control stays reachable after local scrolling: " + control.textContent.trim(), hit?.className);
                }
                toolbar.scrollLeft = view.scrollLeft = view.scrollTop = 0;
                if (!split) {
                  view.scrollTop = 100;
                  check(Math.abs(toolbar.getBoundingClientRect().top - view.getBoundingClientRect().top) < 1, label + ": toolbar stays sticky while writing");
                  view.scrollTop = 0;
                }
              }
            }
          }
          document.documentElement.style.zoom = 1;
          document.body.classList.remove("night-mode");
          view.classList.remove("split-active");
          splitPane.hidden = resizer.hidden = true;
          toolbar.scrollLeft = view.scrollLeft = view.scrollTop = 0;
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></body></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename:"writing-toolbar-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_WRITING_TOOLBAR_VISUAL_OUTPUT && width === 1440) {
      const screenshot = path.resolve(process.env.LEE_WRITING_TOOLBAR_VISUAL_OUTPUT);
      fs.mkdirSync(path.dirname(screenshot), { recursive: true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:4 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result" hidden="">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report writing toolbar layout checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 200);
    assert.deepEqual(measurements.errors.slice(0, 12), [], measurements.errors.length + " failed toolbar checks");
  });
}