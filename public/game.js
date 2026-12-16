const launcherOrigins = new Set([
  "https://iainmannix.com",
  "https://www.iainmannix.com",
  "https://preview.iainmannix.com",
  "https://eyepod-smoke.iainmannix.com",
]);

function getLauncherOrigin() {
  if (window.parent === window || new URLSearchParams(window.location.search).get("embed") !== "eyepod") return null;
  try {
    const { origin } = new URL(document.referrer);
    return launcherOrigins.has(origin) ? origin : null;
  } catch {
    return null;
  }
}

const launcherOrigin = getLauncherOrigin();

function returnToLauncher() {
  if (!launcherOrigin) return false;
  window.parent.postMessage({ type: "eyepod:back" }, launcherOrigin);
  return true;
}

const canvas = document.querySelector("#game");
const context = canvas.getContext("2d");
const arena = document.querySelector("#arena");
const overlay = document.querySelector("#overlay");
const scoreLabel = document.querySelector("#score");
const rewindReady = document.querySelector("#rewind-ready");
const statusLabel = document.querySelector("#status");
const theme = getComputedStyle(document.documentElement);
const COLORS = Object.freeze({
  primary: theme.getPropertyValue("--primary").trim(),
  secondary: theme.getPropertyValue("--secondary").trim(),
  accent: theme.getPropertyValue("--accent").trim(),
});

const ART = {
  apple: "./assets/approved-apples-atlas-ink.webp",
  stickers: [
    "./assets/sticker-cordial-ink.webp",
    "./assets/sticker-betilla-ink.webp",
    "./assets/sticker-noslo-ink.webp",
    "./assets/sticker-hardware-cop-ink.webp",
    "./assets/sticker-seth-nova-ink.webp",
  ],
};
const images = {};
for (const [name, paths] of Object.entries(ART)) {
  images[name] = (Array.isArray(paths) ? paths : [paths]).map(path => {
    const img = new Image();
    img.decoding = "async";
    img.addEventListener("load", () => draw(performance.now()));
    img.src = path;
    return img;
  });
}

const DIRECTIONS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const BEST_KEY = "every-little-bite-best";
let best = 0;
try { best = Math.max(0, Number(localStorage.getItem(BEST_KEY)) || 0); }
catch { /* Game still works if storage is disabled. */ }

const game = {
  pausedByMenu: false,
  mode: "ready",
  cols: 24,
  rows: 18,
  snake: [],
  wormPalette: 0,
  direction: DIRECTIONS.right,
  queuedDirection: DIRECTIONS.right,
  apple: null,
  secondChance: false,
  secondChanceBonusId: null,
  powerApple: null,
  bonusSequence: 0,
  nextBonusBite: 0,
  spentRewindIds: new Set(),
  history: [],
  rewind: null,
  elapsedMs: 0,
  slowSteps: 0,
  score: 0,
  bites: 0,
  tick: 0,
  canvasWidth: 0,
  canvasHeight: 0,
  previousSnake: [],
  moveStartedAt: 0,
  moveDurationMs: 155,
  renderFrameId: 0,
  lastPaintAt: 0,
};
let timer = null;
let pointerStart = null;
const REWIND_MS = 8000;

/* Preserve eight seconds of ACTIVE gameplay states, excluding time paused.
   A stored frame is always safe: no collision is ever checkpointed. */
function recordCheckpoint() {
  game.history.push({
    elapsedMs: game.elapsedMs,
    snake: game.snake.map(part => ({ ...part })),
    direction: game.direction,
    queuedDirection: game.queuedDirection,
    apple: game.apple ? { ...game.apple } : null,
    powerApple: game.powerApple ? { ...game.powerApple } : null,
    slowSteps: game.slowSteps,
    score: game.score,
    bites: game.bites,
    nextBonusBite: game.nextBonusBite,
    tick: game.tick,
    scoreCorner,
  });
  // Keep the checkpoint immediately before the target boundary.
  while (game.history.length > 1 && game.history[1].elapsedMs <= game.elapsedMs - REWIND_MS) {
    game.history.shift();
  }
}

// Rewind the actual stored frames on screen, fast at first and slowing
// toward the restored point. Rendering is time-driven; gameplay cannot advance.
function rewindAfterCollision() {
  if (!game.secondChance || !game.history.length) return false;
  const targetMs = game.elapsedMs - REWIND_MS;
  let index = 0;
  for (let i = game.history.length - 1; i >= 0; i--) {
    if (game.history[i].elapsedMs <= targetMs) { index = i; break; }
  }
  const frames = game.history.slice(index);
  const rewindSpan = frames.at(-1).elapsedMs - frames[0].elapsedMs;
  const spentId = game.secondChanceBonusId;
  if (spentId !== null) game.spentRewindIds.add(spentId);
  clearTimeout(timer);
  timer = null;
  stopRendering();
  game.mode = "rewinding";
  rewindReady.hidden = true;
  overlay.hidden = true;
  game.rewind = {
    frames,
    index,
    startAt: performance.now(),
    // Eight seconds of game motion play back in about 2.8 seconds; a short
    // run takes proportionally less time. Cubic ease-out slows near the end.
    durationMs: Math.max(700, Math.min(2800, 450 + rewindSpan * .30)),
  };
  statusLabel.textContent = "REWINDING";
  game.renderFrameId = requestAnimationFrame(renderRewindFrame);
  return true;
}

