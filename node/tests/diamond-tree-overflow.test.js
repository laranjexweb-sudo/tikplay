"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../public/overlays/diamond-tree/tree.js"), "utf8");
function extract(start, end) {
  const from = source.indexOf(`function ${start}(`);
  const to = source.indexOf(`function ${end}(`, from);
  assert.ok(from >= 0 && to > from, `Could not locate ${start} in tree.js`);
  return source.slice(from, to);
}

const widget = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 340, height: 410 }) };
const ornaments = { children: [], closest: () => widget };
class TestElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.style = { setProperty(key, value) { this[key] = value; } };
    this.parentNode = null;
  }
  get firstElementChild() { return this.children[0] || null; }
  append(child) { child.parentNode = this; this.children.push(child); }
  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    for (const child of children) this.append(child);
  }
  insertBefore(child, before) {
    if (child.parentNode) child.remove();
    const index = before ? this.children.indexOf(before) : -1;
    child.parentNode = this;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(item => item !== this);
    this.parentNode = null;
  }
  get isConnected() { return Boolean(this.parentNode); }
  getBoundingClientRect() {
    const left = 10 + (parseFloat(this.style.left) || 0);
    const top = 500 + (parseFloat(this.style.top) || 0);
    const width = parseFloat(this.style.width) || 340;
    return { left, top, width, height: width, right: left + width, bottom: top + width };
  }
}
const stage = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 340, height: 630, bottom: 650 }) };
const floorElement = {
  children: [], clientHeight: 150,
  closest: () => stage,
  insertBefore: TestElement.prototype.insertBefore,
  getBoundingClientRect: () => ({ left: 10, top: 500, width: 340, height: 150, bottom: 650 }),
};
const floorContext = { document: { getElementById: () => floorElement, createElement: tagName => new TestElement(tagName) }, window: {} };
vm.createContext(floorContext);
vm.runInContext(fs.readFileSync(require.resolve("../public/overlays/diamond-tree/floor.js"), "utf8"), floorContext);
const state = {
  total: 40,
  step: 500,
  seen: new Set(),
  pendingSeen: new Set(),
  pendingGifts: new Map(),
  items: Array.from({ length: 15 }, (_, slot) => ({ key: `existing-${slot}`, slot, unit: 10, qty: 2 })),
};
const context = {
  state, Number, Math, String, Boolean, Set, Map, Array, Object,
  BIG_GIFT_DIAMONDS: 2000,
  SPREAD_SLOT_ORDER: Array.from({ length: 15 }, (_, index) => index),
  LOWER_SLOT_ORDER: [13, 14, 10, 12, 11],
  ornamentSlots: Array.from({ length: 15 }, () => [170, 200]),
  ORNAMENT_VERTICAL_OFFSET: 14,
  $: () => ornaments,
  window: floorContext.window,
  draw() {}, arrangeVisibleOrnaments() {},
  render() { floorContext.window.TikPlayChristmasFloor.render(state.items); }, notify() {},
};
vm.createContext(context);
vm.runInContext([
  extract("arrangeVisibleOrnaments", "applyGift"),
  extract("applyGift", "commitGift"),
  extract("commitGift", "setGiftImage"),
  extract("getGiftTarget", "revealGift"),
].join("\n"), context);

const gift = {
  type: "gift", id: "overflow-one-diamond", giftId: "cheap-gift", giftName: "Presente barato",
  diamonds: 1, quantity: 1, user: "Viewer",
};
const result = context.applyGift(gift, { deferVisual: true });
assert.equal(result.deferred, true);
assert.equal(result.visible, true);
assert.equal(result.overflow, true);
assert.equal(state.total, 40, "the total must wait until the sleigh drop");

const target = context.getGiftTarget("cheap-gift");
assert.ok(target.x >= 10 && target.x <= 350, "overflow gifts land within the tree base width");
assert.ok(target.y >= 500 && target.y <= 650, "overflow gifts land in the floor area below the tree");
assert.equal(context.commitGift(gift), true);
assert.equal(state.total, 41);
assert.equal(state.items.at(-1).slot, -1, "the gift stays off the branches for the floor display");
assert.equal(state.items.at(-1).qty, 1);

const duplicate = { ...gift, id: "overflow-one-diamond-again" };
assert.equal(context.applyGift(duplicate, { deferVisual: true }).deferred, true);
assert.equal(state.total, 41, "the duplicate remains pending until its delivery animation");
assert.equal(context.commitGift(duplicate), true);
assert.equal(state.total, 42);
assert.equal(state.items.at(-1).qty, 2, "duplicate overflow gifts retain their accumulated quantity");
assert.equal(floorElement.children.length, 2, "each delivered unit gets its own piled icon");
assert.ok(floorElement.children.every(node => node.className === "floor-gift floor-gift-arrive"), "each floor icon is standalone with no quantity badge");

state.items = Array.from({ length: 16 }, (_, index) => ({
  key: `ranked-${index}`, slot: index < 15 ? index : -1, unit: 1, qty: index + 1,
}));
context.arrangeVisibleOrnaments();
assert.ok(state.items.find(item => item.qty === 16).slot >= 0, "the most repeated gift stays on a tree branch");
assert.equal(state.items.find(item => item.qty === 1).slot, -1, "the least repeated gift moves to the floor pile");

console.log("PASS overflow gifts pile as separate icons, while the most repeated gifts stay on the tree");


