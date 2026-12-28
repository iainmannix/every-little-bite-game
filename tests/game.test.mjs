import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { harness } from "./harness.mjs";
import test from "node:test";

const gameSource = readFileSync(new URL("../public/game.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");

test("start screen keeps artist credit, ink colours and EyePod layout", () => {
  assert.match(html, /ART BY <a href="https:\/\/x\.com\/Cordial_Lump" target="_blank" rel="noopener noreferrer">CORDIAL<\/a>/);
  assert.match(html, /menu-game-title/);
  assert.match(css, /grid-template-rows:\s*minmax\(0,\s*1fr\) minmax\(0,\s*1\.4fr\) auto/);
  assert.match(css, /inset:\s*auto 0 clamp\(6px,\s*1\.5cqh,\s*14px\)/);
  assert.match(css, /transform:\s*translateY\(clamp\(6px,\s*2\.6cqh,\s*22px\)\)/);
  assert.match(css, /--primary:\s*#783d63/);
  assert.match(css, /--secondary:\s*#e9ebe3/);
  assert.match(css, /--accent:\s*#ab879e/);
  assert.match(css, /\.status-row \{[^}]*color: var\(--primary\)/);
  assert.match(css, /\.eyepod-embed \.arena/);
  assert.doesNotMatch(gameSource, /setInterval\(/, "the app should not add continuous polling");
});

test("start, pause, resume and exit preserve UI state", () => {
  const { run, dom } = harness();
  assert.equal(run("game.mode"), "ready");
  assert.match(dom.overlay.firstElementChild.innerHTML, /data-action="start"/);
  run("startGame()");
  assert.equal(run("game.mode"), "running");
  assert.equal(run("game.snake.length"), 4);
  assert.equal(dom.overlay.hidden, true);
  run("pauseGame()");
  assert.equal(run("game.mode"), "paused");
  assert.match(dom.overlay.firstElementChild.innerHTML, /data-action="resume"/);
  run("resumeGame()");
  assert.equal(run("game.mode"), "running");
  run("pauseGame()");
  run("exitToStart()");
  assert.equal(run("game.mode"), "ready");
  assert.equal(run("game.snake.length"), 0);
  assert.equal(run("game.history.length"), 0);
  assert.match(dom.overlay.firstElementChild.innerHTML, /ART BY <a href="https:\/\/x\.com\/Cordial_Lump" target="_blank" rel="noopener noreferrer">CORDIAL<\/a>/);
});

test("red apples grow the snake, score ten, and keep their sticker designation", () => {
  const { run } = harness();
  run("startGame()");
  run("game.apple={x:game.snake[0].x+1,y:game.snake[0].y,sticker:2,angle:0}; game.powerApple=null");
  run("step()");
  assert.equal(run("game.score"), 10);
  assert.equal(run("game.snake.length"), 5);
  assert.equal(run("game.bites"), 1);
  assert.ok(run("game.apple.sticker >= 0 && game.apple.sticker < ART.stickers.length"));
  assert.equal(run("game.history.at(-1).score"), 10);
});

test("blue apple slows movement; a fresh red apple still has a random original sticker", () => {
  const { run } = harness();
  run("startGame()");
  run('game.apple={x:99,y:99,sticker:2,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"slow",id:9,sticker:0,angle:0}');
  run("step()");
  assert.equal(run("game.slowSteps"), 30);
  assert.equal(run("game.score"), 0);
  assert.equal(run("game.secondChance"), false);
  assert.equal(run("game.powerApple"), null);
  assert.equal(run("game.apple.kind"), null, "collecting blue replaces the unused red apple");
  assert.ok(run("game.apple.sticker >= 0 && game.apple.sticker < ART.stickers.length"));
});

test("the slow countdown ends without replacing other game messages", () => {
  const { run, dom } = harness(true);
  run("startGame(); game.apple = {x:0, y:0}; game.slowSteps = 2; step()");
  assert.equal(dom.status.textContent, "LITTLE STEPS · 1");
  run("step()");
  assert.equal(dom.status.textContent, "BACK TO NORMAL SPEED");
  run("game.slowSteps = 1; game.secondChance = true; step()");
  assert.equal(dom.status.textContent, "SECOND CHANCE READY");
  run("pauseGame()");
  assert.equal(dom.status.textContent, "PAUSED");
});

test("a collected bonus leaves two ordinary apples without another bonus", () => {
  const { run, dom } = harness();
  run("startGame(); Math.random = () => 0; game.bites = 2");
  run('game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"slow",id:9,sticker:0,angle:0}; step()');
  assert.equal(run("game.nextBonusBite"), 5);
  assert.equal(run("game.powerApple"), null, "no immediate replacement after eating a bonus");
  assert.equal(dom["rewind-ready"].hidden, true, "a slow apple does not show the rewind icon");
  for (let bite = 3; bite <= 4; bite += 1) {
    run('game.apple={x:game.snake[0].x+1,y:game.snake[0].y,sticker:0,angle:0}; step()');
    assert.equal(run("game.bites"), bite);
    assert.equal(run("game.powerApple"), null, "the cooldown excludes the first two ordinary apples");
  }
  run('game.apple={x:game.snake[0].x+1,y:game.snake[0].y,sticker:0,angle:0}; step()');
  const { apple, powerApple, cols, rows } = run("game");
  assert.equal(run("game.bites"), 5);
  assert.ok(powerApple && powerApple.y >= 2, "bonus returns below the HUD");
  const dx = Math.abs(apple.x - powerApple.x), dy = Math.abs(apple.y - powerApple.y);
  assert.ok(Math.hypot(Math.min(dx, cols - dx), Math.min(dy, rows - dy)) >= 5, "apples stay apart across wrapped edges");
});

test("wraparound movement remains safe", () => {
  const { run } = harness();
  run("startGame()");
  run('game.snake=[{x:23,y:8},{x:22,y:8},{x:21,y:8},{x:20,y:8}]; game.direction=DIRECTIONS.right; game.queuedDirection=DIRECTIONS.right; game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple=null');
  run("step()");
  assert.equal(run("game.mode"), "running");
  assert.equal(run("game.snake[0].x"), 0);
});

test("EyePod hardware navigates persistent menu selection and pauses through the centre button", () => {
  const { run, hardware, highlighted, messages } = harness(true);
  assert.deepEqual(highlighted(), ["start"]);
  hardware("direction", "down", true, "https://untrusted.example");
  assert.deepEqual(highlighted(), ["start"]);
  hardware("direction", "down");
  assert.deepEqual(highlighted(), ["rules"]);
  hardware("direction", "down", false);
  assert.deepEqual(highlighted(), ["rules"]);
  hardware("select");
  assert.equal(run("game.mode"), "rules");
  assert.deepEqual(highlighted(), ["close-guide"]);
  hardware("select");
  assert.equal(run("game.mode"), "ready");
  assert.deepEqual(highlighted(), ["rules"]);
  hardware("direction", "down");
  assert.deepEqual(highlighted(), ["artist"]);
  hardware("select");
  assert.equal(messages.at(-1), "eyepod:artist");
  assert.equal(run("game.mode"), "ready");
  hardware("direction", "down");
  assert.deepEqual(highlighted(), ["start"]);
  hardware("select");
  assert.equal(run("game.mode"), "running");
  const score = run("game.score");
  hardware("select");
  assert.equal(run("game.mode"), "paused");
  assert.deepEqual(highlighted(), ["resume"]);
  hardware("menu");
  hardware("resume");
  assert.equal(run("game.mode"), "paused", "Back preserves a manual pause");
  hardware("direction", "down");
  assert.deepEqual(highlighted(), ["start"]);
  hardware("direction", "up");
  hardware("select");
  assert.equal(run("game.mode"), "running");
  assert.equal(run("game.score"), score);
  hardware("menu");
  assert.equal(run("game.mode"), "paused");
  hardware("resume");
  assert.equal(run("game.mode"), "running");
  run('finish("over")');
  assert.deepEqual(highlighted(), ["start"]);
  hardware("direction", "down");
  assert.deepEqual(highlighted(), ["exit"]);
  hardware("select");
  assert.ok(messages.includes("eyepod:back"));
});

test("EyePod suspension during rewind restores the checkpoint and stops the clock", () => {
  for (const action of ["menu", "pause"]) {
    const { run, hardware } = harness(true);
    hardware("select");
    run("game.secondChance = true; game.secondChanceBonusId = 1; rewindAfterCollision()");
    assert.equal(run("game.mode"), "rewinding");
    hardware(action);
    assert.equal(run("game.mode"), "paused");
    assert.equal(run("timer"), null);
    hardware("resume");
    assert.equal(run("game.mode"), action === "menu" ? "running" : "paused");
  }
});