function renderRewindFrame(now) {
  if (game.mode !== "rewinding" || !game.rewind) return;
  const { frames, startAt, durationMs } = game.rewind;
  const progress = Math.max(0, Math.min(1, (now - startAt) / durationMs));
  if (progress >= 1) {
    completeRewind();
    return;
  }
  const eased = 1 - (1 - progress) ** 3;
  const earliest = frames[0].elapsedMs;
  const latest = frames.at(-1).elapsedMs;
  const playbackMs = latest - (latest - earliest) * eased;
  game.rewind.playbackMs = playbackMs;
  // The later checkpoint becomes the start of each reverse movement;
  // interpolate the head and every body segment back to the earlier one.
  let laterIndex = frames.length - 1;
  while (laterIndex > 1 && frames[laterIndex - 1].elapsedMs >= playbackMs) {
    laterIndex -= 1;
  }
  const earlier = frames[Math.max(0, laterIndex - 1)];
  const later = frames[laterIndex];
  const span = Math.max(1, later.elapsedMs - earlier.elapsedMs);
  const fraction = Math.max(0, Math.min(1, (later.elapsedMs - playbackMs) / span));
  game.previousSnake = later.snake.map(part => ({ ...part }));
  game.snake = earlier.snake.map(part => ({ ...part }));
  game.apple = earlier.apple ? { ...earlier.apple } : null;
  game.powerApple = earlier.powerApple ? { ...earlier.powerApple } : null;
  game.score = earlier.score;
  game.bites = earlier.bites;
  game.nextBonusBite = earlier.nextBonusBite;
  game.slowSteps = earlier.slowSteps;
  game.tick = earlier.tick;
  // Face opposite to the direction of travel while visibly moving backward.
  game.direction = { x: -later.direction.x, y: -later.direction.y };
  scoreCorner = earlier.scoreCorner;
  floatingScore.dataset.corner = scoreCorner;
  scoreLabel.textContent = pad(game.score);
  game.moveDurationMs = span;
  game.moveStartedAt = now - fraction * span;
  draw(now);
  game.renderFrameId = requestAnimationFrame(renderRewindFrame);
}

function completeRewind() {
  if (game.mode !== "rewinding" || !game.rewind) return;
  const { frames, index } = game.rewind;
  const snapshot = frames[0];
  stopRendering();
  game.snake = snapshot.snake.map(part => ({ ...part }));
  game.direction = snapshot.direction;
  game.queuedDirection = snapshot.queuedDirection;
  game.apple = snapshot.apple ? { ...snapshot.apple } : null;
  game.powerApple = snapshot.powerApple ? { ...snapshot.powerApple } : null;
  // The spent green apple may appear during historical playback, but never
  // becomes collectible again if it existed at the restored checkpoint.
  if (game.powerApple?.kind === "second" && game.spentRewindIds.has(game.powerApple.id)) {
    game.powerApple = null;
  }
  game.score = snapshot.score;
  game.bites = snapshot.bites;
  // A spent rewind does not make another bonus immediately available.
  game.nextBonusBite = Math.max(snapshot.nextBonusBite, game.bites + 3);
  game.tick = snapshot.tick;
  game.slowSteps = snapshot.slowSteps;
  game.elapsedMs = snapshot.elapsedMs;
  scoreCorner = snapshot.scoreCorner;
  game.history = game.history.slice(0, index + 1);
  game.secondChance = false;
  game.secondChanceBonusId = null;
  game.rewind = null;
  game.previousSnake = game.snake.map(part => ({ ...part }));
  game.moveStartedAt = performance.now();
  game.moveDurationMs = tickDuration();
  game.mode = "running";
  updateHud();
  statusLabel.textContent = "REWOUND";
  overlay.hidden = true;
  draw(game.moveStartedAt, true);
  canvas.focus({ preventScroll: true });
  startRendering();
  scheduleTick();
}

const RENDER_INTERVAL = 1000 / 45; // A few visual frames per grid step without an always-on 60fps loop.

function tickDuration() {
  const normal = Math.max(78, 155 - Math.floor(game.score / 40) * 5);
  return game.slowSteps > 0 ? Math.round(normal * 1.65) : normal;
}
function stopRendering() {
  cancelAnimationFrame(game.renderFrameId);
  game.renderFrameId = 0;
}
function renderFrame(now) {
  if (game.mode !== "running") return;
  if (now - game.lastPaintAt >= RENDER_INTERVAL) {
    game.lastPaintAt = now;
    draw(now);
  }
  game.renderFrameId = requestAnimationFrame(renderFrame);
}
function startRendering() {
  stopRendering();
  game.lastPaintAt = -Infinity;
  game.renderFrameId = requestAnimationFrame(renderFrame);
}

