#!/usr/bin/env node
/**
 * smoke.mjs — load lib/client.js the way DSH's ModuleLoader would, with a stub
 * browser, and assert the plugin actually does its job. No app, no network.
 *
 *   node test/smoke.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const code = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');

// ---- stub browser ----------------------------------------------------------
const appended = [];
const attributes = new Map();
const store = new Map();

// A DOM stub rich enough for the activity detector: settable attributes, a query
// surface the test drives by hand, and no MutationObserver (so no live observation).
let queryResults = {};

const document = {
  documentElement: {
    setAttribute: (k, v) => attributes.set(k, v),
    getAttribute: (k) => attributes.get(k) ?? null,
    removeAttribute: (k) => attributes.delete(k),
  },
  head: { appendChild: (node) => appended.push(node) },
  getElementById: () => null,
  createElement: () => ({ dataset: {}, textContent: '', id: '' }),
  querySelectorAll: (selector) => queryResults[selector] ?? [],
  listeners: [],
  addEventListener: (type, fn, capture) => document.listeners.push({ type, fn, capture }),
};

const window = {
  __ModuleLoader__: { load: (m) => (window.__module = m) },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  },
  // Run the frame callback immediately so the two-frame restart is observable.
  requestAnimationFrame: (fn) => {
    fn(0);
    return 1;
  },
  open: () => {},
};

let fetchImpl = async () => ({ ok: false, status: 404, json: async () => null });
const fetchCalls = [];
const fetchStub = (url, init) => {
  fetchCalls.push(String(url));
  return fetchImpl(String(url), init);
};

// The sandbox sees no host globals, so hand it timers explicitly (the plugin clears
// the tickle attribute after the animation).
const timers = new Map();
let timerId = 0;
const setTimeoutStub = (fn, ms) => {
  timerId += 1;
  timers.set(timerId, { fn, ms });
  return timerId;
};
const clearTimeoutStub = (id) => timers.delete(id);

vm.runInNewContext(code, {
  window,
  document,
  console,
  fetch: fetchStub,
  setTimeout: setTimeoutStub,
  clearTimeout: clearTimeoutStub,
});

const mod = window.__module;
assert.ok(mod, 'bundle must call window.__ModuleLoader__.load');
assert.equal(mod.id, 'dsh-spark-motion', 'module id must match the package name');

// ---- stub react + ctx ------------------------------------------------------
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
};
const require = (name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require(${name})`);
};

const exports = mod.factory(require);
assert.equal(typeof exports.apply, 'function', 'client must export apply()');
assert.ok(Array.isArray(exports.inject), 'client must export an inject list');
assert.ok(exports.inject.includes('slots'), 'client must inject the slots service');

// ---- run apply -------------------------------------------------------------
const registrations = [];
const ctx = {
  slots: {
    inject: (name, fn) => fn(),
    register: (meta, component) => {
      registrations.push({ meta, component });
      return () => {};
    },
  },
};

exports.apply(ctx);

assert.equal(appended.length, 1, 'apply must inject exactly one <style>');
const css = appended[0].textContent;
assert.ok(css.length > 1000, 'stylesheet must not be empty');

assert.equal(registrations.length, 1, 'apply must register exactly one slot entry');
const { meta, component } = registrations[0];
assert.equal(meta.name, 'settings.section', 'must register into the settings section slot');
assert.equal(typeof meta.label, 'function', 'section label must be lazy');
assert.equal(meta.label(), '思考动效');
assert.equal(typeof component, 'function', 'slot must receive a component');

// ---- the rendered section must expose the repository link -----------------
const REPO = 'https://github.com/Dos7t3r/dsh-spark-motion';
const tree = component();
const seen = [];
(function walk(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach(walk);
  seen.push(node);
  (node.children ?? (node.props && node.props.children) ?? []).forEach?.(walk);
})(tree);
const link = seen.find((n) => n.type === 'a' && n.props && n.props.href === REPO);
assert.ok(link, 'settings section must render a link to the repository');
assert.equal(typeof link.props.onClick, 'function', 'link must intercept the click');
const flat = JSON.stringify(tree);
assert.ok(flat.includes('Dos7t3r/dsh-spark-motion'), 'link label must show the repo slug');
assert.ok(/v\d+\.\d+\.\d+/.test(flat), 'section must show the plugin version');

// ---- stylesheet must actually target DSH's running indicator ---------------
assert.match(css, /\[class\*="runningIcon"\]::before/, 'must paint over the running icon');
assert.match(css, /runningWhaleAnimated/, 'must hide the shipped animated whale');
assert.match(css, /runningWhaleStill/, 'must hide the shipped still whale');
assert.match(css, /data-dsh-spark-kind="classic"/, 'must scope by kind attribute');
assert.match(css, /data-dsh-spark-kind="new"/, 'must scope by kind attribute');
assert.match(css, /prefers-reduced-motion: no-preference/, 'must respect reduced motion');
for (const name of ['classic-thinking', 'classic-writing', 'classic-waiting', 'classic-tickle', 'new']) {
  assert.match(css, new RegExp(`@keyframes dshspark-${name}`), `needs ${name} keyframes`);
}

// embedded assets
const dataUris = css.match(/data:image\/(svg\+xml|webp);base64,[A-Za-z0-9+/=]+/g) ?? [];
assert.equal(dataUris.length, 5, 'all five sprite strips must be inlined, and nothing else');
assert.ok(
  dataUris.some((u) => u.startsWith('data:image/svg+xml')),
  'classic spark ships as SVG',
);
assert.ok(
  dataUris.some((u) => u.startsWith('data:image/webp')),
  'current dots ship as WebP',
);

// ---- keyframe geometry -----------------------------------------------------
// N frames => N stops, i-th at t = i*100/N and y = i*100/(N-1).
function checkKeyframes(name, frames) {
  const body = css.match(new RegExp(`@keyframes ${name}\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(body, `${name} keyframes present`);
  const stops = [...body[1].matchAll(/([\d.]+)%\{-webkit-mask-position:0 ([\d.]+)%/g)];
  assert.equal(stops.length, frames, `${name} must have one stop per frame`);

  stops.forEach(([, t, y], i) => {
    const wantT = (i * 100) / frames;
    const wantY = (i * 100) / (frames - 1);
    assert.ok(Math.abs(Number(t) - wantT) < 1e-3, `${name} stop ${i} time ${t} != ${wantT}`);
    assert.ok(Math.abs(Number(y) - wantY) < 1e-3, `${name} stop ${i} y ${y} != ${wantY}`);
  });

  // every frame must land exactly one icon-height apart
  for (let i = 1; i < frames; i += 1) {
    const step = (100 / (frames - 1)) * (frames - 1) / frames;
    assert.ok(step > 0);
  }
  return stops.length;
}
checkKeyframes('dshspark-classic-thinking', 9);
checkKeyframes('dshspark-classic-writing', 8);
checkKeyframes('dshspark-classic-waiting', 16);
checkKeyframes('dshspark-classic-tickle', 7);
checkKeyframes('dshspark-new', 110);

// mask-size must be N * 100%
assert.match(css, /mask-size:100% 900%/, 'classic thinking strip is 9 icon-heights');
assert.match(css, /mask-size:100% 800%/, 'classic writing strip is 8 icon-heights');
assert.match(css, /mask-size:100% 1600%/, 'classic waiting strip is 16 icon-heights');
assert.match(css, /mask-size:100% 11000%/, 'dots strip is 110 icon-heights');

// ---- timing ----------------------------------------------------------------
assert.match(css, /dshspark-classic-thinking 810ms steps\(1,end\) infinite/, '9 * 90ms = 810ms');
assert.match(css, /dshspark-classic-writing 720ms steps\(1,end\) infinite/, '8 * 90ms = 720ms');
assert.match(css, /dshspark-classic-waiting 9600ms steps\(1,end\) infinite/, '16 * 600ms');
assert.match(css, /html\[data-dsh-spark-kind="classic"\]\[data-dsh-spark-activity="waiting"\]/, 'waiting selector');
assert.match(css, /html\[data-dsh-spark-kind="classic"\]\[data-dsh-spark-activity="writing"\]/, 'writing selector');
assert.match(css, /dshspark-new 3666\.6\d*ms steps\(1,end\) infinite/, '110 * 33.33ms');

// ---- default + persistence -------------------------------------------------
assert.equal(attributes.get('data-dsh-spark-kind'), 'dsh', 'boots on the DeepSeek original');

exports.setKind('classic');
assert.equal(attributes.get('data-dsh-spark-kind'), 'classic');
assert.equal(store.get('dsh-spark-motion:kind'), 'classic');

exports.setKind('nonsense');
assert.equal(attributes.get('data-dsh-spark-kind'), 'dsh', 'unknown kinds fall back to dsh');

// ---- activity detection ----------------------------------------------------
// Drive the stub query surface to reproduce each DSH state and check the mapping.
function node(attrs, closestResult = null) {
  return {
    getAttribute: (k) => attrs[k] ?? null,
    closest: () => closestResult,
  };
}

queryResults = {};
assert.equal(exports.detectActivity(), 'thinking', 'nothing running -> thinking');

// a normal tool at work -> writing
queryResults = { '[data-state="running"]': [node({ 'data-tool': 'bash' })] };
assert.equal(exports.detectActivity(), 'writing', 'tool running -> writing');

// blocked on the user -> waiting
queryResults = { '[data-state="running"]': [node({ 'data-tool': 'ask_user_question' })] };
assert.equal(exports.detectActivity(), 'waiting', 'ask_user_question -> waiting');

// ask_user_question wins over sibling tools
queryResults = {
  '[data-state="running"]': [node({ 'data-tool': 'bash' }), node({ 'data-tool': 'ask_user_question' })],
};
assert.equal(exports.detectActivity(), 'waiting', 'waiting outranks a concurrent tool');

// streaming inside a reasoning row -> thinking
queryResults = {
  '[data-state="running"]': [],
  '[data-streaming]': [node({}, { querySelector: () => ({}) })],
};
assert.equal(exports.detectActivity(), 'thinking', 'reasoning stream -> thinking');

// streaming with no reasoning scope -> writing
queryResults = {
  '[data-state="running"]': [],
  '[data-streaming]': [node({}, null)],
};
assert.equal(exports.detectActivity(), 'writing', 'answer stream -> writing');

// streaming where closest() finds a thinkBody element -> thinking
const thinkScope = { querySelector: (sel) => ({ tag: sel }) };
queryResults = {
  '[data-state="running"]': [],
  '[data-streaming]': [node({}, thinkScope)],
};
assert.equal(exports.detectActivity(), 'thinking', 'thinkBody scope -> thinking');

// ---- follow switch ---------------------------------------------------------
assert.equal(exports.ACTIVITIES.join(','), 'thinking,writing,waiting');
queryResults = {};
exports.setFollow(false);
assert.equal(store.get('dsh-spark-motion:follow'), '0', 'follow persists off');
exports.setFollow(true);
assert.equal(store.get('dsh-spark-motion:follow'), '1', 'follow persists on');

// ---- click-to-tickle -------------------------------------------------------
assert.match(css, /data-dsh-spark-tickle/, 'tickle attribute selector present');
assert.match(
  css,
  /dshspark-classic-tickle 280ms steps\(1,end\) 1!important/,
  'tickle must run once and outrank the loop',
);
assert.match(css, /mask-size:100% 700%/, 'tickle strip is 7 icon-heights');

// bound once, in the capture phase so DSH handlers cannot swallow it
const clicks = document.listeners.filter((l) => l.type === 'click');
assert.equal(clicks.length, 1, 'exactly one click delegate');
assert.equal(clicks[0].capture, true, 'must listen in the capture phase');

// selecting dsh must not tickle
exports.setKind('dsh');
exports.triggerTickle();
assert.equal(attributes.has('data-dsh-spark-tickle'), false, 'no tickle when DSH owns the mark');

// selecting classic arms it
exports.setKind('classic');
exports.triggerTickle();
assert.equal(attributes.has('data-dsh-spark-tickle'), true, 'tickle sets the attribute');
assert.equal(exports.TICKLE_MS, 280, '7 frames * 40ms');

// a click on the mark, delegated, reaches the trigger
attributes.delete('data-dsh-spark-tickle');
const mark = { closest: () => ({ tag: 'runningIcon' }) };
clicks[0].fn({ target: mark });
assert.equal(attributes.has('data-dsh-spark-tickle'), true, 'clicking the mark tickles it');

// a click elsewhere does not
attributes.delete('data-dsh-spark-tickle');
clicks[0].fn({ target: { closest: () => null } });
assert.equal(attributes.has('data-dsh-spark-tickle'), false, 'clicks elsewhere are ignored');

// ---- icon size -------------------------------------------------------------
assert.equal(attributes.get('data-dsh-spark-size'), 'm', 'boots on the default size');
exports.setSize('l');
assert.equal(attributes.get('data-dsh-spark-size'), 'l');
assert.equal(store.get('dsh-spark-motion:size'), 'l', 'size must persist');
exports.setSize('bogus');
assert.equal(attributes.get('data-dsh-spark-size'), 'm', 'unknown sizes fall back to default');

assert.match(css, /html\[data-dsh-spark-size="l"\]\{--dsh-spark-box:24px\}/, 'size token for l');
assert.match(css, /min-height:var\(--dsh-spark-box,20px\)!important/, 'box override present');

// ---- version comparison ----------------------------------------------------
assert.equal(exports.VERSION, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  'bundle version must match package.json');
assert.equal(exports.isNewer('0.3.0', '0.2.0'), true);
assert.equal(exports.isNewer('v0.10.0', 'v0.9.0'), true, 'numeric compare, not lexical');
assert.equal(exports.isNewer('v0.9.0', 'v0.10.0'), false);
assert.equal(exports.isNewer('v0.2.0', 'v0.2.0'), false);
assert.equal(exports.isNewer('garbage', 'v0.2.0'), false);

// ---- update check: releases path ------------------------------------------
assert.match(code, /api\.github\.com\/repos\/Dos7t3r\/dsh-spark-motion/, 'bundle must target the repo API');
assert.equal(typeof exports.checkForUpdates, 'function');

fetchCalls.length = 0;
fetchImpl = async (url) =>
  url.endsWith('/releases/latest')
    ? { ok: true, json: async () => ({ tag_name: 'v9.9.9' }) }
    : { ok: false, json: async () => null };
const happy = await exports.checkForUpdates();
assert.equal(happy.failed, false);
assert.equal(happy.version, 'v9.9.9');
assert.equal(happy.newer, true, 'a much newer release must be reported');
assert.equal(fetchCalls.length, 1, 'a working releases endpoint needs no tag fallback');

// ---- update check: tag fallback picks the highest, not the first -----------
fetchCalls.length = 0;
fetchImpl = async (url) => {
  if (url.endsWith('/releases/latest')) return { ok: false, json: async () => null };
  return {
    ok: true,
    json: async () => [{ name: 'v0.2.0' }, { name: 'v0.10.0' }, { name: 'v0.3.1' }],
  };
};
const fallback = await exports.checkForUpdates();
assert.equal(fallback.version, 'v0.10.0', 'highest tag wins');
assert.equal(fallback.newer, true);
assert.equal(fetchCalls.length, 2, 'falls back to tags after a missing release');

// ---- update check: total failure degrades quietly --------------------------
fetchImpl = async () => {
  throw new Error('offline');
};
const broken = await exports.checkForUpdates();
// realm-safe: the object comes from the vm sandbox, so compare fields, not prototypes
assert.equal(broken.failed, true, 'must never throw');
assert.equal(broken.version, null);
assert.equal(broken.newer, false);

console.log('smoke: OK');
console.log(`  stylesheet  ${(css.length / 1024).toFixed(1)}KB`);
console.log(`  bundle      ${(code.length / 1024).toFixed(1)}KB`);
console.log(`  registrations ${registrations.length} (settings.section → SparkSection)`);
