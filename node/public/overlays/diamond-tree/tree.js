"use strict";

const $ = id => document.getElementById(id);
const formatNumber = value => Number(value || 0).toLocaleString("pt-BR");
const svgNamespace = "http://www.w3.org/2000/svg";
const giftCatalog = [
  ["rose", "Rosa", "🌹", 1], ["heart", "Coração", "💗", 20],
  ["butterfly", "Borboleta", "🦋", 100], ["galaxy", "Galáxia", "🌌", 500],
  ["lion", "Leão", "🦁", 5000], ["universe", "Universo", "🪐", 10000],
  ["car", "Carro", "🏎️", 3000], ["bear", "Urso", "🧸", 200],
  ["crown", "Coroa", "👑", 1000], ["star", "Estrela", "⭐", 50],
  ["flower", "Flores", "💐", 80], ["rocket", "Foguete", "🚀", 2000],
];
const ornamentSlots = [
  [170, 92], [139, 139], [201, 139], [105, 186], [170, 180], [235, 186],
  [80, 240], [140, 233], [200, 233], [260, 240], [105, 296], [170, 291],
  [235, 296], [61, 335], [279, 335],
];
const ORNAMENT_VERTICAL_OFFSET = 14;
const BIG_GIFT_DIAMONDS = 2000;
const DEFAULT_SLEIGH_MINIMUM = 500;
const SPREAD_SLOT_ORDER = [0, 14, 7, 11, 2, 13, 5, 10, 1, 9, 3, 12, 4, 8, 6];
const LOWER_SLOT_ORDER = [13, 14, 10, 12, 11];
let state;
let toastTimer;
let completionTimer;
let treeWasComplete = false;

function svgNode(tag, attributes) {
  const element = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function buildTree() {
  const branches = $("branches");
  const lights = $("lights");
  const snow = $("snow");
  if (!branches || !lights) return;

  for (let index = 4; index >= 0; index -= 1) {
    const y = 30 + index * 57;
    const width = 55 + index * 25;
    const bottom = y + 115;
    branches.append(svgNode("path", {
      d: `M170 ${y} Q${170 - width * 0.5} ${y + 65} ${170 - width} ${bottom} Q${170 - width * 0.55} ${bottom + 20} ${170 - width * 0.3} ${bottom + 10} Q170 ${bottom + 32} ${170 + width * 0.3} ${bottom + 10} Q${170 + width * 0.55} ${bottom + 20} ${170 + width} ${bottom} Q${170 + width * 0.5} ${y + 65} 170 ${y}Z`,
      fill: "url(#pine)", stroke: "#4b805e", "stroke-width": ".7",
    }));
    branches.append(svgNode("path", {
      d: `M${170 - width * 0.82} ${bottom - 10} Q170 ${bottom + 16} ${170 + width * 0.82} ${bottom - 10}`,
      fill: "none", stroke: "#bba16a", "stroke-width": "1.3", opacity: ".7",
    }));
  }

  const bulbColors = ["#ff5364", "#ffd166", "#49ddff", "#c68aff", "#74f2a0", "#ff91d5"];
  const bulbTiers = [
    { count: 3, width: 30, y: 82 },
    { count: 4, width: 96, y: 168 },
    { count: 5, width: 150, y: 226 },
    { count: 6, width: 178, y: 284 },
    { count: 6, width: 205, y: 342 },
  ];
  let bulbIndex = 0;
  for (let row = 0; row < bulbTiers.length; row += 1) {
    const { count, width, y } = bulbTiers[row];
    const points = Array.from({ length: count }, (_, column) => ({
      x: 170 - width / 2 + (column * width) / Math.max(1, count - 1),
      y: y + Math.sin(column) * 5,
    }));
    const wire = svgNode("path", {
      d: points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" "),
      class: "light-wire",
    });
    lights.append(wire);

    for (let column = 0; column < points.length; column += 1) {
      const index = bulbIndex++;
      const point = points[column];
      const bulb = svgNode("g", {
        class: "bulb",
        transform: `translate(${point.x} ${point.y}) scale(1.22)`,
      });
      bulb.style.animationDelay = `${(index % 7) * 0.22}s`;
      bulb.style.setProperty("--bulb-color", bulbColors[index % bulbColors.length]);
      bulb.append(
        svgNode("circle", { class: "bulb-halo", r: 10 }),
        svgNode("path", {
          class: "bulb-glass",
          d: "M0 -6.5 C-4.2 -6.5 -6 -3.2 -4.6 0 C-3.8 1.5 -2.5 2.3 -2.3 4 H2.3 C2.5 2.3 3.8 1.5 4.6 0 C6 -3.2 4.2 -6.5 0 -6.5Z",
        }),
        svgNode("path", { class: "bulb-base", d: "M-2.3 4 H2.3 M-2 5.4 H2" }),
        svgNode("path", { class: "bulb-highlight", d: "M-2.5 -3.8 Q-3.8 -1.7 -2.1 -.2" }),
      );
      lights.append(bulb);
    }
  }

  if (snow) {
    for (let index = 0; index < 18; index += 1) {
      const flake = document.createElement("span");
      flake.className = "flake";
      flake.textContent = "✦";
      flake.style.cssText = `left:${(index * 71) % 100}%;font-size:${5 + (index % 5)}px;animation-duration:${7 + (index % 7)}s;animation-delay:-${index % 9}s`;
      snow.append(flake);
    }
  }
}