function pad(value) {
  return String(value).padStart(4, "0");
}

const floatingScore = document.querySelector(".status-row");
let scoreCorner = "tl";
function positionScore() {
  if (!game.snake.length || !floatingScore) return;
  const head = game.snake[0];
  const nearLeft = head.x < 5, nearRight = head.x >= game.cols - 5;
  const nearTop = head.y < 4, nearBottom = head.y >= game.rows - 4;
  const corners = {
    tl: nearLeft && nearTop,
    tr: nearRight && nearTop,
    bl: nearLeft && nearBottom,
    br: nearRight && nearBottom,
  };
  // Move only when the worm approaches the score's current corner.
  // Pick the farthest corner and avoid jitter as the worm advances.
  if (corners[scoreCorner]) {
    scoreCorner = ({ tl: "br", tr: "bl", bl: "tr", br: "tl" })[scoreCorner];
  }
  floatingScore.dataset.corner = scoreCorner;
}

function updateHud() {
  scoreLabel.textContent = pad(game.score);
  rewindReady.hidden = game.mode !== "running" || !game.secondChance;
  positionScore();
  if (game.mode === "running" && game.secondChance) statusLabel.textContent = "SECOND CHANCE READY";
  else if (game.mode === "running" && game.slowSteps > 0) statusLabel.textContent = "LITTLE STEPS · " + game.slowSteps;
}

let rulesReturnMode = "ready";
let selectedMenuButton = null;
function showOverlay() {
  selectedMenuButton = null;
  if (game.mode === "running") {
    overlay.hidden = true;
    return;
  }
  overlay.hidden = false;
  overlay.dataset.mode = game.mode;
  const wormSource = "./assets/every-little-step-worms-together-ink.webp";
  const artwork = '<img class="worm-art" src="' + wormSource + '" width="480" height="275" alt="">';
  const title = '<div class="menu-game-title" aria-label="Every Little Bite"><span class="title-line">EVERY</span><span class="title-line title-little">LITTLE</span><span class="title-line">BITE</span></div>';
  const button = (action, label) => '<button type="button" data-action="' + action + '">' + label + '</button>';
  const actions = (...items) => '<div class="menu-actions">' + items.join("") + '</div>';
  const startScreen = title + artwork + actions(button("start", "START"), button("rules", "GUIDE")) +
    '<small class="art-credit">ART BY <a href="https://x.com/Cordial_Lump" target="_blank" rel="noopener noreferrer">CORDIAL</a></small>';
  let content;
  if (game.mode === "ready") {
    content = startScreen;
  } else if (game.mode === "rules") {
    content = startScreen + '<div class="guide-popup" role="dialog" aria-modal="true" aria-label="Game guide">' +
      '<div class="guide-panel">' +
      '<button class="guide-close" type="button" data-action="close-guide" aria-label="Close guide" title="Close guide">×</button>' +
      '<div class="guide-content">' +
      '<div class="menu-game-title guide-title" aria-label="Every Little Bite"><span class="title-line">EVERY</span><span class="title-line title-little">LITTLE</span><span class="title-line">BITE</span></div>' +
      '<div class="guide-copy" aria-label="How to play Every Little Bite">' +
      '<p>Collect apples to grow.</p>' +
      '<p>Avoid running into your own body.</p>' +
      '<p>Blue apples slow your worm.</p>' +
      '<p>Green apples save you from your next collision.</p>' +
      '</div></div></div></div>';
  } else if (game.mode === "paused") {
    content = title + actions(button("resume", "RESUME"), button("start", "RESTART"), button("exit", "EXIT"));
  } else {
    const resultArt = ["./assets/every-little-step-red-worm-ink.webp", "./assets/every-little-step-green-worm-last-ink.webp"]
      .map(src => '<img src="' + src + '" alt="">').join("");
    content = title + '<div class="result-worms" aria-hidden="true">' + resultArt + '</div>' + actions(button("start", "TRY AGAIN"), button("exit", "EXIT"));
  }
  overlay.firstElementChild.className = "overlay-card";
  overlay.firstElementChild.innerHTML = content;
  if (game.mode === "rules") {
    overlay.querySelectorAll(".overlay-card > .menu-actions button").forEach(button => { button.tabIndex = -1; });
    overlay.querySelector(".guide-close")?.focus({ preventScroll: true });
  }
  if (launcherOrigin) selectMenuButton(menuButtons()[0]);
}
function chooseBoard() {
  // The launcher has a landscape-sized viewport even on a narrow phone.
  // Keep its cells approximately square rather than stretching a portrait board.
  if (document.documentElement.classList.contains("eyepod-embed")) {
    const rect = arena.getBoundingClientRect();
    const cell = Math.max(7, Math.min(rect.width, rect.height) / 12);
    game.cols = Math.max(12, Math.round(rect.width / cell));
    game.rows = Math.max(10, Math.round(rect.height / cell));
    return;
  }
  const mobile = matchMedia("(max-width: 580px)").matches;
  game.cols = mobile ? 18 : 24;
  game.rows = mobile ? 24 : 18;
}

