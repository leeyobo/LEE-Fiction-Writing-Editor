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

test("chapter save and reload preserve inline text, formatting and intentional paragraphs", {
  skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the browser round-trip check",
  timeout: 30000,
}, t => {
  const root = path.resolve(__dirname, "../..");
  const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
  const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
  assert.match(source, startup);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-editor-roundtrip-"));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const scriptPath = path.join(temporary, "test-app.js");
  fs.writeFileSync(scriptPath, source.replace(startup, "\n") + `
    const results = [];
    const editor = document.querySelector("#chapterContent");
    const check = (name, condition, actual) => results.push({ name, passed: Boolean(condition), actual });
    const roundtrip = (name, setup, expected, paragraphs) => {
      editor.replaceChildren();
      setup();
      const text = editor.textContent;
      const before = editor.innerHTML;
      let markdown = editorToMarkdown();
      check(name + " saved Markdown", markdown === expected, markdown);
      check(name + " serialization does not mutate the live editor", editor.innerHTML === before);
      for (let cycle = 0; cycle < 3; cycle++) {
        editor.innerHTML = markdownToEditorHtml(markdown);
        check(name + " reload paragraphs " + cycle, editor.querySelectorAll("p").length === paragraphs, editor.innerHTML);
        check(name + " reload text " + cycle, editor.textContent === text, editor.textContent);
        markdown = editorToMarkdown();
        check(name + " stable round-trip " + cycle, markdown === expected, markdown);
      }
    };
    const repeated = "功夫蛋糕店".repeat(165);
    roundtrip("adjacent IME or paste text nodes", () => {
      for (let index = 0; index < 165; index++) editor.append(document.createTextNode("功夫蛋糕店"));
    }, repeated, 1);
    roundtrip("adjacent inline paste spans", () => {
      for (let index = 0; index < 12; index++) {
        const span = document.createElement("span");
        span.textContent = "功夫蛋糕店";
        editor.append(span);
      }
    }, "功夫蛋糕店".repeat(12), 1);
    roundtrip("mixed inline formatting", () => {
      editor.innerHTML = "前文<strong>粗体</strong>中间<em>斜体</em><u>下划线</u>结尾";
    }, "前文**粗体**中间*斜体*<u>下划线</u>结尾", 1);
    roundtrip("intentional paragraphs", () => {
      editor.innerHTML = "<p>第一段连续文字</p><p>第二段连续文字</p>";
    }, "第一段连续文字\\n\\n第二段连续文字", 2);
    roundtrip("explicit line break", () => {
      editor.innerHTML = "上行<br>下行";
    }, "上行  \\n下行", 1);
    roundtrip("browser div paragraphs", () => {
      editor.innerHTML = "首段<strong>粗体</strong><div>第二段<span>连续</span>文字</div>";
    }, "首段**粗体**\\n\\n第二段连续文字", 2);
    roundtrip("nested pasted blocks", () => {
      editor.innerHTML = "<div><p>第一段<strong>粗体</strong></p><div>第二段<span>内容</span></div></div>";
    }, "第一段**粗体**\\n\\n第二段内容", 2);
    for (const markdown of ["# 标题\\n\\n正文", "- 甲\\n- 乙", "1. 甲\\n2. 乙", "> 引用", "\\x60\\x60\\x60js\\nconst x = 1;\\n\\x60\\x60\\x60", "| 甲 | 乙 |\\n| --- | --- |\\n| 一 | 二 |", "$$\\nx + y\\n$$"]) {
      editor.innerHTML = markdownToEditorHtml(markdown);
      check("block formatting is preserved", editorToMarkdown() === markdown, editorToMarkdown());
    }
    editor.replaceChildren();
    for (let index = 0; index < 165; index++) editor.append(document.createTextNode("功夫蛋糕店"));
    const chapter = { id: "chapter-1", title: "第二章", content: "", volume_id: "volume-1" };
    state.project = { chapters: [chapter] };
    state.activeChapterId = chapter.id;
    renderChapters = () => {};
    renderSplitPane = () => {};
    setSaveState = () => {};
    queueDocumentSave();
    clearTimeout(state.chapterTimer);
    check("queued save does not invent paragraph breaks", state.pendingChapterSave.content === repeated, state.pendingChapterSave.content);
    let savedPayload;
    api = async (_path, options) => {
      savedPayload = JSON.parse(options.body);
      return { ...chapter, ...savedPayload };
    };
    persistChapterSnapshot(state.pendingChapterSave).then(() => {
      check("API receives the continuous text", savedPayload.content === repeated, savedPayload.content);
      editor.innerHTML = markdownToEditorHtml(chapter.content);
      check("reopening saved chapter keeps one paragraph", editor.querySelectorAll("p").length === 1, editor.innerHTML);
      check("reopening does not lose any of the 825 characters", editor.textContent === repeated && wordCount(chapter.content) === 825, chapter.content.length);
      const range = document.createRange();
      range.selectNodeContents(editor);
      check("long text still wraps across the full writing width", range.getBoundingClientRect().width > 600, range.getBoundingClientRect().width);
      document.querySelector("#result").textContent = JSON.stringify(results);
    });
  `);
  const fixture = path.join(temporary, "test.html");
  const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  fs.writeFileSync(fixture, `<!doctype html><meta charset="utf-8"><style>${styles}</style>
    <div style="width:960px"><input id="chapterTitleInput" value="第二章"><span id="chapterWords"></span>
    <div id="chapterContent" class="manuscript" contenteditable="true"></div></div><pre id="result"></pre>
    <script src="${pathToFileURL(scriptPath).href}"></script>`);
  const result = spawnSync(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    `--user-data-dir=${path.join(temporary, "profile")}`, "--window-size=1200,1000", "--dump-dom", pathToFileURL(fixture).href],
  { encoding: "utf8", timeout: 20000, windowsHide: true, maxBuffer: 3 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(output, "the browser must report round-trip results");
  const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  assert.ok(measurements.length > 70);
  assert.deepEqual(measurements.filter(item => !item.passed).map(item => ({
    ...item, actual: typeof item.actual === "string" ? item.actual.slice(0, 200) : item.actual,
  })), []);
});