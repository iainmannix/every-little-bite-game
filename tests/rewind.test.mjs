import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./harness.mjs";

function runningGame() {
  const game = harness();
  game.run("startGame()");
  return game;
}

const collision = 'game.snake = [{x:5,y:5},{x:5,y:6},{x:6,y:6},{x:6,y:5},{x:7,y:5}]; game.direction = DIRECTIONS.right; game.queuedDirection = DIRECTIONS.right; game.apple = {x:99,y:99,sticker:0,angle:0}; game.powerApple = null; step()';

test("death immediately ends the game if no green apple was collected", () => {
  const { run, dom } = runningGame();
  assert.equal(run("game.secondChance"), false);
  run(collision);
  assert.equal(run("game.mode"), "over");
  const result = dom.overlay.firstElementChild.innerHTML;
  assert.match(result, /TRY AGAIN/);
  for (const art of ["red-worm", "green-worm-last"]) assert.ok(result.includes(art + "-ink.webp"));
  assert.equal(run("game.history.length"), 1, "collision does not save an unsafe checkpoint");
});

test("collecting green stores a one-use rewind; restoring 8 seconds rewinds score and coordinates", () => {
  const { run, dom } = runningGame();
  run('game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"second",id:41,sticker:0,angle:0}; game.history=[]; recordCheckpoint()');
  run("step()");
  assert.equal(run("game.secondChance"), true, "the green fruit grants a rewind");
  assert.equal(run("game.secondChanceBonusId"), 41);
  assert.equal(dom["rewind-ready"].hidden, false, "the indicator appears only when rewind is banked");
  // Advance farther than eight seconds, putting a score increase inside the
  // interval that must be undone. No wall or timer may trigger a death.
  // Never accidentally catch a random red apple before the deliberate score event.
  run('game.apple={x:99,y:99,sticker:0,angle:0}');
  for (let i = 0; i < 72; i++) {
    if (i === 35) run('game.apple={x:(game.snake[0].x+1)%game.cols,y:game.snake[0].y,sticker:3,angle:0}');
    if (i === 36) run('game.apple={x:99,y:99,sticker:0,angle:0}');
    run("step()");
    assert.equal(run("game.mode"), "running");
  }
  assert.equal(run("game.score"), 10);
  assert.ok(run("game.elapsedMs") > 8000);
  const expected = JSON.parse(run("JSON.stringify(game.history.filter(s=>s.elapsedMs<=game.elapsedMs+game.moveDurationMs-REWIND_MS).at(-1)||game.history[0])"));
  assert.equal(expected.score, 0, "eight seconds before death predates the scored apple");
  run(collision);
  assert.equal(run("game.mode"), "rewinding", "the game enters a genuine reverse-play phase");
  assert.equal(dom["rewind-ready"].hidden, true, "the indicator disappears as rewind is used");
  assert.equal(run("game.spentRewindIds.has(41)"), true, "green is spent as rewind starts");
  assert.equal(dom.status.textContent, "REWINDING");
  const firstPlaybackMs = run("game.rewind.frames.at(-1).elapsedMs");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs * .25)");
  const quarterPlaybackMs = run("game.rewind.playbackMs");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs * .75)");
  const threeQuarterPlaybackMs = run("game.rewind.playbackMs");
  assert.ok(firstPlaybackMs - quarterPlaybackMs > quarterPlaybackMs - threeQuarterPlaybackMs,
    "reverse playback starts fast and slows near the end");
  assert.equal(run("game.mode"), "rewinding", "no normal movement during playback");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs)");
  assert.equal(run("game.mode"), "running", "rewind resumes automatically after finishing");
  assert.equal(run("game.secondChance"), false, "green is spent after the collision");
  assert.equal(dom["rewind-ready"].hidden, true);
  assert.equal(run("game.nextBonusBite >= game.bites + 3"), true, "rewinding cannot skip the bonus cooldown");
  assert.equal(run("game.secondChanceBonusId"), null);
  assert.equal(run("game.spentRewindIds.has(41)"), true);
  assert.equal(run("game.score"), expected.score);
  assert.equal(run("game.elapsedMs"), expected.elapsedMs);
  assert.equal(run("JSON.stringify(game.snake)"), JSON.stringify(expected.snake));
  assert.equal(run("game.previousSnake.length"), run("game.snake.length"));
  assert.equal(dom.status.textContent, "REWOUND");
  assert.ok(run("game.history.every(s=>s.elapsedMs<=game.elapsedMs)"), "future checkpoints are discarded");

  // A second death, with no new green fruit, must end the game normally.
  run(collision);
  assert.equal(run("game.mode"), "over");
});

test("rewind before green pickup removes its spent apple from the restored field", () => {
  const { run } = runningGame();
  run('game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"second",id:77,sticker:0,angle:0}; game.history=[]; recordCheckpoint()');
  run("step()");
  assert.equal(run("game.secondChance"), true);
  run(collision);
  assert.equal(run("game.mode"), "rewinding");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs * .5)");
  assert.equal(run("game.mode"), "rewinding");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs)");
  assert.equal(run("game.mode"), "running");
  assert.equal(run("game.secondChance"), false);
  assert.equal(run("game.powerApple"), null, "consumed green apple cannot be picked up again");
  assert.equal(run("game.spentRewindIds.has(77)"), true);
});

test("pausing does not use up the eight-second history window", () => {
  const { run } = runningGame();
  for (let i = 0; i < 6; i++) run("step()");
  const elapsed = run("game.elapsedMs");
  run("pauseGame()");
  run("resumeGame()");
  assert.equal(run("game.elapsedMs"), elapsed);
  assert.equal(run("game.history.at(-1).elapsedMs"), elapsed);
});

test("collision before eight seconds plays the available history backward, then resumes", () => {
  const { run } = runningGame();
  run('game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"second",id:55,sticker:0,angle:0}; game.history=[]; recordCheckpoint()');
  run("step()");
  run(collision);
  assert.equal(run("game.mode"), "rewinding");
  assert.ok(run("game.rewind.durationMs") >= 700, "short rewinds remain visible");
  run("step()");
  assert.equal(run("game.mode"), "rewinding", "normal step is disabled during reverse playback");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs)");
  assert.equal(run("game.mode"), "running");
  assert.equal(run("game.elapsedMs"), 0, "restores the earliest safe checkpoint");
  assert.equal(run("game.secondChance"), false);
});

test("pause input cannot interrupt a running rewind animation", () => {
  const { run } = runningGame();
  run('game.apple={x:99,y:99,sticker:0,angle:0}; game.powerApple={x:game.snake[0].x+1,y:game.snake[0].y,kind:"second",id:68,sticker:0,angle:0}; game.history=[]; recordCheckpoint()');
  run("step()");
  run(collision);
  assert.equal(run("game.mode"), "rewinding");
  run("pauseGame()");
  assert.equal(run("game.mode"), "rewinding");
  run("renderRewindFrame(game.rewind.startAt + game.rewind.durationMs)");
  assert.equal(run("game.mode"), "running");
});

console.log("Every Little Bite: earned green rewind and eight-second checkpoint regressions passed.");