function randomEmptyCell(exclude = [], minRow = 0, awayFrom = null, distance = 0) {
  const occupied = new Set(game.snake.map(part => part.y * game.cols + part.x));
  for (const item of exclude) if (item) occupied.add(item.y * game.cols + item.x);
  const empty = [];
  for (let i = minRow * game.cols; i < game.cols * game.rows; i += 1) {
    if (occupied.has(i)) continue;
    if (awayFrom) {
      const x = i % game.cols, y = Math.floor(i / game.cols);
      // The field wraps: measure proximity across opposite borders as well.
      const dx = Math.abs(x - awayFrom.x), dy = Math.abs(y - awayFrom.y);
      const nearX = Math.min(dx, game.cols - dx);
      const nearY = Math.min(dy, game.rows - dy);
      if (nearX * nearX + nearY * nearY < distance * distance) continue;
    }
    empty.push(i);
  }
  if (!empty.length) return null;
  const index = empty[Math.floor(Math.random() * empty.length)];
  return { x: index % game.cols, y: Math.floor(index / game.cols) };
}
function chooseApple() {
  const cell = randomEmptyCell([game.powerApple]);
  if (!cell) { finish("won"); return; }
  game.apple = {
    ...cell, kind: null,
    sticker: Math.floor(Math.random() * ART.stickers.length),
    angle: (Math.random() - .5) * .3,
  };
  // The bonus appears alongside the regular apple after two normal bites.
  // A 30% roll gives Slow around 22% and Rewind around 8% of eligible spawns.
  // Never offer a second rewind while one is already banked.
  if (!game.powerApple && game.bites >= 2 && game.bites >= game.nextBonusBite && Math.random() < .30) {
    const bonusCell = randomEmptyCell([game.apple], 2, game.apple, 5);
    if (bonusCell) game.powerApple = {
      ...bonusCell,
      kind: !game.secondChance && Math.random() < .26 ? "second" : "slow",
      id: ++game.bonusSequence,
      sticker: 0, angle: 0,
    };
  }
}

function startGame() {
  scoreCorner = "tl";
  clearTimeout(timer);
  chooseBoard();
  game.wormPalette = 0; // One native ink worm palette for every run.
  const x = Math.floor(game.cols * .38);
  const y = Math.floor(game.rows * .5);
  game.snake = Array.from({ length: 4 }, (_, index) => ({ x: x - index, y }));
  game.direction = DIRECTIONS.right;
  game.queuedDirection = DIRECTIONS.right;
  game.mode = "running";
  game.score = 0;
  game.bites = 0;
  game.secondChance = false;
  game.secondChanceBonusId = null;
  game.powerApple = null;
  game.bonusSequence = 0;
  game.nextBonusBite = 0;
  game.spentRewindIds.clear();
  game.history = [];
  game.rewind = null;
  game.elapsedMs = 0;
  game.slowSteps = 0;
  game.tick = 0;
  game.previousSnake = game.snake.map(part => ({ ...part }));
  game.moveStartedAt = performance.now();
  game.moveDurationMs = tickDuration();
  chooseApple();
  recordCheckpoint();
  updateHud();
  showOverlay();
  statusLabel.textContent = "FIND YOUR FIRST APPLE";
  resizeCanvas();
  canvas.focus({ preventScroll: true });
  startRendering();
  scheduleTick();
}

function finish(mode) {
  clearTimeout(timer);
  timer = null;
  stopRendering();
  game.mode = mode;
  if (game.score > best) {
    best = game.score;
    try { localStorage.setItem(BEST_KEY, String(best)); }
    catch { /* Storage may be disabled. */ }
  }
  updateHud();
  statusLabel.textContent = mode === "won" ? "YOU FILLED THE WHOLE FIELD!" : "ONE MORE TRY?";
  showOverlay();
  draw(performance.now(), true);
}

function suspendGame(byMenu = false) {
  if (game.mode === "rewinding") completeRewind();
  pauseGame(byMenu);
}

function pauseGame(byMenu = false) {
  if (game.mode !== "running") return;
  clearTimeout(timer);
  timer = null;
  stopRendering();
  game.mode = "paused";
  game.pausedByMenu = byMenu;
  statusLabel.textContent = "PAUSED";
  updateHud();
  showOverlay();
}