function render() {
  if (!state) return;
  const lit = Math.min(24, Math.floor(state.total / state.step));
  const complete = lit === 24;
  const widget = document.querySelector(".widget");
  widget?.classList.toggle("tree-complete", complete);
  if (complete && !treeWasComplete) celebrateTree();
  if (!complete && treeWasComplete) {
    clearTimeout(completionTimer);
    widget?.classList.remove("tree-celebration");
    $("treeCelebration")?.replaceChildren();
  }
  treeWasComplete = complete;
  document.querySelectorAll(".bulb").forEach((bulb, index) => bulb.classList.toggle("on", index < lit));
  $("star")?.classList.toggle("on", lit === 24);
  if ($("diamonds")) $("diamonds").textContent = formatNumber(state.total);
  if ($("lit")) $("lit").textContent = `${lit}/24`;
  const deliveredTypes = state.items.filter(item => item.qty > 0).length;
  if ($("types")) $("types").textContent = String(deliveredTypes);
  if ($("summary")) $("summary").textContent = `◆ ${formatNumber(state.total)} diamantes · ${deliveredTypes} presentes únicos`;
  window.TikPlayChristmasFloor?.render(state.items);
}

function celebrateTree() {
  const widget = document.querySelector(".widget");
  const layer = $("treeCelebration");
  if (!widget || !layer) return;
  widget.classList.remove("tree-celebration");
  void widget.offsetWidth;
  widget.classList.add("tree-celebration");
  layer.replaceChildren();
  const sparkles = [
    { x: 39, y: 12, size: 7 }, { x: 45, y: 5, size: 9 }, { x: 52, y: 2, size: 7 },
    { x: 59, y: 10, size: 8 }, { x: 50, y: 18, size: 6 },
  ];
  for (const [index, point] of sparkles.entries()) {
    const sparkle = document.createElement("span");
    sparkle.className = "tree-sparkle";
    sparkle.textContent = index % 2 === 0 ? "✧" : "✦";
    sparkle.style.left = `${point.x}%`;
    sparkle.style.top = `${point.y}%`;
    sparkle.style.color = index === 2 ? "#fffdf0" : "#ffe9a8";
    sparkle.style.animationDelay = `${index * 0.14}s`;
    sparkle.style.setProperty("--sparkle-size", `${point.size}px`);
    layer.append(sparkle);
  }
  clearTimeout(completionTimer);
  completionTimer = setTimeout(() => {
    widget.classList.remove("tree-celebration");
    layer.replaceChildren();
  }, 2800);
}

function reset() {
  window.TikPlaySleigh?.clear();
  const step = Math.max(1, Number($("step")?.value) || state?.step || 500);
  state = { total: 0, step, sleighMinimum: state?.sleighMinimum || DEFAULT_SLEIGH_MINIMUM, items: [], seen: new Set(), pendingSeen: new Set(), pendingGifts: new Map() };
  $("ornaments")?.replaceChildren();
  $("toast")?.classList.remove("show");
  render();
}

function notify(message) {
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2500);
}

