const React = require("react");

const ID = "dsh-spark-motion";
const ATTR = "data-dsh-spark-kind";
const STYLE_ID = ID + "-style";
const STORAGE_KEY = "dsh-spark-motion:kind";
const SIZE_ATTR = "data-dsh-spark-size";
const SIZE_KEY = "dsh-spark-motion:size";
const ACTIVITY_ATTR = "data-dsh-spark-activity";
const TICKLE_ATTR = "data-dsh-spark-tickle";
const TICKLE_MS = 280;
const FOLLOW_KEY = "dsh-spark-motion:follow";
const KINDS = ["dsh", "classic", "new"];
/** The classic spark has a state per activity; `new` has a single one. */
const ACTIVITIES = ["thinking", "writing", "waiting"];

// DSH sizes the running icon at calc(14px + font delta); 14px reads small next to
// the status text, so the Claude marks let you pick their box independently.
const SIZES = [
  { key: "s", px: 16, zh: "小", en: "Small" },
  { key: "m", px: 20, zh: "标准", en: "Default" },
  { key: "l", px: 24, zh: "大", en: "Large" },
  { key: "xl", px: 28, zh: "特大", en: "XL" },
];
const DEFAULT_SIZE = "m";

const REPO_URL = "https://github.com/Dos7t3r/dsh-spark-motion";
const REPO_API = "https://api.github.com/repos/Dos7t3r/dsh-spark-motion";
const REPO_RELEASES = REPO_URL + "/releases";
const LATEST_KEY = "dsh-spark-motion:latest";
const UPDATE_TTL_MS = 6 * 60 * 60 * 1000;
const VERSION = __VERSION__;

const CSS = __CSS__;
const e = React.createElement;

let current = "dsh";
let currentSize = DEFAULT_SIZE;
let currentFollow = true;
let currentActivity = "thinking";
const listeners = new Set();

let observer = null;
let rafId = 0;
let tickleTimer = 0;
let clickBound = false;

function normalize(kind) {
  return KINDS.indexOf(kind) === -1 ? "dsh" : kind;
}

function normalizeSize(size) {
  return SIZES.some(function (entry) { return entry.key === size; }) ? size : DEFAULT_SIZE;
}

function sizePx(size) {
  const found = SIZES.filter(function (entry) { return entry.key === size; })[0];
  return found ? found.px : 20;
}

function normalizeFollow(value) {
  return value === "0" || value === false ? false : true;
}

/**
 * Which Claude state matches what DSH is doing right now.
 *
 * Signals are read from the DOM the chat package already renders, using class
 * SUFFIXES (`thinkBody`, `runningIcon`) rather than hashed names, so a rebuild
 * does not break the match:
 *
 *   [data-tool="ask_user_question"][data-state="running"]  -> waiting (blocked on you)
 *   any other [data-state="running"]                        -> writing (a tool is at work)
 *   [data-streaming] inside a reasoning row                 -> thinking (model deliberating)
 *   [data-streaming] anywhere else                          -> writing (emitting text)
 *   nothing running                                         -> thinking (fallback)
 */
function detectActivity() {
  const doc = typeof document === "undefined" ? null : document;
  if (!doc || typeof doc.querySelectorAll !== "function") return "thinking";

  const running = doc.querySelectorAll('[data-state="running"]');
  if (running.length > 0) {
    for (let i = 0; i < running.length; i += 1) {
      const node = running[i];
      const tool = node && typeof node.getAttribute === "function" ? node.getAttribute("data-tool") : null;
      if (tool === "ask_user_question") return "waiting";
    }
    return "writing";
  }

  const streaming = doc.querySelectorAll("[data-streaming]");
  for (let i = 0; i < streaming.length; i += 1) {
    const node = streaming[i];
    let inReasoning = false;
    if (node && typeof node.closest === "function") {
      // The reasoning row carries its own `thinkBody`; a plain answer does not.
      inReasoning = node.closest('[class*="thinkBody"]') !== null;
      if (!inReasoning) {
        const scope = node.closest('[class*="ijfCxa_"], [class*="_root"]');
        inReasoning = !!(scope && typeof scope.querySelector === "function" && scope.querySelector('[class*="thinkBody"]'));
      }
    }
    if (!inReasoning) return "writing";
    return "thinking";
  }

  return "thinking";
}