// Clear the last frame before showing the translucent menu.
function exitToStart() {
  if (game.mode !== "paused" && game.mode !== "over" && game.mode !== "won") return;
  if (returnToLauncher()) return;
  clearTimeout(timer);
  timer = null;
  stopRendering();
  game.mode = "ready";
  game.snake = [];
  game.previousSnake = [];
  game.apple = null;
  game.score = 0;
  game.bites = 0;
  game.secondChance = false;
  game.secondChanceBonusId = null;
  game.powerApple = null;
  game.bonusSequence = 0;
  game.nextBonusBite = 0;
  game.spentRewindIds.clear();
  game.history = [];
  game.rewind = null;
  game.elapsedMs = 0;
  game.slowSteps = 0;
  pointerStart = null;
  rulesReturnMode = "ready";
  context.clearRect(0, 0, game.canvasWidth, game.canvasHeight);
  statusLabel.textContent = "USE ARROWS, WASD OR SWIPE TO MOVE";
  updateHud();
  showOverlay();
}

function resumeGame() {
  if (game.mode !== "paused") return;
  game.mode = "running";
  statusLabel.textContent = "BACK TO BITING";
  updateHud();
  showOverlay();
  canvas.focus({ preventScroll: true });
  game.moveStartedAt = performance.now() - game.moveDurationMs;
  startRendering();
  scheduleTick();
}

function steer(directionName) {
  if (game.mode !== "running") return;
  const next = DIRECTIONS[directionName];
  if (!next) return;
  // Compare against the direction actually used on the last step.
  // Two rapid turns cannot force a 180-degree reversal before the next tick.
  if (next.x === -game.direction.x && next.y === -game.direction.y) return;
  game.queuedDirection = next;
}

function step() {
  if (game.mode !== "running") return;
  // The old positions form the first frame; game rules still advance only once per tile.
  game.previousSnake = game.snake.map(part => ({ ...part }));
  game.elapsedMs += game.moveDurationMs;
  game.direction = game.queuedDirection;
  const head = game.snake[0];
  // The board wraps in both directions: there are no lethal outer walls.
  const next = {
    x: (head.x + game.direction.x + game.cols) % game.cols,
    y: (head.y + game.direction.y + game.rows) % game.rows,
  };
  const appleEaten = !!game.apple && next.x === game.apple.x && next.y === game.apple.y;
  const bonusEaten = !!game.powerApple && next.x === game.powerApple.x && next.y === game.powerApple.y;
  const grows = appleEaten;
  // Moving into the cell just vacated by the tail is legal, unless we are growing.
  const body = grows ? game.snake : game.snake.slice(0, -1);
  const hitsBody = body.some(part => part.x === next.x && part.y === next.y);
  if (hitsBody) {
    // Only the collected green apple grants a one-use recovery.
    if (rewindAfterCollision()) return;
    finish("over");
    return;
  }
  game.snake.unshift(next);
  game.moveStartedAt = performance.now();
  game.tick += 1;
  if (game.slowSteps > 0) game.slowSteps -= 1;
  if (appleEaten || bonusEaten) {
    if (bonusEaten) {
      // Leave two ordinary apples between collected bonuses.
      game.nextBonusBite = game.bites + 3;
      if (game.powerApple.kind === "second") {
        game.secondChance = true;
        game.secondChanceBonusId = game.powerApple.id;
      }
      if (game.powerApple.kind === "slow") game.slowSteps = 30;
    }
    // Choosing one apple forfeits the other. Bonus apples grant no points or growth.
    game.powerApple = null;
    if (appleEaten) {
    game.score += 10;
    game.bites += 1;
    statusLabel.textContent = game.bites + (game.bites === 1 ? " APPLE" : " APPLES") + " COLLECTED";
    if (game.score > best) {
      best = game.score;
      try { localStorage.setItem(BEST_KEY, String(best)); }
      catch { /* Storage may be disabled. */ }
    }
    }
    chooseApple();
    updateHud();
    if (bonusEaten) game.snake.pop();
  } else {
    game.snake.pop();
  }
  updateHud();
  if (game.mode === "running") recordCheckpoint();
  draw(game.moveStartedAt);
}

function scheduleTick() {
  if (game.mode !== "running") return;
  game.moveDurationMs = tickDuration();
  timer = setTimeout(() => {
    step();
    if (game.mode === "running") scheduleTick();
  }, game.moveDurationMs);
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  // No need to repaint a 2x full-window canvas for deliberately pixel-styled art.
  const scale = document.documentElement.classList.contains("eyepod-embed")
    ? 1
    : Math.min(window.devicePixelRatio || 1, 1.5);
  const nextWidth = Math.max(1, Math.round(rect.width * scale));
  const nextHeight = Math.max(1, Math.round(rect.height * scale));
  if (canvas.width === nextWidth && canvas.height === nextHeight &&
      game.canvasWidth === rect.width && game.canvasHeight === rect.height) return;
  game.canvasWidth = rect.width;
  game.canvasHeight = rect.height;
  canvas.width = nextWidth;
  canvas.height = nextHeight;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.imageSmoothingEnabled = true;
  draw();
}

