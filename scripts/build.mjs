#!/usr/bin/env node
/**
 * build.mjs — inline the sprite assets into a DSH client bundle.
 *
 * Why masks instead of <img>: DSH's own whale is a CSS mask over `currentColor`,
 * so masking keeps our mark crisp at any icon size and cheap to ship. A vertical
 * sprite strip of N frames is played by stepping `mask-position` through N stops:
 *
 *   mask-size: 100% (N * 100%)           -> the strip is N icon-heights tall
 *   stop i at t = i/N  with y = i*100/(N-1)
 *
 * The percentage works out because mask-position percentages resolve against
 * (container - image), i.e. -(N-1) icon-heights of travel, so p_i maps to exactly
 * -i icon-heights.
 *
 * Two dimensions drive the rendered mark:
 *   data-dsh-spark-kind      dsh | classic | new      (which artwork)
 *   data-dsh-spark-activity  thinking | writing | waiting | any
 *                                                      (which state of that artwork)
 * Classic has a state per activity; `new` and `dsh` ignore the activity axis.
 *
 * Usage: node scripts/build.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const readBuf = (p) => fs.readFileSync(path.join(root, p));

const ID = 'dsh-spark-motion';
const SPARK_COLOR = '#D97757';

/**
 * Sprite strips.
 *
 * `classic` is the Claude Desktop spark in three of its own states, matched to what
 * DSH is doing: plain thinking, running a tool / writing output, and waiting on you.
 * `new` is the 110-frame dot animation, which has no per-activity variants.
 *
 * [key, file, frameCount, frameMs, activity]
 */
const SOURCES = [
  ['classic-thinking', 'assets/classic-thinking.svg', 9, 90, 'thinking'],
  ['classic-writing', 'assets/classic-writing.svg', 8, 90, 'writing'],
  ['classic-waiting', 'assets/classic-waiting.svg', 16, 600, 'waiting'],
  ['new', 'assets/new-dots.webp', 110, 1000 / 30, 'any'],
  // One-shot: plays once when the mark is clicked, then hands back to the loop.
  ['classic-tickle', 'assets/classic-tickle.svg', 7, 40, 'tickle'],
];

/** Kinds whose mark is replaced. `dsh` is absent on purpose: it leaves DSH alone. */
const KINDS = ['classic', 'new'];

