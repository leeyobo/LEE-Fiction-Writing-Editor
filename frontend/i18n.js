(function () {
  "use strict";

  const STORAGE_KEY = "motu.language";
  const DEFAULT_LANGUAGE = "zh-CN";
  const SUPPORTED_LANGUAGES = ["zh-CN", "en-US"];
  const USER_CONTENT_SELECTOR = [
    ".manuscript", ".chapter-copy strong", ".volume-label-info > strong", ".story-map-name",
    "#projectTitle", "#activeMapTitle", ".node-label", ".node-link", ".node-note-card",
    ".split-chapter-content", "#splitChapterTitle", ".linked-node-pill", ".project-option strong",
    ".chapter-link-volume-options", ".chapter-txt-export-list", ".txt-import-file-list",
    "#nodeChapter option", "#edgeChapter option", "#splitChapterSelect option",
    "#storyMapReplacementTarget option", "#importTxtTargetChapter option",
  ].join(",");
  let catalog = { messages: {}, source: {} };
  let language = DEFAULT_LANGUAGE;

  function normalizeLanguage(value) {
    const normalized = String(value || "").toLowerCase();
    if (normalized === "en" || normalized.startsWith("en-")) return "en-US";
    if (normalized === "zh" || normalized.startsWith("zh-")) return "zh-CN";
    return SUPPORTED_LANGUAGES.includes(value) ? value : DEFAULT_LANGUAGE;
  }

  function preferredLanguage() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return normalizeLanguage(stored);
    return normalizeLanguage((navigator.languages || [navigator.language]).find(Boolean));
  }

  function interpolate(value, variables = {}) {
    return String(value).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
      const replacement = key.split(".").reduce((current, part) => current?.[part], variables);
      return replacement === undefined || replacement === null ? `{{${key}}}` : String(replacement);
    });
  }

  function getMessage(key) {
    return String(key || "").split(".").reduce((current, part) => current?.[part], catalog.messages);
  }

  function t(key, variables = {}, fallback = key) {
    const value = getMessage(key);
    return interpolate(typeof value === "string" ? value : fallback, variables);
  }

  function translateSource(value) {
    const translated = catalog.source?.[value];
    return typeof translated === "string" ? translated : value;
  }

  function translateTextNode(node) {
    if (node.parentElement?.closest(USER_CONTENT_SELECTOR)) return;
    const raw = node.nodeValue || "";
    const trimmed = raw.trim();
    if (!trimmed || !catalog.source?.[trimmed]) return;
    const start = raw.slice(0, raw.indexOf(trimmed));
    const end = raw.slice(raw.indexOf(trimmed) + trimmed.length);
    node.nodeValue = `${start}${translateSource(trimmed)}${end}`;
  }

  function apply(root = document) {
    const localizableRoots = root.nodeType === Node.ELEMENT_NODE ? [root] : [];
    [...localizableRoots.filter(element => element.matches("[data-i18n]")), ...(root.querySelectorAll?.("[data-i18n]") || [])].forEach(element => {
      element.textContent = t(element.dataset.i18n, {}, element.textContent);
    });
    const attributeNames = ["placeholder", "title", "aria-label", "data-placeholder"];
    [...localizableRoots, ...(root.querySelectorAll?.("*") || [])].forEach(element => {
      if (["SCRIPT", "STYLE"].includes(element.tagName)) return;
      attributeNames.forEach(attribute => {
        if (!element.hasAttribute(attribute)) return;
        const current = element.getAttribute(attribute);
        const translated = translateSource(current);
        if (translated !== current) element.setAttribute(attribute, translated);
      });
    });
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || ["SCRIPT", "STYLE"].includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(translateTextNode);
  }

  async function loadCatalog(nextLanguage) {
    const response = await fetch(`./locales/${nextLanguage}.json`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Unable to load locale ${nextLanguage}`);
    return response.json();
  }

  async function init() {
    language = preferredLanguage();
    try {
      catalog = await loadCatalog(language);
    } catch (_) {
      language = DEFAULT_LANGUAGE;
      catalog = await loadCatalog(DEFAULT_LANGUAGE).catch(() => ({ messages: {}, source: {} }));
    }
    document.documentElement.lang = language;
    const manifest = document.querySelector('link[rel="manifest"]');
    if (manifest) manifest.href = language === "en-US" ? "manifest.en-US.webmanifest" : "manifest.webmanifest";
    apply(document);
    const observer = new MutationObserver(mutations => {
      mutations.forEach(mutation => mutation.addedNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) translateTextNode(node);
        else if (node.nodeType === Node.ELEMENT_NODE) apply(node);
      }));
    });
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    document.dispatchEvent(new CustomEvent("motu:language-ready", { detail: { language } }));
    return language;
  }

  function setLanguage(nextLanguage) {
    const normalized = normalizeLanguage(nextLanguage);
    localStorage.setItem(STORAGE_KEY, normalized);
    if (normalized === language) return;
    location.reload();
  }

  function formatNumber(value) {
    return new Intl.NumberFormat(language).format(Number(value) || 0);
  }

  window.MotuI18n = {
    apply,
    formatNumber,
    init,
    setLanguage,
    supportedLanguages: [...SUPPORTED_LANGUAGES],
    t,
    translateSource,
    get language() { return language; },
  };
})();