const APPLE_SPRITE_W = 80;
const APPLE_SPRITE_H = 87;
const APPLE_SPRITE_X = { normal: 0, slow: 80, second: 160 };

// Canvas sprites are cached once, then scaled with nearest-neighbor sampling.
function makeBonusSymbol(kind) {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 40;
  const pen = sprite.getContext("2d");
  pen.lineWidth = 3.3;
  pen.lineCap = "round";
  pen.lineJoin = "round";
  pen.strokeStyle = COLORS.primary;
  pen.fillStyle = COLORS.primary;
  if (kind === "slow") {
    // Clock inside a counter-clockwise circular arrow.
    pen.beginPath();
    pen.arc(20, 20, 14, -2.22, 2.42);
    pen.stroke();
    pen.beginPath();
    pen.moveTo(5.8, 25);
    pen.lineTo(3.1, 18.6);
    pen.moveTo(5.8, 25);
    pen.lineTo(11.9, 21.4);
    pen.moveTo(20, 11);
    pen.lineTo(20, 20);
    pen.lineTo(26.7, 26);
    pen.stroke();
  } else {
    // Two left-facing triangles within the same circular outline.
    pen.beginPath();
    pen.arc(20, 20, 15, 0, Math.PI * 2);
    pen.stroke();
    pen.beginPath();
    pen.moveTo(19, 11);
    pen.lineTo(9, 20);
    pen.lineTo(19, 29);
    pen.closePath();
    pen.moveTo(30, 11);
    pen.lineTo(20, 20);
    pen.lineTo(30, 29);
    pen.closePath();
    pen.stroke();
  }
  return sprite;
}
const bonusSymbols = {
  slow: makeBonusSymbol("slow"),
  second: makeBonusSymbol("second"),
};
function drawFloatingBonusSymbol(kind, cx, cy, appleSize, now) {
  const sprite = bonusSymbols[kind];
  if (!sprite) return;
  const symbolSize = appleSize * .50;
  const bob = Math.sin(now / 500) * Math.min(3, appleSize * .075);
  // Positioned entirely above the apple, not attached to its rotation.
  const x = Math.round(cx - symbolSize / 2);
  const y = Math.round(cy - appleSize * .5 - symbolSize * 1.06 + bob);
  context.save();
  context.imageSmoothingEnabled = false;
  context.drawImage(sprite, x, y, Math.round(symbolSize), Math.round(symbolSize));
  context.restore();
}

function drawApple(cellWidth, cellHeight, item = game.apple, now = performance.now()) {
  if (!item) return;
  const { x, y, sticker, angle } = item;
  const cx = (x + .5) * cellWidth;
  const cy = (y + .5) * cellHeight;
  const size = Math.min(cellWidth, cellHeight) * 1.68;
  context.save();
  context.translate(cx, cy);
  context.rotate(angle + Math.sin(game.tick * .18) * .07);
  context.fillStyle = "rgba(120,61,99,.12)";
  context.beginPath();
  context.ellipse(size * .035, size * .29, size * .37, size * .085, 0, 0, Math.PI * 2);
  context.fill();

  const apple = images.apple[0];
  if (apple.complete && apple.naturalWidth) {
    const spriteX = APPLE_SPRITE_X[item.kind || "normal"];
    const smoothing = context.imageSmoothingEnabled;
    context.imageSmoothingEnabled = false;
    context.drawImage(apple, spriteX, 0, APPLE_SPRITE_W, APPLE_SPRITE_H,
      -size / 2, -size / 2, size, size);
    context.imageSmoothingEnabled = smoothing;
  } else {
    context.fillStyle = COLORS.accent;
    context.beginPath();
    context.arc(0, 0, size * .39, 0, Math.PI * 2);
    context.fill();
  }

  if (!item.kind && sticker >= 0) {
    const image = images.stickers[sticker];
    if (image && image.complete && image.naturalWidth) {
      const stickerSize = size * .33;
      context.translate(size * .195, -size * .085);
      context.rotate(-.19);
      context.drawImage(image,
        -stickerSize/2, -stickerSize/2, stickerSize, stickerSize);
    }
  }
  context.restore();
  if (item.kind) drawFloatingBonusSymbol(item.kind, cx, cy, size, now);
}

// A single plum/paper pixel-worm palette for every screen and entry point.
const WORM_PALETTES = [{ name: "INK", shades: [
  { edge: "#55283f", shadow: "#783d63", main: "#885476", light: "#ad8ca1", shine: "#e9ebe3" },
  { edge: "#783d63", shadow: "#9d7890", main: "#bca1b2", light: "#d0bdc9", shine: "#e9ebe3" },
] }];