function draw(item) {
  const ornaments = $("ornaments");
  if (!ornaments || item.slot < 0) return;
  let element = [...ornaments.children].find(child => child.dataset.key === item.key);
  if (item.pendingReveal) {
    element?.remove();
    return;
  }
  const isNew = !element;
  if (isNew) {
    element = document.createElement("div");
    element.dataset.key = item.key;
    ornaments.append(element);
  }
  element.className = `ornament${item.unit >= 1000 ? " premium" : ""}`;
  const [x, y] = ornamentSlots[item.slot];
  element.style.left = `${(x / 340) * 100}%`;
  element.style.top = `${((y + ORNAMENT_VERTICAL_OFFSET) / 410) * 100}%`;
  element.style.width = item.unit >= 1000 ? "15%" : "12%";
  element.replaceChildren();

  const fallback = () => {
    element.classList.add("no-image");
    const span = document.createElement("span");
    span.className = "fallback";
    return span;
  };
  const imageUrl = String(item.image || "");
  const safeImage = /^(https:\/\/|data:image\/)/i.test(imageUrl)
    || /^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(imageUrl);
  if (safeImage) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = item.name;
    image.onerror = () => image.replaceWith(fallback());
    element.append(image);
  } else {
    element.append(fallback());
  }

  const count = document.createElement("b");
  if (item.qty === 1) count.classList.add("single-count");
  count.textContent = `×${formatNumber(item.qty)}`;
  element.append(count);
  element.title = `${item.name} · ${item.user}`;
  if (!isNew) {
    void element.offsetWidth;
    element.classList.add("pulse");
  }
}

function arrangeVisibleOrnaments() {
  const ranked = state.items
    .filter(item => item.qty > 0 || item.pendingReveal)
    .sort((left, right) => right.qty - left.qty || right.unit - left.unit || String(left.key).localeCompare(String(right.key)));
  const visible = ranked.slice(0, ornamentSlots.length);
  const visibleKeys = new Set(visible.map(item => item.key));
  for (const item of state.items) {
    if (visibleKeys.has(item.key)) continue;
    item.slot = -1;
    [...($("ornaments")?.children || [])].find(child => child.dataset.key === item.key)?.remove();
  }

  const tieBreak = (left, right) => right.qty - left.qty || right.unit - left.unit || String(left.key).localeCompare(String(right.key));
  const large = visible.filter(item => item.unit > BIG_GIFT_DIAMONDS).sort(tieBreak);
  const regular = visible.filter(item => item.unit <= BIG_GIFT_DIAMONDS).sort(tieBreak);
  const remaining = new Set(ornamentSlots.map((_, index) => index));
  const lowerToUpperSlots = ornamentSlots
    .map((slot, index) => ({ index, y: slot[1] }))
    .sort((left, right) => right.y - left.y || left.index - right.index);

  const largeSlotOrder = [
    ...LOWER_SLOT_ORDER,
    ...lowerToUpperSlots.map(slot => slot.index).filter(index => !LOWER_SLOT_ORDER.includes(index)),
  ];
  large.forEach((item, index) => {
    item.slot = largeSlotOrder[index];
    remaining.delete(item.slot);
  });

  const spreadSlots = SPREAD_SLOT_ORDER.filter(index => remaining.has(index));
  regular.forEach((item, index) => { item.slot = spreadSlots[index]; });
  visible.forEach(item => { if (!item.pendingReveal) draw(item); });
}