function paintActivity(activity) {
  currentActivity = activity;
  const root = document.documentElement;
  if (!root) return;
  if (current === "dsh") root.removeAttribute(ACTIVITY_ATTR);
  else root.setAttribute(ACTIVITY_ATTR, activity);
}

function refreshActivity() {
  const next = detectActivity();
  if (next !== currentActivity) paintActivity(next);
}

function scheduleRefresh() {
  if (rafId) return;
  const raf =
    typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame
      : function (fn) {
          return setTimeout(fn, 16);
        };
  rafId = raf(function () {
    rafId = 0;
    refreshActivity();
  });
}

/** Watch only while a kind is selected that actually varies by activity. */
function syncObserver() {
  const shouldWatch = current === "classic" && currentFollow && typeof MutationObserver === "function";
  if (shouldWatch && observer === null) {
    observer = new MutationObserver(scheduleRefresh);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "data-streaming", "data-tool"],
    });
    return;
  }
  if (!shouldWatch && observer !== null) {
    observer.disconnect();
    observer = null;
  }
}

/**
 * Play the one-shot tickle: the classic mark shrinks once, the way it did when the
 * icon was clicked in Claude Desktop.
 *
 * The attribute is cleared and re-set across two frames so a repeated click restarts
 * the animation instead of being ignored (CSS will not replay a running animation).
 */
function triggerTickle() {
  const root = typeof document === "undefined" ? null : document.documentElement;
  if (!root || current !== "classic") return;

  const raf =
    typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame
      : function (fn) {
          return setTimeout(fn, 16);
        };

  root.removeAttribute(TICKLE_ATTR);
  raf(function () {
    raf(function () {
      root.setAttribute(TICKLE_ATTR, "");
    });
  });

  if (tickleTimer) clearTimeout(tickleTimer);
  tickleTimer = setTimeout(function () {
    tickleTimer = 0;
    if (root) root.removeAttribute(TICKLE_ATTR);
  }, TICKLE_MS + 40);
}

/** One capture-phase delegate: the mark is rendered by DSH, not by us. */
function bindTickle() {
  if (clickBound || typeof document === "undefined") return;
  clickBound = true;
  document.addEventListener(
    "click",
    function (event) {
      if (current !== "classic") return;
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      const icon = target.closest('[class*="runningIcon"]');
      if (!icon) return;
      triggerTickle();
    },
    true,
  );
}

