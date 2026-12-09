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
  test(`English volume toolbar buttons keep their original size and chapter actions stay at 88% at ${width}px`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the sidebar browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const baseline = styles.replace(/\/\* English sidebar action buttons only\. \*\/[\s\S]*?\/\* End English sidebar action buttons\. \*\//g, "");
    assert.notEqual(styles, baseline);
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const sidebar = html.match(/<aside class="chapter-panel">[\s\S]*?<\/aside>/)?.[0];
    assert.ok(sidebar);
    const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
    const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
    assert.match(source, startup);
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const catalogs = Object.fromEntries(["zh-CN", "en-US"].map(language => [language,
      JSON.parse(fs.readFileSync(path.join(root, `frontend/locales/${language}.json`), "utf8"))]));
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-sidebar-actions-"));
    t.after(() => fs.rmSync(temporary, { recursive:true, force:true, maxRetries:5, retryDelay:100 }));
    fs.writeFileSync(path.join(temporary, "app-test.js"), source.replace(startup, "\n"));
    const fixture = path.join(temporary, "sidebar.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style id="appStyles">${styles}</style><style>
        .test-workspace { position:relative; display:grid; grid-template-columns:var(--sidebar) minmax(0,1fr); height:100dvh; }
        @media(max-width:680px) { .test-workspace { display:block; } }
      </style><body><main class="test-workspace">${sidebar}<section id="mapView" class="active"></section><section id="writeView"></section></main><pre id="result" hidden></pre>
      <script>${localization}</script><script src="app-test.js"></script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const sheet = document.querySelector("#appStyles");
          const originalStyles = sheet.textContent;
          const baseline = ${JSON.stringify(baseline)};
          const catalogs = ${JSON.stringify(catalogs)};
          window.fetch = async url => ({ ok:true, json:async () => catalogs[url.includes("en-US") ? "en-US" : "zh-CN"] });
          const panel = document.querySelector(".chapter-panel");
          panel.classList.add("mobile-active");
          state.project = { id:"test-project", volumes:[{ id:"volume-1", title:"Volume 1" }],
            chapters:[{ id:"chapter-1", volume_id:"volume-1", title:"Chapter 1", content:"", position:0 }] };
          const batchButton = document.querySelector("#chapterBatchButton");
          batchButton.addEventListener("click", toggleChapterBulkMode);
          const targetSelector = ".chapter-action-button";
          const otherSelector = "#chapterBatchButton, #addVolumeButton, .project-transfer-button, #addStoryMapButton, .volume-actions button, .volume-label-info strong, .chapter-copy strong, .chapter-number";
          const snapshot = () => [...panel.querySelectorAll("*"), panel].map(element => {
            const r = element.getBoundingClientRect();
            const s = getComputedStyle(element);
            return { x:r.x, y:r.y, width:r.width, height:r.height, font:s.fontSize, zoom:s.zoom, display:s.display, color:s.color };
          });
          for (const language of ["zh-CN", "en-US"]) {
            localStorage.setItem("motu.language", language);
            await MotuI18n.init();
            state.chapterBulkMode = false;
            state.project.chapters = [{ id:"chapter-1", volume_id:"volume-1", title:"Chapter 1", content:"", position:0 }];
            renderChapters();
            const idleLabel = language === "en-US" ? "Batch delete" : "批量删除";
            const doneLabel = language === "en-US" ? "Done" : "完成";
            const projectBefore = JSON.stringify(state.project);
            // Assert immediately after the real click handler, without waiting for DOM auto-translation.
            check(batchButton.textContent === idleLabel, language + ": initial batch label is localized synchronously", batchButton.textContent);
            for (let cycle = 0; cycle < 3; cycle++) {
              state.selectedChapterIds.add("chapter-1");
              batchButton.click();
              check(state.chapterBulkMode && batchButton.classList.contains("active") && batchButton.textContent === doneLabel, language + ": entering bulk mode displays the localized Done label", batchButton.textContent);
              check(state.selectedChapterIds.size === 0 && panel.querySelector(".chapter-select"), language + ": entering bulk mode clears old selections and shows checkboxes");
              state.selectedChapterIds.add("chapter-1");
              batchButton.click();
              check(!state.chapterBulkMode && !batchButton.classList.contains("active") && batchButton.textContent === idleLabel, language + ": exiting bulk mode restores the localized Batch delete label", batchButton.textContent);
              check(state.selectedChapterIds.size === 0 && !panel.querySelector(".chapter-select"), language + ": exiting bulk mode clears selections and hides checkboxes");
            }
            check(JSON.stringify(state.project) === projectBefore, language + ": changing selection mode never modifies chapter data");
            for (const zoom of [1, 1.25, 1.5]) {
              document.documentElement.style.zoom = zoom;
              document.querySelector(".test-workspace").style.height = innerHeight / zoom + "px";
              for (const night of [false, true]) {
                document.body.classList.toggle("night-mode", night);
                for (const mode of ["normal", "bulk", "empty"]) {
                  state.chapterBulkMode = mode === "bulk";
                  state.project.chapters = mode === "empty" ? [] : [{ id:"chapter-1", volume_id:"volume-1", title:"Chapter 1", content:"", position:0 }];
                  renderChapters();
                  check(batchButton.textContent === (mode === "bulk" ? doneLabel : idleLabel), language + "/" + mode + ": rerender keeps the current button label localized", batchButton.textContent);
                  MotuI18n.apply(panel);
                  const label = language + "/" + innerWidth + "/zoom=" + zoom + "/night=" + night + "/" + mode;
                  if (language === "zh-CN") {
                    sheet.textContent = baseline;
                    const before = snapshot();
                    sheet.textContent = originalStyles;
                    check(JSON.stringify(snapshot()) === JSON.stringify(before), label + ": Chinese sidebar completely unchanged");
                    continue;
                  }
                  const targets = [...panel.querySelectorAll(targetSelector)];
                  check(targets.length === (mode === "empty" ? 0 : 2), label + ": chapter action controls remain present");
                  const others = [...panel.querySelectorAll(otherSelector)];
                  sheet.textContent = baseline;
                  const originalScrollWidth = panel.scrollWidth;
                  const beforeOthers = others.map(element => {
                    const s = getComputedStyle(element), r = element.getBoundingClientRect();
                    return { font:s.fontSize, zoom:s.zoom, width:r.width, height:r.height };
                  });
                  sheet.textContent = originalStyles;
                  others.forEach((element, index) => {
                    const s = getComputedStyle(element), r = element.getBoundingClientRect(), before = beforeOthers[index];
                    // Auto-width volume titles may reclaim space, but typography and other button sizes stay fixed.
                    check(s.fontSize === before.font && s.zoom === before.zoom && (!element.matches("button") || Math.abs(r.width - before.width) < 1 && Math.abs(r.height - before.height) < 1), label + ": other buttons and title typography unchanged");
                  });
                  for (const button of panel.querySelectorAll("#chapterBatchButton, #addVolumeButton")) {
                    check(getComputedStyle(button).zoom === "1", label + ": volume toolbar button restored to 100%: " + button.textContent.trim());
                    if (!button.disabled) {
                      button.focus({ preventScroll:true });
                      const r = button.getBoundingClientRect();
                      check(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === button, label + ": restored volume toolbar button stays clickable");
                    }
                  }
                  for (const button of targets) {
                    check(Math.abs(parseFloat(getComputedStyle(button).zoom) - .88) < .001, label + ": control scale is exactly 88%: " + button.textContent.trim());
                    if (getComputedStyle(button).display === "none") continue;
                    const rect = button.getBoundingClientRect();
                    const reference = button.cloneNode(true);
                    reference.removeAttribute("id");
                    // Same usable width, unscaled reference: wrapping can change in constrained flex rows.
                    reference.style.cssText = "position:fixed;visibility:hidden;zoom:1;flex:none;width:" + rect.width / (.88 * zoom) + "px;";
                    button.parentElement.append(reference);
                    const rr = reference.getBoundingClientRect();
                    const text = document.createRange(), originalText = document.createRange();
                    text.selectNodeContents(button);
                    originalText.selectNodeContents(reference);
                    const line = text.getClientRects()[0], originalLine = originalText.getClientRects()[0];
                    check(Math.abs(rect.width - rr.width * .88) < 1 && Math.abs(rect.height - rr.height * .88) <= 1 * zoom, label + ": button dimensions shrink by 12%", { actual:rect.toJSON(), reference:rr.toJSON() });
                    check(Math.abs(line.height - originalLine.height * .88) <= 2 * zoom, label + ": text shrinks with its button within font rasterization rounding");
                    reference.remove();
                    if (!button.disabled) {
                      button.focus({ preventScroll:true });
                      const r = button.getBoundingClientRect();
                      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                      check(getComputedStyle(button).pointerEvents !== "none" && (hit === button || button.contains(hit)), label + ": control stays keyboard-accessible and clickable: " + button.textContent.trim(), hit?.className);
                    }
                  }
                  check(document.querySelector("#chapterBatchButton").disabled === (mode === "empty"), label + ": empty-project disabled state is preserved");
                  if (mode === "bulk") check([...panel.querySelectorAll(".chapter-action-button")].every(button => getComputedStyle(button).display === "none"), label + ": chapter actions remain hidden during bulk selection");
                  check(panel.scrollWidth <= Math.max(panel.clientWidth, originalScrollWidth) + 1, label + ": scaled controls do not increase sidebar overflow", { before:originalScrollWidth, after:panel.scrollWidth, client:panel.clientWidth });
                  const panelBounds = panel.getBoundingClientRect();
                  check(targets.filter(button => getComputedStyle(button).display !== "none").every(button => {
                    const r = button.getBoundingClientRect();
                    return r.left >= panelBounds.left - 1 && r.right <= panelBounds.right + 1;
                  }), label + ": chapter action buttons stay inside the sidebar");
                  check(document.querySelector(".chapter-copy strong")?.textContent === "Chapter 1" || mode === "empty", label + ": chapter title and user content stay unchanged");
                }
              }
            }
          }
          document.documentElement.style.zoom = 1;
          document.querySelector(".test-workspace").style.height = innerHeight + "px";
          document.body.classList.remove("night-mode");
          state.chapterBulkMode = false;
          state.project.chapters = [{ id:"chapter-1", volume_id:"volume-1", title:"Chapter 1", content:"", position:0 }];
          renderChapters(); MotuI18n.apply(panel);
          document.querySelector(".chapter-action-button").focus();
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></body></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename:"sidebar-actions-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_SIDEBAR_ACTIONS_VISUAL_OUTPUT && width === 1176) {
      const screenshot = path.resolve(process.env.LEE_SIDEBAR_ACTIONS_VISUAL_OUTPUT);
      fs.mkdirSync(path.dirname(screenshot), { recursive:true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:4 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result" hidden="">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report sidebar button checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 300);
    assert.deepEqual(measurements.errors.slice(0, 12), [], measurements.errors.length + " failed sidebar checks");
  });
}