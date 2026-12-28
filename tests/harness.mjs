import { readFileSync } from "node:fs";
import vm from "node:vm";

const gameSource = readFileSync(new URL("../public/game.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

export function harness(embedded = false, decode = () => Promise.resolve()) {
  const drawing = new Proxy({ imageSmoothingEnabled: true }, {
    get(obj, key) { return key in obj ? obj[key] : () => {}; },
    set(obj, key, val) { obj[key] = val; return true; },
  });
  const makeElement = () => ({
    hidden: false, dataset: {}, textContent: "", firstElementChild: { innerHTML: "" },
    addEventListener() {}, focus() {}, setPointerCapture() {},
    getBoundingClientRect() { return { width: 480, height: 360 }; },
    getContext() { return drawing; },
  });
  const dom = Object.fromEntries(["game", "arena", "overlay", "score", "rewind-ready", "status", ".status-row"].map(id => [id, makeElement()]));
  const messages = [], targets = [], listeners = {}, overlayListeners = {};
  const parent = { postMessage(message, origin) { messages.push(message.type); targets.push(origin); } };
  const location = { search: embedded ? "?embed=eyepod" : "" };
  let buttons = [];
  if (embedded) {
    Object.defineProperty(dom.overlay.firstElementChild, "innerHTML", {
      get() { return this.content; },
      set(content) {
        this.content = content;
        buttons = [...content.matchAll(/data-action="([^"]+)"|<a href=/g)].map(([, action = "artist"]) => {
          const classes = new Set();
          const button = {
            dataset: { action }, classList: classes,
            focus() {},
            closest(selector) { return selector === ".art-credit a" && action !== "artist" ? null : this; },
            click() { overlayListeners.click({ target: this, preventDefault() {} }); },
          };
          classes.remove = classes.delete.bind(classes);
          return button;
        });
      },
    });
    dom.overlay.addEventListener = (type, listener) => { overlayListeners[type] = listener; };
    dom.overlay.querySelectorAll = selector => buttons.filter(({ dataset }) =>
      dataset.action === "artist" ? selector.includes(".art-credit a") : dataset.action !== "close-guide");
    dom.overlay.querySelector = selector => selector === ".guide-popup"
      ? { querySelectorAll: () => buttons.filter(button => button.dataset.action === "close-guide") }
      : buttons.find(button => selector === ".guide-close" ? button.dataset.action === "close-guide"
        : selector.includes('"' + button.dataset.action + '"'));
  }
  dom.overlay.firstElementChild.innerHTML = html.match(/<div class="overlay-card">([\s\S]*?<\/small>)/)[1];
  const env = {
    URL, URLSearchParams, location,
    document: {
      documentElement: { classList: { contains() { return false; } } },
      referrer: embedded ? "https://iainmannix.com/" : "",
      querySelector(selector) { return dom[selector.startsWith(".") ? selector : selector.slice(1)]; },
      querySelectorAll() { return []; },
      createElement: makeElement,
      addEventListener() {},
    },
    window: { location, parent, devicePixelRatio: 1, addEventListener(type, listener) { listeners[type] = listener; } },
    getComputedStyle() { return { getPropertyValue() { return "#783d63"; } }; },
    Image: class {
      complete = false;
      naturalWidth = 0;
      addEventListener() {}
      decode() { return decode(); }
      set src(value) { this.source = value; }
    },
    ResizeObserver: class { observe() {} },
    localStorage: { getItem() { return "0"; }, setItem() {} },
    matchMedia() { return { matches: false }; },
    performance: { now() { return 1000; } },
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    console,
  };
  vm.createContext(env);
  vm.runInContext(gameSource, env);
  return {
    run: expression => vm.runInContext(expression, env), dom, messages, targets,
    hardware(type, direction, pressed = true, origin = "https://iainmannix.com") {
      listeners.message({ source: parent, origin, data: { type: "eyepod:" + type, direction, pressed } });
    },
    highlighted() { return buttons.filter(button => button.classList.has("is-eyepod-selected")).map(button => button.dataset.action); },
  };
}