function makeSegmentSprite(colours) {
  const sprite = document.createElement("canvas");
  sprite.width = 26;
  sprite.height = 26;
  const pen = sprite.getContext("2d");
  for (let y = 2; y < 24; y++) {
    const dy = y - 12.5;
    const reach = Math.sqrt(Math.max(0, 11.6 * 11.6 - dy * dy));
    const left = Math.max(1, Math.ceil(12.5 - reach));
    const right = Math.min(25, Math.floor(12.5 + reach));
    for (let x = left; x < right; x++) {
      const rim = x <= left + 1 || x >= right - 2 || y <= 3 || y >= 22;
      pen.fillStyle = rim ? colours.edge
        : y >= 17 || x >= 19 ? colours.shadow
        : y <= 9 && x <= 12 ? colours.light
        : colours.main;
      pen.fillRect(x, y, 1, 1);
    }
  }
  pen.fillStyle = colours.shine;
  pen.fillRect(7, 6, 6, 2);
  pen.fillRect(5, 9, 4, 2);
  pen.fillStyle = colours.light;
  pen.fillRect(16, 8, 3, 2);
  return sprite;
}
const wormSprites = WORM_PALETTES.map(palette => palette.shades.map(makeSegmentSprite));

function draw(now = performance.now(), snap = false) {
  if (!game.canvasWidth || !game.canvasHeight || !context) return;
  context.clearRect(0, 0, game.canvasWidth, game.canvasHeight);
  const cw = game.canvasWidth / game.cols;
  const ch = game.canvasHeight / game.rows;

  // Light guides, not a pixelated checkerboard or an expensive animation layer.
  context.strokeStyle = "rgba(120,61,99,.12)";
  context.lineWidth = 1;
  context.beginPath();
  for (let x = 1; x < game.cols; x += 1) {
    context.moveTo(x * cw + .5, 0);
    context.lineTo(x * cw + .5, game.canvasHeight);
  }
  for (let y = 1; y < game.rows; y += 1) {
    context.moveTo(0, y * ch + .5);
    context.lineTo(game.canvasWidth, y * ch + .5);
  }
  context.stroke();

  drawApple(cw, ch, game.apple, now);
  drawApple(cw, ch, game.powerApple, now);
  // Interpolate rendering only; grid-based movement, collisions and scoring remain exact.
  const progress = snap ? 1 : Math.max(0, Math.min(1, (now - game.moveStartedAt) / game.moveDurationMs));
  const size = Math.min(cw, ch) * 1.01;
  const pixelated = context.imageSmoothingEnabled;
  context.imageSmoothingEnabled = false;
  const selectedShades = wormSprites[game.wormPalette];
  for (let index = game.snake.length - 1; index >= 0; index--) {
    const part = game.snake[index];
    const old = game.previousSnake[index] || game.previousSnake[game.previousSnake.length - 1] || part;
    // Travel only one tile across a seam, not the full screen backwards.
    // Duplicate the crossing sprite at the opposite edge so entry/exit is smooth.
    const crossingX = Math.abs(part.x - old.x) > 1;
    const crossingY = Math.abs(part.y - old.y) > 1;
    const targetX = crossingX ? old.x + (part.x === 0 ? 1 : -1) : part.x;
    const targetY = crossingY ? old.y + (part.y === 0 ? 1 : -1) : part.y;
    const cx = (old.x + (targetX - old.x) * progress + .5) * cw;
    const cy = (old.y + (targetY - old.y) * progress + .5) * ch;
    const sprite = selectedShades[index % 2];
    const offsetsX = crossingX ? [0, targetX >= game.cols ? -game.canvasWidth : game.canvasWidth] : [0];
    const offsetsY = crossingY ? [0, targetY >= game.rows ? -game.canvasHeight : game.canvasHeight] : [0];
    for (const ox of offsetsX) for (const oy of offsetsY) {
      const x = cx + ox, y = cy + oy;
      context.drawImage(sprite, Math.round(x - size / 2), Math.round(y - size / 2), Math.round(size), Math.round(size));
      if (index === 0) {
        const radius = size * .36;
        const angle = Math.atan2(game.direction.y, game.direction.x);
        context.save();
        context.translate(x, y);
        context.rotate(angle);
        context.fillStyle = "#55283f";
        context.fillRect(Math.round(radius * .25), Math.round(-radius * .43), Math.max(2, Math.round(radius * .28)), Math.max(2, Math.round(radius * .28)));
        context.fillStyle = "#e9ebe3";
        context.fillRect(Math.round(radius * .36), Math.round(-radius * .40), Math.max(1, Math.round(radius * .12)), Math.max(1, Math.round(radius * .12)));
        context.restore();
      }
    }
  }
  context.imageSmoothingEnabled = pixelated;
}

function closeGuide() {
  game.mode = rulesReturnMode;
  showOverlay();
  const button = overlay.querySelector('[data-action="rules"]');
  if (launcherOrigin && button) selectMenuButton(button);
  button?.focus({ preventScroll: true });
}

overlay.addEventListener("click", event => {
  const action = event.target.closest("button[data-action]")?.dataset.action;
  if (action === "start") startGame();
  else if (action === "rules") {
    rulesReturnMode = game.mode === "paused" ? "paused" : "ready";
    game.mode = "rules";
    showOverlay();
  } else if (action === "close-guide") {
    closeGuide();
  } else if (action === "resume") resumeGame();
  else if (action === "exit") exitToStart();
});