function applyGift(event, { deferVisual = false } = {}) {
  if (!event || event.type !== "gift" || event.final === false) return null;
  const eventId = String(event.id || "");
  if (eventId && (state.seen.has(eventId) || state.pendingSeen.has(eventId))) return null;
  const unit = Number(event.diamonds);
  const quantity = Number(event.quantity ?? 1);
  if (!Number.isSafeInteger(unit) || unit < 1 || !Number.isSafeInteger(quantity) || quantity < 1) return null;
  if (!Number.isSafeInteger(state.total + unit * quantity)) return null;

  const key = String(event.giftId || event.giftName || "gift");
  const shouldDefer = Boolean(deferVisual && eventId);
  let item = state.items.find(entry => entry.key === key);
  const created = !item;
  if (!item) {
    const usedSlots = new Set(state.items.map(entry => entry.slot));
    const slotOrder = shouldDefer
      ? (unit > BIG_GIFT_DIAMONDS
        ? [...LOWER_SLOT_ORDER, ...SPREAD_SLOT_ORDER.filter(index => !LOWER_SLOT_ORDER.includes(index))]
        : SPREAD_SLOT_ORDER)
      : ornamentSlots.map((_, index) => index);
    let slot = slotOrder.find(index => !usedSlots.has(index)) ?? -1;
    if (slot < 0) {
      const weakest = state.items.filter(entry => entry.slot >= 0).sort((a, b) => a.unit - b.unit)[0];
      if (weakest && unit > weakest.unit) {
        slot = weakest.slot;
        if (shouldDefer) item = { replacesKey: weakest.key };
        else {
          weakest.slot = -1;
          [...($("ornaments")?.children || [])].find(child => child.dataset.key === weakest.key)?.remove();
        }
      }
    }
    item = {
      key, giftId: String(event.giftId || ""), slot, unit, qty: 0,
      name: String(event.giftName || key), emoji: event.emoji,
      image: event.image, user: String(event.user || "Visitante"),
      pendingReveal: Boolean(shouldDefer && slot >= 0),
      replacesKey: shouldDefer && slot >= 0 ? item?.replacesKey || "" : "",
    };
    state.items.push(item);
  } else if (item.unit !== unit) {
    item.unit = unit;
  }
  if (event.image) item.image = event.image;
  item.user = String(event.user || item.user);

  if (shouldDefer) {
    state.pendingSeen.add(eventId);
    state.pendingGifts.set(eventId, { ...event, id: eventId, key, diamonds: unit, quantity });
    // Mesmo sem espaço para fixar mais um tipo na árvore, o trenó deve
    // entregar o presente e só então contabilizar os diamantes.
    return { item, created, visible: true, deferred: true, overflow: item.slot < 0 };
  }

  const previousLit = Math.floor(state.total / state.step);
  state.total += unit * quantity;
  item.qty += quantity;
  item.pendingReveal = false;
  arrangeVisibleOrnaments();
  if (eventId) {
    state.seen.add(eventId);
    if (state.seen.size > 1500) state.seen.delete(state.seen.values().next().value);
  }
  render();
  if (previousLit < 24 && Math.floor(state.total / state.step) >= 24) notify("Árvore de Natal iluminada! Obrigado!");
  else notify(`${item.user} · ${item.name} ×${quantity}`);
  return { item, created, visible: item.slot >= 0, deferred: false };
}

function commitGift(event) {
  const eventId = String(event?.id || "");
  const pending = state?.pendingGifts?.get(eventId);
  if (!pending) return false;
  state.pendingGifts.delete(eventId);
  state.pendingSeen.delete(eventId);
  const item = state.items.find(entry => entry.key === pending.key);
  if (!item) return false;
  const amount = pending.diamonds * pending.quantity;
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(state.total + amount)) return false;
  const previousLit = Math.floor(state.total / state.step);
  state.total = Math.min(Number.MAX_SAFE_INTEGER, state.total + amount);
  item.qty = Math.min(Number.MAX_SAFE_INTEGER, item.qty + pending.quantity);
  item.pendingReveal = false;
  if (item.replacesKey) {
    const replaced = state.items.find(entry => entry.key === item.replacesKey);
    if (replaced) {
      replaced.slot = -1;
      [...($("ornaments")?.children || [])].find(child => child.dataset.key === replaced.key)?.remove();
    }
    item.replacesKey = "";
  }
  item.user = String(pending.user || item.user);
  if (pending.image) item.image = pending.image;
  state.seen.add(eventId);
  if (state.seen.size > 1500) state.seen.delete(state.seen.values().next().value);
  arrangeVisibleOrnaments();
  render();
  if (previousLit < 24 && Math.floor(state.total / state.step) >= 24) notify("Árvore de Natal iluminada! Obrigado!");
  else notify(`${item.user} · ${item.name} ×${pending.quantity}`);
  return true;
}

function setGiftImage(event) {
  if (!event || event.type !== "gift_image") return false;
  const giftId = String(event.giftId || "");
  const giftName = String(event.giftName || "");
  const image = String(event.image || "");
  if (!/^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(image)) return false;
  const item = state.items.find(entry => giftId
    ? String(entry.giftId || "") === giftId || entry.key === giftId
    : String(entry.name || "") === giftName);
  if (!item) return false;
  item.image = image;
  window.TikPlaySleigh?.updateGiftImage(item.key, image);
  draw(item);
  window.TikPlayChristmasFloor?.render(state.items);
  return true;
}