function readStored() {
  try {
    return normalize(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return "dsh";
  }
}

function persist(kind) {
  try {
    window.localStorage.setItem(STORAGE_KEY, kind);
  } catch {
    /* private mode / storage disabled — preference simply will not survive a reload */
  }
}

function readStoredFollow() {
  try {
    return normalizeFollow(window.localStorage.getItem(FOLLOW_KEY));
  } catch {
    return true;
  }
}

function persistFollow(value) {
  try {
    window.localStorage.setItem(FOLLOW_KEY, value ? "1" : "0");
  } catch {
    /* non-fatal */
  }
}

function readStoredSize() {
  try {
    return normalizeSize(window.localStorage.getItem(SIZE_KEY));
  } catch {
    return DEFAULT_SIZE;
  }
}

function persistSize(size) {
  try {
    window.localStorage.setItem(SIZE_KEY, size);
  } catch {
    /* non-fatal */
  }
}

function paint(kind) {
  current = kind;
  const root = document.documentElement;
  if (root) root.setAttribute(ATTR, kind);
  syncObserver();
  if (kind === "classic" && currentFollow) {
    refreshActivity();
  } else if (root) {
    root.removeAttribute(ACTIVITY_ATTR);
  }
  if (root) root.removeAttribute(TICKLE_ATTR);
}

function paintSize(size) {
  currentSize = size;
  const root = document.documentElement;
  if (root) root.setAttribute(SIZE_ATTR, size);
}

function notify() {
  listeners.forEach(function (fn) {
    try {
      fn(current, currentSize, currentFollow);
    } catch {
      /* a broken subscriber must not break the toggle */
    }
  });
}

function setKind(kind) {
  const next = normalize(kind);
  if (next === current) return;
  paint(next);
  persist(next);
  notify();
}

function setSize(size) {
  const next = normalizeSize(size);
  if (next === currentSize) return;
  paintSize(next);
  persistSize(next);
  notify();
}

function setFollow(value) {
  const next = normalizeFollow(value ? "1" : "0");
  if (next === currentFollow) return;
  currentFollow = next;
  persistFollow(next);
  syncObserver();
  if (next && current === "classic") refreshActivity();
  else {
    const root = document.documentElement;
    if (root) root.removeAttribute(ACTIVITY_ATTR);
  }
  notify();
}

function ensureStyle() {
  if (!document.getElementById(STYLE_ID)) {
    const tag = document.createElement("style");
    tag.id = STYLE_ID;
    tag.dataset.plugin = ID;
    tag.textContent = CSS;
    document.head.appendChild(tag);
  }
}

function parseVersion(value) {
  const match = String(value || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** True when `a` is a strictly newer semver than `b`. */
function isNewer(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return false;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

function readCachedLatest() {
  try {
    const raw = window.localStorage.getItem(LATEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.version === "string" && typeof parsed.at === "number"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function writeCachedLatest(version) {
  try {
    window.localStorage.setItem(LATEST_KEY, JSON.stringify({ version: version, at: Date.now() }));
  } catch {
    /* non-fatal: we just re-check next time */
  }
}

/**
 * Ask GitHub for the newest published version. Releases win; tags are the fallback
 * for repos that only tag. Never throws — a failed check must not break settings.
 */
async function fetchLatestVersion() {
  const headers = { Accept: "application/vnd.github+json" };
  try {
    const response = await fetch(REPO_API + "/releases/latest", { headers: headers });
    if (response && response.ok) {
      const body = await response.json();
      if (body && typeof body.tag_name === "string") return body.tag_name;
    }
  } catch {
    /* offline / rate limited / blocked — try tags */
  }
  try {
    const response = await fetch(REPO_API + "/tags?per_page=10", { headers: headers });
    if (!response || !response.ok) return null;
    const body = await response.json();
    if (!Array.isArray(body)) return null;
    let best = null;
    for (let i = 0; i < body.length; i += 1) {
      const name = body[i] && body[i].name;
      if (typeof name === "string" && (!best || isNewer(name, best))) best = name;
    }
    return best;
  } catch {
    return null;
  }
}

/** Public for tests. Resolves to { version, newer } or { failed: true }. */
async function checkForUpdates() {
  const latest = await fetchLatestVersion();
  if (!latest) return { failed: true, version: null, newer: false };
  writeCachedLatest(latest);
  return { failed: false, version: latest, newer: isNewer(latest, VERSION) };
}

const ACTIVITY_LABELS = {
  thinking: "思考中",
  writing: "生成 / 工具中",
  waiting: "等你确认",
};

const OPTIONS = [
  {
    kind: "dsh",
    zh: "DeepSeek 原版",
    en: "DeepSeek original — the animated whale tail",
  },
  {
    kind: "classic",
    zh: "Claude 经典星芒",
    en: "Claude classic spark — 3 states, matches what it is doing",
  },
  {
    kind: "new",
    zh: "Claude 新版散点",
    en: "Claude current dots — 110 frames, 30fps",
  },
];

/** A plain two-stroke tail glyph drawn for this plugin (not DSH's own artwork). */
function TailGlyph() {
  return e(
    "svg",
    { viewBox: "0 0 16 16", width: 16, height: 16, fill: "none", "aria-hidden": "true" },
    e("path", {
      // stem + two flukes: reads as a tail rather than a cross at 16px
      d: "M8 14V9M8 9C6.6 7 5.2 6.2 3.4 5.8M8 9C9.4 7 10.8 6.2 12.6 5.8",
      stroke: "currentColor",
      strokeWidth: 1.3,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }),
  );
}

/** kind -> the sprite key its preview should animate. */
const PREVIEW_KEY = { classic: "classic-thinking", new: "new" };

function Preview(props) {
  if (props.kind === "dsh") return e(TailGlyph);
  return e("span", { "data-dsh-spark-pv": PREVIEW_KEY[props.kind] || props.kind });
}

function SparkSection() {
  const [kind, setLocal] = React.useState(current);
  const [size, setLocalSize] = React.useState(currentSize);
  const [follow, setLocalFollow] = React.useState(currentFollow);
  const [activity, setLocalActivity] = React.useState(currentActivity);
  const [update, setUpdate] = React.useState(function () {
    const cached = readCachedLatest();
    return cached ? { version: cached.version, at: cached.at, newer: isNewer(cached.version, VERSION) } : null;
  });
  const [checking, setChecking] = React.useState(false);

  React.useEffect(
    function () {
      const fn = function () {
        setLocal(current);
        setLocalSize(currentSize);
        setLocalFollow(currentFollow);
        setLocalActivity(currentActivity);
      };
      listeners.add(fn);
      return function () {
        listeners.delete(fn);
      };
    },
    [],
  );


  function refresh() {
    if (checking) return;
    setChecking(true);
    checkForUpdates().then(function (result) {
      setChecking(false);
      if (result && !result.failed) {
        setUpdate({ version: result.version, at: Date.now(), newer: result.newer });
      } else {
        setUpdate(function (prev) {
          return prev ? prev : { version: null, at: Date.now(), newer: false, failed: true };
        });
      }
    });
  }

  React.useEffect(function () {
    const cached = readCachedLatest();
    const fresh = cached && Date.now() - cached.at < UPDATE_TTL_MS;
    if (fresh) return;
    let alive = true;
    setChecking(true);
    checkForUpdates().then(function (result) {
      if (!alive) return;
      setChecking(false);
      if (result && !result.failed) {
        setUpdate({ version: result.version, at: Date.now(), newer: result.newer });
      }
    });
    return function () {
      alive = false;
    };
  }, []);

  React.useEffect(
    function () {
      if (kind !== "classic" || !follow) return;
      const timer = setInterval(function () {
        const next = detectActivity();
        if (next !== currentActivity) {
          paintActivity(next);
          setLocalActivity(next);
        }
      }, 400);
      return function () {
        clearInterval(timer);
      };
    },
    [kind, follow],
  );

  const hasNewer = !!(update && update.newer);
  const checkedRecently = !!(update && update.version);

  return e(
    "div",
    { className: "dshspark-section" },
    e("h2", { className: "dshspark-title" }, "思考动效"),
    e(
      "p",
      { className: "dshspark-sub" },
      "Thinking & working indicator — choose what animates while Claude / DeepSeek is working.",
    ),
    e(
      "div",
      { className: "dshspark-list", role: "radiogroup", "aria-label": "思考动效" },
      OPTIONS.map(function (option) {
        const active = option.kind === kind;
        return e(
          "button",
          {
            key: option.kind,
            type: "button",
            role: "radio",
            "aria-checked": active,
            className: "dshspark-option" + (active ? " is-active" : ""),
            onClick: function () {
              setKind(option.kind);
            },
          },
          e("span", { className: "dshspark-preview" }, e(Preview, { kind: option.kind })),
          e(
            "span",
            { className: "dshspark-meta" },
            e("span", { className: "dshspark-zh" }, option.zh),
            e("span", { className: "dshspark-en" }, option.en),
          ),
          e("span", { className: "dshspark-radio", "aria-hidden": "true" }),
        );
      }),
    ),
    e(
      "div",
      { className: "dshspark-sizerow" },
      e("span", { className: "dshspark-sizelabel" }, "图标尺寸"),
      e(
        "div",
        { className: "dshspark-sizes", role: "radiogroup", "aria-label": "图标尺寸" },
        SIZES.map(function (entry) {
          const active = entry.key === size;
          return e(
            "button",
            {
              key: entry.key,
              type: "button",
              role: "radio",
              "aria-checked": active,
              className: "dshspark-size" + (active ? " is-active" : ""),
              onClick: function () {
                setSize(entry.key);
              },
            },
            entry.zh,
          );
        }),
      ),
      e("span", { className: "dshspark-sizeval" }, sizePx(size) + "px"),
    ),
    kind === "classic"
      ? e(
          "label",
          { className: "dshspark-switch" },
          e("input", {
            type: "checkbox",
            checked: follow,
            onChange: function (event) {
              setFollow(event.target.checked);
            },
          }),
          e(
            "span",
            { className: "dshspark-switch-text" },
            e("span", { className: "dshspark-switch-title" }, "跟随活动状态"),
            e(
              "span",
              { className: "dshspark-switch-sub" },
              "思考时是星芒开合，跑工具/写内容时换动作，等你回答时用慢速呼吸。" +
                (follow ? " 当前：" + ACTIVITY_LABELS[activity] : " 已关闭，固定为思考。"),
            ),
          ),
        )
      : null,
    e(
      "p",
      { className: "dshspark-note" },
      "立即生效、随客户端保存。Claude 两版的素材取自 Claude Desktop 内的动画序列帧，著作权归 Anthropic；详见本插件的 NOTICE。",
    ),
    e(
      "div",
      { className: "dshspark-foot" },
      e(
        "a",
        {
          className: "dshspark-repo",
          href: REPO_URL,
          // Never let Electron navigate the app itself: hand the URL to the OS.
          onClick: function (event) {
            event.preventDefault();
            if (typeof window.open === "function") {
              window.open(REPO_URL, "_blank", "noopener,noreferrer");
            }
          },
        },
        e("span", { className: "dshspark-repo-label" }, "GitHub 仓库"),
        e("span", { className: "dshspark-repo-url" }, "Dos7t3r/dsh-spark-motion"),
      ),
      e(
        "span",
        { className: "dshspark-trail" },
        hasNewer
          ? e(
              "a",
              {
                className: "dshspark-update",
                href: update.version ? REPO_RELEASES : REPO_URL,
                title: "打开更新说明 / open release notes",
                onClick: function (event) {
                  event.preventDefault();
                  if (typeof window.open === "function") {
                    window.open(REPO_RELEASES, "_blank", "noopener,noreferrer");
                  }
                },
              },
              "↑ " + update.version,
            )
          : e(
              "button",
              {
                type: "button",
                className: "dshspark-check",
                disabled: checking,
                onClick: refresh,
              },
              checking ? "检查中…" : checkedRecently ? "已是最新 · 再查" : "检查更新",
            ),
        e("span", { className: "dshspark-ver" }, "v" + VERSION),
      ),
    ),
  );
}

function apply(ctx) {
  ensureStyle();
  bindTickle();
  currentFollow = readStoredFollow();
  paint(readStored());
  paintSize(readStoredSize());

  ctx.slots.inject("settings.section", function () {
    return ctx.slots.register(
      {
        name: "settings.section",
        id: "spark-motion",
        order: 100,
        label: function () {
          return "思考动效";
        },
      },
      SparkSection,
    );
  });
}

exports.apply = apply;
exports.inject = ["slots"];
exports.setKind = setKind;
exports.setSize = setSize;
exports.SIZES = SIZES;
exports.setFollow = setFollow;
exports.ACTIVITIES = ACTIVITIES;
exports.detectActivity = detectActivity;
exports.triggerTickle = triggerTickle;
exports.TICKLE_MS = TICKLE_MS;
exports.KINDS = KINDS;
exports.VERSION = VERSION;
exports.REPO_URL = REPO_URL;
exports.checkForUpdates = checkForUpdates;
exports.isNewer = isNewer;
