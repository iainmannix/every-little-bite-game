import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { harness } from "./harness.mjs";

const js = readFileSync(new URL("../public/game.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("game artwork has source and e-ink files", () => {
  const names = [
    "approved-apples-atlas", "every-little-step-worms-together",
    "every-little-step-red-worm", "every-little-step-green-worm-last",
    "sticker-cordial", "sticker-betilla", "sticker-noslo",
    "sticker-hardware-cop", "sticker-seth-nova",
  ];
  for (const name of names) {
    const source = new URL(`../assets/${name}.webp`, import.meta.url);
    const ink = new URL(`../public/assets/${name}-ink.webp`, import.meta.url);
    assert.ok(statSync(source).size > 0, name);
    assert.ok(statSync(ink).size > 150, name);
  }
});
test("browser draws baked e-ink files directly without conversion", () => {
  assert.match(html, /classList\.add\("ink-game"\)/);
  assert.match(html, /every-little-step-worms-together-ink\.webp/);
  assert.match(js, /approved-apples-atlas-ink\.webp/);
  for (const name of ["cordial","betilla","noslo","hardware-cop","seth-nova"])
    assert.ok(js.includes("sticker-" + name + "-ink.webp"));
  assert.match(js, /context\.drawImage\(apple,/);
  assert.match(js, /context\.drawImage\(image,/);
  assert.doesNotMatch(js, /ditherOriginalAsset|inkDrawing|inkMenuAssets|getImageData|putImageData|toDataURL|INK_BAYER|prepareInkOverlayArtwork/);
  assert.doesNotMatch(html, /data-ink-source|data-ink-ready/);
  assert.doesNotMatch(css, /img\[data-ink-source\]/);
});

test("embedded readiness waits for artwork and tolerates a failed decode", async () => {
  const pending = Promise.withResolvers();
  const { messages, targets } = harness(true, () => pending.promise);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, []);
  pending.reject(new Error("failed decode"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ["eyepod:ready"]);
  assert.deepEqual(targets, ["https://iainmannix.com"]);
});

test("Guide shows all four instructions inside the single outer border", () => {
  const { dom, hardware } = harness(true);
  hardware("direction", "down");
  hardware("select");
  const guide = dom.overlay.firstElementChild.innerHTML;
  assert.match(guide, /aria-label="How to play Every Little Bite"/);
  assert.deepEqual(Array.from(guide.matchAll(/<p>(.*?)<\/p>/g), match => match[1]), [
    "Collect apples to grow.",
    "Avoid running into your own body.",
    "Blue apples slow your worm.",
    "Green apples save you from your next collision.",
  ]);
  assert.doesNotMatch(guide, /<table/);
  assert.doesNotMatch(css, /\.guide-table/);
  assert.match(css, /\.ink-game \.guide-panel,[\s\S]*?border: 1px solid rgba\(120,61,99,\.65\)/);
  assert.match(css, /\.ink-game \.guide-content,[\s\S]*?align-content: start;/);
  assert.match(css, /\.ink-game \.guide-panel \.guide-copy,[\s\S]*?border: 0;/);
  assert.match(css, /\.ink-game \.guide-panel \.guide-close,[\s\S]*?top: 7px;/);
  assert.match(css, /\.ink-game \.overlay\[data-mode="ready"\] \.art-credit,[\s\S]*?text-shadow: none;/);
});


test("Guide title is centered without X compensation, and close X has no box", () => {
  assert.match(css, /\.ink-game \.guide-content > \.guide-title \{[^}]*justify-self: center;[^}]*width: 100%;[^}]*padding: 0;/);
  assert.doesNotMatch(css, /padding: 0 clamp\(30px, 8cqw, 42px\)/);
  assert.doesNotMatch(css, /padding: 0 26px/);
  assert.match(css, /background: transparent;\s*border: 0;\s*border-radius: 0;\s*color: var\(--primary\);\s*box-shadow: none;\s*text-shadow: none;/);
});