function giftImagePath(value) {
  const filename = String(value || "").replace(/\\/g, "/").split("/").pop();
  return filename && /^[a-zA-Z0-9_.-]{1,120}$/.test(filename) && filename !== "." && filename !== ".."
    ? `/gift-images/${filename}` : "";
}

async function showDemo() {
  let examples = [];
  try {
    const [giftsResponse, mapResponse] = await Promise.all([
      fetch("/api/gifts", { cache: "no-store" }),
      fetch("/api/gift-image-map", { cache: "no-store" }),
    ]);
    const [giftsData, imageData] = await Promise.all([giftsResponse.json(), mapResponse.json()]);
    const imageMap = imageData?.map || {};
    const available = (Array.isArray(giftsData?.gifts) ? giftsData.gifts : [])
      .map(gift => ({
        gift,
        image: giftImagePath(gift.icon_local || imageMap[String(gift.id || "")] || imageMap[gift.name] || imageMap[gift.name_pt]),
      }))
      .filter(entry => entry.image)
      .sort((left, right) => (Number(left.gift.diamond_count) || 0) - (Number(right.gift.diamond_count) || 0));
    if (available.length) {
      const count = Math.min(18, available.length);
      examples = Array.from({ length: count }, (_, index) => available[Math.round(index * (available.length - 1) / Math.max(1, count - 1))]);
    }
  } catch {
    // A prévia ainda funciona com emojis se o catálogo não estiver disponível.
  }

  if (!examples.length) {
    examples = giftCatalog.slice(0, 6).map(gift => ({
      gift: { id: gift[0], name: gift[1], diamond_count: gift[3] }, image: "", emoji: gift[2],
    }));
  }

  for (const [index, example] of examples.entries()) {
    const gift = example.gift;
    dispatchGift({
      type: "gift",
      giftId: String(gift.id || gift.gift_id || gift.gid || index),
      giftName: String(gift.name_pt || gift.name || gift.name_en || "Presente"),
      emoji: example.emoji || "🎁",
      diamonds: Math.max(1, Number(gift.diamond_count) || 1),
      quantity: index >= 15 ? 8 : ([40, 5, 2, 2, 1, 1][index] || 1),
      user: "Comunidade", image: example.image,
    });
  }
}

function dispatchGift(event) {
  const totalValue = Math.max(0, Number(event?.diamonds) || 0) * Math.max(1, Number(event?.quantity) || 1);
  const eligibleForSleigh = Boolean(event?.id) && totalValue >= state.sleighMinimum;
  const result = applyGift(event, { deferVisual: eligibleForSleigh });
  if (result && eligibleForSleigh && result.visible) window.TikPlaySleigh?.enqueue(event, result);
  channel?.postMessage(event);
  return result;
}

function setDiamondsPerLight(value) {
  state.step = Math.max(1, Math.floor(Number(value) || 500));
  if ($("step")) $("step").value = String(state.step);
  render();
}

function setSleighMinimum(value) {
  state.sleighMinimum = Math.max(1, Math.min(1000000, Math.floor(Number(value) || DEFAULT_SLEIGH_MINIMUM)));
  return state.sleighMinimum;
}

function getGiftTarget(key) {
  const item = state?.items.find(entry => entry.key === String(key));
  const widget = $("ornaments")?.closest(".widget");
  if (!item || !widget) return null;
  if (item.slot < 0) {
    const floorTarget = window.TikPlayChristmasFloor?.target(item.key, state.items);
    if (floorTarget) return floorTarget;
  }
  const rect = widget.getBoundingClientRect();
  if (item.slot < 0) {
    // Presentes além dos 15 espaços visíveis ainda chegam pelo trenó.
    // O pouso usa a base como alvo, sem substituir um presente de maior valor.
    return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.9 };
  }
  const element = [...($("ornaments")?.children || [])].find(child => child.dataset.key === item.key);
  if (element && !item.pendingReveal) {
    const elementRect = element.getBoundingClientRect();
    return { x: elementRect.left + elementRect.width / 2, y: elementRect.top + elementRect.height / 2 };
  }
  const [x, y] = ornamentSlots[item.slot];
  const size = rect.width * (item.unit >= 1000 ? 0.15 : 0.12);
  return {
    x: rect.left + (x / 340) * rect.width,
    y: rect.top + ((y + ORNAMENT_VERTICAL_OFFSET) / 410) * rect.height + size * 0.4,
  };
}