const MIME = { '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const pct = (n) => n.toFixed(4).replace(/\.?0+$/, '');

/** Frame-by-frame keyframes for one vertical strip. */
function keyframes(name, frames) {
  const stops = [];
  for (let i = 0; i < frames; i += 1) {
    const t = pct((i * 100) / frames);
    const y = pct((i * 100) / (frames - 1));
    stops.push(`  ${t}%{-webkit-mask-position:0 ${y}%;mask-position:0 ${y}%}`);
  }
  return `@keyframes ${name}{\n${stops.join('\n')}\n}`;
}

const motion = [];
const vars = [];
const strips = [];

for (const [key, file, frames, frameMs, activity] of SOURCES) {
  const raw = readBuf(file);
  const ext = path.extname(file);
  // A standalone SVG used as a mask MUST carry xmlns and an intrinsic size; the
  // shipped sprite strip has neither (it is only ever inlined into HTML), and as a
  // CSS mask such an SVG silently renders nothing.
  const normalized = file.endsWith('.svg')
    ? Buffer.from(
        raw
          .toString('utf8')
          .replace(
            /^<svg[^>]*>/,
            `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="${frames * 100}" viewBox="0 0 100 ${frames * 100}" preserveAspectRatio="none">`,
          ),
        'utf8',
      )
    : raw;

  const uri = `data:${MIME[ext]};base64,${normalized.toString('base64')}`;
  const duration = pct(frames * frameMs);

  vars.push(`  --dsh-spark-${key}-mask: url("${uri}");`);
  motion.push(keyframes(`dshspark-${key}`, frames));
  motion.push(
    `[data-dsh-spark-pv="${key}"]{` +
      `-webkit-mask-image:var(--dsh-spark-${key}-mask);mask-image:var(--dsh-spark-${key}-mask);` +
      `-webkit-mask-size:100% ${frames * 100}%;mask-size:100% ${frames * 100}%;` +
      `animation:dshspark-${key} ${duration}ms steps(1,end) infinite}`,
  );

  strips.push({ key, frames, duration, activity, kind: key.startsWith('classic') ? 'classic' : key });
  console.log(
    `  ${key.padEnd(17)} ${String(frames).padStart(3)}f  ${frameMs.toFixed(2)}ms  ${(normalized.length / 1024).toFixed(1)}KB  → ${activity}`,
  );
}

/**
 * One selector per (kind, strip). `new` ignores the activity axis, so it gets a
 * single rule; classic gets one rule per activity, with `thinking` doubling as the
 * fallback for any activity we did not model.
 */
function selectorFor({ kind, activity }) {
  const base = `html[data-dsh-spark-kind="${kind}"]`;
  if (kind === 'new') return `    ${base} [class*="runningIcon"]::before`;
  if (activity === 'thinking') {
    return (
      `    ${base}:not([data-dsh-spark-activity]) [class*="runningIcon"]::before,\n` +
      `    ${base}[data-dsh-spark-activity="thinking"] [class*="runningIcon"]::before`
    );
  }
  return `    ${base}[data-dsh-spark-activity="${activity}"] [class*="runningIcon"]::before`;
}

const loops = strips.filter((strip) => strip.activity !== 'tickle');
const tickle = strips.filter((strip) => strip.activity === 'tickle');

const perStrip = loops
  .map(
    (strip) =>
      `${selectorFor(strip)}{` +
      `-webkit-mask-image:var(--dsh-spark-${strip.key}-mask);mask-image:var(--dsh-spark-${strip.key}-mask);` +
      `-webkit-mask-size:100% ${strip.frames * 100}%;mask-size:100% ${strip.frames * 100}%;` +
      `animation:dshspark-${strip.key} ${strip.duration}ms steps(1,end) infinite}`,
  )
  .join('\n');

// Hide the shipped whale layers only for the kinds we actually replace.
const hideSelectors = KINDS.flatMap((k) => [
  `html[data-dsh-spark-kind="${k}"] [class*="runningWhaleAnimated"]`,
  `html[data-dsh-spark-kind="${k}"] [class*="runningWhaleStill"]`,
]).join(',\n    ');

const beforeSelectors = KINDS.map(
  (k) => `html[data-dsh-spark-kind="${k}"] [class*="runningIcon"]::before`,
).join(',\n    ');

// Click-to-tickle. The classic spark used to shrink once when clicked; reproduce it
// by swapping the loop for a one-shot run of the 7-frame tickle strip. The attribute
// is set for one animation length (7 * 40ms + slack) and then removed, which hands
// the mark back to whichever loop the current activity selected.
const tickleRules = tickle
  .map(
    (strip) =>
      `html[data-dsh-spark-kind="classic"][data-dsh-spark-tickle] [class*="runningIcon"]::before{` +
      `-webkit-mask-image:var(--dsh-spark-${strip.key}-mask);mask-image:var(--dsh-spark-${strip.key}-mask);` +
      `-webkit-mask-size:100% ${strip.frames * 100}%;mask-size:100% ${strip.frames * 100}%;` +
      `animation:dshspark-${strip.key} ${strip.duration}ms steps(1,end) 1!important}`,
  )
  .join('\n');

// Icon box sizing. DSH draws the indicator at calc(14px + font delta), which reads
// small beside the status text; these let the mark grow without touching anything
// else. Applied only for our kinds, so "DeepSeek original" keeps DSH's own size.
const SPARK_SIZES = [
  ['s', 16],
  ['m', 20],
  ['l', 24],
  ['xl', 28],
];
const sizeRules = `${SPARK_SIZES.map(([k, px]) => `html[data-dsh-spark-size="${k}"]{--dsh-spark-box:${px}px}`).join('\n')}
${KINDS.map((k) => `html[data-dsh-spark-kind="${k}"] [class*="runningIcon"]`).join(',\n')}{
  width:var(--dsh-spark-box,20px)!important;
  height:var(--dsh-spark-box,20px)!important;
  min-width:var(--dsh-spark-box,20px)!important;
  min-height:var(--dsh-spark-box,20px)!important;
}`;

// Coexistence with the dsh-claude-style skin. With brand=claude that skin hides
// DSH's own running icon and draws its own four-dot orbit loader in the same row;
// painting into a display:none element does nothing. While one of our kinds is
// active we re-open that slot and retire the skin's imitation. For kind="dsh" we
// stay out of the way entirely, so the skin still wins.
const claudeStyleCompat = `@media (prefers-reduced-motion: no-preference){
${KINDS.map(
  (k) => `  html[data-dsh-spark-kind="${k}"] body[data-dsh-claude-style] [data-dsh-claude-part~="running-icon"]{display:inline-flex!important}
  html[data-dsh-spark-kind="${k}"] body[data-dsh-claude-style] .dsh-claude-chat-wait-loader{display:none!important}`,
).join('\n')}
}`;

const css = `:root{
  --dsh-spark-color:${SPARK_COLOR};
${vars.join('\n')}
}
${motion.join('\n')}

[data-dsh-spark-pv]{
  display:block;width:20px;height:20px;background-color:var(--dsh-spark-color,${SPARK_COLOR});
  -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;
  -webkit-mask-position:0 0;mask-position:0 0;
}

@media (prefers-reduced-motion: no-preference){
  @supports ((-webkit-mask-image:url("")) or (mask-image:url(""))){
    ${hideSelectors}{
      display:none!important;
    }
    ${beforeSelectors}{
      content:"";position:absolute;inset:0;display:block;
      background-color:var(--dsh-spark-color,${SPARK_COLOR});
      -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;
      -webkit-mask-position:0 0;mask-position:0 0;
    }
${perStrip}
  }
}

${sizeRules}

${claudeStyleCompat}

${tickleRules}

${read('src/section.css')}
`;

const pkg = JSON.parse(read('package.json'));
const body = read('src/client.js')
  .replace('__CSS__', () => JSON.stringify(css))
  .replace('__VERSION__', () => JSON.stringify(pkg.version));

const bundle = `window.__ModuleLoader__.load({
	id: ${JSON.stringify(ID)},
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
${body}
		return module.exports;
	}
});
`;

fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
fs.writeFileSync(path.join(root, 'lib/client.js'), bundle);
console.log(`\nwrote lib/client.js  ${(bundle.length / 1024).toFixed(1)}KB`);
