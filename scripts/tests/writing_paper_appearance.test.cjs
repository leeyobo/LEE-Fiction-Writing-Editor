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

for (const [width, height] of [[1440, 900], [1100, 768], [640, 900]]) {
  test(`writing paper covers long chapters at ${width}x${height} in every paper theme`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the writing paper browser check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const writeSection = html.match(/<section id="writeView"[\s\S]*?(?=<section id="mapView")/)?.[0];
    assert.ok(writeSection, "use the actual writing view markup, including toolbar and paper");
    const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
    assert.match(source, startup);
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-paper-appearance-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const script = path.join(temporary, "test-app.js");
    fs.writeFileSync(script, source.replace(startup, "\n") + `
      const view = document.querySelector("#writeView");
      const paper = view.querySelector(".paper");
      const editor = document.querySelector("#chapterContent");
      const toolbar = view.querySelector(".editor-toolbar");
      const split = document.querySelector("#splitPane");
      const errors = [];
      let checks = 0;
      const check = (condition, name, actual) => {
        checks++;
        if (!condition) errors.push({ name, actual });
      };
      view.classList.add("active", "mobile-active");
      document.querySelector("#chapterTitleInput").value = "长文章背景延伸测试";
      for (const zoom of [1, 1.25]) {
        document.documentElement.style.zoom = zoom;
        for (const theme of ["mist", "eye", "parchment", "blue", "rose", "white", "night"]) {
          document.body.classList.toggle("night-mode", theme === "night");
          for (const name of ["mist", "eye", "parchment", "blue", "rose", "white"]) view.classList.toggle("theme-" + name, name === theme);
          for (const splitOpen of [false, true]) {
            view.classList.toggle("split-active", splitOpen);
            split.hidden = !splitOpen;
            for (const size of [585, 3000]) {
              view.scrollTop = paper.scrollTop = 0;
              editor.style.removeProperty("min-height");
              editor.innerHTML = "<p>" + "蛋糕店功夫".repeat(size) + "</p>";
              resizeManuscript();
              const label = [innerWidth, zoom, theme, splitOpen ? "split" : "normal", size * 5].join(" / ");
              const paperBounds = paper.getBoundingClientRect();
              const editorBounds = editor.getBoundingClientRect();
              const paperStyle = getComputedStyle(paper);
              const ownScroll = splitOpen;
              const scroller = ownScroll ? paper : view;
              check(paperStyle.backgroundColor !== getComputedStyle(view).backgroundColor, label + " theme is not masked with the outer gray background");
              if (!ownScroll) {
                check(paperBounds.bottom + 1 >= editorBounds.bottom + parseFloat(paperStyle.paddingBottom) * zoom,
                  label + " paper encloses the whole manuscript and bottom margin", { paperHeight: paperBounds.height, editorHeight: editorBounds.height });
                check(paper.scrollHeight <= paper.clientHeight + 1, label + " manuscript does not overflow a one-screen paper", { paper: paper.clientHeight, content: paper.scrollHeight });
                check(paperBounds.height > view.clientHeight * zoom * 1.5, label + " paper naturally grows beyond the first screen", paperBounds.height);
              } else {
                check(paperStyle.backgroundAttachment.split(",").every(value => value.trim() === "local"), label + " split paper texture follows its scrollable content", paperStyle.backgroundAttachment);
              }
              check(scroller.scrollHeight > scroller.clientHeight + 200, label + " long chapter stays scrollable");
              // Narrow split mode overlays the reference pane; do not hit-test through it.
              if (!(splitOpen && matchMedia("(max-width: 680px)").matches)) {
                for (const fraction of [0, .5, 1]) {
                  scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * fraction;
                  const bounds = paper.getBoundingClientRect();
                  const viewport = view.getBoundingClientRect();
                  const toolbarBottom = toolbar.getBoundingClientRect().bottom;
                  const x = bounds.left + Math.min(20 * zoom, bounds.width / 4);
                  const y = Math.max(viewport.top, toolbarBottom) + (viewport.bottom - Math.max(viewport.top, toolbarBottom)) * .7;
                  check(document.elementFromPoint(x, y) === paper, label + " paper background covers the margin at scroll " + fraction,
                    document.elementFromPoint(x, y)?.className);
                  check(Math.abs(toolbar.getBoundingClientRect().top - viewport.top) < 1, label + " toolbar remains fixed while reading");
                }
              }
            }
          }
        }
      }
      document.documentElement.style.zoom = 1;
      document.body.classList.remove("night-mode");
      view.className = "write-view view-panel active mobile-active theme-mist";
      split.hidden = true;
      editor.style.removeProperty("min-height");
      editor.innerHTML = "<p>" + "蛋糕店功夫".repeat(585) + "</p>";
      resizeManuscript();
      view.scrollTop = 520;
      document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
    `);
    const fixture = path.join(temporary, "appearance.html");
    fs.writeFileSync(fixture, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>${styles}</style><body class="startup-ready"><div class="app-shell"><header class="topbar">写作工作台</header>
      <main class="workspace"><aside class="chapter-panel">作品目录</aside>${writeSection}</main></div>
      <pre id="result" hidden></pre><script src="${pathToFileURL(script).href}"></script></body>`);
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},${height}`, "--dump-dom"];
    if (process.env.LEE_PAPER_VISUAL_OUTPUT && width === 1440) {
      const screenshot = path.resolve(process.env.LEE_PAPER_VISUAL_OUTPUT);
      fs.mkdirSync(path.dirname(screenshot), { recursive: true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding: "utf8", timeout: 25000, windowsHide: true, maxBuffer: 3 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result" hidden="">([^<]+)<\/pre>/)?.[1];
    assert.ok(output, "the browser must report paper coverage and scrolling measurements");
    const measurements = JSON.parse(output.replace(/&amp;/g, "&"));
    assert.ok(measurements.checks >= 392, measurements.checks);
    assert.deepEqual(measurements.errors.slice(0, 12), [], `${measurements.errors.length} failed coverage checks`);
  });
}