function revealGift(key) {
  const item = state?.items.find(entry => entry.key === String(key));
  if (!item) return false;
  item.pendingReveal = false;
  arrangeVisibleOrnaments();
  return item.slot >= 0;
}

function pulseGift(key) {
  const item = state?.items.find(entry => entry.key === String(key));
  if (!item || item.slot < 0) return false;
  draw(item);
  return true;
}

const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("tikplay-diamond-tree") : null;
buildTree();

const giftSelect = $("gift");
if (giftSelect) {
  for (const [id, name] of giftCatalog) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = name;
    giftSelect.append(option);
  }
  giftSelect.addEventListener("change", () => {
    const gift = giftCatalog.find(item => item[0] === giftSelect.value);
    if (gift && $("value")) $("value").value = String(gift[3]);
    if ($("url")) $("url").value = "";
    if ($("file")) $("file").value = "";
  });
}

reset();
$("send")?.addEventListener("click", async () => {
  const gift = giftCatalog.find(item => item[0] === giftSelect?.value);
  if (!gift) return;
  let image = $("url")?.value || "";
  const file = $("file")?.files?.[0];
  if (file) {
    image = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }
  dispatchGift({
    type: "gift", giftId: gift[0], giftName: gift[1], emoji: gift[2],
    diamonds: Number($("value")?.value), quantity: Number($("qty")?.value || 1),
    user: $("name")?.value || "Comunidade", image,
  });
});
$("demo")?.addEventListener("click", showDemo);
$("reset")?.addEventListener("click", () => {
  reset();
  channel?.postMessage({ type: "reset" });
});
$("overlay")?.addEventListener("click", () => window.open(`${location.href.split("?")[0]}?overlay=1`, "_blank"));
$("step")?.addEventListener("change", () => {
  setDiamondsPerLight($("step").value);
  channel?.postMessage({ type: "step", value: state.step });
});

const overlayParams = new URLSearchParams(location.search);
const isOverlay = overlayParams.has("overlay") || overlayParams.has("key");
if (isOverlay) document.body.classList.add("overlay");

if (channel) {
  channel.onmessage = ({ data }) => {
    if (data?.type === "reset") reset();
    else if (data?.type === "step") setDiamondsPerLight(data.value);
    else if (data?.type === "gift") applyGift(data);
  };
}

window.TikPlayChristmas = {
  event: dispatchGift,
  setGiftImage,
  reset,
  setDiamondsPerLight,
  setSleighMinimum,
  getGiftTarget,
  revealGift,
  pulseGift,
  commitGift,
  restore(snapshot, step, sleighMinimum = DEFAULT_SLEIGH_MINIMUM) {
    window.TikPlaySleigh?.clear();
    state = {
      total: Math.max(0, Number(snapshot?.total_diamonds) || 0),
      step: Math.max(1, Number(step) || 500),
      sleighMinimum: Math.max(1, Math.min(1000000, Math.floor(Number(sleighMinimum) || DEFAULT_SLEIGH_MINIMUM))),
      items: (Array.isArray(snapshot?.gifts) ? snapshot.gifts : []).map(gift => ({
        key: String(gift.key || gift.gift_id || gift.name || ""),
        giftId: String(gift.gift_id || ""),
        name: String(gift.name || "Presente"),
        emoji: String(gift.emoji || "🎁"),
        image: String(gift.image || ""),
        user: String(gift.user || "Visitante"),
        unit: Math.max(0, Number(gift.diamonds) || 0),
        qty: Math.max(0, Number(gift.quantity) || 0),
        slot: Number.isInteger(Number(gift.slot)) ? Number(gift.slot) : -1,
      })),
      seen: new Set(Array.isArray(snapshot?.event_ids) ? snapshot.event_ids.map(String) : []),
      pendingSeen: new Set(),
      pendingGifts: new Map(),
    };
    $("ornaments")?.replaceChildren();
    arrangeVisibleOrnaments();
    render();
  },
  demo: showDemo,
};