document.querySelectorAll("[data-direction]").forEach(button => {
  button.addEventListener("pointerdown", event => {
    event.preventDefault();
    steer(button.dataset.direction);
  });
  button.addEventListener("click", () => steer(button.dataset.direction));
});

window.addEventListener("keydown", event => {
  const keys = {
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    w: "up", s: "down", a: "left", d: "right",
  };
  const direction = keys[event.key] || keys[event.key.toLowerCase()];
  if (direction && game.mode === "running") {
    event.preventDefault();
    steer(direction);
  } else if (event.key === " " || event.key.toLowerCase() === "p" || event.key === "Escape") {
    if (game.mode === "running" || game.mode === "paused") {
      event.preventDefault();
      if (event.repeat) return;
      if (game.mode === "running") pauseGame();
      else resumeGame();
    } else if (game.mode === "rules" && event.key === "Escape") {
      event.preventDefault();
      closeGuide();
    } else if (event.key === "Escape" && game.mode === "ready" && launcherOrigin) {
      event.preventDefault();
      returnToLauncher();
    }
  } else if (event.key === "Enter" && game.mode === "ready") {
    startGame();
  }
});

function menuButtons() {
  const scope = game.mode === "rules" ? overlay.querySelector(".guide-popup") : overlay;
  return [...(scope?.querySelectorAll("button[data-action]:not(:disabled)") || [])];
}

function selectMenuButton(button) {
  if (selectedMenuButton === button) return;
  selectedMenuButton?.classList.remove("is-eyepod-selected");
  selectedMenuButton = button;
  button?.classList.add("is-eyepod-selected");
}

function handleEyePodMenuInput(direction, select = false) {
  if (game.mode === "running") {
    if (select) pauseGame();
    return;
  }
  if (game.mode === "rewinding") return;
  const buttons = menuButtons();
  if (!buttons.length) return;
  const current = buttons.indexOf(selectedMenuButton);
  if (select) {
    (buttons[current >= 0 ? current : 0]).click();
    return;
  }
  const index = current < 0 ? (direction === "up" || direction === "left" ? buttons.length - 1 : 0)
    : (current + (direction === "up" || direction === "left" ? -1 : 1) + buttons.length) % buttons.length;
  selectMenuButton(buttons[index]);
}
if (launcherOrigin) {
  const trackMenuSelection = event => {
    const button = event.target.closest("button[data-action]");
    if (!overlay.hidden && menuButtons().includes(button)) selectMenuButton(button);
  };
  overlay.addEventListener("focusin", trackMenuSelection);
  overlay.addEventListener("pointerover", trackMenuSelection);
}

window.addEventListener("message", event => {
  if (!launcherOrigin || event.source !== window.parent || event.origin !== launcherOrigin) return;
  if (event.data?.type === "eyepod:menu" || event.data?.type === "eyepod:pause") {
    suspendGame(event.data.type === "eyepod:menu");
  } else if (event.data?.type === "eyepod:resume" && game.pausedByMenu) resumeGame();
  else if (event.data?.type === "eyepod:direction" && event.data.pressed === true &&
      ["up", "down", "left", "right"].includes(event.data.direction)) {
    if (game.mode === "running") steer(event.data.direction);
    else handleEyePodMenuInput(event.data.direction);
  } else if (event.data?.type === "eyepod:select") {
    handleEyePodMenuInput(null, true);
  }
});

canvas.addEventListener("pointerdown", event => {
  if (game.mode !== "running") return;
  pointerStart = { x: event.clientX, y: event.clientY, id: event.pointerId };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointerup", event => {
  if (!pointerStart || pointerStart.id !== event.pointerId) return;
  const dx = event.clientX - pointerStart.x;
  const dy = event.clientY - pointerStart.y;
  pointerStart = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 17) return;
  steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"));
});
canvas.addEventListener("pointercancel", () => { pointerStart = null; });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) suspendGame();
});
window.addEventListener("blur", () => {
  if (!launcherOrigin) suspendGame();
});

const resizeObserver = new ResizeObserver(() => {
  // Keep the game board stable during play. The EyePod can change its display
  // dimensions without changing the snake's coordinates.
  if (game.mode === "ready" || game.mode === "rules") chooseBoard();
  resizeCanvas();
});
resizeObserver.observe(arena);
chooseBoard();
updateHud();
showOverlay();
resizeCanvas();

if (launcherOrigin) {
  const readyArt = [
    ...Object.values(images).flat(),
    ...document.querySelectorAll(".worm-art"),
  ].map(img => img.decode().catch(() => undefined));
  Promise.allSettled(readyArt).then(() => {
    window.parent.postMessage({ type: "eyepod:ready" }, launcherOrigin);
  });
}
