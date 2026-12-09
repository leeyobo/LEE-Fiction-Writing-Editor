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

for (const width of [1440, 800, 640, 360]) {
  test(`Chapter and volume deletion dialogs localize all dynamic branches at ${width}px without changing user data`, {
    skip: !browser && "set LEE_BROWSER_EXECUTABLE to enable the deletion dialog check",
    timeout: 30000,
  }, t => {
    const root = path.resolve(__dirname, "../..");
    const styles = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
    const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
    const dialogs = ["chapterDeleteDialog", "deleteVolumeDialog"].map(id => {
      const markup = html.match(new RegExp(`<dialog id="${id}"[\\s\\S]*?<\\/dialog>`))?.[0];
      assert.ok(markup, "use actual deletion dialog markup");
      return markup;
    }).join("");
    const source = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");
    const startup = /\nboot\(\)\.catch\(failStartupScreen\);\s*$/;
    assert.match(source, startup);
    const localization = fs.readFileSync(path.join(root, "frontend/i18n.js"), "utf8");
    const catalogs = Object.fromEntries(["zh-CN", "en-US"].map(language => [language,
      JSON.parse(fs.readFileSync(path.join(root, `frontend/locales/${language}.json`), "utf8"))]));
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "leeroboer-delete-dialog-i18n-"));
    t.after(() => fs.rmSync(temporary, { recursive:true, force:true, maxRetries:5, retryDelay:100 }));
    fs.writeFileSync(path.join(temporary, "app-test.js"), source.replace(startup, "\n"));
    const fixture = path.join(temporary, "dialogs.html");
    fs.writeFileSync(fixture, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>${styles}</style><body>${dialogs}<pre id="result" hidden></pre>
      <script>${localization}</script><script src="app-test.js"></script><script>
        (async () => {
          const errors = [];
          let checks = 0;
          const check = (condition, name, actual) => { checks++; if (!condition) errors.push({ name, actual }); };
          const equal = (actual, expected, name) => check(actual === expected, name, { actual, expected });
          const catalogs = ${JSON.stringify(catalogs)};
          window.fetch = async url => ({ ok:true, json:async () => catalogs[url.includes("en-US") ? "en-US" : "zh-CN"] });
          let requests = 0;
          api = async () => { requests++; throw new Error("Deletion must never be submitted by this test"); };
          const chapterDialog = document.querySelector("#chapterDeleteDialog");
          const volumeDialog = document.querySelector("#deleteVolumeDialog");
          const read = id => document.getElementById(id).textContent;
          const reset = (count, target, chapterTitle = "Chapter 1", volumeTitle = "Volume 1", targetTitle = "Volume 2") => {
            state.project = { id:"test-project", volumes:[{ id:"v1", title:volumeTitle }, ...(target ? [{ id:"v2", title:targetTitle }] : [])],
              chapters:Array.from({ length:count }, (_, index) => ({ id:"c" + index, volume_id:"v1", title:index ? "Chapter " + (index + 1) : chapterTitle, content:"Text to preserve" })),
              nodes:[], edges:[], notes:[] };
            state.pendingChapterDeleteIds = [];
            state.pendingVolumeDeleteId = null;
          };
          const verifyModal = (dialog, english, label, userTitles = []) => {
            check(dialog.open, label + ": real modal opens");
            let copy = dialog.textContent;
            userTitles.forEach(title => { copy = copy.split(title).join(""); });
            if (english) check(!/[\\u3400-\\u9fff]/.test(copy), label + ": all interface copy is English", copy);
            check(!/\\{\\{|deletion\\./.test(copy), label + ": no unresolved translation placeholders", copy);
            const rect = dialog.getBoundingClientRect();
            check(rect.left >= -1 && rect.right <= innerWidth + 1 && rect.top >= -1 && rect.bottom <= innerHeight + 1, label + ": dialog fits the screen", rect.toJSON());
            for (const button of dialog.querySelectorAll("button")) {
              const r = button.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              check(hit === button || button.contains(hit), label + ": dialog control is reachable: " + button.textContent.trim());
            }
          };
          for (const language of ["zh-CN", "en-US"]) {
            localStorage.setItem("motu.language", language);
            await MotuI18n.init();
            const english = language === "en-US";
            for (const night of [false, true]) {
              document.body.classList.toggle("night-mode", night);
              for (const count of [1, 2]) {
                for (const links of [[0, 0], [1, 2], [3, 1]]) {
                  reset(count, false);
                  state.project.nodes = Array.from({ length:links[0] }, () => ({ chapter_id:"c0" }));
                  state.project.edges = Array.from({ length:links[1] }, () => ({ chapter_id:"c0" }));
                  // Links to unrelated chapters must not be included.
                  state.project.nodes.push({ chapter_id:"unrelated" });
                  state.project.edges.push({ chapter_id:null });
                  const before = JSON.stringify(state.project);
                  const ids = state.project.chapters.map(chapter => chapter.id);
                  openChapterDeleteDialog([...ids, "c0", "missing"]);
                  const label = language + "/night=" + night + "/chapters=" + count + "/links=" + links;
                  equal(read("chapterDeleteTitle"), english ? (count === 1 ? "Delete this chapter?" : "Delete 2 chapters?") : (count === 1 ? "确认删除章节？" : "确认删除 2 个章节？"), label + ": single and batch titles localized synchronously");
                  equal(read("chapterDeleteSummary"), english ? (count === 1 ? "“Chapter 1” will be deleted." : "The 2 selected chapters will be deleted.") : (count === 1 ? "将删除“Chapter 1”。" : "将批量删除选中的 2 个章节。"), label + ": summary localized synchronously");
                  equal(read("chapterDeleteDetails"), english ? "Node links: " + links[0] + "; arrow links: " + links[1] + ". These will be disconnected automatically." : links[0] + " 个节点链接和 " + links[1] + " 个箭头链接会自动断开。", label + ": actual linked-node and arrow counts localized");
                  equal(JSON.stringify(state.pendingChapterDeleteIds), JSON.stringify(ids), label + ": only valid unique chapter IDs selected");
                  verifyModal(chapterDialog, english, label);
                  chapterDialog.querySelector(".secondary-button").click();
                  check(!chapterDialog.open && JSON.stringify(state.project) === before, label + ": cancel closes dialog without changing data");
                }
              }
              for (const count of [0, 1, 2]) {
                for (const target of [false, true]) {
                  reset(count, target);
                  const before = JSON.stringify(state.project);
                  openDeleteVolumeDialog("v1");
                  const label = language + "/night=" + night + "/volume chapters=" + count + "/target=" + target;
                  equal(read("deleteVolumeSummary"), english ? "“Volume 1” will be deleted." : "将删除“Volume 1”。", label + ": volume name interpolated in translated summary");
                  const expected = english
                    ? (!count ? "This volume has no chapters." : target
                      ? (count === 1 ? "The chapter" : "The 2 chapters") + " will be moved to “Volume 2”. Chapter text and story map links will be preserved."
                      : (count === 1 ? "The chapter" : "The 2 chapters") + " will remain unassigned. Chapter text and story map links will not be deleted.")
                    : (!count ? "这个故事卷没有章节。" : target
                      ? "其中 " + count + " 个章节将移动到“Volume 2”，章节正文和故事地图链接会保留。"
                      : "其中 " + count + " 个章节会保留为“未分卷”，章节正文和故事地图链接不会删除。");
                  equal(read("deleteVolumeDetails"), expected, label + ": empty, move and unassigned branches localized synchronously");
                  equal(state.pendingVolumeDeleteId, "v1", label + ": correct volume selected");
                  verifyModal(volumeDialog, english, label);
                  volumeDialog.querySelector(".secondary-button").click();
                  check(!volumeDialog.open && JSON.stringify(state.project) === before, label + ": cancel never moves or deletes chapters");
                }
              }
              // User-authored Chinese, markup-looking text and interpolation-looking text must stay literal.
              const chapterTitle = '故事 <b>Chapter</b> {{title}} & "One"';
              const volumeTitle = '故事卷 <i>Volume</i> {{count}}';
              const targetTitle = '目标卷 <img src=x> {{title}}';
              reset(1, true, chapterTitle, volumeTitle, targetTitle);
              openChapterDeleteDialog(["c0"]);
              equal(read("chapterDeleteSummary"), english ? "“" + chapterTitle + "” will be deleted." : "将删除“" + chapterTitle + "”。", language + ": chapter title preserved literally");
              check(!document.querySelector("#chapterDeleteSummary b"), language + ": chapter title is not parsed as HTML");
              chapterDialog.close();
              openDeleteVolumeDialog("v1");
              equal(read("deleteVolumeSummary"), english ? "“" + volumeTitle + "” will be deleted." : "将删除“" + volumeTitle + "”。", language + ": volume title preserved literally");
              check(read("deleteVolumeDetails").includes(targetTitle) && !document.querySelector("#deleteVolumeDetails img"), language + ": destination title remains literal user content");
              volumeDialog.close();
              state.pendingChapterDeleteIds = [];
              state.pendingVolumeDeleteId = null;
              openChapterDeleteDialog(["missing"]);
              openDeleteVolumeDialog("missing");
              check(!chapterDialog.open && !volumeDialog.open && state.pendingChapterDeleteIds.length === 0 && state.pendingVolumeDeleteId === null, language + ": invalid IDs do not open destructive dialogs");
            }
          }
          equal(requests, 0, "opening and cancelling dialogs never calls the deletion API");
          document.body.classList.remove("night-mode");
          reset(1, false);
          openDeleteVolumeDialog("v1");
          document.querySelector("#result").textContent = JSON.stringify({ checks, errors });
        })().catch(error => document.querySelector("#result").textContent = JSON.stringify({ error:error.stack }));
      </script></body></html>`);
    for (const match of fs.readFileSync(fixture, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(match[1], { filename:"delete-dialog-fixture.js" });
    }
    const args = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      `--user-data-dir=${path.join(temporary, "profile")}`, `--window-size=${width},850`, "--dump-dom"];
    if (process.env.LEE_DELETE_DIALOG_VISUAL_OUTPUT && width === 1440) {
      const screenshot = path.resolve(process.env.LEE_DELETE_DIALOG_VISUAL_OUTPUT);
      fs.mkdirSync(path.dirname(screenshot), { recursive:true });
      args.push(`--screenshot=${screenshot}`);
    }
    args.push(pathToFileURL(fixture).href);
    const result = spawnSync(browser, args, { encoding:"utf8", timeout:25000, windowsHide:true, maxBuffer:4 * 1024 * 1024 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/<pre id="result" hidden="">([\s\S]*?)<\/pre>/)?.[1];
    assert.ok(output, "browser must report deletion dialog checks");
    const measurements = JSON.parse(output.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    assert.equal(measurements.error, undefined, measurements.error);
    assert.ok(measurements.checks >= 450);
    assert.deepEqual(measurements.errors.slice(0, 12), [], measurements.errors.length + " failed deletion dialog checks");
  });
}