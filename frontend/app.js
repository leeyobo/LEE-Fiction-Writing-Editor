const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const REQUIRED_API_VERSION = "0.20.0";
const DESKTOP_API_URL = "http://127.0.0.1:17832";
let desktopApiUrl = DESKTOP_API_URL;
const DESKTOP_ASSET_BUILD = "v153-single-click-linked-chapter";
const isDesktopRuntime = () => Boolean(
  window.__TAURI_INTERNALS__
  || window.__TAURI__
  || location.hostname === "tauri.localhost"
  || location.protocol === "tauri:",
);
document.body.classList.toggle("desktop-runtime", isDesktopRuntime());
const mapWindowQuery = isDesktopRuntime() ? new URLSearchParams(location.search) : null;
const isDetachedMapWindow = () => isDesktopRuntime() && mapWindowQuery.get("window") === "story-map";
document.body.classList.toggle("detached-map-window", isDetachedMapWindow());
const t = (key, variables = {}, fallback = key) => window.MotuI18n?.t(key, variables, fallback) ?? fallback;
const currentLanguage = () => window.MotuI18n?.language || "zh-CN";
const tr = source => window.MotuI18n?.translateSource(source) || source;
const formatCount = (unit, count, fallback) => t(`units.${unit}`, { count: window.MotuI18n?.formatNumber(count) || count }, fallback);

const state = {
  config: {
    serverUrl: localStorage.getItem("motu.serverUrl") || (isDesktopRuntime() ? DESKTOP_API_URL : "http://localhost:8000"),
    apiKey: localStorage.getItem("motu.apiKey") || "",
  },
  projects: [],
  project: null,
  activeMapId: null,
  editingMapId: null,
  editingChapterId: null,
  pendingMapDeleteId: null,
  mapViewStates: new Map(),
  activeChapterId: localStorage.getItem("motu.activeChapterId") || null,
  selectedNodeId: null,
  selectedNodeIds: new Set(),
  selectedEdgeId: null,
  selectedEdgeIds: new Set(),
  editingNoteId: null,
  linkTargetNodeId: null,
  connectSourceId: null,
  portDrag: null,
  selectionDrag: null,
  chapterBulkMode: false,
  selectedChapterIds: new Set(),
  pendingChapterDeleteIds: [],
  pendingTxtFiles: [],
  pendingFullBookFile: null,
  pendingFullBookChapters: [],
  pendingMarkdownFiles: [],
  markdownImportBusy: false,
  pendingMarkdownIsZip: false,
  selectedTxtExportChapterIds: new Set(),
  selectedMarkdownExportChapterIds: new Set(),
  selectedStoryMapExportIds: new Set(),
  storyMapExportBusy: false,
  pendingProjectPackage: null,
  projectPackageImportBusy: false,
  pendingChapterSave: null,
  chapterSavePromise: null,
  pendingNodeSave: null,
  nodeSavePromise: null,
  pendingStoryMapPackage: null,
  storyMapImportBusy: false,
  pendingVolumeDeleteId: null,
  collapsedVolumeIds: new Set(),
  storyMapsCollapsed: false,
  camera: { x: 0, y: 0 },
  canvasZoom: 1,
  canvasAnchor: null,
  canvasBounds: null,
  canvasInitialized: false,
  canvasControlScheme: localStorage.getItem("motu.canvasControlScheme") === "classic" ? "classic" : "mixed",
  panMode: localStorage.getItem("motu.canvasPanMode") === "locked",
  spacePressed: false,
  ignoreCanvasClick: false,
  chapterTimer: null,
  nodeTimer: null,
  toastTimer: null,
  editorHistories: new Map(),
  editorHistoryTimer: null,
  applyingEditorHistory: false,
  split: { open: false, chapterId: null, width: 390 },
  find: { scope: "chapter", records: [], currentIndex: -1, query: "" },
  backups: [],
  backupInfo: null,
  pendingBackupAction: null,
  backupView: "local",
  remoteInfo: null,
  remoteVersions: [],
  backupSyncSelectionDirection: null,
  desktopProjectState: null,
  desktopWorkspace: null,
  pendingRecentWorkspaceId: null,
  linkedFocus: { kind: "chapter", chapterIds: [], nodeIds: [] },
  mapDetached: false,
};
let startupProgressValue = 4;
let startupFinishTimer = null;
let saveStateHideTimer = null;
let workspaceBackupManuallyChosen = false;

const nodeTypeNames = { plot: "情节", character: "人物", place: "地点", conflict: "冲突", note: "便签" };
const nodeTypeColors = { plot: "blue", character: "violet", place: "green", conflict: "rose", note: "amber" };
const markdownShortcuts = [
  { category: "文本格式", name: "粗体", keys: ["Ctrl", "B"], action: "bold" },
  { category: "文本格式", name: "斜体", keys: ["Ctrl", "I"], action: "italic" },
  { category: "文本格式", name: "下划线", keys: ["Ctrl", "U"], action: "underline" },
  { category: "文本格式", name: "删除线", keys: ["Alt", "Shift", "5"], action: "strike" },
  { category: "文本格式", name: "行内代码", keys: ["Ctrl", "Shift", "`"], action: "inlineCode" },
  { category: "文本格式", name: "超链接", keys: ["Ctrl", "K"], action: "link" },
  { category: "文本格式", name: "图片", keys: ["Ctrl", "Shift", "I"], action: "image" },
  { category: "段落结构", name: "正文段落", keys: ["Ctrl", "0"], action: "paragraph" },
  { category: "段落结构", name: "一至六级标题", keys: ["Ctrl", "1–6"], action: "heading1" },
  { category: "段落结构", name: "引用", keys: ["Ctrl", "Shift", "Q"], action: "quote" },
  { category: "段落结构", name: "代码块", keys: ["Ctrl", "Shift", "K"], action: "codeFence" },
  { category: "段落结构", name: "数学公式块", keys: ["Ctrl", "Shift", "M"], action: "mathBlock" },
  { category: "段落结构", name: "有序列表", keys: ["Ctrl", "Shift", "["], action: "orderedList" },
  { category: "段落结构", name: "无序列表", keys: ["Ctrl", "Shift", "]"], action: "unorderedList" },
  { category: "段落结构", name: "表格", keys: ["Ctrl", "T"], action: "table" },
  { category: "编辑与选择", name: "保存", keys: ["Ctrl", "S"], action: "save" },
  { category: "编辑与选择", name: "撤销", keys: ["Ctrl", "Z"], action: "undo" },
  { category: "编辑与选择", name: "重做", keys: ["Ctrl", "Y"], action: "redo" },
  { category: "编辑与选择", name: "选择当前行", keys: ["Ctrl", "L"], action: "selectLine" },
  { category: "编辑与选择", name: "选择当前词", keys: ["Ctrl", "D"], action: "selectWord" },
  { category: "编辑与选择", name: "增加缩进", keys: ["Tab"], action: "indent" },
  { category: "编辑与选择", name: "减少缩进", keys: ["Shift", "Tab"], action: "outdent" },
];
const writingFontStacks = {
  serif: '"Noto Serif SC","Songti SC",serif',
  songti: 'SimSun,"Songti SC",serif',
  kaiti: 'KaiTi,"STKaiti",serif',
  yahei: '"Microsoft YaHei","PingFang SC",sans-serif',
  sans: 'Inter,"Microsoft YaHei","PingFang SC",sans-serif',
  mono: 'Consolas,"Microsoft YaHei",monospace',
};
const writingTypographyDefaults = {
  fontFamily: "serif", fontSize: 18, lineHeight: 2.05, width: 1040,
  color: "#292b39", bold: false, paragraphSpacing: true, firstIndent: false,
};
let writingTypography = { ...writingTypographyDefaults };
const writingAppearanceDefaults = { theme: "mist", guide: "none", night: false };
let writingAppearance = { ...writingAppearanceDefaults };
const findPanelLayoutDefaults = { x: null, y: null, compact: false, minimized: false };
let findPanelLayout = { ...findPanelLayoutDefaults };

function normalizedServerUrl(value = state.config.serverUrl) {
  return value.trim().replace(/\/+$/, "");
}

function apiBaseUrl(path = "") {
  const desktopLocalPath = /^\/api\/(?:backups|remote|recovery)(?:\/|$)/.test(path);
  return isDesktopRuntime() && desktopLocalPath ? desktopApiUrl : normalizedServerUrl();
}

function versionParts(version) {
  return String(version || "").split(".").slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
}

function apiVersionIsCompatible(version) {
  if (!version) return false;
  const current = versionParts(version);
  const required = versionParts(REQUIRED_API_VERSION);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] > required[index]) return true;
    if (current[index] < required[index]) return false;
  }
  return true;
}

function assertCompatibleApi(health) {
  const version = health?.version || t("common.unknown", {}, "未知");
  if (apiVersionIsCompatible(version)) return;
  throw new Error(t("connection.versionTooOld", { version, required: REQUIRED_API_VERSION }, `后端版本 ${version} 过旧，当前前端需要 ${REQUIRED_API_VERSION} 或更高版本。请停止旧服务后重新运行 python dev.py`));
}

function apiErrorMessage(data, statusCode) {
  const detail = data?.detail;
  if (detail && typeof detail === "object" && detail.code) {
    return t(`errors.${detail.code}`, detail.params || {}, detail.message || t("errors.REQUEST_FAILED", { status: statusCode }, `请求失败（${statusCode}）`));
  }
  if (typeof detail === "string") return detail;
  return t("errors.REQUEST_FAILED", { status: statusCode }, `请求失败（${statusCode}）`);
}

async function api(path, options = {}) {
  const write = options.method && !/^(GET|HEAD)$/i.test(options.method);
  if (write) workspaceMutationRevision += 1;
  const request = requestApi(path, options);
  if (write) workspaceWrites.add(request);
  try { return await request; }
  finally { if (write) workspaceWrites.delete(request); }
}

async function requestApi(path, options = {}) {
  const send = () => {
    const baseUrl = apiBaseUrl(path);
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.config.apiKey && baseUrl === normalizedServerUrl()) headers.Authorization = `Bearer ${state.config.apiKey}`;
    return fetch(`${baseUrl}${path}`, { ...options, headers });
  };
  const unavailable = () => new Error(t("connection.unavailable", {}, "无法连接服务器，请检查地址、HTTPS 与跨域设置"));
  let response;
  try {
    response = await send();
  } catch (error) {
    // Reads are safe to repeat while the desktop shell restarts the backend.
    const readOnly = !options.method || options.method.toUpperCase() === "GET";
    const localDesktopRequest = apiBaseUrl(path) === desktopApiUrl;
    if (!readOnly || !await recoverDesktopBackend(30, localDesktopRequest)) throw unavailable();
    try {
      response = await send();
    } catch (_) {
      throw unavailable();
    }
  }
  if (response.status === 204) {
    notifyWorkspaceMutation(path, options);
    return null;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(apiErrorMessage(data, response.status));
  notifyWorkspaceMutation(path, options);
  return data;
}

const WORKSPACE_WINDOW_EVENT = "workspace-view-sync";
const workspaceWindowId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let workspaceSyncInstalled = false;
let workspaceRefreshTimer = null;
let workspaceRefreshRunning = false;
let workspaceMutationRevision = 0;
let workspacePointerBusy = false;
let workspaceClosing = false;
const workspaceFlushRequests = new Map();
const workspaceWrites = new Set();

function sendWorkspaceMessage(type, data = {}) {
  if (!workspaceSyncInstalled || !state.project) return Promise.resolve();
  return window.__TAURI__.event.emit(WORKSPACE_WINDOW_EVENT, {
    type, source: workspaceWindowId, projectId: state.project.id,
    server: normalizedServerUrl(), detached: isDetachedMapWindow(), ...data,
  }).catch(error => console.warn("Workspace synchronization failed", error));
}

function notifyWorkspaceMutation(path, options) {
  if (!options.method || /^(GET|HEAD)$/i.test(options.method) || !path.startsWith("/api/")) return;
  workspaceMutationRevision += 1;
  // Let the mutation caller update its local model before another window reloads it.
  setTimeout(() => sendWorkspaceMessage("data"), 0);
}

function linkedChapterIds() {
  const focus = state.linkedFocus;
  if (focus.kind === "nodes") {
    const ids = new Set(focus.nodeIds);
    return new Set((state.project?.nodes || []).filter(node => ids.has(node.id) && node.chapter_id).map(node => node.chapter_id));
  }
  return new Set(focus.chapterIds.filter(id => state.project?.chapters.some(chapter => chapter.id === id)));
}

function applyLinkedHighlights() {
  const chapters = linkedChapterIds();
  $$(".chapter-item[data-chapter-id]").forEach(element => element.classList.toggle("map-linked", chapters.has(element.dataset.chapterId)));
  $$(".story-node[data-node-id]").forEach(element => {
    const node = state.project?.nodes.find(item => item.id === element.dataset.nodeId);
    element.classList.toggle("chapter-linked", Boolean(node?.chapter_id && chapters.has(node.chapter_id)));
  });
}

function setLinkedFocus(kind, ids, { broadcast = true } = {}) {
  state.linkedFocus = { kind, chapterIds: kind === "chapter" ? [...new Set(ids)] : [], nodeIds: kind === "nodes" ? [...new Set(ids)] : [] };
  const chapters = linkedChapterIds();
  let expanded = false;
  for (const chapter of state.project?.chapters || []) {
    if (chapters.has(chapter.id) && state.collapsedVolumeIds.delete(chapter.volume_id)) expanded = true;
  }
  if (expanded) renderChapters();
  if (kind === "chapter" && state.project && (isDetachedMapWindow() || $("#mapView")?.classList.contains("active"))) {
    const linked = state.project.nodes.filter(node => chapters.has(node.chapter_id));
    if (linked.length && !linked.some(node => node.map_id === state.activeMapId)) selectStoryMap(linked[0].map_id, { openView: false });
  }
  applyLinkedHighlights();
  if (broadcast) sendWorkspaceMessage("selection", { focus: state.linkedFocus });
}

function scheduleWorkspaceRefresh() {
  clearTimeout(workspaceRefreshTimer);
  workspaceRefreshTimer = setTimeout(refreshWorkspaceFromPeer, 100);
}

async function refreshWorkspaceFromPeer() {
  if (!state.project) return;
  // Never replace a model being dragged, created, or edited. Chapter DOM is never
  // rewritten by a peer refresh, preserving typing, IME, selection and undo history.
  if (workspaceRefreshRunning || workspaceWrites.size || workspacePointerBusy || state.pendingNodeSave || state.nodeSavePromise
      || state.portDrag || state.selectionDrag || state.project.nodes.some(node => node.pending)) {
    scheduleWorkspaceRefresh();
    return;
  }
  workspaceRefreshRunning = true;
  const project = state.project;
  const revision = workspaceMutationRevision;
  try {
    const fresh = await api(`/api/projects/${project.id}`);
    if (state.project !== project) return;
    if (revision !== workspaceMutationRevision || workspaceWrites.size || workspacePointerBusy || state.pendingNodeSave || state.nodeSavePromise) {
      scheduleWorkspaceRefresh();
      return;
    }
    // The main window exclusively owns manuscript editing; the map window never writes it.
    // Keep document identities so delayed saves/undo remain attached to the live model.
    fresh.chapters = fresh.chapters.map(chapter => {
      const local = project.chapters.find(item => item.id === chapter.id);
      if (!local) return chapter;
      const keepText = !isDetachedMapWindow() && (chapter.id === state.activeChapterId || chapter.id === state.pendingChapterSave?.document.id);
      const text = keepText ? { title: local.title, content: local.content } : {};
      return Object.assign(local, chapter, text);
    });
    Object.assign(project, fresh, { notes: fresh.notes || [], maps: fresh.maps || [] });
    if (!project.maps.some(map => map.id === state.activeMapId)) {
      state.activeMapId = project.maps[0]?.id || null;
      restoreMapView(state.activeMapId);
    }
    state.selectedNodeIds = new Set([...state.selectedNodeIds].filter(id => project.nodes.some(node => node.id === id)));
    if (!project.nodes.some(node => node.id === state.selectedNodeId)) state.selectedNodeId = null;
    renderStoryMaps(); renderChapters(); renderMap(); renderChapterOptions(); renderSplitChapterOptions(); renderLinkedNodes();
    if (isDetachedMapWindow()) applyLinkedHighlights();
  } catch (error) {
    toast(error.message);
  } finally {
    workspaceRefreshRunning = false;
  }
}

async function flushPeerMapWindow({ close = false } = {}) {
  if (isDetachedMapWindow() || !state.mapDetached) return;
  const requestId = `${workspaceWindowId}-${Math.random()}`;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        workspaceFlushRequests.delete(requestId);
        reject(new Error(t("mapWindow.saveTimeout", {}, "地图窗口尚未完成保存，请检查后重试")));
      }, 10000);
      workspaceFlushRequests.set(requestId, { resolve, reject, timer });
      sendWorkspaceMessage("flush", { requestId, close });
    });
  } catch (error) {
    await sendWorkspaceMessage("resume");
    throw error;
  }
}

async function receiveWorkspaceMessage(message) {
  if (!message || message.source === workspaceWindowId || message.projectId !== state.project?.id || message.server !== normalizedServerUrl()) return;
  if (message.type === "selection" && message.focus && ["chapter", "nodes"].includes(message.focus.kind)) {
    const ids = message.focus.kind === "chapter" ? message.focus.chapterIds : message.focus.nodeIds;
    if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) return;
    setLinkedFocus(message.focus.kind, ids, { broadcast: false });
  } else if (message.type === "data") {
    scheduleWorkspaceRefresh();
  } else if (message.type === "hello") {
    if (message.detached && !isDetachedMapWindow()) {
      state.mapDetached = true;
      switchView("write");
      sendWorkspaceMessage("selection", { focus: state.linkedFocus });
    }
  } else if (message.type === "focus-map" && isDetachedMapWindow()) {
    if (message.nodeId) focusNodeOnMap(message.nodeId);
    else if (message.mapId) selectStoryMap(message.mapId);
  } else if (message.type === "open-chapter" && !isDetachedMapWindow()) {
    // Repeated clicks on the current chapter must not replace its editor DOM/IME.
    if (state.activeChapterId !== message.chapterId || !$("#writeView").classList.contains("active")) selectChapter(message.chapterId);
  } else if (message.type === "dock" && !isDetachedMapWindow()) {
    state.mapDetached = false;
    if (message.mapId) selectStoryMap(message.mapId);
    else switchView("map");
  } else if (message.type === "resume" && isDetachedMapWindow()) {
    $("#app").inert = false;
  } else if (message.type === "flush" && isDetachedMapWindow()) {
    if (message.close) $("#app").inert = true;
    try {
      await flushPendingProjectEdits();
      await sendWorkspaceMessage("flushed", { requestId: message.requestId });
    } catch (error) {
      $("#app").inert = false;
      await sendWorkspaceMessage("flushed", { requestId: message.requestId, error: error.message });
    }
  } else if (message.type === "flushed") {
    const request = workspaceFlushRequests.get(message.requestId);
    if (request) {
      clearTimeout(request.timer); workspaceFlushRequests.delete(message.requestId);
      if (message.error) request.reject(new Error(message.error)); else request.resolve();
    }
  }
}

async function detachStoryMap(position = {}, focus = null) {
  if (!isDesktopRuntime() || isDetachedMapWindow() || !state.project || !state.activeMapId) return;
  try {
    await flushPendingProjectEdits();
    await desktopInvoke("open_map_window", { projectId: state.project.id, mapId: state.activeMapId, x: position.x ?? null, y: position.y ?? null });
    state.mapDetached = true;
    switchView("write");
    await sendWorkspaceMessage("focus-map", focus || { mapId: state.activeMapId });
  } catch (error) { toast(error.message || String(error)); }
}

async function closeWorkspaceWindow({ dock = false } = {}) {
  if (workspaceClosing) return;
  workspaceClosing = true;
  const app = $("#app");
  if (app) app.inert = true;
  try {
    await flushPendingProjectEdits();
    await flushPeerMapWindow({ close: true });
    if (dock && isDetachedMapWindow()) await sendWorkspaceMessage("dock", { mapId: state.activeMapId });
    await desktopInvoke("close_window");
  } catch (error) {
    await sendWorkspaceMessage("resume");
    toast(error.message || String(error));
  }
  finally { workspaceClosing = false; if (app) app.inert = false; }
}

function renderMapWindowPin(pinned) {
  const button = $("#titlebarPinButton");
  button.setAttribute("aria-pressed", String(Boolean(pinned)));
  const label = pinned ? t("mapWindow.unpin", {}, "取消置顶") : t("mapWindow.pin", {}, "窗口置顶");
  button.title = label;
  button.setAttribute("aria-label", label);
}

async function toggleMapWindowPin() {
  if (!isDetachedMapWindow()) return;
  const button = $("#titlebarPinButton");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const pinned = await desktopInvoke("set_map_window_pinned", { pinned: button.getAttribute("aria-pressed") !== "true" });
    renderMapWindowPin(pinned);
  } catch (error) { toast(error.message || String(error)); }
  finally { button.disabled = false; }
}

async function initializeWorkspaceWindows() {
  if (!isDesktopRuntime() || workspaceSyncInstalled) return;
  const events = window.__TAURI__?.event;
  if (!events) return;
  await events.listen(WORKSPACE_WINDOW_EVENT, event => receiveWorkspaceMessage(event.payload).catch(error => toast(error.message)));
  // Global event listeners receive even emit_to messages. Lifecycle events must
  // explicitly target this WebviewWindow or closing the map also closes main.
  const lifecycleTarget = { target: { kind: "WebviewWindow", label: isDetachedMapWindow() ? "story-map" : "main" } };
  await events.listen("workspace-close-requested", closeWorkspaceWindow, lifecycleTarget);
  await events.listen("map-window-closed", () => {
    state.mapDetached = false;
    for (const request of workspaceFlushRequests.values()) { clearTimeout(request.timer); request.resolve(); }
    workspaceFlushRequests.clear();
    scheduleWorkspaceRefresh();
  }, lifecycleTarget);
  workspaceSyncInstalled = true;
  if (!isDetachedMapWindow()) state.mapDetached = await desktopInvoke("map_window_is_open");
  $("#detachMapButton").hidden = isDetachedMapWindow();
  $(".detached-map-actions").hidden = !isDetachedMapWindow();
  const pinButton = $("#titlebarPinButton");
  pinButton.hidden = !isDetachedMapWindow();
  if (isDetachedMapWindow()) {
    renderMapWindowPin(await desktopInvoke("get_map_window_pinned"));
    pinButton.addEventListener("click", toggleMapWindowPin);
  }
  $("#detachMapButton").addEventListener("click", () => detachStoryMap());
  $("#dockMapButton").addEventListener("click", () => closeWorkspaceWindow({ dock: true }));
  $("#detachedMapSelect").addEventListener("change", event => selectStoryMap(event.target.value));
  const tab = $('.view-switch [data-view="map"]');
  tab.addEventListener("pointerdown", event => {
    if (event.button !== 0 || isDetachedMapWindow()) return;
    const start = { x: event.clientX, y: event.clientY };
    tab.setPointerCapture(event.pointerId);
    const cleanup = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cleanup);
      if (tab.hasPointerCapture(event.pointerId)) tab.releasePointerCapture(event.pointerId);
    };
    const finish = up => {
      if (up.pointerId !== event.pointerId) return;
      cleanup();
      const rect = tab.getBoundingClientRect();
      if (Math.hypot(up.clientX - start.x, up.clientY - start.y) > 24
          && (up.clientY < rect.top || up.clientY > rect.bottom || up.clientX < rect.left || up.clientX > rect.right)) {
        detachStoryMap({ x: up.screenX, y: up.screenY });
      }
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cleanup, { once: true });
  });
  document.addEventListener("pointerdown", event => { if (event.target.closest("#mapViewport")) workspacePointerBusy = true; }, true);
  window.addEventListener("pointerup", () => { workspacePointerBusy = false; }, true);
  window.addEventListener("pointercancel", () => { workspacePointerBusy = false; }, true);
}

async function apiBlob(path, options = {}) {
  const baseUrl = apiBaseUrl(path);
  const headers = { ...(options.headers || {}) };
  if (state.config.apiKey && baseUrl === normalizedServerUrl()) headers.Authorization = `Bearer ${state.config.apiKey}`;
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  } catch (_) {
    throw new Error(t("connection.unavailable", {}, "无法连接服务器，请检查地址、HTTPS 与跨域设置"));
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(apiErrorMessage(data, response.status));
  }
  return response.blob();
}

function setSaveState(label, mode = "") {
  const element = $("#saveState");
  clearTimeout(saveStateHideTimer);
  element.className = `save-state ${mode}`;
  const visibleLabel = mode === "saved" ? t("connection.saved", {}, "已保存") : label;
  element.innerHTML = `<i></i>${escapeHtml(tr(visibleLabel))}`;
  if (mode === "saved") {
    saveStateHideTimer = setTimeout(() => element.classList.add("quiet-hidden"), 2000);
  }
}

function startupScreenIsVisible() {
  return document.body.classList.contains("startup-loading");
}

function updateStartupProgress(value, status, detail) {
  if (!startupScreenIsVisible()) return;
  const nextValue = Math.max(startupProgressValue, Math.min(100, Math.round(Number(value) || 0)));
  startupProgressValue = nextValue;
  const progress = $("#startupProgress");
  const progressValue = $("#startupProgressValue");
  const percent = $("#startupPercent");
  if (progress) progress.setAttribute("aria-valuenow", String(nextValue));
  if (progressValue) progressValue.style.width = `${nextValue}%`;
  if (percent) percent.textContent = `${nextValue}%`;
  if (status) $("#startupStatus").textContent = tr(status);
  if (detail) $("#startupDetail").textContent = tr(detail);
}

function finishStartupScreen() {
  if (!startupScreenIsVisible()) return;
  clearTimeout(startupFinishTimer);
  updateStartupProgress(
    100,
    t("startup.ready", {}, "工作台已准备就绪"),
    t("startup.entering", {}, "正在进入你的作品"),
  );
  startupFinishTimer = setTimeout(() => {
    document.body.classList.remove("startup-loading");
    document.body.classList.add("startup-ready");
    $("#startupScreen")?.setAttribute("aria-hidden", "true");
    const app = $("#app");
    app?.removeAttribute("inert");
    app?.setAttribute("aria-hidden", "false");
  }, 360);
}

function failStartupScreen(error) {
  console.error("Application startup failed", error);
  clearTimeout(startupFinishTimer);
  const screen = $("#startupScreen");
  screen?.classList.add("error");
  $("#startupStatus").textContent = t("startup.failed", {}, "启动遇到问题");
  $("#startupDetail").textContent = error?.message || t("startup.retryHint", {}, "请重新尝试，或打开日志文件夹排查问题");
  const retryButton = $("#startupRetryButton");
  retryButton.hidden = false;
  retryButton.onclick = () => location.reload();
}

function placeToastOnTop(element) {
  if (typeof element.showPopover === "function") {
    try {
      if (element.matches(":popover-open")) element.hidePopover();
      element.showPopover();
      return;
    } catch (_) {
      // Older WebView implementations may expose an incomplete Popover API.
    }
  }
  const focusedDialog = document.activeElement?.closest?.("dialog[open]");
  const openDialogs = [...document.querySelectorAll("dialog[open]")];
  const host = focusedDialog || openDialogs.at(-1) || document.body;
  if (element.parentElement !== host) host.append(element);
}

function toast(message) {
  const element = $("#toast");
  element.textContent = tr(message);
  placeToastOnTop(element);
  element.classList.add("show");
  requestAnimationFrame(() => {
    if (element.classList.contains("show")) placeToastOnTop(element);
  });
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => element.classList.remove("show"), 3200);
}

function requireProject(actionLabel = "执行此操作") {
  if (state.project) return true;
  const message = `无法${actionLabel}：尚未连接写作服务器`;
  toast(message);
  $("#connectionResult").textContent = `${message}。本地开发请在项目根目录运行 python dev.py。`;
  $("#connectionResult").className = "connection-result error";
  if (!$("#settingsDialog").open) $("#settingsDialog").showModal();
  return false;
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
}

function wordCount(text = "") {
  const chinese = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const latin = (text.replace(/[\u3400-\u9fff]/g, " ").match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
  return chinese + latin;
}

function markdownPlainText(text = "") {
  return String(text)
    .replace(/```[\s\S]*?```/g, "代码片段")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/<\/?u>/g, "")
    .replace(/(?:\*\*|~~|`|\*)/g, "")
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function markdownToReadableText(markdown = "") {
  const container = document.createElement("div");
  container.innerHTML = markdownToEditorHtml(markdown);
  const childrenText = node => [...node.childNodes].map(readableNodeText).join("");
  const readableNodeText = node => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.replace(/\u00a0/g, " ");
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = node.tagName.toLowerCase();
    if (tag === "br") return "\n";
    if (tag === "pre") return `${node.textContent}\n\n`;
    if (tag === "ul" || tag === "ol") {
      const ordered = tag === "ol";
      return [...node.children]
        .filter(item => item.tagName.toLowerCase() === "li")
        .map((item, index) => `${ordered ? `${index + 1}.` : "-"} ${childrenText(item).trim()}`)
        .join("\n") + "\n\n";
    }
    if (tag === "table") {
      return [...node.querySelectorAll("tr")]
        .map(row => [...row.children].map(cell => cell.textContent.trim()).join("\t"))
        .join("\n") + "\n\n";
    }
    const content = childrenText(node);
    if (/^h[1-6]$/.test(tag) || tag === "p") return `${content.trim()}\n\n`;
    if (tag === "blockquote") return `${content.trim().split("\n").map(line => `> ${line}`).join("\n")}\n\n`;
    if (tag === "li") return content;
    if (tag === "img") return node.getAttribute("alt") || "";
    return content;
  };
  return [...container.childNodes]
    .map(readableNodeText)
    .join("")
    .replace(/[\t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function plainTextToMarkdown(text = "") {
  return String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split(/\n(?:[\t ]*\n)+/)
    .map(paragraph => paragraph
      .split("\n")
      .map(line => line.replace(/[\t ]+$/g, ""))
      .join("  \n")
      .replace(/^\n+|\n+$/g, ""))
    .filter(Boolean)
    .join("\n\n");
}

function stripRepeatedExportTitle(content, filename) {
  const lines = String(content || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const fileTitle = String(filename || "").replace(/\.txt$/i, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim();
  const firstLine = (lines[0] || "").trim().replace(/^#{1,6}\s+/, "");
  const normalize = value => String(value).normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("zh-CN");
  if (!fileTitle || normalize(firstLine) !== normalize(fileTitle)) return String(content || "").replace(/^\uFEFF/, "");
  lines.shift();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines.join("\n");
}

function parseFullBookTxt(text, metadata = {}) {
  const lines = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const chapters = [];
  let title = null;
  let content = [];
  const preamble = [];
  const normalizeLine = value => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("zh-CN");
  const volumeNames = new Set((metadata.volumeNames || []).map(normalizeLine));
  const bookTitle = normalizeLine(metadata.bookTitle);
  const flush = () => {
    if (title === null) return;
    chapters.push({ title: title.trim(), content: content.join("\n").replace(/^\n+|\n+$/g, "") });
  };
  const chapterTitleFromLine = line => {
    const marked = line.match(/^\s*【章节】\s*(.+?)\s*$/);
    if (marked) return marked[1];
    const markdown = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*$/);
    if (markdown) return markdown[1];
    const numbered = line.match(/^\s*(第\s*[0-9０-９一二三四五六七八九十百千零〇两]+\s*(?:章|回|节)(?:\s*[:：、.．-]?\s*.*)?)\s*$/);
    const named = line.match(/^\s*(序章|序言|楔子|引子|前言|尾声|后记|番外(?:篇)?)(?:\s*[:：、.．-]?\s*.*)?\s*$/);
    return numbered?.[1] || named?.[0]?.trim() || null;
  };
  for (const line of lines) {
    if (/^\s*【卷】/.test(line) || /^\s*【作品】/.test(line)) continue;
    if (volumeNames.has(normalizeLine(line)) || (bookTitle && bookTitle === normalizeLine(line))) continue;
    const nextTitle = chapterTitleFromLine(line);
    if (nextTitle) {
      if (title === null && preamble.some(item => item.trim())) {
        const opening = preamble.join("\n").trim();
        if (opening) chapters.push({ title: "序章", content: opening });
      }
      flush();
      title = nextTitle;
      content = [];
    } else if (title !== null) {
      content.push(line);
    } else if (!/^\s*【作品】/.test(line)) {
      preamble.push(line);
    }
  }
  flush();
  if (chapters.length) return chapters.map(chapter => ({ ...chapter, title: chapter.title.slice(0, 120) }));
  const fallbackContent = preamble.join("\n").trim();
  return fallbackContent ? [{ title: "", content: fallbackContent }] : [];
}

function safeTxtFilename(title) {
  let stem = String(title || "").trim()
    .replace(/\.txt$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  if (!stem) stem = "leeroboer-export";
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) stem = `_${stem}`;
  return `${stem}.txt`;
}

function safeMarkdownFilename(title) {
  let stem = String(title || "").trim()
    .replace(/\.md$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  if (!stem) stem = "leeroboer-export";
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) stem = `_${stem}`;
  return `${stem}.md`;
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatFileSize(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function formatBackupDate(value) {
  try {
    return new Intl.DateTimeFormat(currentLanguage(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  } catch (_) {
    return value || "—";
  }
}

function backupReasonLabel(reason) {
  const labels = currentLanguage() === "en-US"
    ? { manual: "Manual", autosave: "Autosave", scheduled: "Scheduled", change: "After edits", startup: "Startup", daily: "Daily", weekly: "Weekly", before_restore: "Pre-restore", before_destructive: "Protection", before_import: "Pre-import", exit: "On exit", imported: "Imported" }
    : { manual: "手动", autosave: "自动", scheduled: "定时", change: "修改后", startup: "启动", daily: "每日", weekly: "每周", before_restore: "恢复前", before_destructive: "操作前", before_import: "导入前", exit: "退出", imported: "已导入" };
  return labels[reason] || reason;
}

function formatBackupInterval(minutes) {
  const value = Math.max(1, Number(minutes) || 5);
  if (value % 1440 === 0) return t("backups.intervalDays", { count: value / 1440 }, `${value / 1440} 天`);
  if (value % 60 === 0) return t("backups.intervalHours", { count: value / 60 }, `${value / 60} 小时`);
  return t("backups.intervalMinutes", { count: value }, `${value} 分钟`);
}

function syncAutomaticBackupControls() {
  const info = state.backupInfo || {};
  const scheduledEnabled = Boolean(info.automatic);
  const changeEnabled = Boolean(info.on_change_backup);
  const minutes = Math.max(1, Number(info.automatic_policy?.interval_minutes) || 5);
  const enabledInput = $("#automaticBackupEnabled");
  if (!enabledInput) return;
  enabledInput.checked = scheduledEnabled;
  $("#changeBackupEnabled").checked = changeEnabled;
  $("#exitBackupEnabled").checked = info.exit_backup !== false;
  $("#startupBackupEnabled").checked = info.startup_backup !== false;
  $("#importBackupEnabled").checked = info.before_import_backup !== false;
  let unit = 1;
  if (minutes % 1440 === 0) unit = 1440;
  else if (minutes % 60 === 0) unit = 60;
  $("#automaticBackupUnit").value = String(unit);
  $("#automaticBackupInterval").value = String(minutes / unit);
  updateAutomaticBackupControls();
}

function updateAutomaticBackupControls() {
  const scheduledToggle = $("#scheduledBackupToggle");
  const changeToggle = $("#changeBackupToggle");
  const scheduledEnabled = $("#automaticBackupEnabled").checked;
  const changeEnabled = $("#changeBackupEnabled").checked;
  scheduledToggle.dataset.enabled = String(scheduledEnabled);
  changeToggle.dataset.enabled = String(changeEnabled);
  const exitToggle = $("#exitBackupToggle");
  const importToggle = $("#importBackupToggle");
  exitToggle.dataset.enabled = String($("#exitBackupEnabled").checked);
  const startupToggle = $("#startupBackupToggle");
  startupToggle.dataset.enabled = String($("#startupBackupEnabled").checked);
  startupToggle.dataset.tip = t("backups.startupTitleHover", {}, "启动快照：开启后，每次打开应用时创建一个恢复点。");
  startupToggle.setAttribute("aria-label", startupToggle.dataset.tip);
  importToggle.dataset.enabled = String($("#importBackupEnabled").checked);
  exitToggle.dataset.tip = t("backups.exitTitleHover", {}, "退出快照：关闭应用时，若有未备份的改动则创建恢复点");
  importToggle.dataset.tip = t("backups.importTitleHover", {}, "导入前快照：导入 TXT、Markdown、地图或作品包前先创建恢复点");
  exitToggle.setAttribute("aria-label", exitToggle.dataset.tip);
  importToggle.setAttribute("aria-label", importToggle.dataset.tip);
  scheduledToggle.dataset.tip = t("backups.scheduledTitleHover", {}, "定时自动备份：按设定周期创建恢复点。开启时会弹出窗口设置周期。");
  changeToggle.dataset.tip = t("backups.changeTitleHover", {}, "输入或修改后备份：保存成功且静默 2 秒后创建恢复点");
  scheduledToggle.setAttribute("aria-label", scheduledToggle.dataset.tip);
  changeToggle.setAttribute("aria-label", changeToggle.dataset.tip);
  const chip = $("#backupIntervalChip");
  chip.hidden = !scheduledEnabled;
  chip.textContent = formatBackupInterval(state.backupInfo?.automatic_policy?.interval_minutes);
  chip.dataset.tip = t("backups.editInterval", {}, "点击修改备份周期");
  $("#backupPolicy").title = t(
    "backups.policyHover",
    {},
    "恢复、导入等可能覆盖数据的操作执行前，程序会先创建保护快照。",
  );
  const nextRunSeconds = state.backupInfo?.automatic_policy?.seconds_until_next;
  const seconds = Number(nextRunSeconds);
  const idleSeconds = Number(state.backupInfo?.automatic_policy?.idle_seconds) || 2;
  if ((!scheduledEnabled && !changeEnabled) || nextRunSeconds == null || !Number.isFinite(seconds)) {
    $("#automaticBackupNextRun").textContent = "";
  } else if (seconds <= idleSeconds + 1) {
    const remaining = Math.max(1, Math.ceil(seconds));
    $("#automaticBackupNextRun").textContent = t("backups.nextRunSeconds", { seconds: remaining }, `约 ${remaining} 秒后执行`);
  } else {
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    $("#automaticBackupNextRun").textContent = t("backups.nextRun", { minutes }, `约 ${minutes} 分钟后执行`);
  }
}

async function saveAutomaticBackup({ showToast = true, saveInterval = true } = {}) {
  const button = $("#saveAutomaticBackupButton");
  const scheduledToggle = $("#scheduledBackupToggle");
  const changeToggle = $("#changeBackupToggle");
  const enabled = $("#automaticBackupEnabled").checked;
  const onChangeEnabled = $("#changeBackupEnabled").checked;
  const amount = Number($("#automaticBackupInterval").value);
  const unit = Number($("#automaticBackupUnit").value);
  const intervalMinutes = saveInterval
    ? Math.round(amount * unit)
    : Math.max(1, Number(state.backupInfo?.automatic_policy?.interval_minutes) || 5);
  if (saveInterval && (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080)) {
    toast(t("backups.intervalInvalid", {}, "备份周期必须在 1 分钟到 7 天之间"));
    return;
  }
  button.disabled = true;
  scheduledToggle.classList.add("is-saving");
  changeToggle.classList.add("is-saving");
  try {
    await api("/api/backups/automatic", {
      method: "PUT",
      body: JSON.stringify({
        enabled,
        on_change_enabled: onChangeEnabled,
        exit_enabled: $("#exitBackupEnabled").checked,
        startup_enabled: $("#startupBackupEnabled").checked,
        before_import_enabled: $("#importBackupEnabled").checked,
        interval_minutes: intervalMinutes,
      }),
    });
    await loadBackups();
    if ($("#backupScheduleDialog").open) $("#backupScheduleDialog").close();
    if (showToast) toast(t("backups.scheduleSaved", { interval: formatBackupInterval(intervalMinutes) }, `备份设置已保存 · 周期 ${formatBackupInterval(intervalMinutes)}`));
  } catch (error) {
    syncAutomaticBackupControls();
    toast(error.message);
  } finally {
    button.disabled = false;
    scheduledToggle.classList.remove("is-saving");
    changeToggle.classList.remove("is-saving");
  }
}

function renderBackups() {
  const info = state.backupInfo || {};
  const backups = state.backups || [];
  const latest = backups[0];
  $("#backupStatus").innerHTML = `
    <div class="backup-status-card"><div class="backup-count-head"><small>${escapeHtml(tr("备份数量"))}</small>${isDesktopRuntime() ? `<button id="backupLimitButton" class="backup-limit-button" type="button">${escapeHtml(t("backups.limitTitle", {}, "最大备份数量"))}</button>` : ""}</div><strong>${backups.length}${info.max_backups > 0 ? `<span class="backup-count-max"> / ${info.max_backups}</span>` : ""}</strong></div>
    <div class="backup-status-card" title="${escapeHtml(info.backup_directory || "")}"><small>${escapeHtml(tr("最近备份"))}</small><strong>${latest ? escapeHtml(formatBackupDate(latest.created_at)) : "—"}</strong></div>
    ${info.warning ? `<div class="backup-status-card backup-status-warning"><small>${escapeHtml(tr("自动备份警告"))}</small><strong title="${escapeHtml(info.warning)}">${escapeHtml(info.warning)}</strong></div>` : ""}`;
  $("#openBackupFolderButton").hidden = !isDesktopRuntime();
  $("#changeBackupFolderButton").hidden = !isDesktopRuntime();
  $("#backupProtectionCard").hidden = !isDesktopRuntime();
  const location = info.backup_directory || t("backups.notAvailable", {}, "仅桌面版可设置");
  $("#backupDirectoryPath").textContent = location;
  $("#backupDirectoryPath").title = location;
  if (!backups.length) {
    $("#backupList").innerHTML = `<div class="backup-empty">${escapeHtml(tr("还没有本地备份，点击“立即备份”创建第一份恢复点。"))}</div>`;
    return;
  }
  $("#backupList").innerHTML = backups.map(item => {
    const label = item.label || backupReasonLabel(item.reason);
    const counts = currentLanguage() === "en-US"
      ? `${item.project_count} projects · ${item.chapter_count} chapters · ${item.map_count} maps`
      : `${item.project_count} 部作品 · ${item.chapter_count} 章 · ${item.map_count} 张地图`;
    return `<article class="backup-item" data-backup-id="${escapeHtml(item.id)}" data-corrupt="${!item.integrity_ok}">
      <div class="backup-item-main"><div class="backup-item-heading"><span class="backup-reason" data-reason="${escapeHtml(item.reason)}">${escapeHtml(backupReasonLabel(item.reason))}</span><strong title="${escapeHtml(label)}">${escapeHtml(label)}</strong></div>
      <div class="backup-item-meta"><span>${escapeHtml(formatBackupDate(item.source_created_at || item.created_at))}</span><span>${escapeHtml(counts)}</span><span>${escapeHtml(formatFileSize(item.size_bytes))}</span>${item.integrity_ok ? "" : `<span>${escapeHtml(tr("完整性检查失败"))}</span>`}</div></div>
      <div class="backup-item-actions"><button class="backup-restore" data-backup-action="restore" type="button">${escapeHtml(tr("恢复"))}</button><button data-backup-action="download" type="button">${escapeHtml(tr("下载"))}</button><button class="backup-delete" data-backup-action="delete" type="button">${escapeHtml(tr("删除"))}</button></div>
    </article>`;
  }).join("");
}

async function saveBackupLimit() {
  const value = Number($("#backupLimitInput").value);
  if (!Number.isInteger(value) || value < 0 || value > 1000) {
    toast(t("backups.limitInvalid", {}, "请输入 0 到 1000 之间的整数"));
    return;
  }
  const button = $("#saveBackupLimitButton");
  button.disabled = true;
  try {
    const result = await api("/api/backups/limit", { method: "PUT", body: JSON.stringify({ max_backups: value }) });
    $("#backupLimitDialog").close();
    await loadBackups();
    toast(value === 0
      ? t("backups.limitCleared", {}, "已取消备份数量上限")
      : t("backups.limitSaved", { count: value, deleted: result.deleted }, `最多保留 ${value} 份，已清理 ${result.deleted} 份最早的备份`));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function updateBackupLimitWarning() {
  const value = Number($("#backupLimitInput").value);
  const total = (state.backups || []).length;
  const warning = $("#backupLimitWarning");
  const extra = Number.isInteger(value) && value > 0 ? total - value : 0;
  warning.hidden = extra <= 0;
  if (extra > 0) warning.textContent = t("backups.limitWarning", { count: extra }, `保存后会立即删除最早的 ${extra} 份备份，无法找回`);
}

function openBackupLimitDialog() {
  $("#backupLimitInput").value = String(Number(state.backupInfo?.max_backups) || 0);
  updateBackupLimitWarning();
  $("#backupLimitDialog").showModal();
  $("#backupLimitInput").select();
}

async function loadBackups() {
  $("#backupStatus").innerHTML = `<div class="backup-status-card"><small>${escapeHtml(tr("状态"))}</small><strong>${escapeHtml(tr("正在读取备份…"))}</strong></div>`;
  $("#backupList").innerHTML = "";
  const result = await api("/api/backups");
  state.backupInfo = result;
  state.backups = result.backups || [];
  renderBackups();
  syncAutomaticBackupControls();
  renderBackupSync();
}

function showBackupView(view) {
  const allowed = new Set(["local", "remote", "sync"]);
  state.backupView = allowed.has(view) && (isDesktopRuntime() || view === "local") ? view : "local";
  for (const button of $$("[data-backup-view]")) {
    const active = button.dataset.backupView === state.backupView;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  }
  for (const controls of $$("[data-backup-controls]")) {
    const active = controls.dataset.backupControls === state.backupView;
    controls.classList.toggle("active", active);
    controls.setAttribute("aria-hidden", String(!active));
    controls.toggleAttribute("inert", !active);
  }
  $("#localBackupPane").hidden = state.backupView !== "local";
  $("#remoteBackupPane").hidden = state.backupView !== "remote";
  $("#backupSyncPane").hidden = state.backupView !== "sync";
}

function openRemoteConfig(focusSelector = "#remoteServerUrl") {
  if (!isDesktopRuntime()) return;
  if (typeof focusSelector !== "string") focusSelector = "#remoteServerUrl";
  renderRemoteBackup();
  if (!$("#remoteBackupDialog").open) $("#remoteBackupDialog").showModal();
  window.setTimeout(() => $(focusSelector)?.focus(), 0);
}

async function setBackupView(view, { promptForConfig = true } = {}) {
  showBackupView(view);
  if (state.backupView === "local") {
    await loadBackups();
    renderBackupSync();
    return;
  }
  await loadRemoteBackup();
  if (promptForConfig && !state.remoteInfo?.config?.configured) openRemoteConfig();
}

async function openBackupManager(view = "local") {
  $("#appSettingsDialog").close();
  if (!$("#backupDialog").open) $("#backupDialog").showModal();
  try { await setBackupView(typeof view === "string" ? view : "local"); } catch (error) { toast(error.message); }
}

function remoteStatusLabel(status) {
  return t(`remote.status.${status}`, {}, ({ head: "最新", history: "历史", conflict: "冲突" })[status] || status);
}

const REMOTE_TRIGGER_CONTROLS = [
  { field: "scheduled_upload_enabled", quick: "#remoteScheduledUploadQuick", toggle: "#remoteScheduledUploadToggle", config: "#remoteScheduledUpload", labelKey: "backups.scheduledShort", label: "定时", hintKey: "remote.scheduledUploadHint" },
  { field: "on_change_upload_enabled", quick: "#remoteChangeUploadQuick", toggle: "#remoteChangeUploadToggle", config: "#remoteChangeUpload", labelKey: "backups.changeShort", label: "修改", hintKey: "remote.changeUploadHint" },
  { field: "exit_upload_enabled", quick: "#remoteExitUploadQuick", toggle: "#remoteExitUploadToggle", config: "#remoteExitUpload", labelKey: "backups.exitShort", label: "退出", hintKey: "remote.exitUploadHint" },
  { field: "startup_upload_enabled", quick: "#remoteStartupUploadQuick", toggle: "#remoteStartupUploadToggle", config: "#remoteStartupUpload", labelKey: "backups.startupShort", label: "启动", hintKey: "remote.startupUploadHint" },
  { field: "before_import_upload_enabled", quick: "#remoteImportUploadQuick", toggle: "#remoteImportUploadToggle", config: "#remoteImportUpload", labelKey: "backups.importShort", label: "导入前", hintKey: "remote.importUploadHint" },
];

function renderRemoteBackup() {
  const info = state.remoteInfo || {};
  const config = info.config || {};
  const versions = state.remoteVersions || [];
  const latestRemote = latestRemoteHead();
  const configured = Boolean(config.configured);
  const intervalMinutes = Number(config.interval_minutes) || 30;
  const keepVersions = Number(config.keep_versions) || 20;
  const protectionHelpButton = $("#remoteProtectionHelpButton");
  const protectionHelpLabel = t("remote.protectionHelpButton", {}, "查看远程保护说明");
  protectionHelpButton.title = protectionHelpLabel;
  protectionHelpButton.setAttribute("aria-label", protectionHelpLabel);
  $("#remoteSummary").innerHTML = `
    <div class="backup-status-card"><div class="backup-count-head"><small>${escapeHtml(t("remote.versionCount", {}, "远程版本"))}</small><button id="remoteVersionLimitButton" class="backup-limit-button" type="button">${escapeHtml(t("remote.keepVersionsShort", {}, "保留版本数"))}</button></div><strong>${versions.length}<span class="backup-count-max"> / ${keepVersions}</span></strong></div>
    <div class="backup-status-card"><small>${escapeHtml(t("remote.lastRemote", {}, "上次远程备份"))}</small><strong>${latestRemote?.created_at || info.last_upload_at ? escapeHtml(formatBackupDate(latestRemote?.created_at || info.last_upload_at)) : "—"}</strong></div>`;
  for (const trigger of REMOTE_TRIGGER_CONTROLS) {
    const enabled = Boolean(config[trigger.field]);
    const input = $(trigger.quick);
    const toggle = $(trigger.toggle);
    input.checked = enabled;
    input.disabled = !configured;
    toggle.dataset.enabled = String(configured && enabled);
    toggle.dataset.tip = t(trigger.hintKey, {}, trigger.label);
    toggle.setAttribute("aria-label", toggle.dataset.tip);
    $(trigger.config).checked = enabled;
  }
  const enabledTriggers = REMOTE_TRIGGER_CONTROLS
    .filter(trigger => config[trigger.field])
    .map(trigger => t(trigger.labelKey, {}, trigger.label));
  const enabledTriggerText = enabledTriggers.join(currentLanguage() === "en-US" ? ", " : "、");
  $("#remoteIntervalChip").hidden = !configured || !config.scheduled_upload_enabled;
  $("#remoteIntervalChip").textContent = configured
    ? t("remote.intervalChip", { minutes: intervalMinutes }, `每 ${intervalMinutes} 分钟`)
    : t("remote.configureInterval", {}, "设置上传周期");
  const serverPath = config.server_url || t("remote.notConfigured", {}, "尚未配置");
  $("#remoteServerPath").textContent = serverPath;
  $("#remoteServerPath").title = serverPath;
  const remotePolicy = $("#remotePolicy");
  remotePolicy.className = `backup-policy${info.last_error ? " remote-policy-warning" : ""}`;
  remotePolicy.textContent = info.last_error
    ? t("remote.policyError", { error: info.last_error }, `最近错误：${info.last_error}`)
    : configured
      ? enabledTriggers.length
        ? t("remote.policyActiveTriggers", { triggers: enabledTriggerText, count: keepVersions }, `API Key 加密 · 已开启：${enabledTriggerText} · 保留 ${keepVersions} 个版本`)
        : t("remote.policyDisabled", {}, "自动上传已关闭；仍可使用“立即加密上传”或手动选择备份同步。")
      : t("remote.policyInactive", {}, "配置服务器和 API Key 后，可自动上传加密备份。明文作品不会发送到服务器。");
  $("#remoteConflictCard").hidden = !info.conflict;
  $("#remoteServerUrl").value = config.server_url || "";
  $("#remoteDeviceName").value = config.device_name || "";
  $("#remoteInterval").value = String(config.interval_minutes || 30);
  $("#remoteKeepVersions").value = String(config.keep_versions || 20);
  $("#remoteApiKey").value = "";
  $("#remoteApiKey").placeholder = config.has_api_key
    ? t("remote.secretKept", {}, "已保存；留空保持不变")
    : t("remote.apiKeyRequired", {}, "首次配置必须填写服务器 API Key");
  $("#uploadRemoteButton").disabled = !configured || Boolean(info.conflict);
  $("#clearRemoteConfigButton").disabled = !configured;

  $("#remoteVersionList").innerHTML = versions.length
    ? versions.map(item => `<article class="backup-item${item.is_last_synced ? " remote-version-current" : ""}" data-remote-version-id="${escapeHtml(item.id)}">
      <div class="backup-item-main"><div class="backup-item-heading"><span class="remote-version-status" data-status="${escapeHtml(item.status)}">${escapeHtml(remoteStatusLabel(item.status))}</span><strong title="${escapeHtml(item.label || item.device_name || t("common.unknown", {}, "未知备份"))}">${escapeHtml(item.label || item.device_name || t("common.unknown", {}, "未知备份"))}</strong></div>
      <div class="backup-item-meta"><span>${escapeHtml(formatBackupDate(item.source_created_at || item.created_at))}</span><span>${escapeHtml(formatFileSize(item.size))}</span>${item.source_reason ? `<span>${escapeHtml(backupReasonLabel(item.source_reason))}</span>` : ""}${item.device_name ? `<span>${escapeHtml(item.device_name)}</span>` : ""}${item.content_sha256 ? `<span title="${escapeHtml(item.content_sha256)}">SHA-256 ${escapeHtml(item.content_sha256.slice(0, 10))}…</span>` : ""}${item.is_this_device ? `<span>${escapeHtml(t("remote.thisDevice", {}, "此设备"))}</span>` : ""}${item.is_last_synced ? `<span>${escapeHtml(t("remote.localBase", {}, "本机同步基线"))}</span>` : ""}</div></div>
      <div class="backup-item-actions"><button data-remote-action="restore" type="button">${escapeHtml(t("remote.downloadRestore", {}, "下载并恢复"))}</button><button class="backup-delete" data-remote-action="delete" type="button"${item.status === "head" ? " disabled" : ""}>${escapeHtml(t("common.delete", {}, "删除"))}</button></div>
    </article>`).join("")
    : `<div class="backup-empty">${escapeHtml(config.configured ? t("remote.noVersions", {}, "服务器上还没有远程版本。") : t("remote.configureFirst", {}, "填写服务器与加密设置后，即可创建第一份远程备份。"))}</div>`;
  renderBackupSync();
}

function latestRemoteHead() {
  return (state.remoteVersions || []).find(item => item.status === "head") || state.remoteVersions?.[0] || null;
}

function renderBackupSync() {
  const info = state.remoteInfo || {};
  const configured = Boolean(info.config?.configured);
  const latestLocal = state.backups?.[0] || null;
  const latestRemote = latestRemoteHead();
  let message = t("remote.notConfigured", {}, "尚未配置服务器连接");
  let mode = "warning";
  if (configured && info.conflict) {
    message = t("remote.syncConflict", {}, "检测到冲突，请先在“服务器备份”中选择处理方式。");
    mode = "warning";
  } else if (configured && !latestRemote) {
    message = t("remote.syncRemoteEmpty", {}, "服务器还没有备份，可将最新本地恢复点上传。");
    mode = "ready";
  } else if (configured && info.pending_changes) {
    message = t("remote.syncLocalPending", {}, "本地存在尚未同步的修改，请选择同步方向。");
    mode = "warning";
  } else if (configured && latestRemote?.id === info.last_synced_version) {
    message = t("remote.syncCurrent", {}, "本机与服务器处于同一同步基线。");
    mode = "ok";
  } else if (configured) {
    message = t("remote.syncDifferent", {}, "本地与服务器版本不同，请确认后选择同步方向。");
    mode = "warning";
  }
  $("#backupSyncStatus").className = `backup-sync-status ${mode}`;
  $("#backupSyncStatus").textContent = message.trim();
  $("#syncLocalVersion").textContent = latestLocal ? formatBackupDate(latestLocal.created_at) : t("remote.noLocalBackup", {}, "暂无本地备份");
  $("#syncRemoteVersion").textContent = latestRemote ? formatBackupDate(latestRemote.created_at) : t("remote.noRemoteBackup", {}, "暂无服务器备份");
  $("#syncLocalToRemoteButton").disabled = !configured || Boolean(info.conflict);
  $("#syncRemoteToLocalButton").disabled = !configured || Boolean(info.conflict) || !latestRemote;
}

async function loadRemoteBackup() {
  $("#remoteSummary").innerHTML = `<div class="backup-status-card"><small>${escapeHtml(t("remote.versionCount", {}, "远程版本"))}</small><strong>…</strong></div><div class="backup-status-card"><small>${escapeHtml(t("remote.lastRemote", {}, "上次远程备份"))}</small><strong>${escapeHtml(t("remote.loading", {}, "正在读取…"))}</strong></div>`;
  const [remote, local] = await Promise.all([api("/api/remote"), api("/api/backups")]);
  state.remoteInfo = remote;
  state.backupInfo = local;
  state.backups = local.backups || [];
  state.remoteVersions = [];
  renderBackups();
  renderRemoteBackup();
  if (remote.config?.configured) {
    const result = await api("/api/remote/versions");
    state.remoteVersions = result.versions || [];
  }
  renderRemoteBackup();
}

async function openRemoteBackup() {
  if (!isDesktopRuntime()) return;
  await openBackupManager("remote");
}

async function saveRemoteConfig() {
  const button = $("#saveRemoteConfigButton");
  const payload = {
    server_url: $("#remoteServerUrl").value.trim(),
    device_name: $("#remoteDeviceName").value.trim(),
    scheduled_upload_enabled: $("#remoteScheduledUpload").checked,
    on_change_upload_enabled: $("#remoteChangeUpload").checked,
    exit_upload_enabled: $("#remoteExitUpload").checked,
    startup_upload_enabled: $("#remoteStartupUpload").checked,
    before_import_upload_enabled: $("#remoteImportUpload").checked,
    interval_minutes: Number($("#remoteInterval").value),
    keep_versions: Number($("#remoteKeepVersions").value),
  };
  const apiKey = $("#remoteApiKey").value.trim();
  if (apiKey) payload.api_key = apiKey;
  button.disabled = true;
  try {
    await api("/api/remote/config", { method: "PUT", body: JSON.stringify(payload) });
    await api("/api/remote/connect", { method: "POST", body: "{}" });
    await loadRemoteBackup();
    $("#remoteBackupDialog").close();
    if (!$("#backupDialog").open) $("#backupDialog").showModal();
    showBackupView(state.backupView === "local" ? "remote" : state.backupView);
    toast(t("remote.connectionOk", {}, "远程保管库连接成功"));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

async function saveRemoteTriggerQuick(trigger) {
  const input = $(trigger.quick);
  if (!state.remoteInfo?.config?.configured) {
    input.checked = false;
    openRemoteConfig("#remoteServerUrl");
    return;
  }
  const enabled = input.checked;
  input.disabled = true;
  try {
    state.remoteInfo = await api("/api/remote/config", {
      method: "PUT",
      body: JSON.stringify({ [trigger.field]: enabled }),
    });
    renderRemoteBackup();
    toast(enabled
      ? t("remote.triggerEnabled", { trigger: t(trigger.labelKey, {}, trigger.label) }, `已开启远程${trigger.label}`)
      : t("remote.triggerDisabled", { trigger: t(trigger.labelKey, {}, trigger.label) }, `已关闭远程${trigger.label}`));
  } catch (error) {
    input.checked = !enabled;
    toast(error.message);
  } finally {
    input.disabled = !state.remoteInfo?.config?.configured;
  }
}

async function uploadRemoteBackup() {
  const button = $("#uploadRemoteButton");
  button.disabled = true;
  try {
    await flushPendingProjectEdits();
    const result = await api("/api/remote/upload", { method: "POST", body: JSON.stringify({ force: false }) });
    await loadRemoteBackup();
    toast(result.result?.conflict
      ? t("remote.uploadConflict", {}, "已保留冲突版本，请选择处理方式")
      : t("remote.uploaded", {}, "加密备份已上传"));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

async function resolveRemoteConflict(mode) {
  if (mode === "overwrite_remote" && !window.confirm(t("remote.overwriteConfirm", {}, "确定用本机版本替换远程最新版吗？远程旧版仍会作为历史版本保留。"))) return;
  const button = mode === "keep_both" ? $("#keepBothRemoteButton") : $("#overwriteRemoteButton");
  button.disabled = true;
  try {
    await flushPendingProjectEdits();
    const result = await api("/api/remote/resolve", { method: "POST", body: JSON.stringify({ mode }) });
    if (mode === "keep_both") await connect();
    await loadRemoteBackup();
    toast(mode === "keep_both"
      ? t("remote.keptBoth", { count: result.merge?.conflict_copies || 0 }, `已保留两边内容，并生成 ${result.merge?.conflict_copies || 0} 个冲突副本`)
      : t("remote.overwritten", {}, "远程最新版已更新，旧版仍保留在历史中"));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

async function restoreRemoteVersion(versionId) {
  try {
    const snapshot = await api(`/api/remote/versions/${encodeURIComponent(versionId)}/download`, { method: "POST", body: "{}" });
    await loadBackups();
    if (!$("#backupDialog").open) $("#backupDialog").showModal();
    showBackupView("local");
    await openBackupConfirmation("restore", snapshot.id);
  } catch (error) { toast(error.message); }
}

function backupAlreadyOnRemote(backup) {
  return (state.remoteVersions || []).some(version => (
    version.source_snapshot_id === backup.id
    || (backup.remote_version_id && version.id === backup.remote_version_id)
  ));
}

function remoteBackupAlreadyLocal(version) {
  return (state.backups || []).some(backup => (
    backup.remote_version_id === version.id
    || (version.source_snapshot_id && backup.id === version.source_snapshot_id)
  ));
}

function updateBackupSyncSelectionCount() {
  const enabled = $$("#backupSyncSelectionList input[data-sync-choice-id]:not(:disabled)");
  const selected = enabled.filter(input => input.checked).length;
  $("#backupSyncSelectionCount").textContent = t(
    "remote.selectedCount",
    { selected, available: enabled.length },
    `已选择 ${selected} / ${enabled.length} 个`,
  );
  $("#confirmBackupSyncSelectionButton").disabled = selected === 0;
}

function openBackupSyncSelection(direction) {
  if (!state.remoteInfo?.config?.configured) {
    openRemoteConfig();
    return;
  }
  state.backupSyncSelectionDirection = direction;
  const toRemote = direction === "to_remote";
  const items = toRemote ? (state.backups || []) : (state.remoteVersions || []);
  $("#backupSyncSelectionTitle").textContent = toRemote
    ? t("remote.selectLocalTitle", {}, "选择要上传的本地备份")
    : t("remote.selectRemoteTitle", {}, "选择要下载的服务器备份");
  $("#backupSyncSelectionHint").textContent = toRemote
    ? t("remote.selectLocalHint", {}, "默认勾选服务器尚未保存的本地备份。已同步条目不会重复上传。")
    : t("remote.selectRemoteHint", {}, "默认勾选本地尚未保存的服务器备份。已同步条目不会重复下载。")
  $("#backupSyncSelectionList").innerHTML = items.length
    ? items.map(item => {
        const synced = toRemote ? backupAlreadyOnRemote(item) : remoteBackupAlreadyLocal(item);
        const id = item.id;
        const name = item.label || (toRemote ? backupReasonLabel(item.reason) : item.device_name) || t("common.unknown", {}, "未命名备份");
        const date = formatBackupDate(item.source_created_at || item.created_at);
        const detail = toRemote
          ? `${backupReasonLabel(item.reason)} · ${formatFileSize(item.size_bytes)}`
          : `${item.device_name || t("common.unknown", {}, "未知设备")} · ${formatFileSize(item.size)}`;
        return `<label class="backup-sync-choice${synced ? " is-synced" : ""}">
          <input type="checkbox" data-sync-choice-id="${escapeHtml(id)}"${synced ? " disabled" : " checked"}>
          <span class="backup-sync-choice-main"><strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong><span class="backup-sync-choice-meta"><span>${escapeHtml(date)}</span><span>${escapeHtml(detail)}</span></span></span>
          ${synced ? `<span class="backup-sync-choice-state">${escapeHtml(t("remote.alreadySynced", {}, "已同步"))}</span>` : ""}
        </label>`;
      }).join("")
    : `<div class="backup-sync-selection-empty">${escapeHtml(toRemote
        ? t("remote.noLocalBackup", {}, "暂无本地备份")
        : t("remote.noRemoteBackup", {}, "暂无服务器备份"))}</div>`;
  updateBackupSyncSelectionCount();
  if (!$("#backupSyncSelectionDialog").open) $("#backupSyncSelectionDialog").showModal();
}

function confirmBackupSyncSelection() {
  const selectedIds = $$("#backupSyncSelectionList input[data-sync-choice-id]:checked:not(:disabled)")
    .map(input => input.dataset.syncChoiceId);
  if (!selectedIds.length) return;
  $("#backupSyncSelectionDialog").close();
  if (state.backupSyncSelectionDirection === "to_remote") syncLocalToRemote(selectedIds);
  else syncRemoteToLocal(selectedIds);
}

function renderLocalMirrorProgress(progress = {}) {
  const panel = $("#backupSyncProgress");
  const total = Math.max(0, Number(progress.total) || 0);
  const completed = Math.max(0, Math.min(total, Number(progress.completed) || 0));
  const percent = total ? Math.round((completed / total) * 100) : 0;
  const toLocal = progress.direction === "to_local";
  let label = toLocal
    ? t("remote.syncProgressPreparingDownload", {}, "正在读取服务器备份…")
    : t("remote.syncProgressPreparing", {}, "正在准备同步…");
  if (progress.phase === "uploading") {
    const current = Math.min(total, completed + 1);
    label = t("remote.syncProgressUploading", {
      current,
      total,
      name: progress.current_label || "",
    }, `正在同步 ${current} / ${total}：${progress.current_label || ""}`);
  } else if (progress.phase === "downloading") {
    const current = Math.min(total, completed + 1);
    label = t("remote.syncProgressDownloading", {
      current,
      total,
      name: progress.current_label || "",
    }, `正在下载 ${current} / ${total}：${progress.current_label || ""}`);
  } else if (progress.phase === "finalizing") {
    label = t("remote.syncProgressFinalizing", {}, "正在核对服务器版本…");
  } else if (progress.phase === "done") {
    label = toLocal
      ? t("remote.syncProgressDownloadDone", {}, "全部服务器备份已同步到本地")
      : t("remote.syncProgressDone", {}, "全部本地备份同步完成");
  } else if (progress.phase === "error") {
    label = t("remote.syncProgressFailed", {}, "同步未完成");
  }
  panel.hidden = false;
  $("#backupSyncProgressLabel").textContent = label;
  $("#backupSyncProgressPercent").textContent = `${percent}%`;
  $("#backupSyncProgressCount").textContent = t(
    "remote.syncProgressCount",
    { completed, total },
    `${completed} / ${total} 个备份`,
  );
  $("#backupSyncProgressBar").style.width = `${percent}%`;
  $("#backupSyncProgressTrack").setAttribute("aria-valuenow", String(percent));
}

async function refreshLocalMirrorProgress() {
  const progress = await api("/api/remote/sync-local/progress");
  renderLocalMirrorProgress(progress);
  return progress;
}

async function syncLocalToRemote(snapshotIds = null) {
  if (!state.remoteInfo?.config?.configured) {
    openRemoteConfig();
    return;
  }
  const button = $("#syncLocalToRemoteButton");
  button.disabled = true;
  const selectionTotal = Array.isArray(snapshotIds) ? snapshotIds.length : (state.backups?.length || 0);
  renderLocalMirrorProgress({ direction: "to_remote", phase: "preparing", completed: 0, total: selectionTotal });
  let progressRequestActive = false;
  const pollProgress = async () => {
    if (progressRequestActive) return;
    progressRequestActive = true;
    try { await refreshLocalMirrorProgress(); }
    catch (_error) { /* The main sync request reports actionable errors. */ }
    finally { progressRequestActive = false; }
  };
  const progressTimer = window.setInterval(pollProgress, 350);
  try {
    await flushPendingProjectEdits();
    const response = await api("/api/remote/sync-local", {
      method: "POST",
      body: JSON.stringify(Array.isArray(snapshotIds) ? { snapshot_ids: snapshotIds } : {}),
    });
    await pollProgress();
    await loadRemoteBackup();
    const result = response.result || {};
    renderLocalMirrorProgress({ direction: "to_remote", phase: "done", completed: result.local_count || 0, total: result.local_count || 0 });
    window.setTimeout(() => { $("#backupSyncProgress").hidden = true; }, 1600);
    toast(result.conflict
      ? t("remote.uploadConflict", {}, "已保留冲突版本，请选择处理方式")
      : t("remote.syncedAllToRemote", {
          count: result.local_count || 0,
          uploaded: result.uploaded || 0,
        }, `已对账 ${result.local_count || 0} 个本地备份，新上传 ${result.uploaded || 0} 个`));
  } catch (error) {
    let progress = { direction: "to_remote", phase: "error", completed: 0, total: selectionTotal };
    try { progress = { ...await refreshLocalMirrorProgress(), phase: "error" }; }
    catch (_progressError) { /* Keep the local fallback progress state. */ }
    renderLocalMirrorProgress(progress);
    window.setTimeout(() => { $("#backupSyncProgress").hidden = true; }, 2400);
    toast(error.message);
  } finally {
    window.clearInterval(progressTimer);
    button.disabled = false;
    renderBackupSync();
  }
}

async function syncRemoteToLocal(versionIds = null) {
  if (!state.remoteInfo?.config?.configured) {
    openRemoteConfig();
    return;
  }
  if (!state.remoteVersions?.length) return;
  const button = $("#syncRemoteToLocalButton");
  button.disabled = true;
  const selectionTotal = Array.isArray(versionIds) ? versionIds.length : state.remoteVersions.length;
  renderLocalMirrorProgress({ direction: "to_local", phase: "preparing", completed: 0, total: selectionTotal });
  let progressRequestActive = false;
  const pollProgress = async () => {
    if (progressRequestActive) return;
    progressRequestActive = true;
    try { await refreshLocalMirrorProgress(); }
    catch (_error) { /* The main sync request reports actionable errors. */ }
    finally { progressRequestActive = false; }
  };
  const progressTimer = window.setInterval(pollProgress, 350);
  try {
    const response = await api("/api/remote/sync-remote", {
      method: "POST",
      body: JSON.stringify(Array.isArray(versionIds) ? { version_ids: versionIds } : {}),
    });
    await pollProgress();
    await loadBackups();
    const result = response.result || {};
    renderLocalMirrorProgress({ direction: "to_local", phase: "done", completed: result.remote_count || 0, total: result.remote_count || 0 });
    window.setTimeout(() => {
      $("#backupSyncProgress").hidden = true;
      showBackupView("local");
    }, 1600);
    toast(t("remote.syncedAllToLocal", {
      count: result.remote_count || 0,
      downloaded: result.downloaded || 0,
    }, `已对账 ${result.remote_count || 0} 个服务器备份，新下载 ${result.downloaded || 0} 个`));
  } catch (error) {
    let progress = { direction: "to_local", phase: "error", completed: 0, total: selectionTotal };
    try { progress = { ...await refreshLocalMirrorProgress(), direction: "to_local", phase: "error" }; }
    catch (_progressError) { /* Keep the local fallback progress state. */ }
    renderLocalMirrorProgress(progress);
    window.setTimeout(() => { $("#backupSyncProgress").hidden = true; }, 2400);
    toast(error.message);
  } finally {
    window.clearInterval(progressTimer);
    button.disabled = false;
    renderBackupSync();
  }
}

async function deleteRemoteVersion(versionId) {
  if (!window.confirm(t("remote.deleteConfirm", {}, "删除这个远程版本？它会先进入服务器回收站。"))) return;
  try {
    await api(`/api/remote/versions/${encodeURIComponent(versionId)}`, { method: "DELETE" });
    await loadRemoteBackup();
    toast(t("remote.deleted", {}, "远程版本已移入服务器回收站"));
  } catch (error) { toast(error.message); }
}

async function clearRemoteConfig() {
  if (!window.confirm(t("remote.disconnectConfirm", {}, "移除此设备上的服务器地址和 API Key？服务器上的备份不会删除。"))) return;
  try {
    await api("/api/remote/config", { method: "DELETE" });
    state.remoteVersions = [];
    await loadRemoteBackup();
    toast(t("remote.disconnected", {}, "此设备的远程备份配置已移除"));
  } catch (error) { toast(error.message); }
}

function openBackupNameDialog() {
  const input = $("#backupNameInput");
  input.value = "";
  if (!$("#backupNameDialog").open) $("#backupNameDialog").showModal();
  window.setTimeout(() => input.focus(), 0);
}

async function createManualBackup() {
  const button = $("#confirmCreateBackupButton");
  if (button.disabled) return;
  const label = $("#backupNameInput").value.trim() || tr("手动备份");
  button.disabled = true;
  try {
    await flushPendingProjectEdits();
    await api("/api/backups", { method: "POST", body: JSON.stringify({ label }) });
    $("#backupNameDialog").close();
    await loadBackups();
    toast(t("backups.createdNamed", { name: label }, `备份“${label}”已创建`));
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function renderBackupPreview(preview) {
  const totals = preview.totals || {};
  const integrity = preview.integrity_ok
    ? `<span class="backup-preview-ok">${escapeHtml(t("backups.previewIntegrityOk", {}, "校验通过"))}</span>`
    : `<span class="backup-preview-bad">${escapeHtml(t("backups.previewIntegrityFailed", {}, "完整性校验失败，无法恢复"))}</span>`;
  const projects = (preview.projects || []).map(project => `<li><strong>${escapeHtml(project.title || "—")}</strong><span>${escapeHtml(t("backups.previewProjectCounts", {
    chapters: project.chapter_count ?? 0,
    volumes: project.volume_count ?? 0,
    maps: project.map_count ?? 0,
    characters: (project.character_count ?? 0).toLocaleString(currentLanguage()),
  }, `${project.chapter_count ?? 0} 章 · ${project.volume_count ?? 0} 卷 · ${project.map_count ?? 0} 张地图 · ${project.character_count ?? 0} 字`))}</span></li>`).join("");
  const summary = t("backups.previewTotals", { projects: totals.project_count ?? 0, chapters: totals.chapter_count ?? 0 }, `共 ${totals.project_count ?? 0} 部作品 · ${totals.chapter_count ?? 0} 章`);
  return `<div class="backup-preview-head">${integrity}<span>${escapeHtml(summary)}</span></div>${projects ? `<ul class="backup-preview-list">${projects}</ul>` : ""}`;
}

async function openBackupConfirmation(action, snapshotId) {
  const backup = state.backups.find(item => item.id === snapshotId);
  if (!backup) return;
  state.pendingBackupAction = { action, snapshotId };
  const restoring = action === "restore";
  const damaged = state.backupInfo?.database?.ok === false;
  $("#backupConfirmEyebrow").textContent = restoring ? "SAFE RESTORE" : "DELETE BACKUP";
  $("#backupConfirmTitle").textContent = tr(restoring ? "确认恢复备份？" : "确认删除备份？");
  $("#backupConfirmIcon").textContent = restoring ? "↺" : "!";
  $("#backupConfirmSummary").textContent = `${backup.label || backupReasonLabel(backup.reason)} · ${formatBackupDate(backup.created_at)}`;
  $("#backupConfirmDetails").textContent = damaged && restoring
    ? t("backups.restoreDamagedDetails", {}, "当前数据库已损坏。损坏的文件不会被删除，而是改名为 .corrupt 文件保留；随后数据回到所选时间点。")
    : tr(restoring
      ? "恢复前会自动保存当前数据库的保护快照。恢复完成后，作品、章节和故事地图将回到所选时间点。"
      : "只会删除这一份备份，不会影响当前作品数据。删除后无法找回该恢复点。");
  const confirmButton = $("#confirmBackupActionButton");
  confirmButton.textContent = tr(restoring ? "确认安全恢复" : "确认删除");
  confirmButton.classList.toggle("danger-confirm-button", true);
  confirmButton.disabled = restoring;
  const previewBox = $("#backupPreview");
  previewBox.hidden = !restoring;
  previewBox.innerHTML = "";
  if (restoring) previewBox.textContent = t("backups.previewLoading", {}, "正在读取备份内容…");
  $("#backupConfirmDialog").showModal();
  if (!restoring) return;
  try {
    const preview = await api(`/api/backups/${encodeURIComponent(snapshotId)}/preview`);
    if (state.pendingBackupAction?.snapshotId !== snapshotId) return;
    previewBox.innerHTML = renderBackupPreview(preview);
    confirmButton.disabled = !preview.restorable;
  } catch (error) {
    if (state.pendingBackupAction?.snapshotId === snapshotId) previewBox.textContent = error.message;
  }
}

async function confirmBackupAction() {
  const pending = state.pendingBackupAction;
  if (!pending) return;
  const button = $("#confirmBackupActionButton");
  button.disabled = true;
  try {
    if (pending.action === "restore") {
      if (state.project) await flushPendingProjectEdits();
      const result = await api(`/api/backups/${pending.snapshotId}/restore`, { method: "POST", body: JSON.stringify({ confirm: true }) });
      $("#backupConfirmDialog").close();
      if ($("#recoveryDialog").open) $("#recoveryDialog").close();
      await connect();
      if ($("#backupDialog").open) await loadBackups();
      toast(result?.quarantined_database
        ? t("backups.restoredFromDamaged", {}, "已从备份恢复，损坏的数据库文件已改名保留")
        : tr("已安全恢复，恢复前状态也已保存为保护快照"));
    } else {
      await api(`/api/backups/${pending.snapshotId}`, { method: "DELETE" });
      $("#backupConfirmDialog").close();
      await loadBackups();
      toast(tr("备份已删除"));
    }
    state.pendingBackupAction = null;
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

async function downloadBackup(snapshotId) {
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (invoke) {
      const path = await invoke("choose_backup_save_path", { fileName: `leeroboer-backup-${snapshotId}.leeproj` });
      if (!path) return;
      const result = await api(`/api/backups/${encodeURIComponent(snapshotId)}/export`, {
        method: "POST",
        body: JSON.stringify({ path }),
      });
      toast(t("backups.exportedTo", { path: result.path }, `备份包已保存到：${result.path}`));
      invoke("reveal_file", { path: result.path }).catch(() => {});
      return;
    }
    const blob = await apiBlob(`/api/backups/${encodeURIComponent(snapshotId)}/package`);
    downloadBlob(`leeroboer-backup-${snapshotId}.leeproj`, blob);
    toast(tr("备份下载已开始"));
  } catch (error) { toast(error.message); }
}

async function importBackupPackage(file) {
  if (!file) return;
  const button = $("#importBackupPackageButton");
  button.disabled = true;
  try {
    await api(`/api/backups/import?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream" },
    });
    await loadBackups();
    toast(t("backups.packageImported", {}, "备份包校验通过，已作为恢复点加入列表。请预览后再恢复。"));
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    $("#backupPackageInput").value = "";
  }
}

function renderRecoveryList() {
  const backups = state.backups || [];
  $("#recoveryList").innerHTML = backups.length
    ? backups.map(item => {
      const label = item.label || backupReasonLabel(item.reason);
      return `<article class="backup-item" data-backup-id="${escapeHtml(item.id)}" data-corrupt="${!item.integrity_ok}">
        <div class="backup-item-main"><div class="backup-item-heading"><span class="backup-reason" data-reason="${escapeHtml(item.reason)}">${escapeHtml(backupReasonLabel(item.reason))}</span><strong title="${escapeHtml(label)}">${escapeHtml(label)}</strong></div>
        <div class="backup-item-meta"><span>${escapeHtml(formatBackupDate(item.source_created_at || item.created_at))}</span>${item.integrity_ok ? "" : `<span>${escapeHtml(tr("完整性检查失败"))}</span>`}</div></div>
        <div class="backup-item-actions"><button class="backup-restore" data-backup-action="restore" type="button"${item.integrity_ok ? "" : " disabled"}>${escapeHtml(tr("恢复"))}</button></div>
      </article>`;
    }).join("")
    : `<div class="backup-empty">${escapeHtml(t("recovery.noBackups", {}, "没有找到可用的备份。可以打开备份文件夹手动查看，或创建一个空数据库重新开始。"))}</div>`;
}

async function showRecoveryDialog(message) {
  setSaveState(t("connection.failed", {}, "连接失败"), "error");
  $("#projectTitle").textContent = t("recovery.title", {}, "数据库无法打开");
  $("#recoveryError").textContent = message || "";
  $("#openRecoveryFolderButton").hidden = !isDesktopRuntime();
  resetRecoveryResetButton();
  try {
    const result = await api("/api/backups");
    state.backupInfo = result;
    state.backups = result.backups || [];
  } catch (error) {
    state.backups = [];
    $("#recoveryError").textContent = error.message;
  }
  renderRecoveryList();
  if (!$("#recoveryDialog").open) $("#recoveryDialog").showModal();
}

function resetRecoveryResetButton() {
  const button = $("#recoveryResetButton");
  clearTimeout(state.recoveryResetTimer);
  button.dataset.armed = "false";
  button.textContent = t("recovery.reset", {}, "创建空数据库重新开始");
}

async function resetDamagedDatabase() {
  const button = $("#recoveryResetButton");
  if (button.dataset.armed !== "true") {
    button.dataset.armed = "true";
    button.textContent = t("recovery.resetConfirm", {}, "再点一次确认：损坏文件会改名保留");
    state.recoveryResetTimer = setTimeout(resetRecoveryResetButton, 6000);
    return;
  }
  button.disabled = true;
  try {
    await api("/api/recovery/reset", { method: "POST", body: JSON.stringify({ confirm: true }) });
    $("#recoveryDialog").close();
    await connect();
    toast(t("recovery.resetDone", {}, "已创建空数据库，损坏的文件已改名保留"));
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    resetRecoveryResetButton();
  }
}

async function openBackupFolder() {
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error(tr("仅桌面版可以直接打开备份文件夹"));
    await invoke("open_backup_directory", { directory: state.backupInfo?.backup_directory || null });
  } catch (error) { toast(error.message || String(error)); }
}

async function changeBackupFolder() {
  const button = $("#changeBackupFolderButton");
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error(t("backups.desktopOnly", {}, "只有桌面版可以修改备份位置"));
    const directory = await invoke("choose_backup_directory");
    if (!directory) return;
    button.disabled = true;
    await flushPendingProjectEdits();
    const result = await api("/api/backups/settings", {
      method: "PUT",
      body: JSON.stringify({ directory, copy_existing: true }),
    });
    if (state.desktopWorkspace) {
      const record = await desktopInvoke("update_current_desktop_project", {
        name: state.desktopWorkspace.name,
        backupPath: result.backup_directory || directory,
      });
      rememberDesktopWorkspaceRecord(record);
      applyDesktopWorkspaceIdentity(record);
      renderWorkspaceRecentProjects();
    }
    await loadBackups();
    toast(t("backups.locationChanged", { count: result.copied_files || 0 }, `备份位置已修改，并迁移了 ${result.copied_files || 0} 个文件`));
  } catch (error) {
    toast(error.message || String(error));
  } finally {
    button.disabled = false;
  }
}

function downloadMarkdownFile(filename, content) {
  downloadBlob(safeMarkdownFilename(filename), new Blob([String(content)], { type: "text/markdown;charset=utf-8" }));
}

function downloadTxtFile(filename, content) {
  const windowsLineEndings = String(content).replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
  const blob = new Blob(["\uFEFF", windowsLineEndings], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeTxtFilename(filename);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function resizeManuscript() {
  const editor = $("#chapterContent");
  if (!editor) return;
  editor.style.minHeight = `${Math.max(editor.scrollHeight, 640)}px`;
}

function safeMarkdownUrl(value) {
  const url = String(value || "").trim();
  return /^(?:https?:|mailto:|#|\/|\.\.?\/)/i.test(url) ? escapeHtml(url) : "#";
}

function inlineMarkdownToHtml(value = "") {
  const tokens = [];
  const stash = html => {
    const key = `\uE000${tokens.length}\uE001`;
    tokens.push(html);
    return key;
  };
  let html = escapeHtml(value);
  html = html.replace(/`([^`\n]+)`/g, (_, content) => stash(`<code>${content}</code>`));
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => stash(`<img src="${safeMarkdownUrl(url)}" alt="${alt}" />`));
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => stash(`<a href="${safeMarkdownUrl(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`));
  html = html.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/g, (_, content) => stash(`<u>${content}</u>`));
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  html = html.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  tokens.forEach((token, index) => { html = html.split(`\uE000${index}\uE001`).join(token); });
  return html;
}

function markdownToEditorHtml(markdown = "") {
  const lines = String(markdown).replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  const cells = line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const fence = line.match(/^```\s*([^\s]*)/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      output.push(`<pre data-language="${escapeHtml(fence[1] || "")}"><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (line.trim() === "$$") {
      const math = [];
      index += 1;
      while (index < lines.length && lines[index].trim() !== "$$") math.push(lines[index++]);
      if (index < lines.length) index += 1;
      output.push(`<pre class="math-block">${escapeHtml(`$$\n${math.join("\n")}\n$$`)}</pre>`);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${inlineMarkdownToHtml(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoted = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) quoted.push(lines[index++].replace(/^>\s?/, ""));
      output.push(`<blockquote>${quoted.map(inlineMarkdownToHtml).join("<br>")}</blockquote>`);
      continue;
    }
    if (/^[-+*]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^[-+*]\s+/.test(lines[index])) items.push(lines[index++].replace(/^[-+*]\s+/, ""));
      output.push(`<ul>${items.map(item => `<li>${inlineMarkdownToHtml(item)}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index])) items.push(lines[index++].replace(/^\d+\.\s+/, ""));
      output.push(`<ol>${items.map(item => `<li>${inlineMarkdownToHtml(item)}</li>`).join("")}</ol>`);
      continue;
    }
    if (line.includes("|") && index + 1 < lines.length && /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[index + 1])) {
      const headers = cells(line);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) rows.push(cells(lines[index++]));
      output.push(`<table><thead><tr>${headers.map(cell => `<th>${inlineMarkdownToHtml(cell)}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${inlineMarkdownToHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    const paragraphLines = [];
    while (index < lines.length && lines[index].trim()) {
      const currentLine = lines[index];
      const startsBlock = /^(?:\s{0,3}#{1,6}\s+|>\s?|[-+*]\s+|\d+\.\s+|```|\$\$\s*$)/.test(currentLine)
        || (currentLine.includes("|") && index + 1 < lines.length && /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[index + 1]));
      if (paragraphLines.length && startsBlock) break;
      paragraphLines.push(currentLine);
      index += 1;
    }
    const paragraphHtml = paragraphLines.map((paragraphLine, lineIndex) => {
      const inline = inlineMarkdownToHtml(paragraphLine.replace(/[\t ]+$/g, ""));
      return inline + (lineIndex < paragraphLines.length - 1 ? "<br>" : "");
    }).join("");
    output.push(`<p>${paragraphHtml}</p>`);
  }
  return output.join("");
}

function inlineEditorNodeToMarkdown(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.replace(/\u00a0/g, " ");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const tag = node.tagName.toLowerCase();
  const content = [...node.childNodes].map(inlineEditorNodeToMarkdown).join("");
  if (tag === "strong" || tag === "b") return `**${content}**`;
  if (tag === "em" || tag === "i") return `*${content}*`;
  if (tag === "u") return `<u>${content}</u>`;
  if (tag === "del" || tag === "s" || tag === "strike") return `~~${content}~~`;
  if (tag === "code") return `\`${content}\``;
  if (tag === "a") return `[${content}](${node.getAttribute("href") || "#"})`;
  if (tag === "img") return `![${node.getAttribute("alt") || "图片"}](${node.getAttribute("src") || ""})`;
  if (tag === "br") return "  \n";
  return content;
}

function editorBlockToMarkdown(node) {
  if (node.nodeType === Node.TEXT_NODE) return inlineEditorNodeToMarkdown(node);
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const tag = node.tagName.toLowerCase();
  const inline = () => [...node.childNodes].map(inlineEditorNodeToMarkdown).join("").trimEnd();
  if (/^h[1-6]$/.test(tag)) return `${"#".repeat(Number(tag[1]))} ${inline()}`;
  if (tag === "p" || tag === "div") return richContainerToMarkdown(node);
  if (tag === "blockquote") return inline().split("\n").map(line => `> ${line}`).join("\n");
  if (tag === "ul" || tag === "ol") return [...node.children].filter(child => child.tagName.toLowerCase() === "li").map((item, index) => `${tag === "ol" ? `${index + 1}.` : "-"} ${[...item.childNodes].map(inlineEditorNodeToMarkdown).join("")}`).join("\n");
  if (tag === "pre") {
    if (node.classList.contains("math-block")) return node.textContent;
    const language = node.dataset.language || "";
    return `\`\`\`${language}\n${node.textContent}\n\`\`\``;
  }
  if (tag === "table") {
    const rows = [...node.querySelectorAll("tr")].map(row => [...row.children].map(cell => cell.textContent.trim()));
    if (!rows.length) return "";
    return [`| ${rows[0].join(" | ")} |`, `| ${rows[0].map(() => "---").join(" | ")} |`, ...rows.slice(1).map(row => `| ${row.join(" | ")} |`)].join("\n");
  }
  if (tag === "br") return "";
  return inline();
}

function richContainerToMarkdown(container) {
  const blocks = [];
  let inlineNodes = [];
  const flushInline = () => {
    if (!inlineNodes.length) return;
    blocks.push(inlineNodes.map(inlineEditorNodeToMarkdown).join("").trimEnd());
    inlineNodes = [];
  };
  for (const node of container.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE && node.nodeType !== Node.ELEMENT_NODE) continue;
    const isBlock = node.nodeType === Node.ELEMENT_NODE
      && /^(?:p|div|h[1-6]|blockquote|ul|ol|pre|table|hr)$/.test(node.tagName.toLowerCase());
    if (isBlock) {
      flushInline();
      blocks.push(editorBlockToMarkdown(node));
    } else {
      // IME, paste and formatting can split one visual paragraph into many DOM nodes.
      // Only real block elements separate paragraphs; inline siblings stay together.
      inlineNodes.push(node);
    }
  }
  flushInline();
  return blocks.join("\n\n").replace(/\u200B/g, "").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function editorToMarkdown() {
  return richContainerToMarkdown($("#chapterContent"));
}

function editorSelection() {
  const editor = $("#chapterContent");
  const selection = window.getSelection();
  if (!selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? { editor, selection, range } : null;
}

function insertRichHtml(html) {
  const editor = $("#chapterContent");
  editor.focus();
  let current = editorSelection();
  if (!current) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    current = { editor, selection, range };
  }
  current.range.deleteContents();
  const fragment = current.range.createContextualFragment(html);
  const lastNode = fragment.lastChild;
  current.range.insertNode(fragment);
  if (lastNode) {
    current.range.setStartAfter(lastNode);
    current.range.collapse(true);
    current.selection.removeAllRanges();
    current.selection.addRange(current.range);
  }
}

function wrapRichSelection(tag, placeholder) {
  const current = editorSelection();
  if (!current || current.range.collapsed) {
    insertRichHtml(`<${tag}>${escapeHtml(placeholder)}</${tag}>`);
    return;
  }
  const wrapper = document.createElement(tag);
  wrapper.appendChild(current.range.extractContents());
  current.range.insertNode(wrapper);
  current.range.selectNodeContents(wrapper);
  current.selection.removeAllRanges();
  current.selection.addRange(current.range);
}

function syncRichEditorChange() {
  resizeManuscript();
  scheduleEditorHistory();
  queueDocumentSave();
  renderSplitPane();
}

function chapterSnapshot(chapter = activeChapter(), fromEditor = false) {
  if (!chapter) return null;
  return {
    title: fromEditor ? ($("#chapterTitleInput").value.trim() || "未命名章节") : chapter.title,
    content: fromEditor ? editorToMarkdown() : (chapter.content || ""),
  };
}

function sameSnapshot(left, right) {
  return Boolean(left && right && left.title === right.title && left.content === right.content);
}

function ensureEditorHistory(chapter = activeChapter()) {
  if (!chapter) return null;
  if (!state.editorHistories.has(chapter.id)) {
    state.editorHistories.set(chapter.id, { entries: [chapterSnapshot(chapter)], index: 0 });
  }
  return state.editorHistories.get(chapter.id);
}

function commitEditorHistory(chapterId, snapshot) {
  const chapter = state.project?.chapters.find(item => item.id === chapterId);
  if (!chapter || !snapshot) return;
  const history = ensureEditorHistory(chapter);
  if (sameSnapshot(history.entries[history.index], snapshot)) {
    updateHistoryButtons();
    return;
  }
  history.entries.splice(history.index + 1);
  history.entries.push({ ...snapshot });
  if (history.entries.length > 100) history.entries.shift();
  history.index = history.entries.length - 1;
  updateHistoryButtons();
}

function flushEditorHistory() {
  clearTimeout(state.editorHistoryTimer);
  state.editorHistoryTimer = null;
  if (state.applyingEditorHistory) return;
  const chapter = activeChapter();
  if (chapter) commitEditorHistory(chapter.id, chapterSnapshot(chapter, true));
}

function scheduleEditorHistory() {
  if (state.applyingEditorHistory) return;
  clearTimeout(state.editorHistoryTimer);
  const chapterId = state.activeChapterId;
  state.editorHistoryTimer = setTimeout(() => {
    state.editorHistoryTimer = null;
    if (state.activeChapterId === chapterId) flushEditorHistory();
  }, 420);
}

function updateHistoryButtons() {
  const history = state.editorHistories.get(state.activeChapterId);
  const undo = $("#undoButton");
  const redo = $("#redoButton");
  if (!undo || !redo) return;
  undo.disabled = !history || history.index <= 0;
  redo.disabled = !history || history.index >= history.entries.length - 1;
}

function placeCaretAtEditorEnd() {
  const editor = $("#chapterContent");
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function applyEditorHistorySnapshot(snapshot) {
  const chapter = activeChapter();
  if (!chapter || !snapshot) return;
  state.applyingEditorHistory = true;
  chapter.title = snapshot.title;
  chapter.content = snapshot.content;
  $("#chapterTitleInput").value = snapshot.title;
  $("#chapterContent").innerHTML = markdownToEditorHtml(snapshot.content);
  $("#chapterWords").textContent = wordCount(snapshot.content) + " 字";
  renderChapters();
  renderLinkedNodes();
  renderSplitPane();
  resizeManuscript();
  queueDocumentSave();
  $("#chapterContent").focus();
  placeCaretAtEditorEnd();
  state.applyingEditorHistory = false;
  updateHistoryButtons();
}

function moveEditorHistory(direction) {
  flushEditorHistory();
  const history = ensureEditorHistory();
  if (!history) return;
  const nextIndex = history.index + direction;
  if (nextIndex < 0 || nextIndex >= history.entries.length) return;
  history.index = nextIndex;
  applyEditorHistorySnapshot(history.entries[history.index]);
}

function loadSplitViewLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem("motu.splitView") || "null");
    if (saved && typeof saved === "object") {
      state.split.open = Boolean(saved.open);
      state.split.chapterId = saved.chapterId || null;
      state.split.width = Math.max(300, Math.min(720, Number(saved.width) || 390));
    }
  } catch (_error) {
    state.split = { open: false, chapterId: null, width: 390 };
  }
  $("#writeView").style.setProperty("--split-pane-width", state.split.width + "px");
}

function saveSplitViewLayout() {
  localStorage.setItem("motu.splitView", JSON.stringify(state.split));
}

function defaultSplitChapterId() {
  const chapters = state.project?.chapters || [];
  return chapters.find(chapter => chapter.id !== state.activeChapterId)?.id || chapters[0]?.id || null;
}

function renderSplitChapterOptions() {
  const select = $("#splitChapterSelect");
  if (!select || !state.project) return;
  if (!state.project.chapters.some(chapter => chapter.id === state.split.chapterId)) {
    state.split.chapterId = defaultSplitChapterId();
  }
  select.innerHTML = state.project.chapters.map(chapter => (
    `<option value="${chapter.id}">${escapeHtml(chapterOptionLabel(chapter))}</option>`
  )).join("");
  select.value = state.split.chapterId || "";
}

function renderSplitPane() {
  if (!state.project) return;
  renderSplitChapterOptions();
  const chapter = state.project.chapters.find(item => item.id === state.split.chapterId);
  if (!chapter) {
    $("#splitChapterIndex").textContent = "CHAPTER --";
    $("#splitChapterTitle").textContent = tr("尚无章节");
    $("#splitChapterContent").innerHTML = `<p class="split-empty">${escapeHtml(tr("新建章节后即可在这里预览正文。"))}</p>`;
    return;
  }
  const index = chapterNumberInVolume(chapter);
  const content = chapter.id === state.activeChapterId ? editorToMarkdown() : (chapter.content || "");
  $("#splitChapterIndex").textContent = `CHAPTER ${String(index).padStart(2, "0")}`;
  $("#splitChapterTitle").textContent = chapter.id === state.activeChapterId ? ($("#chapterTitleInput").value.trim() || chapter.title) : chapter.title;
  $("#splitChapterContent").innerHTML = content ? markdownToEditorHtml(content) : "<p class=\"split-empty\">这个章节还没有正文。</p>";
}

function setSplitView(open) {
  state.split.open = Boolean(open);
  const pane = $("#splitPane");
  const resizer = $("#splitPaneResizer");
  const button = $("#splitViewButton");
  const view = $("#writeView");
  view.classList.toggle("split-active", state.split.open);
  pane.hidden = !state.split.open;
  resizer.hidden = !state.split.open;
  button.classList.toggle("active", state.split.open);
  button.setAttribute("aria-pressed", String(state.split.open));
  if (state.split.open) {
    if (view.clientWidth) setSplitPaneWidth(state.split.width);
    renderSplitPane();
  }
  saveSplitViewLayout();
}

function setSplitPaneWidth(width) {
  const view = $("#writeView");
  const max = Math.max(320, Math.min(720, view.clientWidth * .62));
  state.split.width = Math.round(Math.max(300, Math.min(max, width)));
  view.style.setProperty("--split-pane-width", state.split.width + "px");
}

function bindSplitPaneResizer() {
  const resizer = $("#splitPaneResizer");
  resizer.addEventListener("pointerdown", event => {
    if (window.matchMedia("(max-width: 680px)").matches) return;
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    resizer.classList.add("dragging");
    const move = moveEvent => setSplitPaneWidth($("#writeView").getBoundingClientRect().right - moveEvent.clientX);
    const finish = () => {
      resizer.classList.remove("dragging");
      resizer.removeEventListener("pointermove", move);
      resizer.removeEventListener("pointerup", finish);
      resizer.removeEventListener("pointercancel", finish);
      saveSplitViewLayout();
    };
    resizer.addEventListener("pointermove", move);
    resizer.addEventListener("pointerup", finish);
    resizer.addEventListener("pointercancel", finish);
  });
  resizer.addEventListener("keydown", event => {
    if (!state.split.open || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    setSplitPaneWidth(state.split.width + (event.key === "ArrowLeft" ? 20 : -20));
    saveSplitViewLayout();
  });
}

function applyMarkdownAction(action) {
  const editor = $("#chapterContent");
  if (!editor || !activeDocument()) return;
  editor.focus();
  const current = editorSelection();
  const selectedText = current?.selection.toString() || "";
  if (action === "bold") selectedText ? document.execCommand("bold") : wrapRichSelection("strong", "粗体文字");
  else if (action === "italic") selectedText ? document.execCommand("italic") : wrapRichSelection("em", "斜体文字");
  else if (action === "underline") selectedText ? document.execCommand("underline") : wrapRichSelection("u", "下划线文字");
  else if (action === "strike") selectedText ? document.execCommand("strikeThrough") : wrapRichSelection("del", "删除线文字");
  else if (action === "inlineCode") wrapRichSelection("code", "代码");
  else if (action === "link") {
    const url = window.prompt("请输入链接地址", "https://");
    if (url) selectedText ? document.execCommand("createLink", false, url) : insertRichHtml(`<a href="${safeMarkdownUrl(url)}">链接文字</a>`);
  } else if (action === "image") {
    const url = window.prompt("请输入图片地址", "https://");
    if (url) insertRichHtml(`<img src="${safeMarkdownUrl(url)}" alt="${escapeHtml(selectedText || "图片说明")}" />`);
  } else if (/^heading[1-6]$/.test(action)) document.execCommand("formatBlock", false, `h${action.slice(-1)}`);
  else if (action === "paragraph") document.execCommand("formatBlock", false, "p");
  else if (action === "quote") document.execCommand("formatBlock", false, "blockquote");
  else if (action === "unorderedList") document.execCommand("insertUnorderedList");
  else if (action === "orderedList") document.execCommand("insertOrderedList");
  else if (action === "indent") document.execCommand("indent");
  else if (action === "outdent") document.execCommand("outdent");
  else if (action === "codeFence") insertRichHtml(`<pre><code>${escapeHtml(selectedText || "代码")}</code></pre><p><br></p>`);
  else if (action === "mathBlock") insertRichHtml(`<pre class="math-block">${escapeHtml(`$$\n${selectedText || "公式"}\n$$`)}</pre><p><br></p>`);
  else if (action === "table") insertRichHtml("<table><thead><tr><th>列 1</th><th>列 2</th></tr></thead><tbody><tr><td>内容</td><td>内容</td></tr></tbody></table><p><br></p>");
  else if (action === "selectLine" || action === "selectWord") {
    const selection = window.getSelection();
    if (selection.modify) {
      selection.collapseToStart();
      selection.modify("move", "backward", action === "selectLine" ? "lineboundary" : "word");
      selection.modify("extend", "forward", action === "selectLine" ? "lineboundary" : "word");
    }
    return;
  } else if (action === "save") { queueDocumentSave(); toast("正在保存章节"); return; }
  syncRichEditorChange();
}

function renderShortcutGroups(query = "") {
  const normalizeShortcutSearch = value => value.trim().toLowerCase().replace(/[+\s]/g, "");
  const normalized = normalizeShortcutSearch(query);
  const matches = markdownShortcuts.filter(shortcut => (
    normalizeShortcutSearch(`${tr(shortcut.category)} ${tr(shortcut.name)} ${shortcut.keys.join(" ")}`).includes(normalized)
  ));
  const categories = [...new Set(markdownShortcuts.map(shortcut => shortcut.category))];
  const markup = categories.map(category => {
    const shortcuts = matches.filter(shortcut => shortcut.category === category);
    if (!shortcuts.length) return "";
    return `<section class="shortcut-group"><h4>${escapeHtml(tr(category))}</h4><div class="shortcut-list">${shortcuts.map(shortcut => (
      `<div class="shortcut-row"><span>${escapeHtml(tr(shortcut.name))}</span><span class="shortcut-keys">${shortcut.keys.map(key => `<kbd>${escapeHtml(key)}</kbd>`).join("")}</span></div>`
    )).join("")}</div></section>`;
  }).join("");
  $("#shortcutGroups").innerHTML = markup || `<p class="shortcut-empty">${escapeHtml(tr("没有找到相关快捷键"))}</p>`;
}

function setShortcutPanel(open) {
  const panel = $("#shortcutPanel");
  const button = $("#shortcutHelpButton");
  if (open) {
    setTypographyPanel(false);
    setBackgroundPanel(false);
    setFindReplacePanel(false);
  }
  panel.hidden = !open;
  button.classList.toggle("active", open);
  button.setAttribute("aria-expanded", String(open));
  if (open) {
    renderShortcutGroups($("#shortcutSearch").value);
    requestAnimationFrame(() => $("#shortcutSearch").focus());
  }
}

function normalizedTypography(value = {}) {
  const numberInRange = (candidate, fallback, minimum, maximum) => {
    const number = Number(candidate);
    return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
  };
  return {
    fontFamily: writingFontStacks[value.fontFamily] ? value.fontFamily : writingTypographyDefaults.fontFamily,
    fontSize: numberInRange(value.fontSize, writingTypographyDefaults.fontSize, 14, 50),
    lineHeight: numberInRange(value.lineHeight, writingTypographyDefaults.lineHeight, 1.4, 2.8),
    width: numberInRange(value.width, writingTypographyDefaults.width, 620, 1280),
    color: /^#[0-9a-f]{6}$/i.test(value.color || "") ? value.color : writingTypographyDefaults.color,
    bold: Boolean(value.bold),
    paragraphSpacing: value.paragraphSpacing !== false,
    firstIndent: Boolean(value.firstIndent),
  };
}

function loadWritingTypography() {
  try {
    writingTypography = normalizedTypography(JSON.parse(localStorage.getItem("motu.writingTypography") || "{}"));
  } catch (_) {
    writingTypography = { ...writingTypographyDefaults };
  }
  applyWritingTypography();
}

function applyWritingTypography() {
  const view = $("#writeView");
  if (!view) return;
  view.style.setProperty("--writing-font", writingFontStacks[writingTypography.fontFamily]);
  view.style.setProperty("--writing-size", `${writingTypography.fontSize}px`);
  view.style.setProperty("--writing-line-height", String(writingTypography.lineHeight));
  view.style.setProperty("--writing-line-step", `${writingTypography.fontSize * writingTypography.lineHeight}px`);
  view.style.setProperty("--writing-width", `${writingTypography.width}px`);
  view.style.setProperty("--writing-color", writingTypography.color);
  view.style.setProperty("--writing-weight", writingTypography.bold ? "600" : "400");
  view.classList.toggle("compact-paragraphs", !writingTypography.paragraphSpacing);
  view.classList.toggle("first-line-indent", writingTypography.firstIndent);
  resizeManuscript();
}

function renderTypographyControls() {
  $("#writingFontFamily").value = writingTypography.fontFamily;
  $("#writingFontSize").value = writingTypography.fontSize;
  $("#writingLineHeight").value = writingTypography.lineHeight;
  $("#writingWidth").value = writingTypography.width;
  $("#writingTextColor").value = writingTypography.color;
  $("#writingParagraphSpacing").checked = writingTypography.paragraphSpacing;
  $("#writingFirstIndent").checked = writingTypography.firstIndent;
  $("#writingFontSizeValue").textContent = `${writingTypography.fontSize} px`;
  $("#writingLineHeightValue").textContent = writingTypography.lineHeight.toFixed(2).replace(/0$/, "");
  $("#writingWidthValue").textContent = `${writingTypography.width} px`;
  $("#writingBoldToggle").classList.toggle("active", writingTypography.bold);
  $("#writingBoldToggle").setAttribute("aria-pressed", String(writingTypography.bold));
}

function saveWritingTypography() {
  writingTypography = normalizedTypography(writingTypography);
  localStorage.setItem("motu.writingTypography", JSON.stringify(writingTypography));
  applyWritingTypography();
  renderTypographyControls();
}

function updateWritingTypographyFromControls() {
  writingTypography = normalizedTypography({
    ...writingTypography,
    fontFamily: $("#writingFontFamily").value,
    fontSize: $("#writingFontSize").value,
    lineHeight: $("#writingLineHeight").value,
    width: $("#writingWidth").value,
    color: $("#writingTextColor").value,
    paragraphSpacing: $("#writingParagraphSpacing").checked,
    firstIndent: $("#writingFirstIndent").checked,
  });
  saveWritingTypography();
}

function setTypographyPanel(open) {
  const panel = $("#typographyPanel");
  const button = $("#typographyButton");
  if (!panel || !button) return;
  if (open) {
    setShortcutPanel(false);
    setBackgroundPanel(false);
    setFindReplacePanel(false);
  }
  panel.hidden = !open;
  button.classList.toggle("active", open);
  button.setAttribute("aria-expanded", String(open));
  if (open) renderTypographyControls();
}

function normalizedWritingAppearance(value = {}) {
  const themes = new Set(["mist", "eye", "parchment", "blue", "rose", "white"]);
  const guides = new Set(["none", "solid", "dashed"]);
  return {
    theme: themes.has(value.theme) ? value.theme : writingAppearanceDefaults.theme,
    guide: guides.has(value.guide) ? value.guide : writingAppearanceDefaults.guide,
    night: Boolean(value.night),
  };
}

function loadWritingAppearance() {
  try {
    writingAppearance = normalizedWritingAppearance(JSON.parse(localStorage.getItem("motu.writingAppearance") || "{}"));
  } catch (_) {
    writingAppearance = { ...writingAppearanceDefaults };
  }
  applyWritingAppearance();
}

function renderWritingAppearanceControls() {
  $$("#backgroundThemePicker [data-writing-theme]").forEach(button => {
    const active = button.dataset.writingTheme === writingAppearance.theme;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $$("#guideStylePicker [data-guide-style]").forEach(button => {
    const active = button.dataset.guideStyle === writingAppearance.guide;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const toggle = $("#nightModeToggle");
  if (toggle) {
    toggle.classList.toggle("active", writingAppearance.night);
    toggle.setAttribute("aria-checked", String(writingAppearance.night));
  }
  const quickToggle = $("#nightModeButton");
  if (quickToggle) {
    const label = writingAppearance.night ? "切换到浅色模式" : "切换到夜间模式";
    quickToggle.classList.toggle("active", writingAppearance.night);
    quickToggle.setAttribute("aria-pressed", String(writingAppearance.night));
    quickToggle.setAttribute("aria-label", label);
    quickToggle.title = label;
    quickToggle.textContent = writingAppearance.night ? "☀" : "◐";
  }
}

function applyWritingAppearance() {
  const view = $("#writeView");
  if (!view) return;
  ["mist", "eye", "parchment", "blue", "rose", "white"].forEach(theme => view.classList.remove(`theme-${theme}`));
  ["none", "solid", "dashed"].forEach(guide => view.classList.remove(`guide-${guide}`));
  view.classList.add(`theme-${writingAppearance.theme}`, `guide-${writingAppearance.guide}`);
  $("#app").classList.toggle("night-mode", writingAppearance.night);
  document.documentElement.style.colorScheme = writingAppearance.night ? "dark" : "light";
  renderWritingAppearanceControls();
}

function saveWritingAppearance() {
  writingAppearance = normalizedWritingAppearance(writingAppearance);
  localStorage.setItem("motu.writingAppearance", JSON.stringify(writingAppearance));
  applyWritingAppearance();
}

function setBackgroundPanel(open) {
  const panel = $("#backgroundPanel");
  const button = $("#backgroundButton");
  if (!panel || !button) return;
  if (open) {
    setShortcutPanel(false);
    setTypographyPanel(false);
    setFindReplacePanel(false);
  }
  panel.hidden = !open;
  button.classList.toggle("active", open);
  button.setAttribute("aria-expanded", String(open));
  if (open) renderWritingAppearanceControls();
}

function findOptions() {
  return {
    caseSensitive: Boolean($("#findCaseSensitive")?.checked),
    wholeWord: Boolean($("#findWholeWord")?.checked),
  };
}

function isSearchWordCharacter(character = "") {
  return Boolean(character) && /[\p{L}\p{N}_]/u.test(character);
}

function findTextOccurrences(text, query, options = findOptions()) {
  if (!query) return [];
  const source = options.caseSensitive ? String(text) : String(text).toLocaleLowerCase();
  const needle = options.caseSensitive ? query : query.toLocaleLowerCase();
  const matches = [];
  let offset = 0;
  while (offset <= source.length - needle.length) {
    const index = source.indexOf(needle, offset);
    if (index < 0) break;
    const wholeWordMatch = !options.wholeWord || (
      !isSearchWordCharacter(text[index - 1]) && !isSearchWordCharacter(text[index + query.length])
    );
    if (wholeWordMatch) matches.push(index);
    offset = index + Math.max(needle.length, 1);
  }
  return matches;
}

function containerTextRanges(container, query = $("#findTextInput")?.value || "") {
  if (!container || !query) return [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const segments = [];
  let text = "";
  let previousBlock = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    let block = node.parentNode;
    while (block?.parentNode && block.parentNode !== container) block = block.parentNode;
    if (previousBlock && block !== previousBlock) text += "\n";
    const start = text.length;
    text += node.nodeValue || "";
    segments.push({ node, start, end: text.length });
    previousBlock = block;
  }
  return findTextOccurrences(text, query).map(start => {
    const end = start + query.length;
    const first = segments.find(segment => start >= segment.start && start < segment.end);
    const last = [...segments].reverse().find(segment => end > segment.start && end <= segment.end);
    if (!first || !last) return null;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    return range;
  }).filter(Boolean);
}

function editorTextRanges(query = $("#findTextInput")?.value || "") {
  return containerTextRanges($("#chapterContent"), query);
}

function markdownTextRanges(markdown, query = $("#findTextInput")?.value || "") {
  const container = document.createElement("div");
  container.innerHTML = markdownToEditorHtml(markdown || "");
  return { container, ranges: containerTextRanges(container, query) };
}

function removeEmptyInlineFormatting(container) {
  [...container.querySelectorAll("strong,b,em,i,u,del,s,strike,code,a")].reverse().forEach(element => {
    if (!element.textContent && !element.querySelector("img")) element.remove();
  });
}

function replaceVisibleMarkdownText(markdown, query, replacement) {
  const { container, ranges } = markdownTextRanges(markdown, query);
  for (let index = ranges.length - 1; index >= 0; index -= 1) {
    const range = ranges[index];
    range.deleteContents();
    range.insertNode(document.createTextNode(replacement));
  }
  removeEmptyInlineFormatting(container);
  return { text: richContainerToMarkdown(container), count: ranges.length };
}

function clearFindHighlights() {
  if (globalThis.CSS?.highlights) {
    CSS.highlights.delete("motu-find-match");
    CSS.highlights.delete("motu-find-current");
  }
}

function collectFindRecords() {
  const query = $("#findTextInput")?.value || "";
  if (!query || !state.project) return [];
  if (state.find.scope === "chapter") {
    return editorTextRanges(query).map((_, localIndex) => ({ chapterId: state.activeChapterId, localIndex }));
  }
  return state.project.chapters.flatMap(chapter => {
    const matches = markdownTextRanges(chapter.content || "", query).ranges;
    return matches.map((_, localIndex) => ({ chapterId: chapter.id, localIndex }));
  });
}

function currentFindRecord() {
  return state.find.records[state.find.currentIndex] || null;
}

function renderFindHighlights(scrollCurrent = false) {
  clearFindHighlights();
  const query = $("#findTextInput")?.value || "";
  if (!query) return;
  const ranges = editorTextRanges(query);
  const record = currentFindRecord();
  const currentRange = record?.chapterId === state.activeChapterId ? ranges[record.localIndex] : null;
  if (globalThis.Highlight && globalThis.CSS?.highlights) {
    if (ranges.length) CSS.highlights.set("motu-find-match", new Highlight(...ranges));
    if (currentRange) CSS.highlights.set("motu-find-current", new Highlight(currentRange));
  }
  if (scrollCurrent && currentRange) {
    const target = currentRange.startContainer.parentElement;
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function updateFindControls() {
  const total = state.find.records.length;
  const current = total ? state.find.currentIndex + 1 : 0;
  $("#findMatchCounter").textContent = `${current} / ${total}`;
  const query = $("#findTextInput").value;
  $("#findMinimizedSummary").textContent = query ? `${query} · ${current}/${total}` : "等待查找";
  $("#findPreviousButton").disabled = total === 0;
  $("#findNextButton").disabled = total === 0;
  $("#replaceCurrentButton").disabled = total === 0;
  const activeMatches = query ? markdownTextRanges(activeChapter()?.content || "", query).ranges.length : 0;
  const bookMatches = query && state.project ? state.project.chapters.reduce((sum, chapter) => sum + markdownTextRanges(chapter.content || "", query).ranges.length, 0) : 0;
  $("#replaceChapterButton").disabled = activeMatches === 0;
  $("#replaceBookButton").disabled = bookMatches === 0;
}

function refreshFindResults({ reset = false, scroll = false } = {}) {
  const previous = currentFindRecord();
  state.find.query = $("#findTextInput")?.value || "";
  state.find.records = collectFindRecords();
  if (!state.find.records.length) state.find.currentIndex = -1;
  else if (reset) {
    const activeIndex = state.find.records.findIndex(record => record.chapterId === state.activeChapterId);
    state.find.currentIndex = activeIndex >= 0 ? activeIndex : 0;
  } else {
    const preservedIndex = previous ? state.find.records.findIndex(record => record.chapterId === previous.chapterId && record.localIndex === previous.localIndex) : -1;
    state.find.currentIndex = preservedIndex >= 0 ? preservedIndex : Math.min(Math.max(state.find.currentIndex, 0), state.find.records.length - 1);
  }
  updateFindControls();
  renderFindHighlights(scroll);
}

function activateCurrentFindRecord(scroll = true) {
  const record = currentFindRecord();
  if (!record) return;
  if (record.chapterId !== state.activeChapterId) {
    state.activeChapterId = record.chapterId;
    localStorage.setItem("motu.activeChapterId", record.chapterId);
    renderChapters();
    renderEditor();
    switchView("write");
    requestAnimationFrame(() => renderFindHighlights(scroll));
  } else renderFindHighlights(scroll);
  updateFindControls();
}

function navigateFind(direction) {
  if (!state.find.records.length) refreshFindResults({ reset: true });
  if (!state.find.records.length) return;
  state.find.currentIndex = (state.find.currentIndex + direction + state.find.records.length) % state.find.records.length;
  activateCurrentFindRecord(true);
}

function setFindScope(scope) {
  state.find.scope = scope === "book" ? "book" : "chapter";
  $$("#findScopePicker [data-find-scope]").forEach(button => {
    const active = button.dataset.findScope === state.find.scope;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  refreshFindResults({ reset: true });
}

function normalizedFindPanelLayout(value = {}) {
  const finiteOrNull = candidate => candidate === null || candidate === undefined || candidate === "" ? null : (Number.isFinite(Number(candidate)) ? Number(candidate) : null);
  return {
    x: finiteOrNull(value.x),
    y: finiteOrNull(value.y),
    compact: Boolean(value.compact),
    minimized: Boolean(value.minimized),
  };
}

function loadFindPanelLayout() {
  try {
    findPanelLayout = normalizedFindPanelLayout(JSON.parse(localStorage.getItem("motu.findPanelLayout") || "{}"));
  } catch (_) {
    findPanelLayout = { ...findPanelLayoutDefaults };
  }
  applyFindPanelLayout();
}

function saveFindPanelLayout() {
  applyFindPanelLayout();
  localStorage.setItem("motu.findPanelLayout", JSON.stringify(findPanelLayout));
}

function applyFindPanelLayout() {
  const panel = $("#findReplacePanel");
  if (!panel) return;
  panel.classList.toggle("compact", findPanelLayout.compact);
  panel.classList.toggle("minimized", findPanelLayout.minimized);
  const compactButton = $("#findCompactButton");
  compactButton?.setAttribute("aria-pressed", String(findPanelLayout.compact));
  if (compactButton) {
    compactButton.textContent = findPanelLayout.compact ? "标准窗" : "小窗";
    compactButton.title = findPanelLayout.compact ? "切换到标准窗口" : "切换小窗模式";
  }
  const minimizeButton = $("#findMinimizeButton");
  minimizeButton?.setAttribute("aria-pressed", String(findPanelLayout.minimized));
  if (minimizeButton) {
    const label = findPanelLayout.minimized ? "恢复查找窗口" : "最小化查找窗口";
    minimizeButton.textContent = findPanelLayout.minimized ? "▢" : "—";
    minimizeButton.title = label;
    minimizeButton.setAttribute("aria-label", label);
  }
  if (window.innerWidth <= 900) {
    panel.style.left = "10px";
    panel.style.top = "112px";
    panel.style.transform = "none";
    return;
  }
  if (findPanelLayout.x === null || findPanelLayout.y === null) {
    panel.style.removeProperty("left");
    panel.style.removeProperty("top");
    panel.style.removeProperty("transform");
    return;
  }
  const width = panel.getBoundingClientRect().width || (findPanelLayout.compact ? 430 : 620);
  const height = panel.getBoundingClientRect().height || 64;
  findPanelLayout.x = Math.max(8, Math.min(window.innerWidth - width - 8, findPanelLayout.x));
  findPanelLayout.y = Math.max(8, Math.min(window.innerHeight - height - 8, findPanelLayout.y));
  panel.style.left = `${findPanelLayout.x}px`;
  panel.style.top = `${findPanelLayout.y}px`;
  panel.style.transform = "none";
}

function bindFindPanelDrag() {
  const panel = $("#findReplacePanel");
  const handle = $("#findPanelDragHandle");
  if (!panel || !handle) return;
  handle.addEventListener("pointerdown", event => {
    if (window.innerWidth <= 900 || event.button !== 0 || event.target.closest("button")) return;
    const rect = panel.getBoundingClientRect();
    const start = { pointerX: event.clientX, pointerY: event.clientY, left: rect.left, top: rect.top };
    handle.setPointerCapture(event.pointerId);
    panel.classList.add("dragging");
    event.preventDefault();
    const move = moveEvent => {
      const width = panel.getBoundingClientRect().width;
      const height = panel.getBoundingClientRect().height;
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, start.left + moveEvent.clientX - start.pointerX));
      const top = Math.max(8, Math.min(window.innerHeight - height - 8, start.top + moveEvent.clientY - start.pointerY));
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.transform = "none";
      findPanelLayout.x = left;
      findPanelLayout.y = top;
    };
    const finish = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      panel.classList.remove("dragging");
      localStorage.setItem("motu.findPanelLayout", JSON.stringify(findPanelLayout));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });
}

function setFindReplacePanel(open, focusReplacement = false) {
  const panel = $("#findReplacePanel");
  const button = $("#findReplaceButton");
  if (!panel || !button) return;
  if (open) {
    setShortcutPanel(false);
    setTypographyPanel(false);
    setBackgroundPanel(false);
  }
  panel.hidden = !open;
  button.classList.toggle("active", open);
  button.setAttribute("aria-expanded", String(open));
  if (!open) {
    clearFindHighlights();
    return;
  }
  applyFindPanelLayout();
  refreshFindResults({ reset: true });
  if (!findPanelLayout.minimized) requestAnimationFrame(() => (focusReplacement ? $("#replaceTextInput") : $("#findTextInput")).focus());
}

function replaceCurrentFindMatch() {
  const record = currentFindRecord();
  if (!record) return;
  if (record.chapterId !== state.activeChapterId) {
    activateCurrentFindRecord(false);
    requestAnimationFrame(replaceCurrentFindMatch);
    return;
  }
  const ranges = editorTextRanges($("#findTextInput").value);
  const range = ranges[record.localIndex];
  if (!range) return;
  clearFindHighlights();
  const replacement = document.createTextNode($("#replaceTextInput").value);
  range.deleteContents();
  range.insertNode(replacement);
  range.setStartAfter(replacement);
  range.collapse(true);
  removeEmptyInlineFormatting($("#chapterContent"));
  syncRichEditorChange();
  refreshFindResults({ scroll: true });
}

async function replaceAcrossChapters(chapters, label) {
  const query = $("#findTextInput").value;
  if (!query || !chapters.length) return;
  flushEditorHistory();
  const replacement = $("#replaceTextInput").value;
  const updates = chapters.map(chapter => {
    const result = replaceVisibleMarkdownText(chapter.content || "", query, replacement);
    return { chapter, ...result };
  }).filter(update => update.count > 0);
  const total = updates.reduce((sum, update) => sum + update.count, 0);
  if (!total) { toast("没有可替换的匹配项"); return; }
  updates.forEach(update => ensureEditorHistory(update.chapter));
  clearTimeout(state.chapterTimer);
  setSaveState("正在替换", "saving");
  try {
    const saved = await Promise.all(updates.map(update => api(`/api/chapters/${update.chapter.id}`, {
      method: "PATCH", body: JSON.stringify({ title: update.chapter.title, content: update.text }),
    })));
    saved.forEach((chapter, index) => {
      Object.assign(updates[index].chapter, chapter);
      commitEditorHistory(chapter.id, chapterSnapshot(chapter));
    });
    renderChapters();
    renderEditor();
    setSaveState("已同步", "saved");
    refreshFindResults({ reset: true, scroll: true });
    toast(`${label}完成，共替换 ${total} 处`);
  } catch (error) {
    setSaveState("替换失败", "error");
    toast(error.message);
  }
}

function handleMarkdownShortcut(event) {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.code === "KeyZ") {
    event.preventDefault();
    moveEditorHistory(event.shiftKey ? 1 : -1);
    return;
  }
  if (mod && !event.shiftKey && event.code === "KeyY") {
    event.preventDefault();
    moveEditorHistory(1);
    return;
  }
  let action = null;
  if (event.key === "Tab" && !mod && !event.altKey) action = event.shiftKey ? "outdent" : "indent";
  else if (event.altKey && event.shiftKey && event.code === "Digit5") action = "strike";
  else if (mod && event.shiftKey && event.code === "Backquote") action = "inlineCode";
  else if (mod && event.shiftKey && event.code === "KeyK") action = "codeFence";
  else if (mod && event.shiftKey && event.code === "KeyQ") action = "quote";
  else if (mod && event.shiftKey && event.code === "KeyM") action = "mathBlock";
  else if (mod && event.shiftKey && event.code === "KeyI") action = "image";
  else if (mod && event.shiftKey && event.code === "BracketLeft") action = "orderedList";
  else if (mod && event.shiftKey && event.code === "BracketRight") action = "unorderedList";
  else if (mod && !event.shiftKey && /^Digit[0-6]$/.test(event.code)) action = event.code === "Digit0" ? "paragraph" : `heading${event.code.slice(-1)}`;
  else if (mod && !event.shiftKey && event.code === "KeyB") action = "bold";
  else if (mod && !event.shiftKey && event.code === "KeyI") action = "italic";
  else if (mod && !event.shiftKey && event.code === "KeyU") action = "underline";
  else if (mod && !event.shiftKey && event.code === "KeyK") action = "link";
  else if (mod && !event.shiftKey && event.code === "KeyT") action = "table";
  else if (mod && !event.shiftKey && event.code === "KeyS") action = "save";
  else if (mod && !event.shiftKey && event.code === "KeyL") action = "selectLine";
  else if (mod && !event.shiftKey && event.code === "KeyD") action = "selectWord";
  if (!action) return;
  event.preventDefault();
  applyMarkdownAction(action);
}

function activeChapter() {
  return state.project?.chapters.find(chapter => chapter.id === state.activeChapterId) || null;
}

function activeStoryMap() {
  return state.project?.maps?.find(storyMap => storyMap.id === state.activeMapId) || null;
}

function activeMapNodes() {
  return state.project?.nodes.filter(node => node.map_id === state.activeMapId) || [];
}

function activeMapEdges() {
  return state.project?.edges.filter(edge => edge.map_id === state.activeMapId) || [];
}

function activeMapNotes() {
  const nodeIds = new Set(activeMapNodes().map(node => node.id));
  return state.project?.notes.filter(note => nodeIds.has(note.node_id)) || [];
}

function activeDocument() {
  return activeChapter();
}

async function desktopInvoke(command, args = {}) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return Promise.reject(new Error(t("workspace.desktopOnly", {}, "项目文件夹功能仅在桌面版中可用")));
  if (["create_desktop_project", "open_desktop_project", "close_current_desktop_project", "restart_application", "exit_application"].includes(command)) {
    if (isDetachedMapWindow()) throw new Error(t("mapWindow.mainOnly", {}, "请在主窗口管理项目"));
    const app = $("#app");
    const wasInert = app.inert;
    app.inert = true;
    try {
      await flushPendingProjectEdits();
      await flushPeerMapWindow({ close: true });
      await invoke("close_map_window");
      state.mapDetached = false;
      return await invoke(command, args);
    } catch (error) {
      await sendWorkspaceMessage("resume");
      throw error;
    } finally { app.inert = wasInert; }
  }
  return invoke(command, args);
}

function joinDesktopPath(base, child) {
  const cleanBase = String(base || "").replace(/[\\/]+$/, "");
  const separator = cleanBase.includes("\\") ? "\\" : "/";
  return `${cleanBase}${separator}${child}`;
}

function applyDesktopWorkspaceIdentity(workspace) {
  if (!workspace) return;
  state.desktopWorkspace = workspace;
  const title = `leeroboer — ${workspace.name}${isDetachedMapWindow() ? ` · ${tr("故事地图")}` : ""}`;
  document.title = title;
  if ($("#projectTitle")) $("#projectTitle").textContent = workspace.name;
  desktopInvoke("set_window_title", { title }).catch(() => {});
}

function rememberDesktopWorkspaceRecord(record) {
  if (!record || !state.desktopProjectState) return;
  state.desktopProjectState.current = record;
  const recent = state.desktopProjectState.recent || [];
  const previous = recent.find(project => project.id === record.id);
  state.desktopProjectState.recent = [
    { ...previous, ...record, available: true },
    ...recent.filter(project => project.id !== record.id && project.path !== record.path),
  ].slice(0, 20);
}

function renderWorkspaceRecentProjects() {
  const recent = state.desktopProjectState?.recent || [];
  const list = $("#workspaceRecentList");
  if (list) {
    list.innerHTML = recent.length
      ? recent.map((project, index) => {
        const isCurrent = project.id === state.desktopWorkspace?.id;
        return `<article class="workspace-recent-item"><button class="workspace-recent-open" type="button" data-workspace-index="${index}" ${project.available ? "" : "disabled"}><span class="workspace-recent-copy"><strong>${escapeHtml(project.name)}</strong><small>${escapeHtml(project.path)}</small></span><span class="workspace-recent-status">${project.available ? escapeHtml(t("workspace.open", {}, "打开")) : escapeHtml(t("workspace.missing", {}, "位置不可用"))}</span></button><button class="workspace-recent-remove" type="button" data-remove-workspace-index="${index}" ${isCurrent ? "disabled" : ""} title="${escapeHtml(isCurrent ? t("workspace.currentCannotRemove", {}, "当前正在使用这个项目，请先切换或关闭项目。") : t("workspace.deleteRecent", {}, "删除"))}">${escapeHtml(t("workspace.deleteRecent", {}, "删除"))}</button></article>`;
      }).join("")
      : `<p class="workspace-empty">${escapeHtml(t("workspace.noRecent", {}, "还没有最近项目，请创建新项目或打开已有项目。"))}</p>`;
  }
  const menuList = $("#fileRecentProjects");
  if (menuList) {
    const available = recent.filter(project => project.available).slice(0, 5);
    menuList.innerHTML = available.length
      ? `<span class="file-recent-heading">${escapeHtml(t("workspace.recent", {}, "最近项目"))}</span>${available.map(project => {
        const index = recent.indexOf(project);
        return `<button type="button" role="menuitem" data-file-workspace-index="${index}"><span>${escapeHtml(project.name)}</span><small>${escapeHtml(project.path)}</small></button>`;
      }).join("")}`
      : "";
  }
  const hasCurrent = Boolean(state.desktopWorkspace);
  $("#fileProjectSettingsButton")?.toggleAttribute("disabled", !hasCurrent);
  $("#fileCloseProjectButton")?.toggleAttribute("disabled", !hasCurrent);
}

function setWorkspaceCreateMode(enabled) {
  $("#workspaceCreateSection").hidden = !enabled;
  $("#workspaceStartActions").hidden = enabled;
  if (!enabled) return;
  workspaceBackupManuallyChosen = false;
  $("#workspaceProjectName").value = "";
  $("#workspaceProjectPath").value = "";
  $("#workspaceBackupPath").value = "";
  $("#workspaceFormError").textContent = "";
  const legacyAvailable = Boolean(state.desktopProjectState?.legacyAvailable);
  const migrationRow = $("#workspaceMigrateLegacyRow");
  migrationRow.hidden = !legacyAvailable;
  $("#workspaceMigrateLegacy").checked = legacyAvailable && Boolean(state.desktopProjectState?.needsSetup);
  $("#workspaceLegacyPath").textContent = legacyAvailable
    ? t("workspace.legacyPath", { path: state.desktopProjectState.legacyDatabasePath }, `旧数据：${state.desktopProjectState.legacyDatabasePath}`)
    : "";
  requestAnimationFrame(() => $("#workspaceProjectName")?.focus());
}

function openWorkspaceCenter({ create = false, required = false } = {}) {
  renderWorkspaceRecentProjects();
  const dialog = $("#workspaceDialog");
  $("#workspaceDialogClose").hidden = required;
  dialog.dataset.required = required ? "true" : "false";
  setWorkspaceCreateMode(create);
  if (!dialog.open) dialog.showModal();
}

function closeFileMenu() {
  const panel = $("#fileMenuPanel");
  if (!panel) return;
  panel.hidden = true;
  $("#fileMenuButton")?.setAttribute("aria-expanded", "false");
}

function toggleFileMenu() {
  const panel = $("#fileMenuPanel");
  if (!panel) return;
  panel.hidden = !panel.hidden;
  $("#fileMenuButton")?.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) renderWorkspaceRecentProjects();
}

async function chooseWorkspaceProjectPath() {
  try {
    const directory = await desktopInvoke("choose_project_directory");
    if (!directory) return;
    $("#workspaceProjectPath").value = directory;
    if (!workspaceBackupManuallyChosen) $("#workspaceBackupPath").value = joinDesktopPath(directory, "backups");
  } catch (error) {
    $("#workspaceFormError").textContent = error.message || String(error);
  }
}

async function chooseWorkspaceBackupPath(targetSelector = "#workspaceBackupPath") {
  try {
    const directory = await desktopInvoke("choose_backup_directory");
    if (!directory) return;
    $(targetSelector).value = directory;
    if (targetSelector === "#workspaceBackupPath") workspaceBackupManuallyChosen = true;
  } catch (error) {
    const errorTarget = targetSelector === "#workspaceBackupPath" ? "#workspaceFormError" : "#workspaceSettingsError";
    $(errorTarget).textContent = error.message || String(error);
  }
}

async function restartIntoDesktopProject(record) {
  rememberDesktopWorkspaceRecord(record);
  applyDesktopWorkspaceIdentity(record);
  toast(t("workspace.opening", { name: record.name }, `正在打开项目“${record.name}”…`));
  await desktopInvoke("restart_application");
}

async function createDesktopWorkspace(event) {
  event?.preventDefault();
  const button = $("#confirmWorkspaceCreate");
  const name = $("#workspaceProjectName").value.trim();
  const projectPath = $("#workspaceProjectPath").value.trim();
  const backupPath = $("#workspaceBackupPath").value.trim() || (projectPath ? joinDesktopPath(projectPath, "backups") : "");
  const errorTarget = $("#workspaceFormError");
  errorTarget.textContent = "";
  if (!name || !projectPath || !backupPath) {
    errorTarget.textContent = t("workspace.requiredFields", {}, "请填写项目名称，并选择项目与备份位置。");
    return;
  }
  button.disabled = true;
  button.textContent = t("workspace.creating", {}, "正在创建…");
  try {
    const record = await desktopInvoke("create_desktop_project", {
      name,
      projectPath,
      backupPath,
      migrateLegacy: !$("#workspaceMigrateLegacyRow").hidden && $("#workspaceMigrateLegacy").checked,
    });
    await restartIntoDesktopProject(record);
  } catch (error) {
    errorTarget.textContent = error.message || String(error);
  } finally {
    button.disabled = false;
    button.textContent = t("workspace.createAndOpen", {}, "创建并打开");
  }
}

async function openDesktopWorkspaceFolder() {
  try {
    const directory = await desktopInvoke("choose_project_directory");
    if (!directory) return;
    const record = await desktopInvoke("open_desktop_project", { projectPath: directory });
    await restartIntoDesktopProject(record);
  } catch (error) {
    const target = $("#workspaceFormError");
    if (target) target.textContent = error.message || String(error);
    toast(error.message || String(error));
  }
}

async function openRecentDesktopWorkspace(index) {
  const project = state.desktopProjectState?.recent?.[index];
  if (!project?.available) return;
  try {
    const record = await desktopInvoke("open_desktop_project", { projectPath: project.path });
    await restartIntoDesktopProject(record);
  } catch (error) { toast(error.message || String(error)); }
}

function requestRemoveRecentDesktopWorkspace(index) {
  const project = state.desktopProjectState?.recent?.[index];
  if (!project) return;
  if (project.id === state.desktopWorkspace?.id) {
    toast(t("workspace.currentCannotRemove", {}, "当前正在使用这个项目，请先切换或关闭项目。"));
    return;
  }
  state.pendingRecentWorkspaceId = project.id;
  $("#removeRecentWorkspaceName").textContent = `“${project.name}”`;
  $("#removeRecentWorkspaceDialog").showModal();
}

async function confirmRemoveRecentDesktopWorkspace() {
  const projectId = state.pendingRecentWorkspaceId;
  if (!projectId) return;
  const button = $("#confirmRemoveRecentWorkspaceButton");
  button.disabled = true;
  try {
    await desktopInvoke("remove_recent_desktop_project", { projectId });
    state.desktopProjectState.recent = (state.desktopProjectState.recent || []).filter(project => project.id !== projectId);
    state.pendingRecentWorkspaceId = null;
    $("#removeRecentWorkspaceDialog").close();
    renderWorkspaceRecentProjects();
    toast(t("workspace.recentRemoved", {}, "已从最近项目中删除"));
  } catch (error) {
    toast(error.message || String(error));
  } finally {
    button.disabled = false;
  }
}

function openDesktopWorkspaceSettings() {
  const workspace = state.desktopWorkspace;
  if (!workspace) return;
  $("#workspaceSettingsName").value = workspace.name;
  $("#workspaceSettingsPath").value = workspace.path;
  $("#workspaceSettingsBackupPath").value = workspace.backupPath;
  $("#workspaceSettingsError").textContent = "";
  $("#workspaceSettingsDialog").showModal();
}

async function saveDesktopWorkspaceSettings() {
  const workspace = state.desktopWorkspace;
  if (!workspace) return;
  const button = $("#saveWorkspaceSettingsButton");
  const name = $("#workspaceSettingsName").value.trim();
  const backupPath = $("#workspaceSettingsBackupPath").value.trim();
  const errorTarget = $("#workspaceSettingsError");
  errorTarget.textContent = "";
  if (!name || !backupPath) {
    errorTarget.textContent = t("workspace.requiredSettings", {}, "项目名称和备份位置不能为空。");
    return;
  }
  button.disabled = true;
  try {
    if (backupPath !== workspace.backupPath) {
      await flushPendingProjectEdits();
      await api("/api/backups/settings", {
        method: "PUT",
        body: JSON.stringify({ directory: backupPath, copy_existing: true }),
      });
    }
    const record = await desktopInvoke("update_current_desktop_project", { name, backupPath });
    rememberDesktopWorkspaceRecord(record);
    applyDesktopWorkspaceIdentity(record);
    renderWorkspaceRecentProjects();
    $("#workspaceSettingsDialog").close();
    if (backupPath !== workspace.backupPath) await loadBackups();
    toast(t("workspace.settingsSaved", {}, "项目设置已保存"));
  } catch (error) {
    errorTarget.textContent = error.message || String(error);
  } finally {
    button.disabled = false;
  }
}

async function closeDesktopWorkspace() {
  closeFileMenu();
  try {
    await flushPendingProjectEdits();
    await desktopInvoke("close_current_desktop_project");
    await desktopInvoke("restart_application");
  } catch (error) { toast(error.message || String(error)); }
}

async function exitDesktopApplication() {
  closeFileMenu();
  try {
    await flushPendingProjectEdits();
    await desktopInvoke("exit_application");
  } catch (error) { toast(error.message || String(error)); }
}

async function initializeDesktopWorkspace() {
  if (!isDesktopRuntime()) return true;
  updateStartupProgress(44, t("workspace.checking", {}, "正在检查项目…"), t("workspace.checkingHint", {}, "正在读取最近项目和存储位置"));
  const projectState = await desktopInvoke("get_desktop_project_state");
  state.desktopProjectState = projectState;
  state.desktopWorkspace = projectState.current || null;
  $("#desktopTitlebar").hidden = false;
  renderWorkspaceRecentProjects();
  if (projectState.current) {
    applyDesktopWorkspaceIdentity(projectState.current);
    return true;
  }
  finishStartupScreen();
  setTimeout(() => openWorkspaceCenter({ create: projectState.recent.length === 0, required: true }), 420);
  return false;
}

async function boot() {
  updateStartupProgress(8, t("startup.preparingAssets", {}, "正在准备桌面资源…"), t("startup.checkingEnvironment", {}, "正在检查本地数据和写作环境"));
  if (!await prepareDesktopAssets()) return;
  updateStartupProgress(18, t("startup.loadingInterface", {}, "正在载入界面…"), t("startup.loadingLanguage", {}, "正在载入界面语言"));
  await window.MotuI18n?.init();
  updateStartupProgress(30, t("startup.preparingWorkspace", {}, "正在准备写作工作区…"), t("startup.loadingPreferences", {}, "正在恢复当前设备的界面设置"));
  loadWritingTypography();
  loadWritingAppearance();
  loadFindPanelLayout();
  loadSplitViewLayout();
  updateStartupProgress(40, t("startup.preparingWorkspace", {}, "正在准备写作工作区…"), t("startup.bindingActions", {}, "正在启用编辑器和故事地图"));
  bindEvents();
  await initializeWorkspaceWindows();
  $("#openLogFolderButton").hidden = !isDesktopRuntime();
  $("#openRemoteBackupButton").hidden = !isDesktopRuntime();
  for (const button of $$("[data-backup-view]")) {
    button.hidden = !isDesktopRuntime() && button.dataset.backupView !== "local";
  }
  if (!await initializeDesktopWorkspace()) return;
  updateStartupProgress(47, t("startup.startingService", {}, "正在启动本地数据服务…"), t("startup.firstStartHint", {}, "首次启动或系统重启后可能需要几秒"));
  await watchDesktopBackend();
  $("#serverUrl").value = state.config.serverUrl;
  $("#apiKey").value = state.config.apiKey;
  $("#languageSelect").value = currentLanguage();
  if (!isDesktopRuntime() && "serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  await waitForDesktopBackend();
  updateStartupProgress(74, t("startup.checkingData", {}, "正在检查写作数据…"), t("startup.verifyingDatabase", {}, "正在确认数据库状态"));
  await connect();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  finishStartupScreen();
}

async function prepareDesktopAssets() {
  if (!isDesktopRuntime()) return true;

  await syncDesktopBackendUrl(20);
  const storedServerUrl = (localStorage.getItem("motu.serverUrl") || "").trim();
  if (!storedServerUrl || /^http:\/\/(localhost|127\.0\.0\.1):8000\/?$/i.test(storedServerUrl)) {
    state.config.serverUrl = desktopApiUrl;
    localStorage.setItem("motu.serverUrl", desktopApiUrl);
  }

  const previousBuild = localStorage.getItem("motu.desktopAssetBuild");
  const controlledByServiceWorker = Boolean(navigator.serviceWorker?.controller);
  try {
    const registrations = await navigator.serviceWorker?.getRegistrations?.() || [];
    await Promise.all(registrations.map(registration => registration.unregister()));
    if (window.caches) {
      const cacheKeys = await caches.keys();
      await Promise.all(cacheKeys.map(key => caches.delete(key)));
    }
  } catch (error) {
    console.warn("Failed to clear legacy desktop asset caches", error);
  }

  localStorage.setItem("motu.desktopAssetBuild", DESKTOP_ASSET_BUILD);
  const reloadKey = `motu.desktopAssetReload.${DESKTOP_ASSET_BUILD}`;
  if ((previousBuild !== DESKTOP_ASSET_BUILD || controlledByServiceWorker) && sessionStorage.getItem(reloadKey) !== "1") {
    sessionStorage.setItem(reloadKey, "1");
    location.reload();
    return false;
  }
  return true;
}

async function syncDesktopBackendUrl(attempts = 1) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return false;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const port = Number(await invoke("get_backend_port"));
      if (Number.isInteger(port) && port > 0) {
        desktopApiUrl = `http://127.0.0.1:${port}`;
        // The shell may fall back to another port; follow it unless the user
        // pointed the app at a different server on purpose.
        const stored = (localStorage.getItem("motu.serverUrl") || "").trim();
        if (!stored || /^http:\/\/(localhost|127\.0\.0\.1):(8000|178\d\d)\/?$/i.test(stored)) {
          state.config.serverUrl = desktopApiUrl;
          localStorage.setItem("motu.serverUrl", desktopApiUrl);
        }
        return true;
      }
    } catch (_) {
      // The shell may still be starting the backend.
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 150));
  }
  return false;
}

async function recoverDesktopBackend(maxAttempts = 30, forceLocal = false) {
  if (!isDesktopRuntime() || (!forceLocal && normalizedServerUrl() !== desktopApiUrl)) return false;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await syncDesktopBackendUrl();
    try {
      const response = await fetch(`${desktopApiUrl}/api/health`, { cache: "no-store" });
      if (response.ok) return true;
    } catch (_) {
      // Still restarting.
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

async function watchDesktopBackend() {
  const listen = window.__TAURI__?.event?.listen;
  if (!listen) return;
  try {
    await listen("backend-status", async event => {
      const phase = String(event.payload || "").split("|")[0];
      if (phase === "down") {
        setSaveState(t("connection.backendRestarting", {}, "后台服务异常退出，正在自动重启…"), "saving");
      } else if (phase === "up") {
        await syncDesktopBackendUrl();
        await waitForDesktopBackend();
        try {
          const health = await api("/api/health");
          if (!state.project || health.database?.ok === false) {
            await connect();
            return;
          }
          await flushPendingProjectEdits();
          setSaveState(t("connection.connected", {}, "已同步"), "saved");
          toast(t("connection.backendRestarted", {}, "后台服务已自动恢复"));
        } catch (error) {
          setSaveState(t("connection.failed", {}, "连接失败"), "error");
          toast(error.message);
        }
      } else if (phase === "failed") {
        setSaveState(t("connection.failed", {}, "连接失败"), "error");
        toast(t("connection.backendFailed", {}, "后台服务多次异常退出，未能自动恢复。请重启应用，或打开日志文件夹查看原因。"));
      }
    });
  } catch (error) {
    console.warn("Failed to watch the desktop backend", error);
  }
}

async function openLogFolder() {
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) return;
    await invoke("open_log_directory");
  } catch (error) { toast(error.message || String(error)); }
}

async function waitForDesktopBackend(maxAttempts = 80) {
  if (!isDesktopRuntime() || normalizedServerUrl() !== desktopApiUrl) return;
  setSaveState(t("connection.connecting", {}, "正在连接"), "saving");
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    updateStartupProgress(
      48 + ((attempt + 1) / maxAttempts) * 24,
      t("startup.startingService", {}, "正在启动本地数据服务…"),
      t("startup.firstStartHint", {}, "首次启动或系统重启后可能需要几秒"),
    );
    try {
      const response = await fetch(`${desktopApiUrl}/api/health`, { cache: "no-store" });
      if (response.ok) {
        updateStartupProgress(72, t("startup.serviceReady", {}, "本地数据服务已启动"), t("startup.verifyingDatabase", {}, "正在确认数据库状态"));
        return true;
      }
    } catch (_) {
      // PyInstaller one-file executables need a moment to unpack on first launch.
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return false;
}

async function connect() {
  setSaveState(t("connection.connecting", {}, "正在连接"), "saving");
  try {
    updateStartupProgress(76, t("startup.checkingData", {}, "正在检查写作数据…"), t("startup.verifyingDatabase", {}, "正在确认数据库状态"));
    const health = await api("/api/health");
    assertCompatibleApi(health);
    if (health.database?.ok === false) {
      await showRecoveryDialog(health.database.error);
      return false;
    }
    updateStartupProgress(84, t("startup.loadingProjects", {}, "正在读取作品列表…"), t("startup.selectingProject", {}, "正在查找上次打开的作品"));
    state.projects = await api("/api/projects");
    if (!state.projects.length && !isDetachedMapWindow()) {
      const created = await api("/api/projects", { method: "POST", body: JSON.stringify({ title: state.desktopWorkspace?.name || t("defaults.project", {}, "我的第一部小说"), description: "", locale: currentLanguage() }) });
      state.projects = [created];
    }
    const storedId = isDetachedMapWindow() ? mapWindowQuery.get("project") : localStorage.getItem("motu.projectId");
    if (isDetachedMapWindow() && !state.projects.some(item => item.id === storedId)) throw new Error(t("mapWindow.projectClosed", {}, "原项目已关闭，请从主窗口重新打开地图"));
    updateStartupProgress(92, t("startup.loadingProject", {}, "正在载入作品…"), t("startup.renderingWorkspace", {}, "正在恢复章节与故事地图"));
    await loadProject(state.projects.some(item => item.id === storedId) ? storedId : state.projects[0].id);
    updateStartupProgress(98, t("startup.rendering", {}, "正在绘制工作区…"), t("startup.almostReady", {}, "马上就好"));
    setSaveState(t("connection.connected", {}, "已同步"), "saved");
    return true;
  } catch (error) {
    setSaveState(t("connection.failed", {}, "连接失败"), "error");
    $("#projectTitle").textContent = t("connection.serverMissing", {}, "未连接服务器");
    $("#connectionResult").textContent = error.message;
    $("#connectionResult").className = "connection-result error";
    $("#settingsDialog").showModal();
    return false;
  }
}

async function loadProject(projectId) {
  if (state.project && state.project.id !== projectId) {
    if (isDetachedMapWindow()) throw new Error(t("mapWindow.mainOnly", {}, "请在主窗口管理项目"));
    await flushPendingProjectEdits();
    await flushPeerMapWindow({ close: true });
    if (isDesktopRuntime()) await desktopInvoke("close_map_window");
    state.mapDetached = false;
  }
  setSaveState(t("connection.loading", {}, "正在载入"), "saving");
  clearTimeout(state.editorHistoryTimer);
  state.editorHistoryTimer = null;
  state.editorHistories.clear();
  state.project = await api(`/api/projects/${projectId}`);
  state.project.notes ||= [];
  state.project.maps ||= [];
  localStorage.setItem("motu.projectId", projectId);
  const storedMapId = isDetachedMapWindow() ? mapWindowQuery.get("map") : localStorage.getItem(`motu.activeMapId.${projectId}`);
  state.activeMapId = state.project.maps.some(storyMap => storyMap.id === storedMapId)
    ? storedMapId
    : state.project.maps[0]?.id || null;
  state.mapViewStates.clear();
  if (!state.project.chapters.some(chapter => chapter.id === state.activeChapterId)) {
    state.activeChapterId = state.project.chapters[0]?.id || null;
  }
  if (!state.project.chapters.length) {
    state.split.open = false;
    state.split.chapterId = null;
  }
  state.selectedNodeId = null;
  state.selectedNodeIds.clear();
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  state.connectSourceId = null;
  state.chapterBulkMode = false;
  state.selectedChapterIds.clear();
  state.pendingChapterDeleteIds = [];
  state.pendingVolumeDeleteId = null;
  try {
    state.collapsedVolumeIds = new Set(JSON.parse(localStorage.getItem(`motu.collapsedVolumes.${projectId}`) || "[]"));
  } catch (_) {
    state.collapsedVolumeIds = new Set();
  }
  state.storyMapsCollapsed = localStorage.getItem(`motu.storyMapsCollapsed.${projectId}`) === "true";
  state.camera = { x: 0, y: 0 };
  state.canvasZoom = 1;
  state.canvasAnchor = null;
  state.canvasBounds = null;
  state.canvasInitialized = false;
  setLinkedFocus("chapter", state.activeChapterId ? [state.activeChapterId] : [], { broadcast: false });
  renderAll();
  switchView(state.mapDetached && !isDetachedMapWindow() ? "write" : "map");
  sendWorkspaceMessage("hello");
  setSaveState(t("connection.connected", {}, "已同步"), "saved");
}

function renderAll() {
  if (!state.project) return;
  $("#projectTitle").textContent = state.desktopWorkspace?.name || state.project.title;
  renderStoryMaps();
  renderChapters();
  renderEditor();
  renderMap();
  renderChapterOptions();
  renderSplitChapterOptions();
  setSplitView(state.split.open);
}

function renderStoryMaps() {
  if (!state.project) return;
  const maps = state.project.maps || [];
  const mapViewActive = $("#mapView")?.classList.contains("active");
  const collapseButton = $("#collapseStoryMapsButton");
  $("#storyMapList").hidden = state.storyMapsCollapsed;
  collapseButton.textContent = state.storyMapsCollapsed ? "▸" : "▾";
  collapseButton.setAttribute("aria-expanded", String(!state.storyMapsCollapsed));
  collapseButton.setAttribute("aria-label", `${state.storyMapsCollapsed ? "展开" : "折叠"}故事地图`);
  const storyMapRows = maps.map(storyMap => {
    const nodeCount = state.project.nodes.filter(node => node.map_id === storyMap.id).length;
    return `<li class="story-map-item ${mapViewActive && storyMap.id === state.activeMapId ? "active" : ""}" data-story-map-id="${storyMap.id}" title="${escapeHtml(storyMap.title)} · ${escapeHtml(formatCount("nodes", nodeCount, `${nodeCount} 个节点`))}">
      <span class="story-map-icon" aria-hidden="true">◇</span>
      <span class="story-map-name">${escapeHtml(storyMap.title)}</span>
      <span class="story-map-actions"><button type="button" data-rename-map="${storyMap.id}" title="${escapeHtml(tr("重命名地图"))}">${escapeHtml(tr("改名"))}</button><button type="button" data-delete-map="${storyMap.id}" title="${escapeHtml(tr("删除地图"))}">${escapeHtml(tr("删除"))}</button></span>
    </li>`;
  }).join("");
  $("#storyMapList").innerHTML = storyMapRows || `<li class="story-map-list-empty">${escapeHtml(tr("尚无故事地图，点击“+”新建。"))}</li>`;
  const current = activeStoryMap();
  $("#activeMapTitle").textContent = current?.title || tr("故事地图");
  if ($("#detachedMapSelect")) {
    $("#detachedMapSelect").innerHTML = maps.map(map => `<option value="${escapeHtml(map.id)}">${escapeHtml(map.title)}</option>`).join("");
    $("#detachedMapSelect").value = state.activeMapId || "";
  }
}

function chapterMatchesFilter(chapter, filter) {
  return chapter.title.toLowerCase().includes(filter);
}

function chapterNumberInVolume(chapter) {
  if (!state.project || !chapter) return 0;
  const volumeChapters = state.project.chapters.filter(item => item.volume_id === chapter.volume_id);
  const index = volumeChapters.findIndex(item => item.id === chapter.id);
  return index >= 0 ? index + 1 : state.project.chapters.indexOf(chapter) + 1;
}

function chapterOptionLabel(chapter) {
  const number = String(chapterNumberInVolume(chapter)).padStart(2, "0");
  const volume = state.project?.volumes.find(item => item.id === chapter.volume_id);
  return `${number} · ${chapter.title}${volume ? `（${volume.title}）` : ""}`;
}

function sortProjectChapters() {
  if (!state.project) return;
  const volumeOrder = new Map(state.project.volumes.map((volume, index) => [volume.id, index]));
  state.project.chapters.sort((left, right) => {
    const volumeDifference = (volumeOrder.get(left.volume_id) ?? Number.MAX_SAFE_INTEGER)
      - (volumeOrder.get(right.volume_id) ?? Number.MAX_SAFE_INTEGER);
    return volumeDifference || left.position - right.position;
  });
}

function renderChapters(filter = $("#chapterSearch").value.trim().toLowerCase()) {
  if (!state.project) return;
  state.project.volumes ||= [];
  $(".chapter-panel").classList.toggle("bulk-mode", state.chapterBulkMode);
  $("#chapterBatchButton").classList.toggle("active", state.chapterBulkMode);
  $("#chapterBatchButton").textContent = tr(state.chapterBulkMode ? "完成" : "批量删除");
  $("#chapterBatchButton").disabled = state.project.chapters.length === 0;
  const chapters = state.project.chapters.filter(chapter => chapterMatchesFilter(chapter, filter));
  const writeViewActive = $("#writeView")?.classList.contains("active");
  const visibleVolumes = filter
    ? state.project.volumes.filter(volume => chapters.some(chapter => chapter.volume_id === volume.id))
    : state.project.volumes;
  const volumeIds = new Set(state.project.volumes.map(volume => volume.id));
  const unassignedChapters = chapters.filter(chapter => !volumeIds.has(chapter.volume_id));
  const allUnassignedChapters = state.project.chapters.filter(chapter => !volumeIds.has(chapter.volume_id));
  const volumeGroups = [
    ...visibleVolumes,
    ...(allUnassignedChapters.length && (!filter || unassignedChapters.length)
      ? [{ id: "__unassigned__", title: tr("未分卷"), virtual: true }]
      : []),
  ];
  const renderedGroups = volumeGroups.map(volume => {
    const matchesVolume = chapter => volume.virtual ? !volumeIds.has(chapter.volume_id) : chapter.volume_id === volume.id;
    const volumeChapters = chapters.filter(matchesVolume);
    const allVolumeChapters = state.project.chapters.filter(matchesVolume);
    const selectedVolumeChapters = allVolumeChapters.filter(chapter => state.selectedChapterIds.has(chapter.id));
    const allVolumeSelected = allVolumeChapters.length > 0 && selectedVolumeChapters.length === allVolumeChapters.length;
    const volumeTotal = allVolumeChapters.length;
    const chapterRows = volumeChapters.map(chapter => {
      const index = chapterNumberInVolume(chapter);
      const checked = state.selectedChapterIds.has(chapter.id);
      return `<li class="chapter-group ${checked ? "selected-for-delete" : ""}">
        <div class="chapter-item ${state.chapterBulkMode ? "bulk-select" : ""} ${writeViewActive && chapter.id === state.activeChapterId ? "active" : ""}" data-chapter-id="${chapter.id}">
          ${state.chapterBulkMode ? `<input class="chapter-select" type="checkbox" data-chapter-select="${chapter.id}" aria-label="选择${escapeHtml(chapter.title)}" ${checked ? "checked" : ""} />` : ""}
          <span class="chapter-number">${String(index).padStart(2, "0")}</span>
          <span class="chapter-copy"><strong>${escapeHtml(chapter.title)}</strong></span>
          <span class="chapter-trailing"><span class="chapter-words">${wordCount(chapter.content)}</span><button class="chapter-action-button" type="button" data-rename-chapter="${chapter.id}" aria-label="${escapeHtml(tr("修改章节标题"))}：${escapeHtml(chapter.title)}" title="${escapeHtml(tr("修改章节标题"))}">${escapeHtml(tr("修改"))}</button><button class="chapter-action-button" type="button" data-delete-chapter="${chapter.id}" aria-label="${escapeHtml(tr("删除章节"))}：${escapeHtml(chapter.title)}" title="${escapeHtml(tr("删除章节"))}">${escapeHtml(tr("删除"))}</button></span>
        </div>
      </li>`;
    }).join("");
    const collapsed = !filter && state.collapsedVolumeIds.has(volume.id);
    const volumeActions = volume.virtual ? "" : state.chapterBulkMode
      ? `<button class="volume-select-all-button" type="button" data-select-all-volume="${volume.id}" aria-pressed="${allVolumeSelected}" title="${allVolumeSelected ? "取消选择" : "选择"}${escapeHtml(volume.title)}的全部章节">${allVolumeSelected ? "取消全选" : "全选"}</button><button class="volume-delete-selected-button" type="button" data-delete-volume-selected="${volume.id}" ${selectedVolumeChapters.length ? "" : "disabled"} title="删除本卷选中的 ${selectedVolumeChapters.length} 个章节">删除所选</button>`
      : `<button class="volume-add-chapter" type="button" data-add-chapter-volume="${volume.id}" title="${escapeHtml(tr("新建章节"))}">＋ ${escapeHtml(tr("章节"))}</button><button class="volume-delete-button" type="button" data-delete-volume="${volume.id}" title="${escapeHtml(tr("删除故事卷"))}">${escapeHtml(tr("删卷"))}</button>`;
    return `<li class="volume-group">
      <div class="volume-label">
        <div class="volume-label-info"><button class="volume-collapse-button" type="button" data-toggle-volume="${volume.id}" aria-controls="volume-chapters-${volume.id}" aria-expanded="${!collapsed}" aria-label="${collapsed ? "展开" : "折叠"}${escapeHtml(volume.title)}">${collapsed ? "▸" : "▾"}</button><strong>${escapeHtml(volume.title)}</strong><small class="volume-chapter-count" tabindex="0" aria-label="${escapeHtml(formatCount("chapters", volumeTotal, `${volumeTotal} 章`))}"><span class="volume-chapter-count-compact">${escapeHtml(window.MotuI18n?.formatNumber(volumeTotal) || volumeTotal)}</span><span class="volume-chapter-count-full">${escapeHtml(formatCount("chapters", volumeTotal, `${volumeTotal} 章`))}</span></small></div>
        <div class="volume-actions">${volumeActions}</div>
      </div>
      <ol id="volume-chapters-${volume.id}" class="volume-chapter-list" ${collapsed ? "hidden" : ""}>${chapterRows}</ol>
    </li>`;
  }).join("");
  $("#chapterList").innerHTML = renderedGroups || `<li class="chapter-list-empty">${escapeHtml(tr("尚无故事卷，点击“新建卷”开始。"))}</li>`;
  const chapterWords = state.project.chapters.reduce((sum, chapter) => sum + wordCount(chapter.content), 0);
  $("#totalWords").textContent = window.MotuI18n?.formatNumber(chapterWords) || chapterWords.toLocaleString();
  applyLinkedHighlights();
}

function renderEditor() {
  const chapter = activeChapter();
  if (!chapter) {
    $("#splitViewButton").disabled = true;
    $("#chapterIndex").textContent = "CHAPTER --";
    $("#chapterSubtitle").textContent = tr("新建章节后开始写作。");
    $("#chapterTitleInput").value = "";
    $("#chapterTitleInput").disabled = true;
    $("#chapterContent").contentEditable = "false";
    $("#chapterContent").innerHTML = `<p class="split-empty">${escapeHtml(tr("当前没有章节。请先新建故事卷和章节。"))}</p>`;
    $("#chapterWords").textContent = formatCount("words", 0, "0 字");
    $("#linkedNodeBar").innerHTML = "";
    updateHistoryButtons();
    return;
  }
  $("#splitViewButton").disabled = false;
  $("#chapterTitleInput").disabled = false;
  $("#chapterContent").contentEditable = isDetachedMapWindow() ? "false" : "true";
  ensureEditorHistory(chapter);
  const chapterIndex = chapterNumberInVolume(chapter);
  $("#chapterIndex").textContent = `CHAPTER ${String(chapterIndex).padStart(2, "0")}`;
  $("#chapterSubtitle").textContent = tr("在安静里，把故事写下来。");
  $("#chapterTitleInput").value = chapter.title;
  $("#chapterContent").innerHTML = markdownToEditorHtml(chapter.content);
  $("#chapterWords").textContent = formatCount("words", wordCount(chapter.content), `${wordCount(chapter.content)} 字`);
  renderLinkedNodes();
  updateHistoryButtons();
  requestAnimationFrame(resizeManuscript);
}

function renderLinkedNodes() {
  if (!state.project) return;
  const nodes = state.project.nodes.filter(node => node.chapter_id === state.activeChapterId);
  const edges = state.project.edges.filter(edge => edge.chapter_id === state.activeChapterId);
  const nodeMap = new Map(state.project.nodes.map(node => [node.id, node.label]));
  const storyMapNames = new Map(state.project.maps.map(storyMap => [storyMap.id, storyMap.title]));
  const pills = [
    ...nodes.map(node => `<button class="linked-node-pill" type="button" data-linked-node-id="${node.id}">${escapeHtml(tr("图形"))} · ${escapeHtml(node.label)} · ${escapeHtml(storyMapNames.get(node.map_id) || tr("故事地图"))}</button>`),
    ...edges.map(edge => `<button class="linked-node-pill linked-edge-pill" type="button" data-linked-edge-id="${edge.id}">${escapeHtml(tr("箭头"))} · ${escapeHtml(nodeMap.get(edge.source_id) || tr("起点"))} → ${escapeHtml(nodeMap.get(edge.target_id) || tr("终点"))} · ${escapeHtml(storyMapNames.get(edge.map_id) || tr("故事地图"))}</button>`),
  ];
  $("#linkedNodeBar").innerHTML = pills.length ? `<span class="linked-node-label">${escapeHtml(tr("关联故事地图"))}</span>${pills.join("")}` : "";
}

function renderChapterOptions() {
  const currentValue = $("#nodeChapter").value;
  $("#nodeChapter").innerHTML = `<option value="">不链接章节</option>${state.project.chapters.map(chapter => `<option value="${chapter.id}">${escapeHtml(chapterOptionLabel(chapter))}</option>`).join("")}`;
  $("#nodeChapter").value = currentValue;
}

function nodePortMarkup(shape) {
  const ports = shape === "hexagon"
    ? [
        ["top_left", "左上角"], ["top_right", "右上角"], ["right", "右侧角"],
        ["bottom_right", "右下角"], ["bottom_left", "左下角"], ["left", "左侧角"],
      ]
    : [["top", "上方"], ["right", "右侧"], ["bottom", "下方"], ["left", "左侧"]];
  return ports.map(([port, label]) => `<button class="node-port port-${port.replaceAll("_", "-")}" data-port="${port}" type="button" title="从${label}连接"></button>`).join("");
}

const MAX_CANVAS_RADIUS = 10000;
const CANVAS_GROWTH_MARGIN = 260;
const MIN_CANVAS_ZOOM = .25;
const MAX_CANVAS_ZOOM = 2.5;

// Node positions stay in world units; camera translation stays in screen pixels.
function canvasViewportPointToWorld(x, y) {
  return { x: (x - state.camera.x) / state.canvasZoom, y: (y - state.camera.y) / state.canvasZoom };
}

function canvasClientPointToWorld(clientX, clientY) {
  const bounds = $("#mapViewport").getBoundingClientRect();
  return canvasViewportPointToWorld(clientX - bounds.left, clientY - bounds.top);
}

function visibleCanvasWorldBounds() {
  const viewport = $("#mapViewport");
  const start = canvasViewportPointToWorld(0, 0);
  const end = canvasViewportPointToWorld(viewport.clientWidth, viewport.clientHeight);
  return { left: start.x, top: start.y, right: end.x, bottom: end.y, width: end.x - start.x, height: end.y - start.y };
}

function zoomCanvasAt(zoom, clientX, clientY) {
  if (!Number.isFinite(zoom)) return;
  ensureCanvasState();
  if (!state.canvasInitialized) return;
  const viewport = $("#mapViewport");
  const bounds = viewport.getBoundingClientRect();
  if (!viewport.clientWidth || !viewport.clientHeight) return;
  const nextZoom = Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, zoom));
  if (nextZoom === state.canvasZoom) return;
  const x = Number.isFinite(clientX) ? clientX - bounds.left : viewport.clientWidth / 2;
  const y = Number.isFinite(clientY) ? clientY - bounds.top : viewport.clientHeight / 2;
  const world = canvasViewportPointToWorld(x, y);
  state.canvasZoom = nextZoom;
  state.camera.x = x - world.x * nextZoom;
  state.camera.y = y - world.y * nextZoom;
  $("#canvasContextMenu").hidden = true;
  applyCamera();
}

function handleCanvasWheel(event) {
  // Cancel the browser's page zoom even when the pointer is over a map overlay.
  if (event.ctrlKey) event.preventDefault();
  if (event.target.closest(".minimap-panel, .canvas-context-menu, .canvas-zoom-controls")) return;
  event.preventDefault();
  if (event.ctrlKey) {
    // Keep an in-progress drag/selection in its original coordinate system.
    if (event.buttons || state.portDrag || state.selectionDrag) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? $("#mapViewport").clientHeight : 1;
    const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
    zoomCanvasAt(state.canvasZoom * Math.exp(-delta * .002), event.clientX, event.clientY);
  } else {
    panCanvasBy(-event.deltaX, -event.deltaY);
  }
}

function bindCanvasZoomInteractions() {
  $("#mapViewport").addEventListener("wheel", handleCanvasWheel, { passive: false });
  $("#canvasZoomOut").addEventListener("click", () => zoomCanvasAt(state.canvasZoom / 1.2));
  $("#canvasZoomIn").addEventListener("click", () => zoomCanvasAt(state.canvasZoom * 1.2));
  $("#canvasZoomReset").addEventListener("click", () => zoomCanvasAt(1));
}

function nodeWorldSize(node) {
  if (node.shape === "circle") return { width: 124, height: 124 };
  if (node.shape === "diamond") return { width: 188, height: 188 };
  if (node.shape === "hexagon") return { width: 168, height: 146 };
  if (["ellipse", "cylinder"].includes(node.shape)) return { width: 168, height: 100 };
  return { width: 168, height: 86 };
}

function ensureCanvasState() {
  if (state.canvasInitialized || !state.project) return;
  const viewport = $("#mapViewport").getBoundingClientRect();
  if (!viewport.width || !viewport.height) return;
  state.canvasAnchor = { x: viewport.width / 2, y: viewport.height / 2 };
  state.canvasBounds = { minX: 0, minY: 0, maxX: viewport.width, maxY: viewport.height };
  state.canvasInitialized = true;
  expandCanvasBoundsForNodes();
}

function expandCanvasBoundsForNodes() {
  if (!state.canvasBounds || !state.project) return;
  const limit = state.canvasAnchor || { x: 0, y: 0 };
  activeMapNodes().forEach(node => {
    const size = nodeWorldSize(node);
    state.canvasBounds.minX = Math.max(limit.x - MAX_CANVAS_RADIUS, Math.min(state.canvasBounds.minX, node.x - CANVAS_GROWTH_MARGIN));
    state.canvasBounds.minY = Math.max(limit.y - MAX_CANVAS_RADIUS, Math.min(state.canvasBounds.minY, node.y - CANVAS_GROWTH_MARGIN));
    state.canvasBounds.maxX = Math.min(limit.x + MAX_CANVAS_RADIUS, Math.max(state.canvasBounds.maxX, node.x + size.width + CANVAS_GROWTH_MARGIN));
    state.canvasBounds.maxY = Math.min(limit.y + MAX_CANVAS_RADIUS, Math.max(state.canvasBounds.maxY, node.y + size.height + CANVAS_GROWTH_MARGIN));
  });
}

function expandCanvasBoundsToVisible() {
  if (!state.canvasBounds || !state.canvasAnchor) return;
  const visible = visibleCanvasWorldBounds();
  if (visible.left < state.canvasBounds.minX) state.canvasBounds.minX = Math.max(state.canvasAnchor.x - MAX_CANVAS_RADIUS, visible.left - CANVAS_GROWTH_MARGIN);
  if (visible.top < state.canvasBounds.minY) state.canvasBounds.minY = Math.max(state.canvasAnchor.y - MAX_CANVAS_RADIUS, visible.top - CANVAS_GROWTH_MARGIN);
  if (visible.right > state.canvasBounds.maxX) state.canvasBounds.maxX = Math.min(state.canvasAnchor.x + MAX_CANVAS_RADIUS, visible.right + CANVAS_GROWTH_MARGIN);
  if (visible.bottom > state.canvasBounds.maxY) state.canvasBounds.maxY = Math.min(state.canvasAnchor.y + MAX_CANVAS_RADIUS, visible.bottom + CANVAS_GROWTH_MARGIN);
}

function clampCamera() {
  if (!state.canvasAnchor) return;
  const viewport = $("#mapViewport");
  const minWorldX = state.canvasAnchor.x - MAX_CANVAS_RADIUS; const maxWorldX = state.canvasAnchor.x + MAX_CANVAS_RADIUS;
  const minWorldY = state.canvasAnchor.y - MAX_CANVAS_RADIUS; const maxWorldY = state.canvasAnchor.y + MAX_CANVAS_RADIUS;
  state.camera.x = Math.max(viewport.clientWidth - maxWorldX * state.canvasZoom, Math.min(-minWorldX * state.canvasZoom, state.camera.x));
  state.camera.y = Math.max(viewport.clientHeight - maxWorldY * state.canvasZoom, Math.min(-minWorldY * state.canvasZoom, state.camera.y));
}

function applyCamera() {
  ensureCanvasState();
  if (!state.canvasInitialized) return;
  const viewport = $("#mapViewport");
  if (!viewport.clientWidth || !viewport.clientHeight) return;
  clampCamera();
  expandCanvasBoundsToVisible();
  $("#nodeLayer").style.transform = `translate(${state.camera.x}px, ${state.camera.y}px) scale(${state.canvasZoom})`;
  viewport.style.setProperty("--canvas-zoom", state.canvasZoom);
  viewport.style.backgroundPosition = `${state.camera.x}px ${state.camera.y}px`;
  viewport.style.backgroundSize = `${24 * state.canvasZoom}px ${24 * state.canvasZoom}px`;
  $("#canvasZoomReset").textContent = `${Math.round(state.canvasZoom * 100)}%`;
  $("#canvasZoomOut").disabled = state.canvasZoom <= MIN_CANVAS_ZOOM;
  $("#canvasZoomIn").disabled = state.canvasZoom >= MAX_CANVAS_ZOOM;
  renderEdges();
  renderMinimap();
}

function panCanvasBy(dx, dy) {
  ensureCanvasState();
  state.camera.x += dx; state.camera.y += dy;
  applyCamera();
}

function centerCanvasOnAnchor() {
  ensureCanvasState();
  if (!state.canvasAnchor) return;
  centerCanvasOnWorldPoint(state.canvasAnchor.x, state.canvasAnchor.y);
  toast("已回到流程图开始中心");
}

function centerCanvasOnWorldPoint(x, y) {
  ensureCanvasState();
  const viewport = $("#mapViewport");
  state.camera.x = viewport.clientWidth / 2 - x * state.canvasZoom;
  state.camera.y = viewport.clientHeight / 2 - y * state.canvasZoom;
  applyCamera();
}

function renderMinimap() {
  if (!state.canvasInitialized || !state.canvasBounds || !state.project) return;
  const viewport = $("#mapViewport"); const panel = $("#minimapPanel"); const svg = $("#minimapSvg");
  const bounds = state.canvasBounds;
  const width = Math.max(1, bounds.maxX - bounds.minX); const height = Math.max(1, bounds.maxY - bounds.minY);
  const nodesForMap = activeMapNodes();
  const edgesForMap = activeMapEdges();
  const visible = visibleCanvasWorldBounds();
  const shouldShow = nodesForMap.length >= 5 || width > visible.width * 1.15 || height > visible.height * 1.15 || Math.abs(state.camera.x) + Math.abs(state.camera.y) > 20;
  panel.classList.toggle("hidden", !shouldShow);
  if (!shouldShow) return;
  const placedLeft = parseFloat(panel.style.left); const placedTop = parseFloat(panel.style.top);
  if (Number.isFinite(placedLeft) && Number.isFinite(placedTop)) {
    panel.style.left = `${Math.max(8, Math.min(viewport.clientWidth - panel.offsetWidth - 8, placedLeft))}px`;
    panel.style.top = `${Math.max(8, Math.min(viewport.clientHeight - panel.offsetHeight - 8, placedTop))}px`;
  }
  svg.setAttribute("viewBox", `${bounds.minX} ${bounds.minY} ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const nodeMap = new Map(nodesForMap.map(node => [node.id, node]));
  const colors = { blue: "#60a5fa", violet: "#8b5cf6", green: "#34d399", amber: "#f59e0b", rose: "#fb7185", slate: "#94a3b8" };
  const edges = edgesForMap.map(edge => {
    const source = nodeMap.get(edge.source_id); const target = nodeMap.get(edge.target_id);
    if (!source || !target) return "";
    const sourceSize = nodeWorldSize(source); const targetSize = nodeWorldSize(target);
    return `<line x1="${source.x + sourceSize.width / 2}" y1="${source.y + sourceSize.height / 2}" x2="${target.x + targetSize.width / 2}" y2="${target.y + targetSize.height / 2}" stroke="${colors[edge.color] || colors.blue}"/>`;
  }).join("");
  const nodes = nodesForMap.map(node => {
    const size = nodeWorldSize(node);
    return `<rect x="${node.x}" y="${node.y}" width="${size.width}" height="${size.height}" rx="12" fill="${colors[node.color] || colors.blue}"/>`;
  }).join("");
  svg.innerHTML = `<g class="minimap-edges">${edges}</g><g class="minimap-nodes">${nodes}</g><circle class="minimap-anchor" cx="${state.canvasAnchor.x}" cy="${state.canvasAnchor.y}" r="10"/><rect id="minimapViewportRect" class="minimap-viewport-rect" x="${visible.left}" y="${visible.top}" width="${visible.width}" height="${visible.height}"/>`;
}

function renderMap() {
  if (!state.project) return;
  ensureCanvasState();
  const hasActiveMap = Boolean(activeStoryMap());
  const nodesForMap = activeMapNodes();
  const edgesForMap = activeMapEdges();
  renderStoryMaps();
  $$(".node-template").forEach(button => { button.disabled = !hasActiveMap; });
  $("#connectButton").disabled = !hasActiveMap;
  $("#clearCanvasButton").disabled = !hasActiveMap || (nodesForMap.length === 0 && edgesForMap.length === 0);
  const chapterMap = new Map(state.project.chapters.map(chapter => [chapter.id, chapter.title]));
  $("#nodeLayer").innerHTML = nodesForMap.map(node => {
    const notes = state.project.notes.filter(note => note.node_id === node.id);
    const noteCards = notes.map(note => `<div class="node-note-card ${note.locked ? "locked" : ""}" data-note-id="${note.id}" title="点击编辑便签">${escapeHtml(note.content)}</div>`).join("");
    const selected = node.id === state.selectedNodeId || state.selectedNodeIds.has(node.id);
    return `<article class="story-node shape-${node.shape} ${selected ? "selected" : ""} ${node.pending ? "node-pending" : ""}" data-node-id="${node.id}" data-color="${node.color}" style="left:${node.x}px;top:${node.y}px" tabindex="0"${node.pending ? ' aria-busy="true"' : ""}>
    ${nodePortMarkup(node.shape)}
    <button class="node-menu-button" type="button" title="节点操作" aria-label="节点操作"><svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><circle cx="4" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="14" cy="9" r="1.5"/></svg></button>
    ${notes.length ? `<div class="node-notes-popover has-notes ${notes.some(note => note.locked) ? "has-locked" : ""}">${noteCards}</div>` : ""}
    <div class="node-inner"><span class="node-type">${escapeHtml(tr(nodeTypeNames[node.node_type] || "节点"))}</span>
    <strong class="node-label">${escapeHtml(node.label)}</strong>
    ${node.chapter_id ? `<span class="node-link">${escapeHtml(chapterMap.get(node.chapter_id) || "章节已删除")}</span>` : ""}
    </div>
  </article>`;
  }).join("");
  const empty = $("#mapEmpty");
  empty.querySelector("h3").textContent = hasActiveMap ? tr("让故事在这里展开") : tr("当前没有故事地图");
  empty.querySelector("p").textContent = hasActiveMap
    ? tr("从上方工具箱拖入图形，用箭头连接，再为图形添加便签或章节链接。")
    : tr("新建故事地图后，即可添加和连接图形。");
  $("#emptyAddButton").textContent = hasActiveMap ? tr("添加第一个长方形") : tr("新建故事地图");
  empty.classList.toggle("hidden", hasActiveMap && nodesForMap.length > 0);
  if (!hasActiveMap) $("#minimapPanel").classList.add("hidden");
  applyLinkedHighlights();
  requestAnimationFrame(applyCamera);
}

function renderEdges() {
  if (!state.project) return;
  const viewport = $("#mapViewport").getBoundingClientRect();
  const positions = new Map();
  const shapeMap = new Map(activeMapNodes().map(node => [node.id, node.shape]));
  $$(".story-node").forEach(element => {
    const rect = element.getBoundingClientRect();
    positions.set(element.dataset.nodeId, {
      top: { x: rect.left - viewport.left + rect.width / 2, y: rect.top - viewport.top },
      top_left: { x: rect.left - viewport.left + rect.width * .25, y: rect.top - viewport.top },
      top_right: { x: rect.left - viewport.left + rect.width * .75, y: rect.top - viewport.top },
      right: { x: rect.right - viewport.left, y: rect.top - viewport.top + rect.height / 2 },
      bottom: { x: rect.left - viewport.left + rect.width / 2, y: rect.bottom - viewport.top },
      bottom_right: { x: rect.left - viewport.left + rect.width * .75, y: rect.bottom - viewport.top },
      bottom_left: { x: rect.left - viewport.left + rect.width * .25, y: rect.bottom - viewport.top },
      left: { x: rect.left - viewport.left, y: rect.top - viewport.top + rect.height / 2 },
    });
  });
  $("#edgeLayer").setAttribute("viewBox", `0 0 ${Math.max(1, viewport.width)} ${Math.max(1, viewport.height)}`);
  const paths = activeMapEdges().map(edge => {
    const sourcePort = normalizedEdgePort(shapeMap.get(edge.source_id), edge.source_port || "right", "source");
    const targetPort = normalizedEdgePort(shapeMap.get(edge.target_id), edge.target_port || "left", "target");
    const source = positions.get(edge.source_id)?.[sourcePort];
    const target = positions.get(edge.target_id)?.[targetPort];
    if (!source || !target) return "";
    const path = connectorPath(source, target, sourcePort, targetPort);
    const middle = { x: (source.x + target.x) / 2, y: (source.y + target.y) / 2 - 7 * state.canvasZoom };
    const style = edge.line_style || "solid";
    const color = edge.color || "blue";
    const selected = edge.id === state.selectedEdgeId || state.selectedEdgeIds.has(edge.id) ? " selected" : "";
    const pending = edge.pending ? " edge-pending" : "";
    const chapter = state.project.chapters.find(item => item.id === edge.chapter_id);
    const chapterIndex = chapter ? chapterNumberInVolume(chapter) : 0;
    const lines = [];
    if (edge.label?.trim()) lines.push(edge.label.trim().split(/\r?\n/)[0].slice(0, 28));
    if (chapter) lines.push(`链接 ${String(chapterIndex).padStart(2, "0")} · ${chapter.title.slice(0, 24)}`);
    const label = lines.length ? `<text class="edge-label" x="${middle.x}" y="${middle.y - (lines.length - 1) * 7 * state.canvasZoom}" text-anchor="middle">${lines.map((line, index) => `<tspan x="${middle.x}" dy="${index ? 15 * state.canvasZoom : 0}">${escapeHtml(line)}</tspan>`).join("")}</text>` : "";
    return `<path class="edge-hit${pending}" data-edge-id="${edge.id}" d="${path}"/><path class="edge-line line-${style}${selected}${pending}" data-edge-color="${color}" marker-end="url(#arrow-${color})" data-edge-id="${edge.id}" d="${path}"/>${label}`;
  }).join("");
  let preview = "";
  if (state.portDrag) {
    const source = positions.get(state.portDrag.sourceId)?.[state.portDrag.sourcePort];
    const target = state.portDrag.pointer;
    const targetPort = state.portDrag.targetPort || suggestedPreviewTargetPort(source, target);
    if (source && target) preview = `<path class="edge-preview" d="${connectorPath(source, target, state.portDrag.sourcePort, targetPort)}"/>`;
  }
  const markerColors = { blue: "#6f93c5", violet: "#7c3aed", green: "#0f9f78", amber: "#e59a28", rose: "#dc5670", slate: "#64748b" };
  const markers = Object.entries(markerColors).map(([name, value]) => `<marker id="arrow-${name}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="${value}"></path></marker>`).join("");
  $("#edgeLayer").innerHTML = `<defs>${markers}</defs>${paths}${preview}`;
}

function normalizedEdgePort(shape, port, role) {
  if (shape !== "hexagon") return port;
  if (port === "top") return role === "source" ? "top_right" : "top_left";
  if (port === "bottom") return role === "source" ? "bottom_right" : "bottom_left";
  return port;
}

function suggestedPreviewTargetPort(source, target) {
  if (!source || !target) return "left";
  const dx = target.x - source.x; const dy = target.y - source.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "left" : "right";
  return dy >= 0 ? "top" : "bottom";
}

function suggestedPortsBetweenNodes(sourceId, targetId) {
  const sourceElement = document.querySelector(`.story-node[data-node-id="${sourceId}"]`);
  const targetElement = document.querySelector(`.story-node[data-node-id="${targetId}"]`);
  if (!sourceElement || !targetElement) return { sourcePort: "right", targetPort: "left" };
  const source = sourceElement.getBoundingClientRect(); const target = targetElement.getBoundingClientRect();
  const dx = target.left + target.width / 2 - (source.left + source.width / 2);
  const dy = target.top + target.height / 2 - (source.top + source.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { sourcePort: "right", targetPort: "left" } : { sourcePort: "left", targetPort: "right" };
  return dy >= 0 ? { sourcePort: "bottom", targetPort: "top" } : { sourcePort: "top", targetPort: "bottom" };
}

function connectorPath(source, target, sourcePort, targetPort) {
  const vectors = {
    top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0],
    top_left: [-.5, -.866], top_right: [.5, -.866],
    bottom_right: [.5, .866], bottom_left: [-.5, .866],
  };
  const sourceVector = vectors[sourcePort] || vectors.right;
  const targetVector = vectors[targetPort] || vectors.left;
  const distance = Math.hypot(target.x - source.x, target.y - source.y);
  const bend = Math.max(48 * state.canvasZoom, Math.min(150 * state.canvasZoom, distance * .42));
  const c1 = { x: source.x + sourceVector[0] * bend, y: source.y + sourceVector[1] * bend };
  const c2 = { x: target.x + targetVector[0] * bend, y: target.y + targetVector[1] * bend };
  return `M ${source.x} ${source.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${target.x} ${target.y}`;
}

function selectChapter(chapterId) {
  const chapter = state.project?.chapters.find(item => item.id === chapterId);
  if (!chapter) return;
  setLinkedFocus("chapter", [chapterId]);
  if (isDetachedMapWindow()) return;
  if (state.activeChapterId !== chapterId) flushEditorHistory();
  if (state.collapsedVolumeIds.delete(chapter.volume_id)) {
    localStorage.setItem(`motu.collapsedVolumes.${state.project.id}`, JSON.stringify([...state.collapsedVolumeIds]));
  }
  state.activeChapterId = chapterId;
  localStorage.setItem("motu.activeChapterId", chapterId);
  renderChapters();
  renderEditor();
  renderSplitPane();
  switchView("write");
  if (!$("#findReplacePanel")?.hidden) requestAnimationFrame(() => refreshFindResults({ reset: true }));
}

function switchView(view) {
  if (isDetachedMapWindow()) view = "map";
  else if (view === "map" && state.mapDetached) {
    detachStoryMap();
    return;
  }
  if ($("#shortcutPanel")) setShortcutPanel(false);
  if ($("#typographyPanel")) setTypographyPanel(false);
  if ($("#backgroundPanel")) setBackgroundPanel(false);
  if (view === "map" && $("#findReplacePanel")) setFindReplacePanel(false);
  $$(".view-button").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  $$(".view-panel").forEach(panel => panel.classList.remove("active", "mobile-active"));
  const panel = view === "map" ? $("#mapView") : $("#writeView");
  panel.classList.add("active", "mobile-active");
  $(".chapter-panel").classList.remove("mobile-active");
  $$(".mobile-nav button").forEach(button => button.classList.toggle("active", button.dataset.mobile === view));
  if (view === "map") {
    $(".inspector").classList.add("hidden");
    requestAnimationFrame(renderMap);
  } else if (state.split.open) {
    requestAnimationFrame(() => setSplitPaneWidth(state.split.width));
  }
  renderStoryMaps();
  renderChapters();
}

function queueDocumentSave() {
  if (isDetachedMapWindow()) return;
  const document = activeDocument();
  if (!document) return;
  document.title = $("#chapterTitleInput").value.trim() || "未命名章节";
  document.content = editorToMarkdown();
  const pending = { document, title: document.title, content: document.content };
  state.pendingChapterSave = pending;
  $("#chapterWords").textContent = `${wordCount(document.content)} 字`;
  renderChapters();
  renderSplitPane();
  setSaveState("保存中", "saving");
  clearTimeout(state.chapterTimer);
  state.chapterTimer = setTimeout(() => {
    state.chapterTimer = null;
    if (state.pendingChapterSave === pending) state.pendingChapterSave = null;
    const request = persistPendingChapterSnapshot(pending);
    state.chapterSavePromise = request;
    request.finally(() => {
      if (state.chapterSavePromise === request) state.chapterSavePromise = null;
    }).catch(() => {});
  }, 650);
}

async function persistChapterSnapshot(pending) {
  try {
    const updated = await api(`/api/chapters/${pending.document.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: pending.title, content: pending.content }),
    });
    Object.assign(pending.document, updated);
    setSaveState("已同步", "saved");
    return updated;
  } catch (error) {
    setSaveState("保存失败", "error");
    toast(error.message);
    throw error;
  }
}

function persistPendingChapterSnapshot(pending) {
  return persistChapterSnapshot(pending).catch(error => {
    if (!state.pendingChapterSave) state.pendingChapterSave = pending;
    throw error;
  });
}

async function flushPendingProjectEdits() {
  if (state.chapterTimer !== null) {
    clearTimeout(state.chapterTimer);
    state.chapterTimer = null;
  }
  if (state.chapterSavePromise) await state.chapterSavePromise;
  const pendingChapter = state.pendingChapterSave;
  if (pendingChapter) {
    state.pendingChapterSave = null;
    const request = persistPendingChapterSnapshot(pendingChapter);
    state.chapterSavePromise = request;
    request.finally(() => {
      if (state.chapterSavePromise === request) state.chapterSavePromise = null;
    }).catch(() => {});
    await request;
  }

  if (state.nodeTimer !== null) {
    clearTimeout(state.nodeTimer);
    state.nodeTimer = null;
  }
  if (state.nodeSavePromise) {
    const saved = await state.nodeSavePromise;
    if (!saved) throw new Error("节点修改尚未保存，请检查服务器连接后重试");
  }
  const pendingNode = state.pendingNodeSave;
  if (pendingNode) {
    state.pendingNodeSave = null;
    const request = api(`/api/nodes/${pendingNode.node.id}`, {
      method: "PATCH",
      body: JSON.stringify(pendingNode.payload),
    }).then(updated => {
      Object.assign(pendingNode.node, updated);
      setSaveState("已同步", "saved");
      return updated;
    });
    state.nodeSavePromise = request;
    request.finally(() => {
      if (state.nodeSavePromise === request) state.nodeSavePromise = null;
    }).catch(() => {});
    let saved;
    try {
      saved = await request;
    } catch (error) {
      if (!state.pendingNodeSave) state.pendingNodeSave = pendingNode;
      throw error;
    }
    if (!saved) {
      if (!state.pendingNodeSave) state.pendingNodeSave = pendingNode;
      throw new Error("节点修改尚未保存，请检查服务器连接后重试");
    }
  }
  await Promise.all([...workspaceWrites]);
}

async function addChapterToVolume(volumeId) {
  if (!requireProject("新建章节")) return;
  const volume = state.project.volumes.find(item => item.id === volumeId);
  if (!volume) return;
  try {
    const volumeChapters = state.project.chapters.filter(chapter => chapter.volume_id === volumeId);
    const existingNumbers = volumeChapters
      .map(chapter => chapter.title.match(/^第\s*(\d+)\s*章(?:\s|$)/)?.[1])
      .filter(Boolean)
      .map(Number);
    const chapterNumber = Math.max(volumeChapters.length, ...existingNumbers, 0) + 1;
    const chapter = await api(`/api/projects/${state.project.id}/chapters`, {
      method: "POST",
      body: JSON.stringify({ title: currentLanguage() === "en-US" ? `Chapter ${chapterNumber}` : `第 ${chapterNumber} 章`, volume_id: volumeId }),
    });
    state.project.chapters.push(chapter);
    sortProjectChapters();
    state.chapterBulkMode = false;
    state.selectedChapterIds.clear();
    renderChapterOptions();
    selectChapter(chapter.id);
    $("#chapterTitleInput").select();
    toast(`已在“${volume.title}”中新建章节`);
  } catch (error) { toast(error.message); }
}

function showImportExportOverview() {
  $("#importExportDialogTitle").textContent = "导入 / 导出";
  $("#importExportOverview").hidden = false;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#storyMapExportPanel").hidden = true;
  $("#storyMapImportPanel").hidden = true;
  $("#projectPackageImportPanel").hidden = true;
  $("#backToImportExportButton").hidden = true;
}

function safeProjectFilename(title) {
  let stem = String(title || "leeroboer-project").trim()
    .replace(/\.(?:leeproj|json)$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  if (!stem) stem = "leeroboer-project";
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) stem = `_${stem}`;
  return `${stem}.leeproj`;
}

async function exportCurrentProjectPackage() {
  if (!requireProject("导出完整作品")) return;
  const button = $("#exportProjectPackageButton");
  button.disabled = true;
  const originalText = button.querySelector("strong").textContent;
  button.querySelector("strong").textContent = "正在导出…";
  try {
    await flushPendingProjectEdits();
    const blob = await apiBlob(`/api/projects/${state.project.id}/package`);
    downloadBlob(safeProjectFilename(state.project.title), blob);
    toast(`已导出完整作品“${state.project.title}”`);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.querySelector("strong").textContent = originalText;
  }
}

function openProjectPackageImportPanel() {
  if (!requireProject("导入完整作品")) return;
  state.pendingProjectPackage = null;
  state.projectPackageImportBusy = false;
  $("#projectPackageFile").value = "";
  $("#projectPackageTitle").value = "";
  renderProjectPackageImportSummary();
  $("#importExportDialogTitle").textContent = "导入完整作品";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#storyMapExportPanel").hidden = true;
  $("#storyMapImportPanel").hidden = true;
  $("#projectPackageImportPanel").hidden = false;
  $("#backToImportExportButton").hidden = false;
}

async function selectProjectPackageFile(file) {
  state.pendingProjectPackage = null;
  if (!file) { renderProjectPackageImportSummary(); return; }
  if (!/\.(?:leeproj|json)$/i.test(file.name)) {
    renderProjectPackageImportSummary("请选择 .leeproj 或 JSON 完整项目包");
    return;
  }
  if (file.size > 100 * 1024 * 1024) {
    renderProjectPackageImportSummary("完整项目包不能超过 100 MB");
    return;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, "");
    const data = JSON.parse(text);
    if (!data || data.format !== "lee-project" || data.version !== 1 || typeof data.title !== "string"
      || typeof data.description !== "string" || !Array.isArray(data.volumes) || !Array.isArray(data.chapters)
      || !Array.isArray(data.maps) || !Array.isArray(data.nodes) || !Array.isArray(data.edges) || !Array.isArray(data.notes)) {
      throw new Error("文件格式不受支持，请选择 leeroboer 导出的完整作品包");
    }
    if (data.volumes.length > 500 || data.chapters.length > 10000
      || data.maps.length > 100 || data.nodes.length > 50000 || data.edges.length > 100000 || data.notes.length > 100000) {
      throw new Error("项目包内容数量超出限制，请检查文件内容");
    }
    if (data.volumes.some(item => !item || typeof item.key !== "string" || typeof item.title !== "string")
      || data.chapters.some(item => !item || typeof item.key !== "string" || typeof item.title !== "string" || typeof item.content !== "string")
      || data.maps.some(item => !item || typeof item.key !== "string" || typeof item.title !== "string")
      || data.nodes.some(item => !item || typeof item.key !== "string" || typeof item.map_key !== "string" || typeof item.label !== "string")
      || data.edges.some(item => !item || typeof item.key !== "string" || typeof item.map_key !== "string" || typeof item.source_key !== "string" || typeof item.target_key !== "string")
      || data.notes.some(item => !item || typeof item.key !== "string" || typeof item.node_key !== "string" || typeof item.content !== "string")) {
      throw new Error("项目包中的卷、章节或地图数据结构不完整");
    }
    if (data.chapters.some(item => item.content.length > 50_000_000)
      || data.chapters.reduce((sum, item) => sum + item.content.length, 0)
        + data.notes.reduce((sum, item) => sum + item.content.length, 0) > 100_000_000) {
      throw new Error("项目包正文或便签总量超出支持范围");
    }
    state.pendingProjectPackage = data;
    $("#projectPackageTitle").value = data.title.slice(0, 120);
    renderProjectPackageImportSummary();
  } catch (error) {
    renderProjectPackageImportSummary(error instanceof SyntaxError ? "无法解析该文件：请检查 JSON 格式" : error.message);
  }
}

function renderProjectPackageImportSummary(error = "") {
  const summary = $("#projectPackageImportSummary");
  const button = $("#confirmProjectPackageImportButton");
  const data = state.pendingProjectPackage;
  const title = $("#projectPackageTitle").value.trim();
  const validationError = error || (data && !title ? "请输入导入后作品名称" : "");
  summary.classList.toggle("error", Boolean(validationError));
  summary.textContent = validationError || (data
    ? `已读取“${data.title}” · ${data.volumes.length} 卷 · ${data.chapters.length} 章 · ${data.maps.length} 张地图 · ${data.nodes.length} 个节点 · ${data.edges.length} 条连线 · ${data.notes.length} 条便签`
    : "尚未选择项目包");
  button.disabled = !data || Boolean(validationError) || state.projectPackageImportBusy;
  button.textContent = state.projectPackageImportBusy ? "正在导入新作品…" : "导入为新作品";
}

async function importProjectPackage() {
  const data = state.pendingProjectPackage;
  if (!data) return;
  const title = $("#projectPackageTitle").value.trim();
  if (!title) { toast("请输入导入后作品名称"); return; }
  state.projectPackageImportBusy = true;
  renderProjectPackageImportSummary();
  try {
    await flushPendingProjectEdits();
    const project = await api("/api/projects/import", {
      method: "POST",
      body: JSON.stringify({ ...data, title }),
    });
    state.projects = [project, ...state.projects.filter(item => item.id !== project.id)];
    $("#importExportDialog").close();
    await loadProject(project.id);
    toast(`已将“${project.title}”导入为新作品`);
  } catch (error) {
    toast(error.message);
  } finally {
    state.projectPackageImportBusy = false;
    renderProjectPackageImportSummary();
  }
}

function safeStoryMapFilename(title) {
  let stem = String(title || "故事地图").trim()
    .replace(/\.(?:leemap|json)$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  if (!stem) stem = "故事地图";
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) stem = `_${stem}`;
  return `${stem}.leemap`;
}

function openStoryMapPackageExportPanel() {
  if (!requireProject("导出故事地图")) return;
  state.selectedStoryMapExportIds = new Set();
  state.storyMapExportBusy = false;
  renderStoryMapPackageExportList();
  $("#importExportDialogTitle").textContent = "导出故事地图";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#storyMapExportPanel").hidden = false;
  $("#storyMapImportPanel").hidden = true;
  $("#backToImportExportButton").hidden = false;
}

function renderStoryMapPackageExportList() {
  const maps = state.project?.maps || [];
  const selectedIds = state.selectedStoryMapExportIds;
  const list = $("#storyMapExportList");
  const selectAll = $("#selectAllStoryMapExports");
  const summary = $("#storyMapExportSummary");
  const button = $("#confirmStoryMapExportButton");
  list.replaceChildren(...maps.map(storyMap => {
    const label = document.createElement("label");
    label.className = "chapter-txt-export-item";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.exportStoryMap = storyMap.id;
    checkbox.checked = selectedIds.has(storyMap.id);
    const title = document.createElement("span");
    title.textContent = storyMap.title;
    label.append(checkbox, title);
    return label;
  }));
  const selectedCount = selectedIds.size;
  summary.textContent = `已选择 ${selectedCount} 张地图`;
  selectAll.checked = maps.length > 0 && selectedCount === maps.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < maps.length;
  button.disabled = selectedCount === 0 || state.storyMapExportBusy;
  button.textContent = selectedCount > 1 ? `打包导出所选地图（${selectedCount}）` : "导出所选地图";
}

async function exportSelectedStoryMapPackages() {
  if (!requireProject("导出故事地图")) return;
  const selected = (state.project?.maps || []).filter(storyMap => state.selectedStoryMapExportIds.has(storyMap.id));
  if (!selected.length) { toast("请先选择要导出的故事地图"); return; }
  const button = $("#confirmStoryMapExportButton");
  state.storyMapExportBusy = true;
  renderStoryMapPackageExportList();
  button.textContent = selected.length > 1 ? "正在打包 ZIP…" : "正在导出地图…";
  try {
    if (selected.length === 1) {
      const storyMap = selected[0];
      const data = await api(`/api/projects/${state.project.id}/maps/${storyMap.id}/package`);
      const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json;charset=utf-8" });
      downloadBlob(safeStoryMapFilename(storyMap.title), blob);
      toast(`已导出地图“${storyMap.title}”`);
    } else {
      const blob = await apiBlob(`/api/projects/${state.project.id}/maps/export-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ map_ids: selected.map(storyMap => storyMap.id) }),
      });
      const filename = safeStoryMapFilename(`${state.project.title}-所选地图`).replace(/\.leemap$/i, ".zip");
      downloadBlob(filename, blob);
      toast(`已打包导出 ${selected.length} 张故事地图`);
    }
  } catch (error) {
    toast(error.message);
  } finally {
    state.storyMapExportBusy = false;
    renderStoryMapPackageExportList();
  }
}

function openStoryMapPackageImportPanel() {
  if (!requireProject("导入故事地图")) return;
  state.pendingStoryMapPackage = null;
  state.storyMapImportBusy = false;
  $("#storyMapImportMode").value = "new";
  $("#storyMapPackageFile").value = "";
  $("#storyMapImportTitle").value = "";
  renderStoryMapReplacementTargets();
  updateStoryMapImportMode();
  renderStoryMapImportSummary();
  $("#importExportDialogTitle").textContent = "导入故事地图";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#storyMapExportPanel").hidden = true;
  $("#storyMapImportPanel").hidden = false;
  $("#backToImportExportButton").hidden = false;
}

function renderStoryMapReplacementTargets() {
  const select = $("#storyMapReplacementTarget");
  const maps = state.project?.maps || [];
  select.replaceChildren(...maps.map(storyMap => {
    const option = document.createElement("option");
    option.value = storyMap.id;
    option.textContent = storyMap.title;
    return option;
  }));
  if (maps.some(storyMap => storyMap.id === state.activeMapId)) {
    select.value = state.activeMapId;
  }
}

function updateStoryMapImportMode() {
  const replacing = $("#storyMapImportMode").value === "replace";
  $("#storyMapReplacementTargetField").hidden = !replacing;
  $("#storyMapImportTitleField").hidden = replacing;
  $("#confirmStoryMapImportButton").textContent = state.storyMapImportBusy
    ? "正在处理地图…"
    : replacing ? "替换所选地图" : "导入为新地图";
  renderStoryMapImportSummary();
}

async function selectStoryMapPackageFile(file) {
  state.pendingStoryMapPackage = null;
  if (!file) { renderStoryMapImportSummary(); return; }
  if (!/\.(?:leemap|json)$/i.test(file.name)) {
    renderStoryMapImportSummary("请选择 .leemap 或 JSON 地图数据包");
    return;
  }
  if (file.size > 15 * 1024 * 1024) {
    renderStoryMapImportSummary("故事地图数据包不能超过 15 MB");
    return;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()).replace(/^\uFEFF/, "");
    const data = JSON.parse(text);
    if (!data || data.format !== "lee-story-map" || data.version !== 1 || typeof data.title !== "string"
      || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
      throw new Error("文件格式不受支持，请选择 leeroboer 导出的 .leemap 地图包");
    }
    if (data.nodes.some(node => !node || typeof node !== "object" || typeof node.key !== "string" || typeof node.label !== "string")
      || data.edges.some(edge => !edge || typeof edge !== "object" || typeof edge.source_key !== "string" || typeof edge.target_key !== "string")) {
      throw new Error("地图数据包的节点或连线结构不完整");
    }
    if (data.nodes.length > 5000 || data.edges.length > 10000) {
      throw new Error("地图数据包内容过多，节点上限 5000，连线上限 10000");
    }
    state.pendingStoryMapPackage = data;
    $("#storyMapImportTitle").value = data.title.slice(0, 120);
    renderStoryMapImportSummary();
  } catch (error) {
    renderStoryMapImportSummary(error instanceof SyntaxError ? "无法解析该文件：请检查 JSON 格式" : error.message);
  }
}

function renderStoryMapImportSummary(error = "") {
  const summary = $("#storyMapImportSummary");
  const button = $("#confirmStoryMapImportButton");
  const data = state.pendingStoryMapPackage;
  const title = $("#storyMapImportTitle").value.trim();
  const replacing = $("#storyMapImportMode").value === "replace";
  const targetMapId = $("#storyMapReplacementTarget").value;
  const invalidKeys = data && new Set(data.nodes.map(node => node.key)).size !== data.nodes.length;
  const linksValid = data && data.edges.every(edge => data.nodes.some(node => node.key === edge.source_key)
    && data.nodes.some(node => node.key === edge.target_key));
  const validationError = error || (data && !replacing && !title ? "请输入导入后地图名称" : "")
    || (invalidKeys ? "地图数据包中包含重复节点标识" : "")
    || (data && replacing && !targetMapId ? "请选择要替换的现有地图" : "")
    || (data && !linksValid ? "地图数据包中的连线引用了不存在的节点" : "");
  summary.classList.toggle("error", Boolean(validationError));
  summary.textContent = validationError || (data
    ? `已读取“${data.title}” · ${data.nodes.length} 个节点 · ${data.edges.length} 条连线 · ${data.nodes.reduce((total, node) => total + (node.notes?.length || 0), 0)} 条便签`
    : "尚未选择数据包");
  button.disabled = !data || Boolean(validationError) || state.storyMapImportBusy;
  button.textContent = state.storyMapImportBusy
    ? replacing ? "正在替换地图…" : "正在创建地图…"
    : replacing ? "替换所选地图" : "导入为新地图";
}

async function importStoryMapPackage() {
  const data = state.pendingStoryMapPackage;
  if (!state.project || !data) return;
  const replacing = $("#storyMapImportMode").value === "replace";
  const targetMapId = $("#storyMapReplacementTarget").value;
  const title = $("#storyMapImportTitle").value.trim();
  if (replacing && !targetMapId) { toast("请选择要替换的现有地图"); return; }
  if (!replacing && !title) { toast("请输入导入后地图名称"); return; }
  const targetMap = state.project.maps.find(storyMap => storyMap.id === targetMapId);
  if (replacing && !await confirmTransferAction(
    "确认替换故事地图？",
    `替换“${targetMap?.title || "所选地图"}”会移除该地图当前的节点、连线和便签，并导入数据包内容。此操作无法撤销。`,
    "确认替换",
  )) return;
  const button = $("#confirmStoryMapImportButton");
  state.storyMapImportBusy = true;
  renderStoryMapImportSummary();
  button.textContent = replacing ? "正在替换地图…" : "正在创建地图…";
  try {
    const endpoint = replacing
      ? `/api/projects/${state.project.id}/maps/${targetMapId}/import`
      : `/api/projects/${state.project.id}/maps/import`;
    const result = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({ ...data, title: replacing ? data.title : title }),
    });
    if (replacing) {
      const oldNodeIds = new Set(state.project.nodes.filter(node => node.map_id === result.map.id).map(node => node.id));
      state.project.nodes = state.project.nodes.filter(node => node.map_id !== result.map.id).concat(result.nodes);
      state.project.edges = state.project.edges.filter(edge => edge.map_id !== result.map.id).concat(result.edges);
      state.project.notes = state.project.notes.filter(note => !oldNodeIds.has(note.node_id)).concat(result.notes);
      const mapIndex = state.project.maps.findIndex(storyMap => storyMap.id === result.map.id);
      if (mapIndex >= 0) state.project.maps[mapIndex] = result.map;
      state.selectedNodeId = null;
      state.selectedNodeIds.clear();
      state.selectedEdgeId = null;
      state.selectedEdgeIds.clear();
    } else {
      state.project.maps.push(result.map);
      state.project.nodes.push(...result.nodes);
      state.project.edges.push(...result.edges);
      state.project.notes.push(...result.notes);
    }
    $("#importExportDialog").close();
    selectStoryMap(result.map.id);
    const unresolved = result.chapter_links.unresolved;
    const action = replacing ? "地图已替换" : "地图已导入";
    toast(unresolved
      ? `${action}；${unresolved} 个章节关联在当前作品中未匹配`
      : replacing ? `已替换地图“${result.map.title}”` : `已导入地图“${result.map.title}”`);
  } catch (error) {
    toast(error.message);
  } finally {
    state.storyMapImportBusy = false;
    renderStoryMapImportSummary();
  }
}

function openImportExportDialog() {
  if (!requireProject("导入/导出")) return;
  showImportExportOverview();
  $("#importExportDialog").showModal();
}

function confirmTransferAction(title, message, confirmLabel = "确认继续") {
  const dialog = $("#transferConfirmDialog");
  $("#transferConfirmTitle").textContent = title;
  $("#transferConfirmMessage").textContent = message;
  $("#acceptTransferConfirmButton").textContent = confirmLabel;
  dialog.returnValue = "";
  return new Promise(resolve => {
    const handleClose = () => resolve(dialog.returnValue === "confirm");
    dialog.addEventListener("close", handleClose, { once: true });
    dialog.showModal();
  });
}

function openTxtImportPanel() {
  if (!requireProject("导入 TXT 章节")) return;
  const volumeSelect = $("#importTxtVolume");
  volumeSelect.innerHTML = state.project.volumes
    .map(volume => `<option value="${volume.id}">${escapeHtml(volume.title)}</option>`)
    .join("");
  const activeVolumeId = state.project.chapters.find(chapter => chapter.id === state.activeChapterId)?.volume_id;
  volumeSelect.value = state.project.volumes.some(volume => volume.id === activeVolumeId)
    ? activeVolumeId
    : state.project.volumes[0]?.id || "";
  $("#importTxtMode").value = "new";
  renderTxtTargetChapterOptions(state.activeChapterId);
  $("#importTxtTargetChapterField").hidden = true;
  $("#importTxtModeHint").textContent = "文件内容将导入为目标卷中的新章节，按现有章节顺序自动编号。";
  $("#importTxtFiles").value = "";
  $("#importTxtEncoding").value = "utf-8";
  state.pendingTxtFiles = [];
  renderTxtImportFileSummary();
  $("#importExportDialogTitle").textContent = "导入 TXT 章节";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = false;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#backToImportExportButton").hidden = false;
}

function openMarkdownImportPanel() {
  if (!requireProject("导入 Markdown 章节")) return;
  const activeVolumeId = state.project.chapters.find(chapter => chapter.id === state.activeChapterId)?.volume_id;
  $("#markdownImportVolume").innerHTML = state.project.volumes
    .map(volume => `<option value="${volume.id}">${escapeHtml(volume.title)}</option>`)
    .join("");
  $("#markdownImportVolume").value = state.project.volumes.some(volume => volume.id === activeVolumeId)
    ? activeVolumeId
    : state.project.volumes[0]?.id || "";
  $("#markdownImportMode").value = "new";
  $("#markdownImportFiles").value = "";
  state.pendingMarkdownFiles = [];
  renderMarkdownImportSummary();
  $("#importExportDialogTitle").textContent = "导入 Markdown 章节";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = false;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#backToImportExportButton").hidden = false;
}

function openChapterMarkdownExportPanel() {
  if (!requireProject("导出 Markdown")) return;
  state.selectedMarkdownExportChapterIds = new Set();
  $("#chapterMarkdownExportMode").value = "combined";
  renderChapterMarkdownExportList();
  $("#importExportDialogTitle").textContent = "导出章节 Markdown";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = false;
  $("#backToImportExportButton").hidden = false;
}

function parseMarkdownChapterFile(name, content, size = 0) {
  const normalized = String(content || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let title = String(name || "").replace(/\.(?:md|markdown)$/i, "").split(/[\\/]/).pop().trim() || "未命名章节";
  const headingIndex = lines.findIndex(line => line.trim());
  const heading = headingIndex >= 0 ? lines[headingIndex].match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/) : null;
  if (heading) {
    title = heading[1].trim().slice(0, 120) || title;
    lines.splice(headingIndex, 1);
    while (lines.length && !lines[0].trim()) lines.shift();
  }
  return { name, title: title.slice(0, 120), content: lines.join("\n"), size, targetChapterId: "" };
}

async function selectMarkdownImportFiles(fileList) {
  const files = [...(fileList || [])];
  state.pendingMarkdownFiles = [];
  state.pendingMarkdownIsZip = false;
  if (!files.length) { renderMarkdownImportSummary(); return; }
  const zipFiles = files.filter(file => file.name.toLowerCase().endsWith(".zip"));
  if (zipFiles.length && (zipFiles.length !== 1 || files.length !== 1)) {
    renderMarkdownImportSummary("ZIP 压缩包请单独选择，不能与 Markdown 文件混选");
    return;
  }
  if (files.some(file => !/\.(?:md|markdown|zip)$/i.test(file.name))) {
    renderMarkdownImportSummary("请选择 .md、.markdown 文件或一个 .zip 压缩包");
    return;
  }
  if (files.length > 50) {
    renderMarkdownImportSummary("一次最多导入 50 个 Markdown 文件");
    return;
  }
  if (zipFiles.length) {
    const file = zipFiles[0];
    if (file.size > 12 * 1024 * 1024) {
      renderMarkdownImportSummary("ZIP 文件不能超过 12 MB");
      return;
    }
    renderMarkdownImportSummary("正在读取 ZIP 中的 Markdown 文件…");
    try {
      const archive = await api(`/api/projects/${state.project.id}/chapters/parse-markdown-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: await file.arrayBuffer(),
      });
      state.pendingMarkdownIsZip = true;
      state.pendingMarkdownFiles = archive.files.map(item => parseMarkdownChapterFile(item.name, item.content, item.size));
      renderMarkdownImportSummary();
    } catch (error) {
      renderMarkdownImportSummary(error.message);
    }
    return;
  }
  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  if (files.some(file => file.size > 6 * 1024 * 1024)) {
    renderMarkdownImportSummary("单个 Markdown 文件不能超过 6 MB");
    return;
  }
  if (totalBytes > 12 * 1024 * 1024) {
    renderMarkdownImportSummary("本次 Markdown 文件总大小不能超过 12 MB");
    return;
  }
  try {
    const decoded = await Promise.all(files.map(async file => {
      let content;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch (_) {
        throw new Error(`“${file.name}”不是有效的 UTF-8 Markdown 文件`);
      }
      return parseMarkdownChapterFile(file.name, content, file.size);
    }));
    state.pendingMarkdownFiles = decoded.sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true, sensitivity: "base" }));
    renderMarkdownImportSummary();
  } catch (error) {
    renderMarkdownImportSummary(error.message);
  }
}

function renderMarkdownImportSummary(error = "") {
  const fileList = $("#markdownImportFileList");
  const summary = $("#markdownImportSummary");
  const button = $("#confirmMarkdownImportButton");
  const files = state.pendingMarkdownFiles;
  const volumeId = $("#markdownImportVolume").value;
  const mode = $("#markdownImportMode").value;
  const allChapters = state.project?.chapters || [];
  const volumeChapters = mode === "replace"
    ? allChapters
    : allChapters.filter(chapter => chapter.volume_id === volumeId);
  $("#markdownImportVolumeField").hidden = mode === "replace";
  const usedTargets = new Set();
  const usedTitles = new Set(volumeChapters.map(chapter => chapter.title.normalize("NFKC").trim().toLocaleLowerCase("zh-CN")));
  let validationError = error;
  if (!validationError && files.length > 50) validationError = "一次最多导入 50 个 Markdown 文件";
  if (!validationError && files.some(file => file.content.length > 2_000_000)) validationError = "单个章节正文不能超过 200 万字符";
  if (!validationError && files.reduce((total, file) => total + file.content.length, 0) > 10_000_000) validationError = "Markdown 正文总量不能超过 1000 万字符";
  if (!validationError && mode === "replace" && files.length > volumeChapters.length) validationError = "当前作品中的现有章节不足以一一匹配，请改为新建章节";

  fileList.replaceChildren(...files.map((file, index) => {
    const item = document.createElement("li");
    item.className = "markdown-import-entry";
    const details = document.createElement("div");
    details.className = "markdown-import-entry-details";
    const name = document.createElement("span");
    name.textContent = file.name;
    const info = document.createElement("small");
    info.textContent = `章节标题：${file.title} · ${(file.size / 1024).toFixed(file.size >= 1024 * 1024 ? 0 : 1)} ${file.size >= 1024 * 1024 ? "MB" : "KB"}`;
    details.append(name, info);
    item.append(details);
    if (mode === "replace") {
      const target = document.createElement("select");
      target.dataset.markdownTarget = String(index);
      const targetOptions = volumeChapters.filter(chapter => !usedTargets.has(chapter.id) || chapter.id === file.targetChapterId);
      targetOptions.forEach(chapter => {
        const option = document.createElement("option");
        option.value = chapter.id;
        option.textContent = chapterOptionLabel(chapter);
        target.append(option);
      });
      let preferred = targetOptions.find(chapter => chapter.id === file.targetChapterId);
      if (!preferred) {
        const normalizedTitle = file.title.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
        preferred = targetOptions.find(chapter => chapter.title.normalize("NFKC").trim().toLocaleLowerCase("zh-CN") === normalizedTitle)
          || targetOptions.find(chapter => !usedTargets.has(chapter.id));
      }
      target.value = preferred?.id || "";
      file.targetChapterId = target.value;
      if (target.value) usedTargets.add(target.value);
      item.append(target);
    } else {
      const title = document.createElement("small");
      title.className = "markdown-import-chapter-title";
      title.textContent = `将新建：${file.title}${usedTitles.has(file.title.normalize("NFKC").trim().toLocaleLowerCase("zh-CN")) ? "（与已有章节同名）" : ""}`;
      item.append(title);
    }
    return item;
  }));

  if (!validationError && mode === "replace" && files.some(file => !file.targetChapterId)) {
    validationError = "请为每个 Markdown 文件选择不同的目标章节";
  }
  if (!validationError && mode === "replace" && new Set(files.map(file => file.targetChapterId)).size !== files.length) {
    validationError = "每个文件必须对应不同的目标章节";
  }
  summary.classList.toggle("error", Boolean(validationError));
  const action = mode === "replace" ? "替换正文" : "新建章节";
  summary.textContent = validationError || (files.length
    ? `${state.pendingMarkdownIsZip ? "ZIP 中" : "已选"} ${files.length} 个 Markdown 文件 · ${(files.reduce((total, file) => total + file.size, 0) / 1024).toFixed(1)} KB · 将${action}`
    : "尚未选择文件");
  button.textContent = mode === "replace" ? "替换所选章节正文" : "导入为新章节";
  button.disabled = !files.length || Boolean(validationError) || state.markdownImportBusy || (mode === "new" && !volumeId);
}

async function importMarkdownFiles() {
  if (!state.project || !state.pendingMarkdownFiles.length) return;
  const files = state.pendingMarkdownFiles;
  const mode = $("#markdownImportMode").value;
  const volumeId = $("#markdownImportVolume").value;
  const volume = state.project.volumes.find(item => item.id === volumeId);
  if (mode === "new" && !volume) { toast("请选择要导入到的故事卷"); return; }
  if (mode === "replace" && !await confirmTransferAction(
    "确认替换章节正文？",
    `将用 ${files.length} 个 Markdown 文件分别替换所选章节的全部正文，章节标题和故事地图关联会保留。`,
    "确认替换",
  )) return;
  const button = $("#confirmMarkdownImportButton");
  state.markdownImportBusy = true;
  renderMarkdownImportSummary();
  button.textContent = mode === "replace" ? "正在替换章节正文…" : "正在导入 Markdown…";
  try {
    const payloadFiles = files.map(file => ({
      title: file.title,
      content: file.content,
      ...(mode === "replace" ? { target_chapter_id: file.targetChapterId } : {}),
    }));
    if (mode === "replace" && files.some(file => file.targetChapterId === state.activeChapterId)) {
      clearTimeout(state.chapterTimer);
      state.chapterTimer = null;
    }
    const result = await api(`/api/projects/${state.project.id}/chapters/import-markdown`, {
      method: "POST",
      body: JSON.stringify({ volume_id: mode === "new" ? volumeId : null, mode, files: payloadFiles }),
    });
    if (mode === "replace") {
      result.chapters.forEach(updated => {
        const current = state.project.chapters.find(chapter => chapter.id === updated.id);
        if (current) Object.assign(current, updated);
        if (updated.id === state.activeChapterId) {
          state.editorHistories.set(updated.id, { entries: [chapterSnapshot(updated)], index: 0 });
        }
      });
      updateHistoryButtons();
    } else {
      state.project.chapters.push(...result.chapters);
      sortProjectChapters();
    }
    state.chapterBulkMode = false;
    state.selectedChapterIds.clear();
    $("#importExportDialog").close();
    renderChapters();
    renderChapterOptions();
    if (mode === "new") selectChapter(result.chapters[0].id);
    else if (result.chapters.some(chapter => chapter.id === state.activeChapterId)) renderEditor();
    renderSplitPane();
    toast(mode === "replace"
      ? `已用 ${result.chapters.length} 个 Markdown 文件替换章节正文`
      : `已将 ${result.chapters.length} 个 Markdown 文件导入“${volume.title}”`);
  } catch (error) {
    toast(error.message);
  } finally {
    state.markdownImportBusy = false;
    renderMarkdownImportSummary();
  }
}

function openChapterTxtExportPanel() {
  if (!requireProject("导出章节")) return;
  state.selectedTxtExportChapterIds = new Set();
  $("#chapterTxtExportMode").value = "combined";
  renderChapterTxtExportList();
  $("#importExportDialogTitle").textContent = "导出章节 TXT";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = true;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = false;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#backToImportExportButton").hidden = false;
}

function renderChapterTxtExportList() {
  const list = $("#chapterTxtExportList");
  const selectAll = $("#selectAllTxtExportChapters");
  const summary = $("#chapterTxtExportSummary");
  const exportButton = $("#confirmChapterTxtExportButton");
  const exportModeField = $("#chapterTxtExportModeField");
  const selectedIds = state.selectedTxtExportChapterIds;
  const chapters = state.project?.chapters || [];
  const volumes = state.project?.volumes || [];
  list.replaceChildren(...volumes.map(volume => {
    const volumeChapters = chapters.filter(chapter => chapter.volume_id === volume.id);
    if (!volumeChapters.length) return null;
    const group = document.createElement("section");
    group.className = "chapter-txt-export-volume";
    const heading = document.createElement("label");
    heading.className = "chapter-txt-export-volume-heading";
    const volumeCheckbox = document.createElement("input");
    volumeCheckbox.type = "checkbox";
    volumeCheckbox.dataset.exportVolume = volume.id;
    const volumeSelectedCount = volumeChapters.filter(chapter => selectedIds.has(chapter.id)).length;
    volumeCheckbox.checked = volumeSelectedCount === volumeChapters.length;
    volumeCheckbox.indeterminate = volumeSelectedCount > 0 && volumeSelectedCount < volumeChapters.length;
    const volumeName = document.createElement("strong");
    volumeName.textContent = volume.title;
    const volumeCount = document.createElement("small");
    volumeCount.textContent = `${volumeChapters.length} 章`;
    heading.append(volumeCheckbox, volumeName, volumeCount);
    const chapterList = document.createElement("div");
    chapterList.className = "chapter-txt-export-items";
    volumeChapters.forEach(chapter => {
      const label = document.createElement("label");
      label.className = "chapter-txt-export-item";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.exportChapter = chapter.id;
      checkbox.checked = selectedIds.has(chapter.id);
      const title = document.createElement("span");
      title.textContent = chapterOptionLabel(chapter);
      label.append(checkbox, title);
      chapterList.append(label);
    });
    group.append(heading, chapterList);
    return group;
  }).filter(Boolean));
  const selectedCount = selectedIds.size;
  summary.textContent = `已选择 ${selectedCount} 个章节`;
  selectAll.checked = chapters.length > 0 && selectedCount === chapters.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < chapters.length;
  exportButton.disabled = selectedCount === 0;
  exportModeField.hidden = selectedCount < 2;
  exportButton.textContent = selectedCount > 1 ? `导出所选章节（${selectedCount}）` : "导出所选章节";
}

function renderChapterMarkdownExportList() {
  const list = $("#chapterMarkdownExportList");
  const selectAll = $("#selectAllMarkdownExportChapters");
  const summary = $("#chapterMarkdownExportSummary");
  const exportButton = $("#confirmChapterMarkdownExportButton");
  const modeField = $("#chapterMarkdownExportModeField");
  const selectedIds = state.selectedMarkdownExportChapterIds;
  const chapters = state.project?.chapters || [];
  const volumes = state.project?.volumes || [];
  list.replaceChildren(...volumes.map(volume => {
    const volumeChapters = chapters.filter(chapter => chapter.volume_id === volume.id);
    if (!volumeChapters.length) return null;
    const group = document.createElement("section");
    group.className = "chapter-txt-export-volume";
    const heading = document.createElement("label");
    heading.className = "chapter-txt-export-volume-heading";
    const volumeCheckbox = document.createElement("input");
    volumeCheckbox.type = "checkbox";
    volumeCheckbox.dataset.markdownExportVolume = volume.id;
    const selectedCount = volumeChapters.filter(chapter => selectedIds.has(chapter.id)).length;
    volumeCheckbox.checked = selectedCount === volumeChapters.length;
    volumeCheckbox.indeterminate = selectedCount > 0 && selectedCount < volumeChapters.length;
    const volumeName = document.createElement("strong");
    volumeName.textContent = volume.title;
    const volumeCount = document.createElement("small");
    volumeCount.textContent = `${volumeChapters.length} 章`;
    heading.append(volumeCheckbox, volumeName, volumeCount);
    const chapterList = document.createElement("div");
    chapterList.className = "chapter-txt-export-items";
    volumeChapters.forEach(chapter => {
      const label = document.createElement("label");
      label.className = "chapter-txt-export-item";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.markdownExportChapter = chapter.id;
      checkbox.checked = selectedIds.has(chapter.id);
      const title = document.createElement("span");
      title.textContent = chapterOptionLabel(chapter);
      label.append(checkbox, title);
      chapterList.append(label);
    });
    group.append(heading, chapterList);
    return group;
  }).filter(Boolean));
  const selectedCount = selectedIds.size;
  summary.textContent = `已选择 ${selectedCount} 个章节`;
  selectAll.checked = chapters.length > 0 && selectedCount === chapters.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < chapters.length;
  exportButton.disabled = selectedCount === 0;
  modeField.hidden = selectedCount < 2;
  exportButton.textContent = selectedCount > 1 ? `导出所选章节（${selectedCount}）` : "导出所选章节";
}

function markdownDocumentForChapter(chapter) {
  const body = String(chapter.content || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  return body ? `# ${chapter.title}\n\n${body}\n` : `# ${chapter.title}\n`;
}

async function exportSelectedChapterMarkdown() {
  if (!requireProject("导出 Markdown")) return;
  const selected = state.project.chapters
    .filter(chapter => state.selectedMarkdownExportChapterIds.has(chapter.id))
    .map(chapterSnapshotForExport);
  if (!selected.length) { toast("请先选择要导出的章节"); return; }
  if (selected.length === 1) {
    downloadMarkdownFile(selected[0].title, markdownDocumentForChapter(selected[0]));
    toast(`已导出章节“${selected[0].title}” Markdown`);
    return;
  }
  const mode = $("#chapterMarkdownExportMode").value;
  if (mode === "separate") {
    const volumeTitles = new Map(state.project.volumes.map(volume => [volume.id, volume.title]));
    const usedFilenames = new Set();
    selected.forEach(chapter => {
      const base = safeMarkdownFilename(`${volumeTitles.get(chapter.volume_id) || state.project.title}-${chapter.title}`);
      const extension = ".md";
      let filename = base;
      let suffix = 2;
      while (usedFilenames.has(filename.toLocaleLowerCase("zh-CN"))) {
        filename = `${base.slice(0, -extension.length)} (${suffix})${extension}`;
        suffix += 1;
      }
      usedFilenames.add(filename.toLocaleLowerCase("zh-CN"));
      downloadBlob(filename, new Blob([markdownDocumentForChapter(chapter)], { type: "text/markdown;charset=utf-8" }));
    });
    toast(`已分别导出 ${selected.length} 个 Markdown 文件`);
    return;
  }
  if (mode === "zip") {
    const button = $("#confirmChapterMarkdownExportButton");
    button.disabled = true;
    button.textContent = "正在打包 ZIP…";
    try {
      const volumeTitles = new Map(state.project.volumes.map(volume => [volume.id, volume.title]));
      const blob = await apiBlob(`/api/projects/${state.project.id}/chapters/export-markdown-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files: selected.map(chapter => ({
          title: chapter.title,
          volume_title: volumeTitles.get(chapter.volume_id) || "未分类",
          content: chapter.content || "",
        })) }),
      });
      downloadBlob(safeTxtFilename(`${state.project.title}-选中章节`).replace(/\.txt$/i, ".zip"), blob);
      toast(`已打包导出 ${selected.length} 个章节 Markdown`);
    } catch (error) {
      toast(error.message);
    } finally {
      renderChapterMarkdownExportList();
    }
    return;
  }
  const volumeTitles = new Map(state.project.volumes.map(volume => [volume.id, volume.title]));
  const volumeOrder = new Map(state.project.volumes.map((volume, index) => [volume.id, index]));
  selected.sort((left, right) => {
    const volumeDifference = (volumeOrder.get(left.volume_id) ?? Number.MAX_SAFE_INTEGER)
      - (volumeOrder.get(right.volume_id) ?? Number.MAX_SAFE_INTEGER);
    return volumeDifference || left.position - right.position;
  });
  const blocks = [];
  state.project.volumes.forEach(volume => {
    const chapters = selected.filter(chapter => chapter.volume_id === volume.id);
    if (!chapters.length) return;
    blocks.push(`# ${volume.title}\n\n${chapters.map(chapter =>
      `## ${chapter.title}\n\n${String(chapter.content || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim()}`.trimEnd(),
    ).join("\n\n")}`);
  });
  downloadMarkdownFile(`${state.project.title}-选中章节`, `${blocks.join("\n\n")}\n`);
  toast(`已合并导出 ${selected.length} 个章节 Markdown`);
}

function exportSelectedChapterTxt() {
  if (!requireProject("导出章节")) return;
  const selected = state.project.chapters
    .filter(chapter => state.selectedTxtExportChapterIds.has(chapter.id))
    .map(chapterSnapshotForExport);
  if (!selected.length) { toast("请先选择要导出的章节"); return; }
  if (selected.length === 1) {
    const chapter = selected[0];
    const content = markdownToReadableText(chapter.content);
    downloadTxtFile(chapter.title, `${chapter.title}\n\n${content}`);
    toast(`已导出章节“${chapter.title}”`);
    return;
  }
  if ($("#chapterTxtExportMode").value === "separate") {
    const volumeTitles = new Map(state.project.volumes.map(volume => [volume.id, volume.title]));
    selected.forEach(chapter => {
      const filename = `${volumeTitles.get(chapter.volume_id) || state.project.title}-${chapter.title}`;
      const content = markdownToReadableText(chapter.content);
      downloadTxtFile(filename, `${chapter.title}\n\n${content}`);
    });
    toast(`已分别导出 ${selected.length} 个章节 TXT`);
    return;
  }
  const volumeOrder = new Map(state.project.volumes.map((volume, index) => [volume.id, index]));
  selected.sort((left, right) => {
    const volumeDifference = (volumeOrder.get(left.volume_id) ?? Number.MAX_SAFE_INTEGER)
      - (volumeOrder.get(right.volume_id) ?? Number.MAX_SAFE_INTEGER);
    return volumeDifference || left.position - right.position;
  });
  const blocks = [];
  state.project.volumes.forEach(volume => {
    const volumeChapters = selected.filter(chapter => chapter.volume_id === volume.id);
    if (!volumeChapters.length) return;
    blocks.push(`【卷】${volume.title}\n\n${volumeChapters.map(chapter =>
      `【章节】${chapter.title}\n\n${markdownToReadableText(chapter.content)}`.trimEnd(),
    ).join("\n\n")}`);
  });
  downloadTxtFile(`${state.project.title}-选中章节`, `【作品】${state.project.title}\n\n${blocks.join("\n\n")}`);
  toast(`已合并导出 ${selected.length} 个章节`);
}

function renderTxtTargetChapterOptions(preferredChapterId = $("#importTxtTargetChapter")?.value) {
  const volumeId = $("#importTxtVolume").value;
  const chapters = state.project?.chapters.filter(chapter => chapter.volume_id === volumeId) || [];
  const select = $("#importTxtTargetChapter");
  select.innerHTML = chapters.map(chapter => `<option value="${chapter.id}">${escapeHtml(chapterOptionLabel(chapter))}</option>`).join("");
  if (chapters.some(chapter => chapter.id === preferredChapterId)) select.value = preferredChapterId;
  else {
    const activeChapter = chapters.find(chapter => chapter.id === state.activeChapterId);
    select.value = activeChapter?.id || chapters[0]?.id || "";
  }
  if (chapters.length && select.value) return;
  $("#importTxtMode").value = "new";
  $("#importTxtTargetChapterField").hidden = true;
  $("#importTxtModeHint").textContent = "目标故事卷中还没有章节，请选择“新建章节”导入内容。";
}

function renderTxtImportFileSummary() {
  const files = state.pendingTxtFiles;
  const fileList = $("#importTxtFileList");
  const summary = $("#importTxtSummary");
  const importButton = $("#confirmImportTxtButton");
  const mode = $("#importTxtMode").value;
  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  let error = "";
  if (files.length > 50) error = "一次最多导入 50 个 TXT 文件";
  else if (files.some(file => file.size > 5 * 1024 * 1024)) error = "单个文件不能超过 5 MB";
  else if (totalBytes > 10 * 1024 * 1024) error = "本次文件总大小不能超过 10 MB，请分批导入";
  else if (files.some(file => !file.name.toLowerCase().endsWith(".txt"))) error = "请选择 .txt 文本文件";
  else if (mode === "existing" && files.length > 0 && files.length !== 1) error = "替换已有章节时，请只选择一个 TXT 文件";

  fileList.replaceChildren(...files.map(file => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    const size = document.createElement("span");
    name.textContent = file.name;
    size.textContent = `${(file.size / 1024).toFixed(file.size >= 1024 * 1024 ? 0 : 1)} ${file.size >= 1024 * 1024 ? "MB" : "KB"}`;
    item.append(name, size);
    return item;
  }));
  summary.classList.toggle("error", Boolean(error));
  const volumeId = $("#importTxtVolume").value;
  const targetChapter = state.project?.chapters.find(chapter => chapter.id === $("#importTxtTargetChapter").value);
  const firstNumber = volumeId && state.project ? nextChapterNumberInVolume(volumeId) : 1;
  const targetDescription = mode === "existing"
    ? `将替换“${targetChapter?.title || "所选章节"}”的正文`
    : files.length === 1
      ? `将新建第 ${firstNumber} 章`
      : `将新建第 ${firstNumber}–${firstNumber + files.length - 1} 章`;
  summary.textContent = error || (files.length
    ? `已选 ${files.length} 个文件 · ${(totalBytes / 1024).toFixed(1)} KB · ${targetDescription}`
    : "尚未选择文件");
  importButton.textContent = mode === "existing" ? "替换章节正文" : "导入为新章节";
  importButton.disabled = !files.length || Boolean(error) || !$("#importTxtVolume").value
    || (mode === "existing" && !$("#importTxtTargetChapter").value);
}

function nextChapterNumberInVolume(volumeId) {
  const volumeChapters = state.project.chapters.filter(chapter => chapter.volume_id === volumeId);
  const existingNumbers = volumeChapters
    .map(chapter => chapter.title.match(/^第\s*(\d+)\s*章(?:\s|$)/)?.[1])
    .filter(Boolean)
    .map(Number);
  return Math.max(volumeChapters.length, ...existingNumbers, 0) + 1;
}

async function importTxtFiles() {
  if (!state.project) return;
  const files = [...state.pendingTxtFiles].sort((left, right) => left.name.localeCompare(right.name, "zh-CN", { numeric: true, sensitivity: "base" }));
  if (!files.length) return;
  const mode = $("#importTxtMode").value;
  const volumeId = $("#importTxtVolume").value;
  const volume = state.project.volumes.find(item => item.id === volumeId);
  if (!volume) { toast("请选择要导入到的故事卷"); return; }
  const targetChapter = mode === "existing"
    ? state.project.chapters.find(chapter => chapter.id === $("#importTxtTargetChapter").value && chapter.volume_id === volumeId)
    : null;
  if (mode === "existing" && !targetChapter) { toast("请选择要替换正文的章节"); return; }
  if (mode === "existing" && files.length !== 1) { toast("替换已有章节时，请只选择一个 TXT 文件"); return; }
  const button = $("#confirmImportTxtButton");
  const encoding = $("#importTxtEncoding").value;
  button.disabled = true;
  button.textContent = "正在读取并导入…";
  try {
    const decodedFiles = await Promise.all(files.map(async file => {
      const buffer = await file.arrayBuffer();
      let content;
      try {
        content = new TextDecoder(encoding, { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
      } catch (_) {
        throw new Error(`“${file.name}”无法按 ${encoding.toUpperCase()} 解码，请检查文件编码后重试`);
      }
      return { file, content: plainTextToMarkdown(stripRepeatedExportTitle(content, file.name)) };
    }));
    if (decodedFiles.some(item => item.content.length > 2_000_000)) {
      throw new Error("单个 TXT 正文不能超过 200 万字符，请拆分文件后重试");
    }
    if (decodedFiles.reduce((total, item) => total + item.content.length, 0) > 10_000_000) {
      throw new Error("本次 TXT 正文总量不能超过 1000 万字符，请分批导入");
    }
    if (mode === "existing") {
      if (!await confirmTransferAction(
        "确认替换章节正文？",
        `将用“${files[0].name}”替换“${targetChapter.title}”的全部正文，章节标题和故事地图关联会保留。`,
        "确认替换",
      )) return;
      if (targetChapter.id === state.activeChapterId) {
        clearTimeout(state.chapterTimer);
        state.chapterTimer = null;
      }
      const updated = await api(`/api/chapters/${targetChapter.id}`, {
        method: "PATCH",
        body: JSON.stringify({ content: decodedFiles[0].content }),
      });
      Object.assign(targetChapter, updated);
      if (targetChapter.id === state.activeChapterId) {
        state.editorHistories.set(targetChapter.id, { entries: [chapterSnapshot(targetChapter)], index: 0 });
        updateHistoryButtons();
      }
      state.chapterBulkMode = false;
      state.selectedChapterIds.clear();
      $("#importExportDialog").close();
      renderChapters();
      renderChapterOptions();
      selectChapter(targetChapter.id);
      toast(`已将 TXT 内容写入“${targetChapter.title}”（原章节标题已保留）`);
      return;
    }
    const firstNumber = nextChapterNumberInVolume(volumeId);
    const importedFiles = decodedFiles.map((item, index) => ({
      title: `第 ${firstNumber + index} 章`,
      content: item.content,
    }));
    const result = await api(`/api/projects/${state.project.id}/chapters/import-text`, {
      method: "POST",
      body: JSON.stringify({ volume_id: volumeId, files: importedFiles }),
    });
    state.project.chapters.push(...result.chapters);
    sortProjectChapters();
    state.chapterBulkMode = false;
    state.selectedChapterIds.clear();
    $("#importExportDialog").close();
    renderChapterOptions();
    selectChapter(result.chapters[0].id);
    toast(`已将 ${result.chapters.length} 个 TXT 文件导入“${volume.title}”`);
  } catch (error) {
    toast(error.message);
  } finally {
    button.textContent = $("#importTxtMode").value === "existing" ? "替换章节正文" : "导入为新章节";
    renderTxtImportFileSummary();
  }
}

function openFullBookImportPanel() {
  if (!requireProject("导入全书")) return;
  const activeVolumeId = state.project.chapters.find(chapter => chapter.id === state.activeChapterId)?.volume_id;
  $("#fullBookImportVolume").innerHTML = state.project.volumes
    .map(volume => `<option value="${volume.id}">${escapeHtml(volume.title)}</option>`)
    .join("");
  $("#fullBookImportVolume").value = state.project.volumes.some(volume => volume.id === activeVolumeId)
    ? activeVolumeId
    : state.project.volumes[0]?.id || "";
  $("#fullBookImportFile").value = "";
  $("#fullBookImportEncoding").value = "utf-8";
  state.pendingFullBookFile = null;
  state.pendingFullBookChapters = [];
  renderFullBookImportPreview();
  $("#importExportDialogTitle").textContent = "导入全书 TXT";
  $("#importExportOverview").hidden = true;
  $("#txtImportPanel").hidden = true;
  $("#fullBookImportPanel").hidden = false;
  $("#markdownImportPanel").hidden = true;
  $("#chapterTxtExportPanel").hidden = true;
  $("#chapterMarkdownExportPanel").hidden = true;
  $("#backToImportExportButton").hidden = false;
}

function renderFullBookImportPreview(error = "") {
  const preview = $("#fullBookChapterPreview");
  const summary = $("#fullBookImportSummary");
  const button = $("#confirmFullBookImportButton");
  preview.replaceChildren(...state.pendingFullBookChapters.slice(0, 20).map((chapter, index) => {
    const item = document.createElement("li");
    const title = document.createElement("span");
    const count = document.createElement("span");
    title.textContent = chapter.title || `第 ${index + 1} 章`;
    count.textContent = `${wordCount(chapter.content)} 字`;
    item.append(title, count);
    return item;
  }));
  if (state.pendingFullBookChapters.length > 20) {
    const more = document.createElement("li");
    more.textContent = `还有 ${state.pendingFullBookChapters.length - 20} 个章节…`;
    preview.append(more);
  }
  summary.classList.toggle("error", Boolean(error));
  summary.textContent = error || (state.pendingFullBookFile
    ? state.pendingFullBookChapters.length
      ? `识别到 ${state.pendingFullBookChapters.length} 个章节 · ${(state.pendingFullBookFile.size / 1024).toFixed(1)} KB`
      : "文件中没有识别到正文或章节内容"
    : "尚未选择文件");
  button.disabled = !state.pendingFullBookChapters.length || Boolean(error) || !$("#fullBookImportVolume").value;
}

async function selectFullBookImportFile(file) {
  state.pendingFullBookFile = file || null;
  state.pendingFullBookChapters = [];
  if (!file) { renderFullBookImportPreview(); return; }
  if (!file.name.toLowerCase().endsWith(".txt")) {
    renderFullBookImportPreview("请选择 .txt 文本文件");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    renderFullBookImportPreview("全书 TXT 文件不能超过 10 MB");
    return;
  }
  try {
    const content = new TextDecoder($("#fullBookImportEncoding").value, { fatal: true })
      .decode(await file.arrayBuffer())
      .replace(/^\uFEFF/, "");
    const bookTitle = file.name.replace(/\.txt$/i, "").replace(/-全书$/i, "");
    state.pendingFullBookChapters = parseFullBookTxt(content, {
      bookTitle,
      volumeNames: state.project.volumes.map(volume => volume.title),
    }).map((chapter, index) => ({
      title: chapter.title || `第 ${index + 1} 章`,
      content: plainTextToMarkdown(chapter.content),
    }));
    if (state.pendingFullBookChapters.length > 50) {
      state.pendingFullBookChapters = [];
      renderFullBookImportPreview("一次最多导入 50 个章节，请拆分文件后重试");
      return;
    }
    if (state.pendingFullBookChapters.some(chapter => chapter.content.length > 2_000_000)) {
      state.pendingFullBookChapters = [];
      renderFullBookImportPreview("单个章节正文不能超过 200 万字符，请拆分文件后重试");
      return;
    }
    if (state.pendingFullBookChapters.reduce((total, chapter) => total + chapter.content.length, 0) > 10_000_000) {
      state.pendingFullBookChapters = [];
      renderFullBookImportPreview("全书正文总量不能超过 1000 万字符");
      return;
    }
    if (!content.trim()) renderFullBookImportPreview("文件内容为空");
    else renderFullBookImportPreview();
  } catch (_) {
    renderFullBookImportPreview(`无法按 ${$("#fullBookImportEncoding").value.toUpperCase()} 解码，请检查文件编码后重试`);
  }
}

async function importFullBookTxt() {
  if (!state.project || !state.pendingFullBookChapters.length) return;
  const volumeId = $("#fullBookImportVolume").value;
  const volume = state.project.volumes.find(item => item.id === volumeId);
  if (!volume) { toast("请选择要导入到的故事卷"); return; }
  if (state.pendingFullBookChapters.length > 50) { toast("一次最多导入 50 个章节"); return; }
  const button = $("#confirmFullBookImportButton");
  button.disabled = true;
  button.textContent = "正在导入全书…";
  try {
    const firstNumber = nextChapterNumberInVolume(volumeId);
    const files = state.pendingFullBookChapters.map((chapter, index) => ({
      title: chapter.title || `第 ${firstNumber + index} 章`,
      content: chapter.content,
    }));
    const result = await api(`/api/projects/${state.project.id}/chapters/import-text`, {
      method: "POST",
      body: JSON.stringify({ volume_id: volumeId, files }),
    });
    state.project.chapters.push(...result.chapters);
    sortProjectChapters();
    state.chapterBulkMode = false;
    state.selectedChapterIds.clear();
    $("#importExportDialog").close();
    renderChapterOptions();
    selectChapter(result.chapters[0].id);
    toast(`已将全书拆分并导入 ${result.chapters.length} 个章节到“${volume.title}”`);
  } catch (error) {
    toast(error.message);
  } finally {
    button.textContent = "导入为新章节";
    renderFullBookImportPreview();
  }
}

function chapterSnapshotForExport(chapter) {
  if (chapter.id !== state.activeChapterId) return chapter;
  return {
    ...chapter,
    title: $("#chapterTitleInput").value.trim() || "未命名章节",
    content: editorToMarkdown(),
  };
}

function exportBookTxt() {
  if (!requireProject("导出全书")) return;
  const chapterSnapshots = state.project.chapters.map(chapterSnapshotForExport);
  if (!chapterSnapshots.length) { toast("当前作品没有可导出的章节"); return; }
  const volumeOrder = new Map(state.project.volumes.map((volume, index) => [volume.id, index]));
  chapterSnapshots.sort((left, right) => {
    const volumeDifference = (volumeOrder.get(left.volume_id) ?? Number.MAX_SAFE_INTEGER)
      - (volumeOrder.get(right.volume_id) ?? Number.MAX_SAFE_INTEGER);
    return volumeDifference || left.position - right.position;
  });
  const volumeBlocks = state.project.volumes.map(volume => {
    const chapters = chapterSnapshots.filter(chapter => chapter.volume_id === volume.id);
    if (!chapters.length) return "";
    const chapterBlocks = chapters.map(chapter => {
      const content = markdownToReadableText(chapter.content);
      return `【章节】${chapter.title}\n\n${content}`.trimEnd();
    });
    return `【卷】${volume.title}\n\n${chapterBlocks.join("\n\n")}`;
  }).filter(Boolean);
  const unassignedChapters = chapterSnapshots.filter(chapter => !volumeOrder.has(chapter.volume_id));
  if (unassignedChapters.length) {
    volumeBlocks.push(`【卷】未分类\n\n${unassignedChapters.map(chapter => `【章节】${chapter.title}\n\n${markdownToReadableText(chapter.content)}`.trimEnd()).join("\n\n")}`);
  }
  downloadTxtFile(`${state.project.title}-全书`, `【作品】${state.project.title}\n\n${volumeBlocks.join("\n\n")}`);
  toast(`已导出全书，共 ${chapterSnapshots.length} 个章节`);
}

function openNewVolumeDialog() {
  if (!requireProject("新建故事卷")) return;
  $("#newVolumeTitle").value = currentLanguage() === "en-US" ? `Volume ${state.project.volumes.length + 1}` : `第 ${state.project.volumes.length + 1} 卷`;
  $("#newVolumeDialog").showModal();
  requestAnimationFrame(() => {
    $("#newVolumeTitle").focus();
    $("#newVolumeTitle").select();
  });
}

async function saveNewVolume() {
  const title = $("#newVolumeTitle").value.trim();
  if (!title) { toast("故事卷名称不能为空"); $("#newVolumeTitle").focus(); return; }
  const button = $("#saveNewVolumeButton");
  button.disabled = true;
  try {
    const volume = await api(`/api/projects/${state.project.id}/volumes`, {
      method: "POST",
      body: JSON.stringify({ title }),
    });
    state.project.volumes.push(volume);
    $("#newVolumeDialog").close();
    renderChapters();
    toast(`“${volume.title}”已创建`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function openDeleteVolumeDialog(volumeId) {
  const volume = state.project?.volumes.find(item => item.id === volumeId);
  if (!volume) return;
  const chapters = state.project.chapters.filter(chapter => chapter.volume_id === volumeId);
  const target = state.project.volumes.find(item => item.id !== volumeId);
  state.pendingVolumeDeleteId = volumeId;
  $("#deleteVolumeSummary").textContent = t("deletion.itemSummary", { title: volume.title }, `将删除“${volume.title}”。`);
  $("#deleteVolumeDetails").textContent = chapters.length
    ? (target
      ? t(chapters.length === 1 ? "deletion.volumeMoveOne" : "deletion.volumeMoveMany", { count: chapters.length, title: target.title }, `其中 ${chapters.length} 个章节将移动到“${target.title}”，章节正文和故事地图链接会保留。`)
      : t(chapters.length === 1 ? "deletion.volumeUnassignedOne" : "deletion.volumeUnassignedMany", { count: chapters.length }, `其中 ${chapters.length} 个章节会保留为“未分卷”，章节正文和故事地图链接不会删除。`))
    : t("deletion.volumeEmpty", {}, "这个故事卷没有章节。");
  $("#deleteVolumeDialog").showModal();
}

async function deletePendingVolume() {
  const volumeId = state.pendingVolumeDeleteId;
  if (!volumeId) return;
  const button = $("#confirmDeleteVolumeButton");
  button.disabled = true;
  try {
    const result = await api(`/api/volumes/${volumeId}`, { method: "DELETE" });
    state.project.volumes = state.project.volumes.filter(volume => volume.id !== volumeId);
    state.collapsedVolumeIds.delete(volumeId);
    localStorage.setItem(`motu.collapsedVolumes.${state.project.id}`, JSON.stringify([...state.collapsedVolumeIds]));
    const destinationPositions = state.project.chapters
      .filter(chapter => chapter.volume_id === (result.target_volume_id || null))
      .map(chapter => chapter.position);
    let nextDestinationPosition = (destinationPositions.length ? Math.max(...destinationPositions) : -1) + 1;
    state.project.chapters.forEach(chapter => {
      if (chapter.volume_id === volumeId) {
        chapter.volume_id = result.target_volume_id || null;
        chapter.position = nextDestinationPosition++;
      }
    });
    sortProjectChapters();
    state.pendingVolumeDeleteId = null;
    $("#deleteVolumeDialog").close();
    renderChapters();
    renderChapterOptions();
    renderSplitPane();
    renderEditor();
    toast(result.moved_chapters
      ? (result.target_volume_id
        ? `故事卷已删除，${result.moved_chapters} 个章节已移动到其他卷`
        : `故事卷已删除，${result.moved_chapters} 个章节已保留为未分卷`)
      : "故事卷已删除");
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function openChapterRenameDialog(chapterId) {
  const chapter = state.project?.chapters.find(item => item.id === chapterId);
  if (!chapter || !requireProject("修改章节标题")) return;
  state.editingChapterId = chapter.id;
  $("#renameChapterInput").value = chapter.title;
  $("#renameChapterDialog").showModal();
  requestAnimationFrame(() => {
    $("#renameChapterInput").focus();
    $("#renameChapterInput").select();
  });
}

async function saveChapterRename() {
  const chapter = state.project?.chapters.find(item => item.id === state.editingChapterId);
  if (!chapter) return;
  const trimmedTitle = $("#renameChapterInput").value.trim();
  if (!trimmedTitle) { toast("章节标题不能为空"); $("#renameChapterInput").focus(); return; }
  if ([...trimmedTitle].length > 120) { toast("章节标题不能超过 120 个字符"); $("#renameChapterInput").focus(); return; }
  if (trimmedTitle === chapter.title) { $("#renameChapterDialog").close(); return; }
  const button = $("#saveChapterRenameButton");
  button.disabled = true;
  try {
    const updated = await api(`/api/chapters/${chapter.id}`, {
      method: "PATCH",
      body: JSON.stringify({ title: trimmedTitle }),
    });
    Object.assign(chapter, updated);
    if (chapter.id === state.activeChapterId) {
      clearTimeout(state.chapterTimer);
      $("#chapterTitleInput").value = chapter.title;
    }
    renderChapters();
    renderChapterOptions();
    renderSplitPane();
    renderMap();
    $("#renameChapterDialog").close();
    toast("章节标题已更新");
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function rememberActiveMapView() {
  if (!state.activeMapId || !state.canvasInitialized) return;
  state.mapViewStates.set(state.activeMapId, {
    camera: { ...state.camera },
    zoom: state.canvasZoom,
    anchor: state.canvasAnchor ? { ...state.canvasAnchor } : null,
    bounds: state.canvasBounds ? { ...state.canvasBounds } : null,
    initialized: state.canvasInitialized,
  });
}

function restoreMapView(mapId) {
  const saved = state.mapViewStates.get(mapId);
  state.camera = saved?.camera ? { ...saved.camera } : { x: 0, y: 0 };
  state.canvasZoom = Number.isFinite(saved?.zoom) ? Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, saved.zoom)) : 1;
  state.canvasAnchor = saved?.anchor ? { ...saved.anchor } : null;
  state.canvasBounds = saved?.bounds ? { ...saved.bounds } : null;
  state.canvasInitialized = Boolean(saved?.initialized);
}

function selectStoryMap(mapId, { openView = true } = {}) {
  if (!state.project?.maps.some(storyMap => storyMap.id === mapId)) return;
  if (state.activeMapId !== mapId) {
    rememberActiveMapView();
    state.activeMapId = mapId;
    localStorage.setItem(`motu.activeMapId.${state.project.id}`, mapId);
    restoreMapView(mapId);
    state.selectedNodeId = null; state.selectedNodeIds.clear();
    state.selectedEdgeId = null; state.selectedEdgeIds.clear();
    state.connectSourceId = null;
    $("#connectButton").classList.remove("active");
    $("#connectButton").innerHTML = '<span class="arrow-preview">→</span>箭头';
    $("#canvasContextMenu").hidden = true;
    $(".inspector").classList.add("hidden");
  }
  renderStoryMaps();
  renderMap();
  if (openView) switchView("map");
}

function openStoryMapDialog(mapId = null) {
  if (!requireProject(mapId ? "编辑故事地图" : "新建故事地图")) return;
  state.editingMapId = mapId;
  const storyMap = state.project?.maps.find(item => item.id === mapId);
  $("#storyMapDialogTitle").textContent = tr(storyMap ? "重命名故事地图" : "新建故事地图");
  $("#saveStoryMapButton").textContent = tr(storyMap ? "保存名称" : "创建地图");
  $("#storyMapNameInput").value = storyMap?.title || (currentLanguage() === "en-US" ? `Story Map ${(state.project.maps || []).length + 1}` : `故事地图 ${(state.project.maps || []).length + 1}`);
  $("#storyMapDialog").showModal();
  requestAnimationFrame(() => $("#storyMapNameInput").select());
}

async function saveStoryMap() {
  const title = $("#storyMapNameInput").value.trim();
  if (!title) { $("#storyMapNameInput").focus(); return; }
  const button = $("#saveStoryMapButton");
  button.disabled = true;
  try {
    if (state.editingMapId) {
      const updated = await api(`/api/maps/${state.editingMapId}`, { method: "PATCH", body: JSON.stringify({ title }) });
      Object.assign(state.project.maps.find(item => item.id === updated.id), updated);
      renderStoryMaps();
      toast("故事地图已重命名");
    } else {
      const created = await api(`/api/projects/${state.project.id}/maps`, { method: "POST", body: JSON.stringify({ title }) });
      state.project.maps.push(created);
      $("#storyMapDialog").close();
      selectStoryMap(created.id);
      toast("新故事地图已创建");
      return;
    }
    $("#storyMapDialog").close();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function openStoryMapDeleteDialog(mapId) {
  const storyMap = state.project?.maps.find(item => item.id === mapId);
  if (!storyMap) return;
  const nodes = state.project.nodes.filter(node => node.map_id === mapId);
  const nodeIds = new Set(nodes.map(node => node.id));
  const edges = state.project.edges.filter(edge => edge.map_id === mapId);
  const notes = state.project.notes.filter(note => nodeIds.has(note.node_id));
  state.pendingMapDeleteId = mapId;
  $("#storyMapDeleteSummary").textContent = `将删除“${storyMap.title}”。`;
  $("#storyMapDeleteDetails").textContent = `其中包含 ${nodes.length} 个节点、${edges.length} 条连接线和 ${notes.length} 条便签。`;
  $("#storyMapDeleteDialog").showModal();
}

async function deletePendingStoryMap() {
  const mapId = state.pendingMapDeleteId;
  if (!mapId) return;
  const button = $("#confirmStoryMapDeleteButton");
  button.disabled = true;
  try {
    await api(`/api/maps/${mapId}`, { method: "DELETE" });
    const deletedNodeIds = new Set(state.project.nodes.filter(node => node.map_id === mapId).map(node => node.id));
    state.project.maps = state.project.maps.filter(item => item.id !== mapId);
    state.project.nodes = state.project.nodes.filter(node => node.map_id !== mapId);
    state.project.edges = state.project.edges.filter(edge => edge.map_id !== mapId);
    state.project.notes = state.project.notes.filter(note => !deletedNodeIds.has(note.node_id));
    state.mapViewStates.delete(mapId);
    state.pendingMapDeleteId = null;
    $("#storyMapDeleteDialog").close();
    if (state.activeMapId === mapId) {
      state.activeMapId = state.project.maps[0]?.id || null;
      if (state.activeMapId) {
        localStorage.setItem(`motu.activeMapId.${state.project.id}`, state.activeMapId);
        restoreMapView(state.activeMapId);
      } else {
        localStorage.removeItem(`motu.activeMapId.${state.project.id}`);
      }
    }
    clearCanvasSelection();
    renderMap();
    renderLinkedNodes();
    toast("故事地图已删除，章节正文未受影响");
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

async function addNode(type = "plot", shape = "rounded", position = null) {
  if (!requireProject("添加故事节点")) return;
  if (!activeStoryMap()) {
    toast("请先新建故事地图");
    openStoryMapDialog();
    return;
  }
  const viewport = $("#mapViewport");
  ensureCanvasState();
  const center = canvasViewportPointToWorld(viewport.clientWidth / 2, viewport.clientHeight / 2);
  const x = position?.x ?? center.x - 84 + (Math.random() - .5) * 100;
  const y = position?.y ?? center.y - 50 + (Math.random() - .5) * 80;
  const shapeNames = {
    rectangle: "新流程", rounded: "新节点", diamond: "新判断", circle: "新节点",
    ellipse: "开始 / 结束", parallelogram: "输入 / 输出", hexagon: "新准备",
    document: "新文档", cylinder: "新数据",
  };
  const project = state.project;
  const projectId = project.id;
  const mapId = state.activeMapId;
  const temporaryId = `pending-node-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const timestamp = new Date().toISOString();
  const optimisticNode = {
    id: temporaryId,
    project_id: projectId,
    map_id: mapId,
    label: tr(shapeNames[shape] || "新节点"),
    note: "",
    node_type: type,
    shape,
    color: nodeTypeColors[type],
    x,
    y,
    chapter_id: null,
    created_at: timestamp,
    updated_at: timestamp,
    pending: true,
  };
  project.nodes.push(optimisticNode);
  state.selectedNodeId = temporaryId;
  state.selectedNodeIds = new Set([temporaryId]);
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  expandCanvasBoundsForNodes();
  renderMap();
  try {
    const node = await api(`/api/projects/${projectId}/nodes`, {
      method: "POST",
      body: JSON.stringify({
        label: optimisticNode.label,
        node_type: type,
        shape,
        color: optimisticNode.color,
        x,
        y,
        note: "",
        chapter_id: null,
        map_id: mapId,
      }),
    });
    const index = project.nodes.findIndex(item => item.id === temporaryId);
    if (index >= 0) project.nodes[index] = node;
    if (state.selectedNodeId === temporaryId) state.selectedNodeId = node.id;
    if (state.selectedNodeIds.has(temporaryId)) {
      state.selectedNodeIds.delete(temporaryId);
      state.selectedNodeIds.add(node.id);
    }
    if (state.project === project && state.activeMapId === mapId) renderMap();
  } catch (error) {
    project.nodes = project.nodes.filter(item => item.id !== temporaryId);
    if (state.selectedNodeId === temporaryId) state.selectedNodeId = null;
    state.selectedNodeIds.delete(temporaryId);
    if (state.project === project && state.activeMapId === mapId) renderMap();
    toast(error.message);
  }
}

function selectNodeForActions(nodeId) {
  state.selectedNodeId = nodeId;
  state.selectedNodeIds = new Set([nodeId]);
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  setLinkedFocus("nodes", [nodeId]);
  renderMap();
}

function notesForSelectedNode() {
  return state.project?.notes.filter(note => note.node_id === state.selectedNodeId) || [];
}

function renderNoteDialog(noteId = state.editingNoteId) {
  const notes = notesForSelectedNode();
  state.editingNoteId = notes.some(note => note.id === noteId) ? noteId : null;
  $("#noteList").innerHTML = notes.map(note => `<button class="note-list-item ${note.id === state.editingNoteId ? "active" : ""}" type="button" data-dialog-note-id="${note.id}"><span>${escapeHtml(note.content.replace(/\s+/g, " "))}</span><small>${note.locked ? "已锁定" : "悬停显示"}</small></button>`).join("");
  const note = notes.find(item => item.id === state.editingNoteId);
  $("#editingNoteId").value = note?.id || "";
  $("#noteContent").value = note?.content || "";
  $("#noteLocked").checked = Boolean(note?.locked);
  $("#deleteNoteButton").hidden = !note;
}

function openNoteDialog(noteId = null) {
  if (!state.selectedNodeId) return;
  renderNoteDialog(noteId);
  if (!$("#noteDialog").open) $("#noteDialog").showModal();
  requestAnimationFrame(() => $("#noteContent").focus());
}

async function saveCurrentNote() {
  const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
  const content = $("#noteContent").value.trim();
  if (!node || !content) { toast("请先填写便签内容"); return; }
  const payload = { content, locked: $("#noteLocked").checked };
  try {
    if (state.editingNoteId) {
      const updated = await api(`/api/notes/${state.editingNoteId}`, { method: "PATCH", body: JSON.stringify(payload) });
      Object.assign(state.project.notes.find(note => note.id === updated.id), updated);
    } else {
      const created = await api(`/api/nodes/${node.id}/notes`, { method: "POST", body: JSON.stringify(payload) });
      state.project.notes.push(created);
      state.editingNoteId = created.id;
    }
    renderMap();
    renderNoteDialog(state.editingNoteId);
    toast("便签已保存");
  } catch (error) { toast(error.message); }
}

async function deleteCurrentNote() {
  if (!state.editingNoteId) return;
  try {
    await api(`/api/notes/${state.editingNoteId}`, { method: "DELETE" });
    state.project.notes = state.project.notes.filter(note => note.id !== state.editingNoteId);
    state.editingNoteId = null;
    renderMap();
    renderNoteDialog();
    toast("便签已删除");
  } catch (error) { toast(error.message); }
}

function openChapterLinkDialog() {
  const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
  if (!node) return;
  $("#chapterLinkList").innerHTML = state.project.volumes.map(volume => {
    const chapters = state.project.chapters.filter(chapter => chapter.volume_id === volume.id);
    if (!chapters.length) return "";
    const options = chapters.map(chapter => (
      `<button class="chapter-link-option ${chapter.id === node.chapter_id ? "active" : ""}" type="button" data-link-chapter-id="${chapter.id}"><b>${String(chapterNumberInVolume(chapter)).padStart(2, "0")}</b><span>${escapeHtml(chapter.title)}</span></button>`
    )).join("");
    return `<section class="chapter-link-volume"><div class="chapter-link-volume-heading"><span>${escapeHtml(volume.title)}</span><small>${chapters.length} 章</small></div><div class="chapter-link-volume-options">${options}</div></section>`;
  }).join("");
  $("#unlinkChapterButton").hidden = !node.chapter_id;
  if (!$("#chapterLinkDialog").open) $("#chapterLinkDialog").showModal();
}

function startChapterLinkMode() {
  if (!state.selectedNodeId) return;
  if (isDetachedMapWindow()) { openChapterLinkDialog(); return; }
  state.chapterBulkMode = false;
  state.selectedChapterIds.clear();
  renderChapters();
  state.linkTargetNodeId = state.selectedNodeId;
  $(".chapter-panel").classList.add("link-target-mode");
  setStoryMapPickerDisabled(true);
  toast("请从左侧作品目录选择要链接的章节");
}

function setStoryMapPickerDisabled(disabled) {
  const storyMapSection = $(".story-map-list-section");
  storyMapSection.inert = disabled;
  storyMapSection.setAttribute("aria-disabled", String(disabled));
}

function cancelChapterLinkMode(showToast = true) {
  if (!state.linkTargetNodeId) return;
  state.linkTargetNodeId = null;
  $(".chapter-panel").classList.remove("link-target-mode");
  setStoryMapPickerDisabled(false);
  if (showToast) toast("已取消选择章节");
}

async function setNodeChapterLink(chapterId) {
  const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
  if (!node) return;
  try {
    const updated = await api(`/api/nodes/${node.id}`, { method: "PATCH", body: JSON.stringify({ chapter_id: chapterId }) });
    Object.assign(node, updated);
    cancelChapterLinkMode(false);
    renderMap();
    if ($("#chapterLinkDialog").open) $("#chapterLinkDialog").close();
    toast(chapterId ? t("mapWindow.linkEstablished", {}, "章节链接已建立；单击图形即可切换关联章节") : "章节链接已断开");
  } catch (error) { toast(error.message); }
}

function openInspector(nodeId) {
  const node = state.project?.nodes.find(item => item.id === nodeId);
  if (!node) return;
  state.selectedNodeId = nodeId;
  state.selectedNodeIds = new Set([nodeId]);
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  $("#nodeLabel")?.remove();
  setLinkedFocus("nodes", [nodeId]);
  $("#nodeType").value = node.node_type;
  $("#nodeChapter").value = node.chapter_id || "";
  let labelInput = document.createElement("label");
  labelInput.id = "nodeLabel";
  labelInput.innerHTML = `节点标题<input id="nodeLabelInput" maxlength="120" value="${escapeHtml(node.label)}" />`;
  $("#nodeType").closest("label").before(labelInput);
  $("#nodeLabelInput").addEventListener("input", queueNodeSave);
  $$(".color-picker button").forEach(button => button.classList.toggle("active", button.dataset.color === node.color));
  $("#jumpChapterButton").disabled = !node.chapter_id;
  $("#jumpChapterButton").textContent = "打开链接章节";
  $("#inspector")?.classList.remove("hidden");
  $(".inspector").classList.remove("hidden");
  renderMap();
}

function queueNodeSave(event) {
  const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
  if (!node) return;
  if (event?.target?.id === "nodeLabelInput") node.label = event.target.value || "未命名节点";
  if (event?.target?.id === "nodeType") node.node_type = event.target.value;
  if (event?.target?.id === "nodeChapter") node.chapter_id = event.target.value || null;
  renderMap();
  $("#jumpChapterButton").disabled = !node.chapter_id;
  const payload = { label: node.label, node_type: node.node_type, chapter_id: node.chapter_id, color: node.color };
  const pending = { node, payload };
  state.pendingNodeSave = pending;
  clearTimeout(state.nodeTimer);
  state.nodeTimer = setTimeout(() => {
    state.nodeTimer = null;
    if (state.pendingNodeSave === pending) state.pendingNodeSave = null;
    const request = saveNode(node, payload).then(saved => {
      if (!saved && !state.pendingNodeSave) state.pendingNodeSave = pending;
      return saved;
    });
    state.nodeSavePromise = request;
    request.finally(() => {
      if (state.nodeSavePromise === request) state.nodeSavePromise = null;
    }).catch(() => {});
  }, 450);
}

async function saveNode(node, payload) {
  try {
    const updated = await api(`/api/nodes/${node.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    Object.assign(node, updated); setSaveState("已同步", "saved");
    return true;
  } catch (error) { setSaveState("保存失败", "error"); toast(error.message); return false; }
}

function openNodeLinkedContent(node) {
  if (!node?.chapter_id) return;
  if (isDetachedMapWindow()) {
    selectNodeForActions(node.id);
    sendWorkspaceMessage("open-chapter", { chapterId: node.chapter_id });
    return;
  }
  $(".inspector").classList.add("hidden");
  selectChapter(node.chapter_id);
}

function focusNodeOnMap(nodeId) {
  const node = state.project?.nodes.find(item => item.id === nodeId);
  if (!node) return;
  if (state.mapDetached && !isDetachedMapWindow()) {
    detachStoryMap({}, { nodeId });
    return;
  }
  selectStoryMap(node.map_id, { openView: false });
  state.selectedNodeId = nodeId;
  state.selectedNodeIds = new Set([nodeId]);
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  setLinkedFocus("nodes", [nodeId]);
  switchView("map");
  requestAnimationFrame(() => {
    const size = nodeWorldSize(node);
    centerCanvasOnWorldPoint(node.x + size.width / 2, node.y + size.height / 2);
    const element = document.querySelector(`.story-node[data-node-id="${nodeId}"]`);
    if (!element) return;
    element.classList.add("focus-pulse");
    setTimeout(() => element.classList.remove("focus-pulse"), 1200);
  });
}

function focusEdgeOnMap(edgeId) {
  const edge = state.project?.edges.find(item => item.id === edgeId);
  if (!edge) return;
  selectStoryMap(edge.map_id, { openView: false });
  state.selectedNodeId = null;
  state.selectedNodeIds.clear();
  state.selectedEdgeId = edgeId;
  state.selectedEdgeIds = new Set([edgeId]);
  switchView("map");
  requestAnimationFrame(() => {
    const source = state.project.nodes.find(node => node.id === edge.source_id);
    const target = state.project.nodes.find(node => node.id === edge.target_id);
    if (source && target) {
      const sourceSize = nodeWorldSize(source); const targetSize = nodeWorldSize(target);
      centerCanvasOnWorldPoint(
        (source.x + sourceSize.width / 2 + target.x + targetSize.width / 2) / 2,
        (source.y + sourceSize.height / 2 + target.y + targetSize.height / 2) / 2,
      );
    } else renderEdges();
  });
}

async function createEdgeBetween(sourceId, targetId, sourcePort = "right", targetPort = "left") {
  if (sourceId === targetId) { toast("请选择另一个图形"); return null; }
  const project = state.project;
  if (!project) return null;
  const projectId = project.id;
  const sourceNode = project.nodes.find(node => node.id === sourceId);
  const targetNode = project.nodes.find(node => node.id === targetId);
  if (!sourceNode || !targetNode || sourceNode.map_id !== targetNode.map_id) {
    toast("无法连接不在同一故事地图中的图形");
    return null;
  }
  const mapId = sourceNode.map_id;
  const temporaryId = `pending-edge-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const optimisticEdge = {
    id: temporaryId,
    project_id: projectId,
    map_id: mapId,
    source_id: sourceId,
    target_id: targetId,
    label: "",
    chapter_id: null,
    line_style: "solid",
    color: "blue",
    source_port: sourcePort,
    target_port: targetPort,
    created_at: new Date().toISOString(),
    pending: true,
  };
  project.edges.push(optimisticEdge);
  state.selectedEdgeId = temporaryId;
  state.selectedEdgeIds = new Set([temporaryId]);
  state.selectedNodeId = null;
  state.selectedNodeIds.clear();
  renderEdges();
  try {
    const edge = await api(`/api/projects/${projectId}/edges`, {
      method: "POST",
      body: JSON.stringify({ source_id: sourceId, target_id: targetId, label: "", source_port: sourcePort, target_port: targetPort, line_style: "solid", color: "blue" }),
    });
    const index = project.edges.findIndex(item => item.id === temporaryId);
    if (index >= 0) project.edges[index] = edge;
    if (state.selectedEdgeId === temporaryId) state.selectedEdgeId = edge.id;
    if (state.selectedEdgeIds.has(temporaryId)) {
      state.selectedEdgeIds.delete(temporaryId);
      state.selectedEdgeIds.add(edge.id);
    }
    if (state.project === project && state.activeMapId === mapId) {
      renderEdges();
      renderMinimap();
    }
    toast("箭头已连接；点击或右键箭头可添加备注与章节");
    return edge;
  } catch (error) {
    project.edges = project.edges.filter(item => item.id !== temporaryId);
    if (state.selectedEdgeId === temporaryId) state.selectedEdgeId = null;
    state.selectedEdgeIds.delete(temporaryId);
    if (state.project === project && state.activeMapId === mapId) {
      renderEdges();
      renderMinimap();
    }
    toast(error.message);
    return null;
  }
}

function openEdgeDialog(edgeId) {
  const edge = state.project?.edges.find(item => item.id === edgeId);
  if (!edge) return;
  state.selectedEdgeId = edgeId;
  state.selectedEdgeIds = new Set([edgeId]);
  state.selectedNodeId = null;
  state.selectedNodeIds.clear();
  $("#edgeNote").value = edge.label || "";
  $("#edgeStyle").value = edge.line_style || "solid";
  $$("#edgeColorPicker [data-edge-color]").forEach(button => button.classList.toggle("active", button.dataset.edgeColor === (edge.color || "blue")));
  $("#edgeChapter").innerHTML = `<option value="">不链接章节</option>${state.project.chapters.map(chapter => `<option value="${chapter.id}">${escapeHtml(chapterOptionLabel(chapter))}</option>`).join("")}`;
  $("#edgeChapter").value = edge.chapter_id || "";
  $("#openEdgeChapterButton").disabled = !edge.chapter_id;
  renderMap();
  if (!$("#edgeDialog").open) $("#edgeDialog").showModal();
}

async function saveSelectedEdge() {
  const edge = state.project?.edges.find(item => item.id === state.selectedEdgeId);
  if (!edge) return;
  const color = $("#edgeColorPicker [data-edge-color].active")?.dataset.edgeColor || "blue";
  const payload = { label: $("#edgeNote").value.trim(), line_style: $("#edgeStyle").value, chapter_id: $("#edgeChapter").value || null, color };
  try {
    const updated = await api(`/api/edges/${edge.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    Object.assign(edge, updated);
    $("#edgeDialog").close();
    renderEdges();
    toast("箭头设置已保存");
  } catch (error) { toast(error.message); }
}

async function deleteSelectedEdge() {
  const project = state.project;
  const edge = project?.edges.find(item => item.id === state.selectedEdgeId);
  if (!edge) return;
  const projectId = project.id;
  const mapId = edge.map_id;
  const edgeIndex = project.edges.indexOf(edge);
  project.edges = project.edges.filter(item => item.id !== edge.id);
  state.selectedEdgeId = null;
  state.selectedEdgeIds.delete(edge.id);
  if ($("#edgeDialog").open) $("#edgeDialog").close();
  renderEdges();
  renderMinimap();
  renderLinkedNodes();
  try {
    await api(`/api/edges/${edge.id}`, { method: "DELETE" });
    toast("箭头已删除");
  } catch (error) {
    if (state.project === project) {
      try {
        await loadProject(projectId);
      } catch (_) {
        if (!project.edges.some(item => item.id === edge.id)) {
          project.edges.splice(Math.min(edgeIndex, project.edges.length), 0, edge);
        }
        if (state.activeMapId === mapId) {
          renderEdges();
          renderMinimap();
          renderLinkedNodes();
        }
      }
    }
    toast(error.message);
  }
}

function openSelectedEdgeChapter() {
  const edge = state.project?.edges.find(item => item.id === state.selectedEdgeId);
  if (edge?.chapter_id) { $("#edgeDialog").close(); selectChapter(edge.chapter_id); }
}

async function connectNode(targetId) {
  if (!state.connectSourceId) {
    state.connectSourceId = targetId;
    toast("已选择起点，再点一个节点完成连接");
    return;
  }
  if (state.connectSourceId === targetId) { toast("请选择另一个节点"); return; }
  const sourceId = state.connectSourceId;
  state.connectSourceId = null;
  $("#connectButton").classList.remove("active");
  $("#connectButton").innerHTML = '<span class="arrow-preview">→</span>箭头';
  const ports = suggestedPortsBetweenNodes(sourceId, targetId);
  await createEdgeBetween(sourceId, targetId, ports.sourcePort, ports.targetPort);
}

function clearConnectionTargets() {
  $$(".story-node.connection-target").forEach(element => element.classList.remove("connection-target"));
  $$(".node-port.snap-target").forEach(element => element.classList.remove("snap-target"));
}

function updateConnectionTarget(clientX, clientY, sourceId, viewport) {
  clearConnectionTargets();
  let nearestNode = null; let nearestDistance = Infinity;
  $$(".story-node").forEach(element => {
    if (element.dataset.nodeId === sourceId) return;
    const rect = element.getBoundingClientRect();
    const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
    const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance < nearestDistance) { nearestDistance = distance; nearestNode = element; }
  });
  if (!nearestNode || nearestDistance > 72) return null;
  nearestNode.classList.add("connection-target");
  let nearestPort = null; let portDistance = Infinity;
  nearestNode.querySelectorAll(".node-port").forEach(port => {
    const rect = port.getBoundingClientRect();
    const x = rect.left + rect.width / 2; const y = rect.top + rect.height / 2;
    const distance = Math.hypot(x - clientX, y - clientY);
    if (distance < portDistance) { portDistance = distance; nearestPort = { element: port, x, y }; }
  });
  if (!nearestPort || portDistance > 46) return null;
  nearestPort.element.classList.add("snap-target");
  return {
    targetId: nearestNode.dataset.nodeId,
    targetPort: nearestPort.element.dataset.port,
    pointer: { x: nearestPort.x - viewport.left, y: nearestPort.y - viewport.top },
  };
}

function bindNodeInteractions() {
  const layer = $("#nodeLayer");
  layer.addEventListener("pointerdown", event => {
    if (state.panMode || state.spacePressed || event.button === 1) return;
    const port = event.target.closest(".node-port");
    if (port) {
      event.preventDefault();
      event.stopPropagation();
      const element = port.closest(".story-node");
      const viewport = $("#mapViewport").getBoundingClientRect();
      state.portDrag = {
        sourceId: element.dataset.nodeId,
        sourcePort: port.dataset.port,
        pointer: { x: event.clientX - viewport.left, y: event.clientY - viewport.top },
      };
      let portDragFrame = null;
      const movePort = moveEvent => {
        if (!state.portDrag) return;
        state.portDrag.latestPointer = { x: moveEvent.clientX, y: moveEvent.clientY };
        if (portDragFrame !== null) return;
        portDragFrame = requestAnimationFrame(() => {
          portDragFrame = null;
          const drag = state.portDrag;
          if (!drag) return;
          const pointer = drag.latestPointer;
          const snapTarget = updateConnectionTarget(pointer.x, pointer.y, drag.sourceId, viewport);
          drag.pointer = snapTarget?.pointer || { x: pointer.x - viewport.left, y: pointer.y - viewport.top };
          drag.targetPort = snapTarget?.targetPort || null;
          drag.snapTarget = snapTarget;
          renderEdges();
        });
      };
      const finishPort = async upEvent => {
        window.removeEventListener("pointermove", movePort);
        window.removeEventListener("pointerup", finishPort);
        if (portDragFrame !== null) {
          cancelAnimationFrame(portDragFrame);
          portDragFrame = null;
        }
        const finalSnapTarget = updateConnectionTarget(upEvent.clientX, upEvent.clientY, state.portDrag.sourceId, viewport);
        const targetPort = document.elementFromPoint(upEvent.clientX, upEvent.clientY)?.closest(".node-port");
        const drag = state.portDrag;
        state.portDrag = null;
        clearConnectionTargets();
        const targetId = targetPort?.closest(".story-node")?.dataset.nodeId || finalSnapTarget?.targetId || drag.snapTarget?.targetId;
        const targetPortName = targetPort?.dataset.port || finalSnapTarget?.targetPort || drag.snapTarget?.targetPort;
        if (targetId && targetPortName) await createEdgeBetween(drag.sourceId, targetId, drag.sourcePort, targetPortName);
        else renderEdges();
      };
      window.addEventListener("pointermove", movePort);
      window.addEventListener("pointerup", finishPort, { once: true });
      return;
    }
    const element = event.target.closest(".story-node");
    if (!element || event.button !== 0 || event.target.closest(".node-note-card, .node-menu-button") || $("#connectButton").classList.contains("active")) return;
    const node = state.project.nodes.find(item => item.id === element.dataset.nodeId);
    if (!node) return;
    const selectedIds = state.selectedNodeIds.has(node.id)
      ? state.selectedNodeIds
      : new Set([node.id]);
    const activeNodes = new Map(activeMapNodes().map(item => [item.id, item]));
    const dragNodes = [...selectedIds]
      .map(id => activeNodes.get(id))
      .filter(Boolean)
      .map(dragNode => ({
        node: dragNode,
        element: layer.querySelector(`.story-node[data-node-id="${dragNode.id}"]`),
        originX: dragNode.x,
        originY: dragNode.y,
      }))
      .filter(item => item.element);
    const startX = event.clientX; const startY = event.clientY;
    const dragZoom = state.canvasZoom;
    let moved = false;
    element.setPointerCapture(event.pointerId);
    const move = moveEvent => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const dx = moveEvent.clientX - startX; const dy = moveEvent.clientY - startY;
      // Ignore normal click jitter; don't move/save a node until a real drag starts.
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true;
      dragNodes.forEach(item => {
        item.node.x = item.originX + dx / dragZoom;
        item.node.y = item.originY + dy / dragZoom;
        item.element.style.left = `${item.node.x}px`;
        item.element.style.top = `${item.node.y}px`;
      });
      renderEdges();
      expandCanvasBoundsForNodes(); renderMinimap();
    };
    const cleanup = () => {
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener("lostpointercapture", cancel);
      if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
    };
    const cancel = cancelEvent => {
      if (cancelEvent.pointerId !== event.pointerId) return;
      cleanup();
      if (moved) {
        dragNodes.forEach(item => {
          item.node.x = item.originX; item.node.y = item.originY;
          item.element.style.left = `${item.originX}px`; item.element.style.top = `${item.originY}px`;
        });
        renderEdges(); renderMinimap();
      }
    };
    const up = upEvent => {
      if (upEvent.pointerId !== event.pointerId) return;
      move(upEvent);
      cleanup();
      if (moved) {
        setLinkedFocus("nodes", [...selectedIds]);
        dragNodes.forEach(item => saveNode(item.node, { x: item.node.x, y: item.node.y }));
      }
      else if (node.chapter_id) openNodeLinkedContent(node);
      else selectNodeForActions(node.id);
    };
    element.addEventListener("pointermove", move); element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("lostpointercapture", cancel);
  });
  layer.addEventListener("click", event => {
    const element = event.target.closest(".story-node");
    if (!element) return;
    if (event.target.closest(".node-port")) return;
    if (event.target.closest(".node-menu-button")) {
      // Selection re-renders the node layer, so measure before the element is detached.
      const nodeRect = element.getBoundingClientRect();
      selectNodeForActions(element.dataset.nodeId);
      showCanvasContextMenu(nodeRect.left + nodeRect.width / 2, nodeRect.top + nodeRect.height / 2);
      return;
    }
    const noteCard = event.target.closest(".node-note-card");
    if (noteCard) { state.selectedNodeId = element.dataset.nodeId; openNoteDialog(noteCard.dataset.noteId); return; }
    if ($("#connectButton").classList.contains("active")) connectNode(element.dataset.nodeId);
  });
}

function clearCanvasSelection() {
  state.selectedNodeId = null;
  state.selectedNodeIds.clear();
  state.selectedEdgeId = null;
  state.selectedEdgeIds.clear();
  $("#canvasContextMenu").hidden = true;
  setLinkedFocus("nodes", []);
  renderMap();
}

function showCanvasContextMenu(clientX, clientY) {
  const menu = $("#canvasContextMenu");
  const hasNodes = state.selectedNodeIds.size > 0 || Boolean(state.selectedNodeId);
  const hasEdges = state.selectedEdgeIds.size > 0 || Boolean(state.selectedEdgeId);
  if (!hasNodes && !hasEdges) {
    menu.hidden = true;
    return;
  }
  const viewport = $("#mapViewport").getBoundingClientRect();
  const singleNode = state.selectedNodeIds.size === 1 && !hasEdges;
  const selectedNode = singleNode ? state.project?.nodes.find(node => state.selectedNodeIds.has(node.id)) : null;
  menu.querySelector('[data-context-action="edit-edge"]').hidden = state.selectedEdgeIds.size !== 1;
  menu.querySelectorAll("[data-node-context]").forEach(item => { item.hidden = !singleNode; });
  menu.querySelector('[data-context-action="link"]').textContent = selectedNode?.chapter_id ? "更改章节" : "连接章节";
  menu.querySelector('[data-context-action="unlink-chapter"]').hidden = !selectedNode?.chapter_id;
  menu.querySelector('[data-context-action="color"]').setAttribute("aria-expanded", "false");
  $("#quickColorPalette").hidden = true;
  menu.querySelector('[data-context-action="delete"]').hidden = !hasNodes && !hasEdges;
  menu.hidden = false;
  const width = menu.offsetWidth; const height = menu.offsetHeight;
  const left = clientX - viewport.left;
  const top = clientY - viewport.top;
  menu.style.left = `${Math.max(8, Math.min(viewport.width - width - 8, left))}px`;
  menu.style.top = `${Math.max(8, Math.min(viewport.height - height - 8, top))}px`;
}

function edgePathIntersectsRegion(path, region, viewportBounds) {
  try {
    const length = path.getTotalLength();
    const step = Math.max(2, Math.min(4, length / 100));
    for (let distance = 0; distance <= length; distance += step) {
      const point = path.getPointAtLength(distance);
      const clientX = viewportBounds.left + point.x;
      const clientY = viewportBounds.top + point.y;
      if (clientX >= region.left && clientX <= region.right && clientY >= region.top && clientY <= region.bottom) return true;
    }
    const end = path.getPointAtLength(length);
    const endX = viewportBounds.left + end.x; const endY = viewportBounds.top + end.y;
    return endX >= region.left && endX <= region.right && endY >= region.top && endY <= region.bottom;
  } catch (_) { return false; }
}

function startCanvasPan(event) {
  event.preventDefault();
  const viewport = $("#mapViewport");
  const clearOnStationaryClick = event.button === 0 && !state.panMode && !state.spacePressed;
  const startX = event.clientX; const startY = event.clientY;
  const origin = { ...state.camera };
  let moved = false;
  viewport.classList.add("panning");
  const move = moveEvent => {
    const dx = moveEvent.clientX - startX; const dy = moveEvent.clientY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    state.camera.x = origin.x + dx;
    state.camera.y = origin.y + dy;
    applyCamera();
  };
  const finish = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    viewport.classList.remove("panning");
    if (moved) {
      state.ignoreCanvasClick = true;
      setTimeout(() => { state.ignoreCanvasClick = false; }, 120);
    } else if (clearOnStationaryClick) clearCanvasSelection();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish, { once: true });
  window.addEventListener("pointercancel", finish, { once: true });
}

function setCanvasInteractionMode(locked, announce = false) {
  state.panMode = Boolean(locked);
  const viewport = $("#mapViewport");
  const button = $("#panModeButton");
  viewport.classList.toggle("pan-mode", state.panMode);
  button.classList.toggle("active", state.panMode);
  button.setAttribute("aria-pressed", String(state.panMode));
  button.textContent = state.panMode ? "退出锁定" : "锁定抓手";
  button.title = state.panMode ? "退出后可同时拖动画布和操作图形" : "锁定后可从图形上直接拖动画布";
  localStorage.setItem("motu.canvasPanMode", state.panMode ? "locked" : "mixed");
  if (announce) {
    const unlockedMessage = state.canvasControlScheme === "classic" ? "已退出锁定抓手，恢复经典框选操作" : "已开启导航与编辑并存模式";
    toast(state.panMode ? "已锁定抓手：拖动任意位置都将平移画布" : unlockedMessage);
  }
}

function setCanvasControlScheme(scheme, announce = false) {
  const nextScheme = scheme === "classic" ? "classic" : "mixed";
  const changed = state.canvasControlScheme !== nextScheme;
  state.canvasControlScheme = nextScheme;
  if (changed && state.panMode) setCanvasInteractionMode(false);
  const classic = state.canvasControlScheme === "classic";
  const viewport = $("#mapViewport");
  const button = $("#classicInteractionToggle");
  viewport.classList.toggle("classic-controls", classic);
  button.classList.toggle("active", classic);
  button.setAttribute("aria-checked", String(classic));
  button.title = classic ? "关闭后恢复空白处直接拖动画布" : "开启后恢复原来的空白拖动框选方式";
  $("#mapHelpText").innerHTML = classic
    ? "经典操作 · 空白处拖动框选 · 开启抓手或按住空格/中键拖动画布 · 图形可直接操作"
    : "空白处拖动画布 · 图形可直接操作 · <kbd>Shift + 鼠标左键</kbd> <strong>可选择区域</strong>";
  localStorage.setItem("motu.canvasControlScheme", state.canvasControlScheme);
  if (announce) toast(classic ? "已切换为经典操作方式" : "已切换为导航与编辑并存方式");
}

function bindMinimapInteractions() {
  const viewport = $("#mapViewport"); const panel = $("#minimapPanel"); const handle = $("#minimapHandle"); const svg = $("#minimapSvg");
  setCanvasInteractionMode(state.panMode);
  setCanvasControlScheme(state.canvasControlScheme);
  try {
    const saved = JSON.parse(localStorage.getItem("motu.minimapPosition") || "null");
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      panel.style.left = `${saved.left}px`; panel.style.top = `${saved.top}px`; panel.style.right = "auto"; panel.style.bottom = "auto";
    }
  } catch (_) {}
  handle.addEventListener("pointerdown", event => {
    event.preventDefault(); event.stopPropagation();
    const viewportRect = viewport.getBoundingClientRect(); const panelRect = panel.getBoundingClientRect();
    const startX = event.clientX; const startY = event.clientY;
    const originLeft = panelRect.left - viewportRect.left; const originTop = panelRect.top - viewportRect.top;
    const move = moveEvent => {
      const left = Math.max(8, Math.min(viewport.clientWidth - panel.offsetWidth - 8, originLeft + moveEvent.clientX - startX));
      const top = Math.max(8, Math.min(viewport.clientHeight - panel.offsetHeight - 8, originTop + moveEvent.clientY - startY));
      panel.style.left = `${left}px`; panel.style.top = `${top}px`; panel.style.right = "auto"; panel.style.bottom = "auto";
    };
    const finish = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish);
      localStorage.setItem("motu.minimapPosition", JSON.stringify({ left: parseFloat(panel.style.left), top: parseFloat(panel.style.top) }));
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", finish, { once: true });
  });
  svg.addEventListener("pointerdown", event => {
    event.preventDefault(); event.stopPropagation();
    const svgRect = svg.getBoundingClientRect(); const bounds = state.canvasBounds;
    if (!bounds || !svgRect.width || !svgRect.height) return;
    const scaleX = (bounds.maxX - bounds.minX) / svgRect.width; const scaleY = (bounds.maxY - bounds.minY) / svgRect.height;
    let originCamera = { ...state.camera }; const startX = event.clientX; const startY = event.clientY;
    if (!event.target.closest("#minimapViewportRect")) {
      const worldX = bounds.minX + (event.clientX - svgRect.left) * scaleX;
      const worldY = bounds.minY + (event.clientY - svgRect.top) * scaleY;
      centerCanvasOnWorldPoint(worldX, worldY);
      originCamera = { ...state.camera };
    }
    const move = moveEvent => {
      state.camera.x = originCamera.x - (moveEvent.clientX - startX) * scaleX * state.canvasZoom;
      state.camera.y = originCamera.y - (moveEvent.clientY - startY) * scaleY * state.canvasZoom;
      applyCamera();
    };
    const finish = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", finish, { once: true });
  });
  $("#centerCanvasButton").addEventListener("click", event => { event.stopPropagation(); centerCanvasOnAnchor(); });
  $("#panModeButton").addEventListener("click", event => {
    event.stopPropagation();
    setCanvasInteractionMode(!state.panMode, true);
  });
  $("#classicInteractionToggle").addEventListener("click", event => {
    event.stopPropagation();
    setCanvasControlScheme(state.canvasControlScheme === "classic" ? "mixed" : "classic", true);
  });
  bindCanvasZoomInteractions();
  document.addEventListener("keydown", event => {
    if (event.code !== "Space" || event.target.matches("input, textarea, select, button")) return;
    event.preventDefault(); state.spacePressed = true; viewport.classList.add("space-pan");
  });
  document.addEventListener("keyup", event => {
    if (event.code === "Space") { state.spacePressed = false; viewport.classList.remove("space-pan"); }
  });
  window.addEventListener("blur", () => { state.spacePressed = false; viewport.classList.remove("space-pan", "panning"); });
}

function bindCanvasSelection() {
  const viewport = $("#mapViewport");
  viewport.addEventListener("pointerdown", event => {
    if (event.target.closest(".minimap-panel, .canvas-context-menu, .canvas-zoom-controls")) return;
    if (state.panMode || state.spacePressed || event.button === 1) { startCanvasPan(event); return; }
    if (event.button !== 0) return;
    const interactiveTarget = event.target.closest("button, .story-node, .node-quick-actions, .canvas-context-menu, .map-empty, .minimap-panel, [data-edge-id]");
    if (interactiveTarget) return;
    const shouldRegionSelect = state.canvasControlScheme === "classic" || event.shiftKey;
    if (!shouldRegionSelect) { startCanvasPan(event); return; }
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const bounds = viewport.getBoundingClientRect();
    const start = { x: event.clientX - bounds.left, y: event.clientY - bounds.top, clientX: event.clientX, clientY: event.clientY };
    state.selectionDrag = { start, current: start };
    const rectElement = $("#selectionRect");
    rectElement.hidden = false;
    viewport.classList.add("selecting-region");
    const draw = current => {
      const left = Math.min(start.x, current.x); const top = Math.min(start.y, current.y);
      rectElement.style.left = `${left}px`; rectElement.style.top = `${top}px`;
      rectElement.style.width = `${Math.abs(current.x - start.x)}px`; rectElement.style.height = `${Math.abs(current.y - start.y)}px`;
    };
    draw(start);
    const move = moveEvent => {
      moveEvent.preventDefault();
      const current = { x: moveEvent.clientX - bounds.left, y: moveEvent.clientY - bounds.top, clientX: moveEvent.clientX, clientY: moveEvent.clientY };
      state.selectionDrag.current = current;
      draw(current);
    };
    const finish = upEvent => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      rectElement.hidden = true;
      viewport.classList.remove("selecting-region");
      const current = state.selectionDrag?.current || start;
      state.selectionDrag = null;
      const moved = Math.abs(current.x - start.x) + Math.abs(current.y - start.y) > 8;
      state.ignoreCanvasClick = moved;
      if (moved) setTimeout(() => { state.ignoreCanvasClick = false; }, 120);
      if (!moved) return;
      const region = {
        left: Math.min(start.clientX, current.clientX), right: Math.max(start.clientX, current.clientX),
        top: Math.min(start.clientY, current.clientY), bottom: Math.max(start.clientY, current.clientY),
      };
      const ids = $$(".story-node").filter(element => {
        const box = element.getBoundingClientRect();
        return box.right >= region.left && box.left <= region.right && box.bottom >= region.top && box.top <= region.bottom;
      }).map(element => element.dataset.nodeId);
      const edgeIds = $$("#edgeLayer .edge-line[data-edge-id]").filter(path => edgePathIntersectsRegion(path, region, bounds)).map(path => path.dataset.edgeId);
      state.selectedNodeIds = new Set(ids);
      state.selectedNodeId = ids.length === 1 ? ids[0] : null;
      state.selectedEdgeIds = new Set(edgeIds);
      state.selectedEdgeId = edgeIds.length === 1 ? edgeIds[0] : null;
      setLinkedFocus("nodes", ids);
      renderMap();
      const selectedCount = ids.length + edgeIds.length;
      if (selectedCount) toast(`已选中 ${ids.length} 个图形、${edgeIds.length} 条连接线，可右键删除`);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
  });
}

function bindEvents() {
  $("#titlebarMinimizeButton")?.addEventListener("click", () => desktopInvoke("minimize_window").catch(error => toast(error.message || String(error))));
  $("#titlebarMaximizeButton")?.addEventListener("click", () => desktopInvoke("toggle_maximize_window").catch(error => toast(error.message || String(error))));
  $("#titlebarCloseButton")?.addEventListener("click", closeWorkspaceWindow);
  $("#desktopTitlebar")?.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("button, input, select, textarea, a, [role='menu']")) return;
    event.preventDefault();
    desktopInvoke("start_window_drag").catch(error => toast(error.message || String(error)));
  });
  $("#desktopTitlebar")?.addEventListener("dblclick", event => {
    if (!event.target.closest("button")) desktopInvoke("toggle_maximize_window").catch(() => {});
  });
  $("#fileMenuButton")?.addEventListener("click", event => { event.stopPropagation(); toggleFileMenu(); });
  $("#fileNewProjectButton")?.addEventListener("click", () => { closeFileMenu(); openWorkspaceCenter({ create: true }); });
  $("#fileOpenProjectButton")?.addEventListener("click", () => { closeFileMenu(); openDesktopWorkspaceFolder(); });
  $("#fileLibraryButton")?.addEventListener("click", () => { closeFileMenu(); openProjectDialog(); });
  $("#fileProjectSettingsButton")?.addEventListener("click", () => { closeFileMenu(); openDesktopWorkspaceSettings(); });
  $("#fileCloseProjectButton")?.addEventListener("click", closeDesktopWorkspace);
  $("#fileExitButton")?.addEventListener("click", exitDesktopApplication);
  $("#fileRecentProjects")?.addEventListener("click", event => {
    const button = event.target.closest("[data-file-workspace-index]");
    if (!button) return;
    closeFileMenu();
    openRecentDesktopWorkspace(Number(button.dataset.fileWorkspaceIndex));
  });
  $("#workspaceNewProjectButton")?.addEventListener("click", () => setWorkspaceCreateMode(true));
  $("#workspaceOpenProjectButton")?.addEventListener("click", openDesktopWorkspaceFolder);
  $("#workspaceOpenFolderButton")?.addEventListener("click", openDesktopWorkspaceFolder);
  $("#chooseWorkspaceProjectPath")?.addEventListener("click", chooseWorkspaceProjectPath);
  $("#chooseWorkspaceBackupPath")?.addEventListener("click", () => chooseWorkspaceBackupPath("#workspaceBackupPath"));
  $("#cancelWorkspaceCreate")?.addEventListener("click", () => setWorkspaceCreateMode(false));
  $("#workspaceForm")?.addEventListener("submit", createDesktopWorkspace);
  $("#workspaceRecentList")?.addEventListener("click", event => {
    const removeButton = event.target.closest("[data-remove-workspace-index]");
    if (removeButton) {
      requestRemoveRecentDesktopWorkspace(Number(removeButton.dataset.removeWorkspaceIndex));
      return;
    }
    const button = event.target.closest("[data-workspace-index]");
    if (button) openRecentDesktopWorkspace(Number(button.dataset.workspaceIndex));
  });
  $("#confirmRemoveRecentWorkspaceButton")?.addEventListener("click", confirmRemoveRecentDesktopWorkspace);
  $("#removeRecentWorkspaceDialog")?.addEventListener("close", () => { state.pendingRecentWorkspaceId = null; });
  $("#workspaceDialogClose")?.addEventListener("click", () => {
    const dialog = $("#workspaceDialog");
    if (dialog.dataset.required !== "true") dialog.close();
  });
  $("#workspaceDialog")?.addEventListener("cancel", event => {
    if (event.currentTarget.dataset.required === "true") event.preventDefault();
  });
  $("#chooseWorkspaceSettingsBackupPath")?.addEventListener("click", () => chooseWorkspaceBackupPath("#workspaceSettingsBackupPath"));
  $("#saveWorkspaceSettingsButton")?.addEventListener("click", saveDesktopWorkspaceSettings);
  $$(".view-button").forEach(button => button.addEventListener("click", () => switchView(button.dataset.view)));
  $("#collapseStoryMapsButton").addEventListener("click", () => {
    state.storyMapsCollapsed = !state.storyMapsCollapsed;
    if (state.project) {
      localStorage.setItem(`motu.storyMapsCollapsed.${state.project.id}`, String(state.storyMapsCollapsed));
    }
    renderStoryMaps();
  });
  $("#storyMapList").addEventListener("click", event => {
    const renameButton = event.target.closest("[data-rename-map]");
    if (renameButton) { openStoryMapDialog(renameButton.dataset.renameMap); return; }
    const deleteButton = event.target.closest("[data-delete-map]");
    if (deleteButton) { openStoryMapDeleteDialog(deleteButton.dataset.deleteMap); return; }
    const item = event.target.closest("[data-story-map-id]");
    if (item) selectStoryMap(item.dataset.storyMapId);
  });
  $("#addStoryMapButton").addEventListener("click", () => openStoryMapDialog());
  $("#saveStoryMapButton").addEventListener("click", saveStoryMap);
  $("#storyMapNameInput").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); saveStoryMap(); }
  });
  $("#confirmStoryMapDeleteButton").addEventListener("click", deletePendingStoryMap);
  $("#cancelChapterLinkButton").addEventListener("click", () => cancelChapterLinkMode());
  $("#chapterList").addEventListener("click", event => {
    const selectAllVolumeButton = event.target.closest("[data-select-all-volume]");
    if (selectAllVolumeButton) {
      const volumeId = selectAllVolumeButton.dataset.selectAllVolume;
      const volumeChapterIds = state.project.chapters
        .filter(chapter => chapter.volume_id === volumeId)
        .map(chapter => chapter.id);
      const allSelected = volumeChapterIds.length > 0 && volumeChapterIds.every(id => state.selectedChapterIds.has(id));
      volumeChapterIds.forEach(id => {
        if (allSelected) state.selectedChapterIds.delete(id);
        else state.selectedChapterIds.add(id);
      });
      renderChapters();
      return;
    }
    const deleteVolumeSelectedButton = event.target.closest("[data-delete-volume-selected]");
    if (deleteVolumeSelectedButton) {
      const volumeId = deleteVolumeSelectedButton.dataset.deleteVolumeSelected;
      const selectedIds = state.project.chapters
        .filter(chapter => chapter.volume_id === volumeId && state.selectedChapterIds.has(chapter.id))
        .map(chapter => chapter.id);
      openChapterDeleteDialog(selectedIds);
      return;
    }
    const toggleVolumeButton = event.target.closest("[data-toggle-volume]");
    if (toggleVolumeButton) {
      const volumeId = toggleVolumeButton.dataset.toggleVolume;
      if (state.collapsedVolumeIds.has(volumeId)) state.collapsedVolumeIds.delete(volumeId);
      else state.collapsedVolumeIds.add(volumeId);
      localStorage.setItem(`motu.collapsedVolumes.${state.project.id}`, JSON.stringify([...state.collapsedVolumeIds]));
      renderChapters();
      return;
    }
    const addChapterButton = event.target.closest("[data-add-chapter-volume]");
    if (addChapterButton) { addChapterToVolume(addChapterButton.dataset.addChapterVolume); return; }
    const deleteVolumeButton = event.target.closest("[data-delete-volume]");
    if (deleteVolumeButton) { openDeleteVolumeDialog(deleteVolumeButton.dataset.deleteVolume); return; }
    const renameButton = event.target.closest("[data-rename-chapter]");
    if (renameButton) { openChapterRenameDialog(renameButton.dataset.renameChapter); return; }
    const deleteButton = event.target.closest("[data-delete-chapter]");
    if (deleteButton) { openChapterDeleteDialog([deleteButton.dataset.deleteChapter]); return; }
    const selectInput = event.target.closest("[data-chapter-select]");
    if (selectInput) {
      if (selectInput.checked) state.selectedChapterIds.add(selectInput.dataset.chapterSelect);
      else state.selectedChapterIds.delete(selectInput.dataset.chapterSelect);
      renderChapters();
      return;
    }
    const chapterItem = event.target.closest(".chapter-item");
    if (state.chapterBulkMode && chapterItem) {
      const chapterId = chapterItem.dataset.chapterId;
      if (state.selectedChapterIds.has(chapterId)) state.selectedChapterIds.delete(chapterId);
      else state.selectedChapterIds.add(chapterId);
      renderChapters();
      return;
    }
    if (state.linkTargetNodeId) {
      const chapterId = chapterItem?.dataset.chapterId;
      if (chapterId) { state.selectedNodeId = state.linkTargetNodeId; setNodeChapterLink(chapterId); }
      return;
    }
    const item = event.target.closest(".chapter-item"); if (item) selectChapter(item.dataset.chapterId);
  });
  $("#chapterSearch").addEventListener("input", () => renderChapters());
  $("#openImportExportButton").addEventListener("click", openImportExportDialog);
  $("#exportStoryMapPackageButton").addEventListener("click", openStoryMapPackageExportPanel);
  $("#storyMapExportList").addEventListener("change", event => {
    const checkbox = event.target.closest("[data-export-story-map]");
    if (!checkbox) return;
    if (checkbox.checked) state.selectedStoryMapExportIds.add(checkbox.dataset.exportStoryMap);
    else state.selectedStoryMapExportIds.delete(checkbox.dataset.exportStoryMap);
    renderStoryMapPackageExportList();
  });
  $("#selectAllStoryMapExports").addEventListener("change", event => {
    state.selectedStoryMapExportIds = event.currentTarget.checked
      ? new Set((state.project?.maps || []).map(storyMap => storyMap.id))
      : new Set();
    renderStoryMapPackageExportList();
  });
  $("#confirmStoryMapExportButton").addEventListener("click", exportSelectedStoryMapPackages);
  $("#backFromStoryMapExportButton").addEventListener("click", showImportExportOverview);
  $("#openStoryMapPackageImportButton").addEventListener("click", openStoryMapPackageImportPanel);
  $("#storyMapPackageFile").addEventListener("change", event => selectStoryMapPackageFile(event.currentTarget.files[0]));
  $("#storyMapImportMode").addEventListener("change", updateStoryMapImportMode);
  $("#storyMapImportTitle").addEventListener("input", () => renderStoryMapImportSummary());
  $("#confirmStoryMapImportButton").addEventListener("click", importStoryMapPackage);
  $("#backFromStoryMapImportButton").addEventListener("click", showImportExportOverview);
  $("#exportProjectPackageButton").addEventListener("click", exportCurrentProjectPackage);
  $("#openProjectPackageImportButton").addEventListener("click", openProjectPackageImportPanel);
  $("#projectPackageFile").addEventListener("change", event => selectProjectPackageFile(event.currentTarget.files[0]));
  $("#projectPackageTitle").addEventListener("input", () => renderProjectPackageImportSummary());
  $("#confirmProjectPackageImportButton").addEventListener("click", importProjectPackage);
  $("#backFromProjectPackageImportButton").addEventListener("click", showImportExportOverview);
  $("#openTxtImportFromTransfer").addEventListener("click", openTxtImportPanel);
  $("#openFullBookImportFromTransfer").addEventListener("click", openFullBookImportPanel);
  $("#openChapterTxtExportButton").addEventListener("click", openChapterTxtExportPanel);
  $("#openMarkdownImportButton").addEventListener("click", openMarkdownImportPanel);
  $("#openChapterMarkdownExportButton").addEventListener("click", openChapterMarkdownExportPanel);
  $("#chapterTxtExportList").addEventListener("change", event => {
    const volumeCheckbox = event.target.closest("[data-export-volume]");
    if (volumeCheckbox) {
      const volumeId = volumeCheckbox.dataset.exportVolume;
      state.project.chapters.filter(chapter => chapter.volume_id === volumeId).forEach(chapter => {
        if (volumeCheckbox.checked) state.selectedTxtExportChapterIds.add(chapter.id);
        else state.selectedTxtExportChapterIds.delete(chapter.id);
      });
      renderChapterTxtExportList();
      return;
    }
    const chapterCheckbox = event.target.closest("[data-export-chapter]");
    if (!chapterCheckbox) return;
    if (chapterCheckbox.checked) state.selectedTxtExportChapterIds.add(chapterCheckbox.dataset.exportChapter);
    else state.selectedTxtExportChapterIds.delete(chapterCheckbox.dataset.exportChapter);
    renderChapterTxtExportList();
  });
  $("#selectAllTxtExportChapters").addEventListener("change", event => {
    state.selectedTxtExportChapterIds = event.currentTarget.checked
      ? new Set(state.project.chapters.map(chapter => chapter.id))
      : new Set();
    renderChapterTxtExportList();
  });
  $("#confirmChapterTxtExportButton").addEventListener("click", exportSelectedChapterTxt);
  $("#chapterMarkdownExportList").addEventListener("change", event => {
    const volumeCheckbox = event.target.closest("[data-markdown-export-volume]");
    if (volumeCheckbox) {
      const volumeId = volumeCheckbox.dataset.markdownExportVolume;
      state.project.chapters.filter(chapter => chapter.volume_id === volumeId).forEach(chapter => {
        if (volumeCheckbox.checked) state.selectedMarkdownExportChapterIds.add(chapter.id);
        else state.selectedMarkdownExportChapterIds.delete(chapter.id);
      });
      renderChapterMarkdownExportList();
      return;
    }
    const chapterCheckbox = event.target.closest("[data-markdown-export-chapter]");
    if (!chapterCheckbox) return;
    if (chapterCheckbox.checked) state.selectedMarkdownExportChapterIds.add(chapterCheckbox.dataset.markdownExportChapter);
    else state.selectedMarkdownExportChapterIds.delete(chapterCheckbox.dataset.markdownExportChapter);
    renderChapterMarkdownExportList();
  });
  $("#selectAllMarkdownExportChapters").addEventListener("change", event => {
    state.selectedMarkdownExportChapterIds = event.currentTarget.checked
      ? new Set(state.project.chapters.map(chapter => chapter.id))
      : new Set();
    renderChapterMarkdownExportList();
  });
  $("#confirmChapterMarkdownExportButton").addEventListener("click", exportSelectedChapterMarkdown);
  $("#backFromChapterMarkdownExportButton").addEventListener("click", showImportExportOverview);
  $("#backFromChapterTxtExportButton").addEventListener("click", showImportExportOverview);
  $("#exportBookTxtButton").addEventListener("click", exportBookTxt);
  $("#backToImportExportButton").addEventListener("click", showImportExportOverview);
  $("#backFromTxtImportButton").addEventListener("click", showImportExportOverview);
  $("#importTxtFiles").addEventListener("change", event => {
    state.pendingTxtFiles = [...event.currentTarget.files];
    renderTxtImportFileSummary();
  });
  $("#importTxtVolume").addEventListener("change", () => {
    renderTxtTargetChapterOptions();
    renderTxtImportFileSummary();
  });
  $("#importTxtMode").addEventListener("change", () => {
    let existing = $("#importTxtMode").value === "existing";
    if (existing && !$("#importTxtTargetChapter").value) {
      $("#importTxtMode").value = "new";
      existing = false;
    }
    $("#importTxtTargetChapterField").hidden = !existing;
    $("#importTxtModeHint").textContent = existing
      ? "只选择一个 TXT 文件。内容会替换所选章节正文，章节标题与故事地图关联保持不变。"
      : "文件内容将导入为目标卷中的新章节，按现有章节顺序自动编号。";
    renderTxtImportFileSummary();
  });
  $("#importTxtTargetChapter").addEventListener("change", renderTxtImportFileSummary);
  $("#confirmImportTxtButton").addEventListener("click", importTxtFiles);
  $("#fullBookImportFile").addEventListener("change", event => selectFullBookImportFile(event.currentTarget.files[0]));
  $("#fullBookImportEncoding").addEventListener("change", () => {
    if (state.pendingFullBookFile) selectFullBookImportFile(state.pendingFullBookFile);
  });
  $("#confirmFullBookImportButton").addEventListener("click", importFullBookTxt);
  $("#fullBookImportVolume").addEventListener("change", () => renderFullBookImportPreview());
  $("#backFromFullBookImportButton").addEventListener("click", showImportExportOverview);
  $("#markdownImportFiles").addEventListener("change", event => selectMarkdownImportFiles(event.currentTarget.files));
  $("#markdownImportVolume").addEventListener("change", () => renderMarkdownImportSummary());
  $("#markdownImportMode").addEventListener("change", () => renderMarkdownImportSummary());
  $("#markdownImportFileList").addEventListener("change", event => {
    const target = event.target.closest("[data-markdown-target]");
    if (!target) return;
    const file = state.pendingMarkdownFiles[Number(target.dataset.markdownTarget)];
    if (file) file.targetChapterId = target.value;
    renderMarkdownImportSummary();
  });
  $("#confirmMarkdownImportButton").addEventListener("click", importMarkdownFiles);
  $("#backFromMarkdownImportButton").addEventListener("click", showImportExportOverview);
  $("#importExportDialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  $("#transferConfirmDialog").addEventListener("click", event => {
    if (event.target === event.currentTarget) event.currentTarget.close("cancel");
  });
  $("#importExportDialog").addEventListener("close", () => {
    state.pendingTxtFiles = [];
    state.pendingFullBookFile = null;
    state.pendingFullBookChapters = [];
    state.pendingMarkdownFiles = [];
    state.pendingMarkdownIsZip = false;
    state.markdownImportBusy = false;
    state.selectedTxtExportChapterIds.clear();
    state.selectedMarkdownExportChapterIds.clear();
    state.selectedStoryMapExportIds.clear();
    state.storyMapExportBusy = false;
    state.pendingStoryMapPackage = null;
    state.storyMapImportBusy = false;
    state.pendingProjectPackage = null;
    state.projectPackageImportBusy = false;
    $("#importTxtFiles").value = "";
    $("#fullBookImportFile").value = "";
    $("#markdownImportFiles").value = "";
    $("#storyMapPackageFile").value = "";
    $("#projectPackageFile").value = "";
    renderTxtImportFileSummary();
    renderFullBookImportPreview();
    renderMarkdownImportSummary();
    renderStoryMapImportSummary();
    renderProjectPackageImportSummary();
    showImportExportOverview();
  });
  $("#addVolumeButton").addEventListener("click", openNewVolumeDialog);
  $("#saveNewVolumeButton").addEventListener("click", saveNewVolume);
  $("#newVolumeTitle").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); saveNewVolume(); }
  });
  $("#confirmDeleteVolumeButton").addEventListener("click", deletePendingVolume);
  $("#saveChapterRenameButton").addEventListener("click", saveChapterRename);
  $("#renameChapterInput").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); saveChapterRename(); }
  });
  $("#chapterBatchButton").addEventListener("click", toggleChapterBulkMode);
  $("#confirmChapterDeleteButton").addEventListener("click", deletePendingChapters);
  $("#chapterTitleInput").addEventListener("input", () => {
    scheduleEditorHistory();
    queueDocumentSave();
  });
  $("#chapterTitleInput").addEventListener("keydown", event => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.code === "KeyZ") {
      event.preventDefault();
      moveEditorHistory(event.shiftKey ? 1 : -1);
    } else if (mod && !event.shiftKey && event.code === "KeyY") {
      event.preventDefault();
      moveEditorHistory(1);
    }
  });
  $("#chapterContent").addEventListener("input", () => {
    syncRichEditorChange();
    if (!$("#findReplacePanel").hidden) requestAnimationFrame(() => refreshFindResults());
  });
  $("#chapterContent").addEventListener("keydown", handleMarkdownShortcut);
  $("#undoButton").addEventListener("click", () => moveEditorHistory(-1));
  $("#redoButton").addEventListener("click", () => moveEditorHistory(1));
  $$(".format-tools [data-md-action]").forEach(button => {
    button.addEventListener("pointerdown", event => event.preventDefault());
    button.addEventListener("click", () => applyMarkdownAction(button.dataset.mdAction));
  });
  $("#shortcutHelpButton").addEventListener("click", event => {
    event.stopPropagation();
    setShortcutPanel($("#shortcutPanel").hidden);
  });
  $("#closeShortcutPanel").addEventListener("click", () => setShortcutPanel(false));
  $("#shortcutSearch").addEventListener("input", event => renderShortcutGroups(event.currentTarget.value));
  $("#typographyButton").addEventListener("click", event => {
    event.stopPropagation();
    setTypographyPanel($("#typographyPanel").hidden);
  });
  $("#closeTypographyPanel").addEventListener("click", () => setTypographyPanel(false));
  ["#writingFontFamily", "#writingFontSize", "#writingLineHeight", "#writingWidth", "#writingTextColor"].forEach(selector => {
    $(selector).addEventListener("input", updateWritingTypographyFromControls);
  });
  ["#writingParagraphSpacing", "#writingFirstIndent"].forEach(selector => {
    $(selector).addEventListener("change", updateWritingTypographyFromControls);
  });
  $("#writingBoldToggle").addEventListener("click", () => {
    writingTypography.bold = !writingTypography.bold;
    saveWritingTypography();
  });
  $("#resetTypographyButton").addEventListener("click", () => {
    writingTypography = { ...writingTypographyDefaults };
    saveWritingTypography();
    toast("已恢复默认排版");
  });
  $("#backgroundButton").addEventListener("click", event => {
    event.stopPropagation();
    setBackgroundPanel($("#backgroundPanel").hidden);
  });
  $("#closeBackgroundPanel").addEventListener("click", () => setBackgroundPanel(false));
  $("#nightModeToggle").addEventListener("click", () => {
    writingAppearance.night = !writingAppearance.night;
    saveWritingAppearance();
  });
  $("#backgroundThemePicker").addEventListener("click", event => {
    const button = event.target.closest("[data-writing-theme]");
    if (!button) return;
    writingAppearance.theme = button.dataset.writingTheme;
    saveWritingAppearance();
  });
  $("#guideStylePicker").addEventListener("click", event => {
    const button = event.target.closest("[data-guide-style]");
    if (!button) return;
    writingAppearance.guide = button.dataset.guideStyle;
    saveWritingAppearance();
  });
  $("#resetBackgroundButton").addEventListener("click", () => {
    writingAppearance = { ...writingAppearanceDefaults };
    saveWritingAppearance();
    toast("背景与稿纸设置已恢复默认");
  });
  $("#findReplaceButton").addEventListener("click", event => {
    event.stopPropagation();
    const opening = $("#findReplacePanel").hidden;
    if (opening && findPanelLayout.minimized) {
      findPanelLayout.minimized = false;
      saveFindPanelLayout();
    }
    setFindReplacePanel(opening);
  });
  $("#closeFindReplacePanel").addEventListener("click", () => setFindReplacePanel(false));
  $("#findCompactButton").addEventListener("click", () => {
    findPanelLayout.compact = !findPanelLayout.compact;
    saveFindPanelLayout();
  });
  $("#findMinimizeButton").addEventListener("click", () => {
    findPanelLayout.minimized = !findPanelLayout.minimized;
    saveFindPanelLayout();
    if (!findPanelLayout.minimized) requestAnimationFrame(() => $("#findTextInput").focus());
  });
  $("#findTextInput").addEventListener("input", () => refreshFindResults({ reset: true }));
  $("#findTextInput").addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    navigateFind(event.shiftKey ? -1 : 1);
  });
  $("#findScopePicker").addEventListener("click", event => {
    const button = event.target.closest("[data-find-scope]");
    if (button) setFindScope(button.dataset.findScope);
  });
  $("#findCaseSensitive").addEventListener("change", () => refreshFindResults({ reset: true }));
  $("#findWholeWord").addEventListener("change", () => refreshFindResults({ reset: true }));
  $("#findPreviousButton").addEventListener("click", () => navigateFind(-1));
  $("#findNextButton").addEventListener("click", () => navigateFind(1));
  $("#replaceCurrentButton").addEventListener("click", replaceCurrentFindMatch);
  $("#replaceChapterButton").addEventListener("click", () => replaceAcrossChapters([activeChapter()], "本章替换"));
  $("#replaceBookButton").addEventListener("click", () => replaceAcrossChapters(state.project?.chapters || [], "全书替换"));
  $("#nightModeButton").addEventListener("click", () => {
    writingAppearance.night = !writingAppearance.night;
    saveWritingAppearance();
  });
  $("#splitViewButton").addEventListener("click", () => setSplitView(!state.split.open));
  $("#closeSplitPane").addEventListener("click", () => setSplitView(false));
  $("#splitChapterSelect").addEventListener("change", event => {
    state.split.chapterId = event.currentTarget.value || null;
    renderSplitPane();
    saveSplitViewLayout();
  });
  bindSplitPaneResizer();
  window.addEventListener("resize", () => {
    if (state.split.open && $("#writeView").classList.contains("active")) setSplitPaneWidth(state.split.width);
  });
  $("#editorMapButton").addEventListener("click", () => switchView("map"));
  $("#appSettingsButton").addEventListener("click", () => $("#appSettingsDialog").showModal());
  $("#openBackupManagerButton")?.addEventListener("click", openBackupManager);
  $("#openRemoteBackupButton")?.addEventListener("click", openRemoteBackup);
  $(".backup-source-tabs")?.addEventListener("click", event => {
    const button = event.target.closest("[data-backup-view]");
    if (!button) return;
    setBackupView(button.dataset.backupView).catch(error => toast(error.message));
  });
  $("#openLogFolderButton")?.addEventListener("click", openLogFolder);
  $("#configureRemoteButton")?.addEventListener("click", openRemoteConfig);
  $("#remoteProtectionHelpButton")?.addEventListener("click", () => $("#remoteProtectionHelpDialog")?.showModal());
  for (const trigger of REMOTE_TRIGGER_CONTROLS) {
    $(trigger.quick)?.addEventListener("change", () => saveRemoteTriggerQuick(trigger));
  }
  $("#remoteIntervalChip")?.addEventListener("click", () => openRemoteConfig("#remoteInterval"));
  $("#remoteSummary")?.addEventListener("click", event => {
    if (event.target.closest("#remoteVersionLimitButton")) openRemoteConfig("#remoteKeepVersions");
  });
  $("#saveRemoteConfigButton")?.addEventListener("click", saveRemoteConfig);
  $("#uploadRemoteButton")?.addEventListener("click", uploadRemoteBackup);
  $("#syncLocalToRemoteButton")?.addEventListener("click", () => openBackupSyncSelection("to_remote"));
  $("#syncRemoteToLocalButton")?.addEventListener("click", () => openBackupSyncSelection("to_local"));
  $("#backupSyncSelectionList")?.addEventListener("change", updateBackupSyncSelectionCount);
  $("#selectAllSyncBackupsButton")?.addEventListener("click", () => {
    $$("#backupSyncSelectionList input[data-sync-choice-id]:not(:disabled)").forEach(input => { input.checked = true; });
    updateBackupSyncSelectionCount();
  });
  $("#clearSyncBackupsButton")?.addEventListener("click", () => {
    $$("#backupSyncSelectionList input[data-sync-choice-id]:not(:disabled)").forEach(input => { input.checked = false; });
    updateBackupSyncSelectionCount();
  });
  $("#confirmBackupSyncSelectionButton")?.addEventListener("click", confirmBackupSyncSelection);
  $("#refreshRemoteButton")?.addEventListener("click", () => loadRemoteBackup().catch(error => toast(error.message)));
  $("#keepBothRemoteButton")?.addEventListener("click", () => resolveRemoteConflict("keep_both"));
  $("#overwriteRemoteButton")?.addEventListener("click", () => resolveRemoteConflict("overwrite_remote"));
  $("#clearRemoteConfigButton")?.addEventListener("click", clearRemoteConfig);
  $("#remoteVersionList")?.addEventListener("click", event => {
    const button = event.target.closest("[data-remote-action]");
    const item = event.target.closest("[data-remote-version-id]");
    if (!button || !item || button.disabled) return;
    if (button.dataset.remoteAction === "restore") restoreRemoteVersion(item.dataset.remoteVersionId);
    else deleteRemoteVersion(item.dataset.remoteVersionId);
  });
  $("#createBackupButton")?.addEventListener("click", openBackupNameDialog);
  $("#backupNameForm")?.addEventListener("submit", event => {
    event.preventDefault();
    createManualBackup();
  });
  $("#closeBackupNameButton")?.addEventListener("click", () => $("#backupNameDialog").close());
  $("#cancelBackupNameButton")?.addEventListener("click", () => $("#backupNameDialog").close());
  $("#automaticBackupEnabled")?.addEventListener("change", () => {
    updateAutomaticBackupControls();
    if ($("#automaticBackupEnabled").checked) $("#backupScheduleDialog").showModal();
    else saveAutomaticBackup({ showToast: false, saveInterval: false });
  });
  $("#backupIntervalChip")?.addEventListener("click", () => $("#backupScheduleDialog").showModal());
  $("#cancelAutomaticBackupButton")?.addEventListener("click", () => $("#backupScheduleDialog").close());
  $("#backupStatus")?.addEventListener("click", event => {
    if (event.target.closest("#backupLimitButton")) openBackupLimitDialog();
  });
  $("#backupLimitInput")?.addEventListener("input", updateBackupLimitWarning);
  $("#cancelBackupLimitButton")?.addEventListener("click", () => $("#backupLimitDialog").close());
  $("#saveBackupLimitButton")?.addEventListener("click", saveBackupLimit);
  $("#backupScheduleDialog")?.addEventListener("close", syncAutomaticBackupControls);
  $("#changeBackupEnabled")?.addEventListener("change", () => {
    updateAutomaticBackupControls();
    saveAutomaticBackup({ showToast: false, saveInterval: false });
  });
  for (const id of ["#exitBackupEnabled", "#startupBackupEnabled", "#importBackupEnabled"]) {
    $(id)?.addEventListener("change", () => {
      updateAutomaticBackupControls();
      saveAutomaticBackup({ showToast: false, saveInterval: false });
    });
  }
  $("#saveAutomaticBackupButton")?.addEventListener("click", saveAutomaticBackup);
  $("#refreshBackupsButton")?.addEventListener("click", () => loadBackups().catch(error => toast(error.message)));
  $("#openBackupFolderButton")?.addEventListener("click", openBackupFolder);
  $("#changeBackupFolderButton")?.addEventListener("click", changeBackupFolder);
  $("#backupList")?.addEventListener("click", event => {
    const actionButton = event.target.closest("[data-backup-action]");
    const item = event.target.closest("[data-backup-id]");
    if (!actionButton || !item) return;
    const action = actionButton.dataset.backupAction;
    if (action === "download") downloadBackup(item.dataset.backupId);
    else openBackupConfirmation(action, item.dataset.backupId);
  });
  $("#importBackupPackageButton")?.addEventListener("click", () => $("#backupPackageInput").click());
  $("#backupPackageInput")?.addEventListener("change", event => importBackupPackage(event.currentTarget.files?.[0]));
  $("#recoveryDialog")?.addEventListener("cancel", event => event.preventDefault());
  $("#recoveryList")?.addEventListener("click", event => {
    const actionButton = event.target.closest("[data-backup-action]");
    const item = event.target.closest("[data-backup-id]");
    if (actionButton && item) openBackupConfirmation("restore", item.dataset.backupId);
  });
  $("#recoveryRetryButton")?.addEventListener("click", async () => {
    $("#recoveryDialog").close();
    await connect();
  });
  $("#openRecoveryFolderButton")?.addEventListener("click", openBackupFolder);
  $("#recoveryResetButton")?.addEventListener("click", resetDamagedDatabase);
  $("#confirmBackupActionButton")?.addEventListener("click", confirmBackupAction);
  $("#backupConfirmDialog")?.addEventListener("close", () => {
    if ($("#backupConfirmDialog").returnValue === "cancel") state.pendingBackupAction = null;
  });
  $("#settingsButton").addEventListener("click", () => $("#settingsDialog").showModal());
  $("#languageSelect").addEventListener("change", async event => {
    try { await flushPendingProjectEdits(); window.MotuI18n?.setLanguage(event.currentTarget.value); }
    catch (error) { toast(error.message); }
  });
  $("#testConnection").addEventListener("click", testConnection);
  $("#saveSettings").addEventListener("click", saveSettings);
  $("#createProjectButton").addEventListener("click", createProject);
  $("#projectList").addEventListener("click", event => {
    const item = event.target.closest(".project-option");
    if (item) { $("#projectDialog").close(); loadProject(item.dataset.projectId).catch(error => toast(error.message)); }
  });
  $$(".node-template").forEach(button => {
    button.addEventListener("click", event => {
      if (event.detail === 0) addNode(button.dataset.type, button.dataset.shape);
    });
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const pointerId = event.pointerId;
      const start = { x: event.clientX, y: event.clientY };
      let moved = false;
      let dragPreview = null;
      const previewLabels = {
        rectangle: "新流程", rounded: "新节点", diamond: "新判断", circle: "新节点",
        ellipse: "开始 / 结束", parallelogram: "输入 / 输出", hexagon: "新准备",
        document: "新文档", cylinder: "新数据",
      };
      const updateDragPreview = pointerEvent => {
        if (!dragPreview) {
          dragPreview = document.createElement("div");
          dragPreview.className = `story-node shape-${button.dataset.shape} node-drag-preview`;
          dragPreview.dataset.color = "blue";
          const inner = document.createElement("div");
          inner.className = "node-inner";
          const typeLabel = document.createElement("span");
          typeLabel.className = "node-type";
          typeLabel.textContent = tr("情节");
          const title = document.createElement("span");
          title.className = "node-label";
          title.textContent = tr(previewLabels[button.dataset.shape] || "新节点");
          inner.append(typeLabel, title);
          dragPreview.append(inner);
          document.body.append(dragPreview);
        }
        const viewportBounds = $("#mapViewport").getBoundingClientRect();
        const previewWidth = dragPreview.offsetWidth;
        const previewHeight = dragPreview.offsetHeight;
        dragPreview.style.scale = state.canvasZoom;
        dragPreview.style.left = `${pointerEvent.clientX - previewWidth / 2}px`;
        dragPreview.style.top = `${pointerEvent.clientY - previewHeight / 2}px`;
        dragPreview.classList.toggle(
          "drop-target-active",
          pointerEvent.clientX >= viewportBounds.left && pointerEvent.clientX <= viewportBounds.right
            && pointerEvent.clientY >= viewportBounds.top && pointerEvent.clientY <= viewportBounds.bottom,
        );
      };
      const removeDragPreview = () => {
        dragPreview?.remove();
        dragPreview = null;
      };
      button.setPointerCapture(pointerId);
      button.classList.add("dragging");
      const move = moveEvent => {
        if (moveEvent.pointerId !== pointerId) return;
        if (Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) > 6) {
          moved = true;
          updateDragPreview(moveEvent);
        }
      };
      const finish = upEvent => {
        if (upEvent.pointerId !== pointerId) return;
        button.removeEventListener("pointermove", move);
        button.removeEventListener("pointerup", finish);
        button.removeEventListener("pointercancel", cancel);
        button.classList.remove("dragging");
        removeDragPreview();
        if (!moved) {
          addNode(button.dataset.type, button.dataset.shape);
          return;
        }
        const viewport = $("#mapViewport");
        const bounds = viewport.getBoundingClientRect();
        if (upEvent.clientX < bounds.left || upEvent.clientX > bounds.right || upEvent.clientY < bounds.top || upEvent.clientY > bounds.bottom) return;
        const world = canvasClientPointToWorld(upEvent.clientX, upEvent.clientY);
        addNode(button.dataset.type, button.dataset.shape, {
          x: world.x - 80,
          y: world.y - 40,
        });
      };
      const cancel = cancelEvent => {
        if (cancelEvent.pointerId !== pointerId) return;
        button.removeEventListener("pointermove", move);
        button.removeEventListener("pointerup", finish);
        button.removeEventListener("pointercancel", cancel);
        button.classList.remove("dragging");
        removeDragPreview();
      };
      button.addEventListener("pointermove", move);
      button.addEventListener("pointerup", finish);
      button.addEventListener("pointercancel", cancel);
    });
  });
  $("#mapViewport").addEventListener("click", event => {
    if (state.ignoreCanvasClick) { state.ignoreCanvasClick = false; return; }
    if (event.target === $("#mapViewport") || event.target === $("#nodeLayer") || event.target === $("#edgeLayer")) clearCanvasSelection();
  });
  $("#edgeLayer").addEventListener("click", event => {
    const edgeId = event.target.closest("[data-edge-id]")?.dataset.edgeId;
    const edge = state.project?.edges.find(item => item.id === edgeId);
    if (!edge) return;
    event.stopPropagation();
    if (edge.chapter_id) selectChapter(edge.chapter_id);
    else openEdgeDialog(edge.id);
  });
  $("#mapViewport").addEventListener("contextmenu", event => {
    event.preventDefault();
    const nodeElement = event.target.closest(".story-node");
    const edgeId = event.target.closest("[data-edge-id]")?.dataset.edgeId;
    if (edgeId) {
      if (!state.selectedEdgeIds.has(edgeId)) {
        state.selectedEdgeIds = new Set([edgeId]);
        state.selectedNodeId = null; state.selectedNodeIds.clear();
      }
      state.selectedEdgeId = state.selectedEdgeIds.size === 1 ? edgeId : null;
      renderMap();
    } else if (nodeElement) {
      const nodeId = nodeElement.dataset.nodeId;
      if (!state.selectedNodeIds.has(nodeId)) {
        state.selectedNodeIds = new Set([nodeId]);
        state.selectedEdgeId = null; state.selectedEdgeIds.clear();
      }
      state.selectedNodeId = state.selectedNodeIds.size === 1 ? nodeId : null;
      setLinkedFocus("nodes", [...state.selectedNodeIds]);
      renderMap();
    }
    showCanvasContextMenu(event.clientX, event.clientY);
  });
  $("#canvasContextMenu").addEventListener("click", async event => {
    const action = event.target.closest("[data-context-action]")?.dataset.contextAction;
    if (!action) return;
    const menu = $("#canvasContextMenu");
    if (action === "color") {
      const palette = $("#quickColorPalette");
      palette.hidden = !palette.hidden;
      event.target.closest("[data-context-action]").setAttribute("aria-expanded", String(!palette.hidden));
      const viewportRect = $("#mapViewport").getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      if (menuRect.bottom > viewportRect.bottom - 8) menu.style.top = `${Math.max(8, parseFloat(menu.style.top) - (menuRect.bottom - viewportRect.bottom + 8))}px`;
      return;
    }
    menu.hidden = true;
    if (action === "edit-edge" && state.selectedEdgeId) openEdgeDialog(state.selectedEdgeId);
    if (action === "note") openNoteDialog();
    if (action === "link") {
      const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
      if (node?.chapter_id) openChapterLinkDialog(); else startChapterLinkMode();
    }
    if (action === "unlink-chapter") await setNodeChapterLink(null);
    if (action === "settings") openInspector(state.selectedNodeId);
    if (action === "delete") await deleteCanvasSelection();
    if (action === "clear") clearCanvasSelection();
  });
  $("#emptyAddButton").addEventListener("click", () => {
    if (activeStoryMap()) addNode("plot", "rectangle");
    else openStoryMapDialog();
  });
  $("#clearCanvasButton").addEventListener("click", openClearCanvasDialog);
  $("#confirmClearCanvasButton").addEventListener("click", clearActiveMapCanvas);
  $("#connectButton").addEventListener("click", event => {
    event.currentTarget.classList.toggle("active"); state.connectSourceId = null;
    event.currentTarget.innerHTML = event.currentTarget.classList.contains("active") ? '<span class="arrow-preview">→</span>选起点' : '<span class="arrow-preview">→</span>箭头';
  });
  $("#quickColorPalette").addEventListener("click", event => {
    const color = event.target.closest("[data-quick-color]")?.dataset.quickColor;
    const node = state.project?.nodes.find(item => item.id === state.selectedNodeId);
    if (!color || !node) return;
    node.color = color; saveNode(node, { color }); $("#quickColorPalette").hidden = true; $("#canvasContextMenu").hidden = true; renderMap();
  });
  $("#noteList").addEventListener("click", event => { const id = event.target.closest("[data-dialog-note-id]")?.dataset.dialogNoteId; if (id) renderNoteDialog(id); });
  $("#newNoteButton").addEventListener("click", () => { state.editingNoteId = null; renderNoteDialog(); $("#noteContent").focus(); });
  $("#saveNoteButton").addEventListener("click", saveCurrentNote);
  $("#deleteNoteButton").addEventListener("click", deleteCurrentNote);
  $("#chapterLinkList").addEventListener("click", event => { const id = event.target.closest("[data-link-chapter-id]")?.dataset.linkChapterId; if (id) setNodeChapterLink(id); });
  $("#unlinkChapterButton").addEventListener("click", () => setNodeChapterLink(null));
  $("#saveEdgeButton").addEventListener("click", saveSelectedEdge);
  $("#deleteEdgeButton").addEventListener("click", () => deleteSelectedEdge());
  $("#openEdgeChapterButton").addEventListener("click", openSelectedEdgeChapter);
  $("#edgeColorPicker").addEventListener("click", event => {
    const button = event.target.closest("[data-edge-color]");
    if (!button) return;
    $$("#edgeColorPicker [data-edge-color]").forEach(item => item.classList.toggle("active", item === button));
  });
  $("#nodeType").addEventListener("change", queueNodeSave);
  $("#nodeChapter").addEventListener("change", queueNodeSave);
  $$(".color-picker button").forEach(button => button.addEventListener("click", () => {
    const node = state.project?.nodes.find(item => item.id === state.selectedNodeId); if (!node) return;
    node.color = button.dataset.color; queueNodeSave(); openInspector(node.id);
  }));
  $("#jumpChapterButton").addEventListener("click", () => {
    const node = state.project?.nodes.find(item => item.id === state.selectedNodeId); openNodeLinkedContent(node);
  });
  $("#linkedNodeBar").addEventListener("click", event => {
    const nodeButton = event.target.closest("[data-linked-node-id]");
    const edgeButton = event.target.closest("[data-linked-edge-id]");
    if (nodeButton) focusNodeOnMap(nodeButton.dataset.linkedNodeId);
    if (edgeButton) focusEdgeOnMap(edgeButton.dataset.linkedEdgeId);
  });
  $("#deleteNodeButton").addEventListener("click", deleteSelectedNode);
  $(".inspector-heading button").addEventListener("click", () => $(".inspector").classList.add("hidden"));
  bindNodeInteractions();
  bindCanvasSelection();
  bindMinimapInteractions();
  bindFindPanelDrag();
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest("#desktopFileMenu")) closeFileMenu();
    if (!event.target.closest("#canvasContextMenu")) $("#canvasContextMenu").hidden = true;
    if (!event.target.closest("#shortcutPanel") && !event.target.closest("#shortcutHelpButton")) setShortcutPanel(false);
    if (!event.target.closest("#typographyPanel") && !event.target.closest("#typographyButton")) setTypographyPanel(false);
    if (!event.target.closest("#backgroundPanel") && !event.target.closest("#backgroundButton")) setBackgroundPanel(false);
    const inspector = $("#inspector");
    if (!inspector.classList.contains("hidden") && !event.target.closest("#inspector") && !event.target.closest('[data-context-action="settings"]')) inspector.classList.add("hidden");
  });
  document.addEventListener("keydown", event => {
    const modifier = event.ctrlKey || event.metaKey;
    if (isDesktopRuntime() && modifier && event.shiftKey && event.code === "KeyN") {
      event.preventDefault();
      closeFileMenu();
      openWorkspaceCenter({ create: true });
      return;
    }
    if (isDesktopRuntime() && modifier && !event.shiftKey && event.code === "KeyO") {
      event.preventDefault();
      closeFileMenu();
      openDesktopWorkspaceFolder();
      return;
    }
    if (modifier && (event.code === "KeyF" || event.code === "KeyH")) {
      event.preventDefault();
      if (!$("#writeView").classList.contains("active")) switchView("write");
      if (findPanelLayout.minimized) {
        findPanelLayout.minimized = false;
        saveFindPanelLayout();
      }
      setFindReplacePanel(true, event.code === "KeyH");
      return;
    }
    if (event.key === "F3" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if ($("#findReplacePanel").hidden) {
        if (findPanelLayout.minimized) {
          findPanelLayout.minimized = false;
          saveFindPanelLayout();
        }
        setFindReplacePanel(true);
      }
      else navigateFind(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key !== "Escape") return;
    if (!$("#shortcutPanel").hidden) setShortcutPanel(false);
    if (!$("#typographyPanel").hidden) setTypographyPanel(false);
    if (!$("#backgroundPanel").hidden) setBackgroundPanel(false);
    if (!$("#findReplacePanel").hidden) setFindReplacePanel(false);
  });
  window.addEventListener("resize", () => requestAnimationFrame(() => { applyCamera(); resizeManuscript(); applyFindPanelLayout(); }));
  $$(".mobile-nav button").forEach(button => button.addEventListener("click", () => mobileNavigate(button.dataset.mobile)));
}

async function testConnection() {
  const url = normalizedServerUrl($("#serverUrl").value);
  const result = $("#connectionResult");
  result.textContent = "正在测试…"; result.className = "connection-result";
  try {
    const response = await fetch(`${url}/api/health`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const health = await response.json();
    assertCompatibleApi(health);
    result.textContent = `连接成功，服务器版本 ${health.version}`; result.className = "connection-result ok";
  } catch (error) {
    result.textContent = `连接失败：${error.message}`; result.className = "connection-result error";
  }
}

async function saveSettings() {
  const value = normalizedServerUrl($("#serverUrl").value);
  if (!/^https?:\/\//i.test(value)) { $("#connectionResult").textContent = "地址需要以 http:// 或 https:// 开头"; return; }
  state.config.serverUrl = value; state.config.apiKey = $("#apiKey").value.trim();
  localStorage.setItem("motu.serverUrl", value); localStorage.setItem("motu.apiKey", state.config.apiKey);
  $("#settingsDialog").close(); await connect();
}

function openProjectDialog() {
  if (!state.project && !state.projects.length) {
    requireProject("打开作品库");
    return;
  }
  $("#projectList").innerHTML = state.projects.map(project => `<button class="project-option" type="button" data-project-id="${project.id}"><strong>${escapeHtml(project.title)}</strong><small>${project.id === state.project?.id ? "当前作品" : "打开"}</small></button>`).join("");
  $("#projectDialog").showModal();
}

async function createProject() {
  const input = $("#newProjectTitle"); const title = input.value.trim();
  if (!title) { input.focus(); return; }
  try {
    const project = await api("/api/projects", { method: "POST", body: JSON.stringify({ title, description: "", locale: currentLanguage() }) });
    state.projects.unshift(project); input.value = ""; $("#projectDialog").close(); await loadProject(project.id); toast("新作品已创建");
  } catch (error) { toast(error.message); }
}

function toggleChapterBulkMode() {
  if (state.linkTargetNodeId) { toast("请先完成或取消章节链接"); return; }
  if (!state.project.chapters.length) return;
  state.chapterBulkMode = !state.chapterBulkMode;
  state.selectedChapterIds.clear();
  renderChapters();
}

function openChapterDeleteDialog(chapterIds) {
  if (!state.project) return;
  if (state.linkTargetNodeId) { toast("请先完成或取消章节链接"); return; }
  const ids = [...new Set(chapterIds)].filter(id => state.project.chapters.some(chapter => chapter.id === id));
  if (!ids.length) return;
  const deleted = new Set(ids);
  const chapters = state.project.chapters.filter(chapter => deleted.has(chapter.id));
  const nodeLinkCount = state.project.nodes.filter(node => deleted.has(node.chapter_id)).length;
  const edgeLinkCount = state.project.edges.filter(edge => deleted.has(edge.chapter_id)).length;
  state.pendingChapterDeleteIds = ids;
  $("#chapterDeleteTitle").textContent = ids.length === 1
    ? tr("确认删除章节？")
    : t("deletion.chapterMultipleTitle", { count: ids.length }, `确认删除 ${ids.length} 个章节？`);
  $("#chapterDeleteSummary").textContent = ids.length === 1
    ? t("deletion.itemSummary", { title: chapters[0].title }, `将删除“${chapters[0].title}”。`)
    : t("deletion.chapterMultipleSummary", { count: ids.length }, `将批量删除选中的 ${ids.length} 个章节。`);
  $("#chapterDeleteDetails").textContent = t("deletion.chapterLinks", { nodes: nodeLinkCount, edges: edgeLinkCount }, `${nodeLinkCount} 个节点链接和 ${edgeLinkCount} 个箭头链接会自动断开。`);
  $("#chapterDeleteDialog").showModal();
}

async function deletePendingChapters() {
  const ids = [...state.pendingChapterDeleteIds];
  if (!state.project || !ids.length) return;
  const deletingActiveDocument = ids.includes(state.activeChapterId);
  if (deletingActiveDocument) clearTimeout(state.chapterTimer);
  const button = $("#confirmChapterDeleteButton");
  button.disabled = true;
  button.textContent = "正在删除…";
  try {
    const result = await api(`/api/projects/${state.project.id}/chapters/bulk-delete`, {
      method: "POST",
      body: JSON.stringify({ chapter_ids: ids }),
    });
    const deleted = new Set(ids);
    ids.forEach(id => state.editorHistories.delete(id));
    state.project.chapters = state.project.chapters.filter(chapter => !deleted.has(chapter.id));
    const nextPositionByVolume = new Map();
    state.project.chapters.forEach(chapter => {
      const position = nextPositionByVolume.get(chapter.volume_id) || 0;
      chapter.position = position;
      nextPositionByVolume.set(chapter.volume_id, position + 1);
    });
    sortProjectChapters();
    state.project.nodes.forEach(node => { if (deleted.has(node.chapter_id)) node.chapter_id = null; });
    state.project.edges.forEach(edge => { if (deleted.has(edge.chapter_id)) edge.chapter_id = null; });
    if (deleted.has(state.activeChapterId)) {
      state.activeChapterId = state.project.chapters[0]?.id || null;
      if (state.activeChapterId) localStorage.setItem("motu.activeChapterId", state.activeChapterId);
      else localStorage.removeItem("motu.activeChapterId");
    }
    if (deleted.has(state.split.chapterId)) state.split.chapterId = defaultSplitChapterId();
    if (!state.project.chapters.length) {
      state.split.open = false;
      state.split.chapterId = null;
    }
    state.chapterBulkMode = false;
    state.selectedChapterIds.clear();
    state.pendingChapterDeleteIds = [];
    $("#chapterDeleteDialog").close();
    $(".inspector").classList.add("hidden");
    renderAll();
    toast(`已删除 ${result.chapters} 个章节`);
  } catch (error) {
    if (deletingActiveDocument) queueDocumentSave();
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "确认删除";
  }
}

function openClearCanvasDialog() {
  if (!requireProject("清空画布")) return;
  const nodes = activeMapNodes().length;
  const edges = activeMapEdges().length;
  const notes = activeMapNotes().length;
  if (!nodes && !edges) { toast("当前画布已经是空的"); return; }
  $("#clearCanvasSummary").textContent = `将清空“${activeStoryMap()?.title || "当前地图"}”：删除 ${nodes} 个节点、${edges} 条连接线和 ${notes} 条便签。`;
  $("#clearCanvasDialog").showModal();
}

async function clearActiveMapCanvas() {
  if (!state.project) return;
  const button = $("#confirmClearCanvasButton");
  button.disabled = true;
  button.textContent = "正在清空…";
  try {
    const result = await api(`/api/maps/${state.activeMapId}/canvas`, { method: "DELETE" });
    const deletedNodeIds = new Set(activeMapNodes().map(node => node.id));
    state.project.nodes = state.project.nodes.filter(node => node.map_id !== state.activeMapId);
    state.project.edges = state.project.edges.filter(edge => edge.map_id !== state.activeMapId);
    state.project.notes = state.project.notes.filter(note => !deletedNodeIds.has(note.node_id));
    state.selectedNodeId = null; state.selectedNodeIds.clear();
    state.selectedEdgeId = null; state.selectedEdgeIds.clear();
    state.connectSourceId = null;
    state.camera = { x: 0, y: 0 };
    state.canvasZoom = 1;
    state.canvasAnchor = null;
    state.canvasBounds = null;
    state.canvasInitialized = false;
    state.mapViewStates.delete(state.activeMapId);
    $("#connectButton").classList.remove("active");
    $("#connectButton").innerHTML = '<span class="arrow-preview">→</span>箭头';
    $(".inspector").classList.add("hidden");
    $("#clearCanvasDialog").close();
    renderMap();
    renderStoryMaps();
    renderLinkedNodes();
    toast(`“${activeStoryMap()?.title || "故事地图"}”已清空：${result.nodes} 个节点、${result.edges} 条连接线`);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "确认清空";
  }
}

async function deleteCanvasSelection() {
  const project = state.project;
  if (!project) return;
  const nodeIds = state.selectedNodeIds.size ? [...state.selectedNodeIds] : (state.selectedNodeId ? [state.selectedNodeId] : []);
  const edgeIds = state.selectedEdgeIds.size ? [...state.selectedEdgeIds] : (state.selectedEdgeId ? [state.selectedEdgeId] : []);
  if (!nodeIds.length && !edgeIds.length) return;
  const projectId = project.id;
  const deletedNodes = new Set(nodeIds);
  const deletedEdges = new Set(edgeIds);
  const previousNodes = project.nodes;
  const previousEdges = project.edges;
  const previousNotes = project.notes;
  project.nodes = project.nodes.filter(node => !deletedNodes.has(node.id));
  project.edges = project.edges.filter(edge => !deletedEdges.has(edge.id) && !deletedNodes.has(edge.source_id) && !deletedNodes.has(edge.target_id));
  project.notes = project.notes.filter(note => !deletedNodes.has(note.node_id));
  state.selectedNodeId = null; state.selectedNodeIds.clear();
  state.selectedEdgeId = null; state.selectedEdgeIds.clear();
  $(".inspector").classList.add("hidden");
  renderMap();
  renderLinkedNodes();
  try {
    for (const edgeId of edgeIds) await api(`/api/edges/${edgeId}`, { method: "DELETE" });
    for (const nodeId of nodeIds) await api(`/api/nodes/${nodeId}`, { method: "DELETE" });
    toast(`已删除 ${nodeIds.length} 个图形、${edgeIds.length} 条连接线`);
  } catch (error) {
    if (state.project === project) {
      try {
        await loadProject(projectId);
      } catch (_) {
        project.nodes = previousNodes;
        project.edges = previousEdges;
        project.notes = previousNotes;
        renderMap();
        renderLinkedNodes();
      }
    }
    toast(error.message);
  }
}

async function deleteSelectedNode() {
  const project = state.project;
  const ids = state.selectedNodeIds.size ? [...state.selectedNodeIds] : (state.selectedNodeId ? [state.selectedNodeId] : []);
  const nodes = project?.nodes.filter(item => ids.includes(item.id)) || [];
  if (!nodes.length) return;
  const projectId = project.id;
  const deletedIds = new Set(ids);
  const previousNodes = project.nodes;
  const previousEdges = project.edges;
  const previousNotes = project.notes;
  project.nodes = project.nodes.filter(item => !deletedIds.has(item.id));
  project.edges = project.edges.filter(edge => !deletedIds.has(edge.source_id) && !deletedIds.has(edge.target_id));
  project.notes = project.notes.filter(note => !deletedIds.has(note.node_id));
  state.selectedNodeId = null; state.selectedNodeIds.clear(); state.selectedEdgeId = null; state.selectedEdgeIds.clear();
  $(".inspector").classList.add("hidden");
  renderMap();
  renderLinkedNodes();
  try {
    await Promise.all(ids.map(id => api(`/api/nodes/${id}`, { method: "DELETE" })));
    toast(nodes.length === 1 ? "节点已删除" : `已删除 ${nodes.length} 个图形`);
  } catch (error) {
    if (state.project === project) {
      try {
        await loadProject(projectId);
      } catch (_) {
        project.nodes = previousNodes;
        project.edges = previousEdges;
        project.notes = previousNotes;
        renderMap();
        renderLinkedNodes();
      }
    }
    toast(error.message);
  }
}

function mobileNavigate(target) {
  $$(".mobile-nav button").forEach(button => button.classList.toggle("active", button.dataset.mobile === target));
  $(".chapter-panel").classList.remove("mobile-active");
  $$(".view-panel").forEach(panel => panel.classList.remove("mobile-active"));
  if (target === "chapters") $(".chapter-panel").classList.add("mobile-active");
  else if (target === "map") { $(".inspector").classList.add("hidden"); $("#mapView").classList.add("active", "mobile-active"); requestAnimationFrame(renderMap); }
  else if (target === "settings") $("#appSettingsDialog").showModal();
  else $("#writeView").classList.add("active", "mobile-active");
}

boot().catch(failStartupScreen);

