"use strict";

(() => {
  const floor = document.getElementById("overflowGifts");
  if (!floor) return;
  const MAX_PILE_ICONS = 72;
  const MAX_COPIES_PER_GIFT = 16;
  const instances = new Map();

  function hash(value) {
    let result = 2166136261;
    for (const char of String(value)) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
    return result >>> 0;
  }

  function unitRandom(value) {
    return (hash(value) % 10000) / 10000;
  }

  function pilePosition(index, key, copy, width, height) {
    const column = index % 16;
    const row = Math.floor(index / 16);
    const seed = `${key}:${copy}`;
    let x = 5 + column * 5.9 + (unitRandom(`${seed}:x`) - .5) * 8;
    let y = 8 + row * 20 + (unitRandom(`${seed}:y`) - .5) * 12;
    const size = Math.min(36, Math.max(23, width * .08)) * (.9 + unitRandom(`${seed}:size`) * .2);
    const rotation = -32 + unitRandom(`${seed}:rotation`) * 64;
    const horizontalPadding = (size / width) * 50 + 1;
    const verticalPadding = (size / height) * 50 + 1;
    x = Math.max(horizontalPadding, Math.min(100 - horizontalPadding, x));
    y = Math.max(verticalPadding, Math.min(100 - verticalPadding, y));
    return { x: width * x / 100, y: height * y / 100, size, rotation, row };
  }

  function fallbackFor(item) {
    const fallback = document.createElement("span");
    fallback.className = "floor-gift-fallback";
    fallback.textContent = String(item.emoji || "🎁");
    return fallback;
  }

  function createNode(item) {
    const node = document.createElement("div");
    node.className = "floor-gift floor-gift-arrive";
    const visual = document.createElement("span");
    visual.className = "floor-gift-visual";
    node.append(visual);
    setVisual(node, item);
    return node;
  }

  function setVisual(node, item) {
    const visual = node.firstElementChild;
    const imagePath = String(item.image || "");
    const signature = imagePath || String(item.emoji || "🎁");
    if (visual.dataset.signature === signature) return;
    visual.dataset.signature = signature;
    if (/^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(imagePath)) {
      const image = new Image();
      image.alt = "";
      image.draggable = false;
      image.onerror = () => image.replaceWith(fallbackFor(item));
      image.src = imagePath;
      visual.replaceChildren(image);
    } else {
      visual.replaceChildren(fallbackFor(item));
    }
  }

  function pileEntries(items, reserveKey = "") {
    const entries = [];
    let remaining = MAX_PILE_ICONS;
    for (const item of Array.isArray(items) ? items : []) {
      if (Number(item?.slot) >= 0) continue;
      const quantity = Math.max(0, Math.floor(Number(item?.qty) || 0));
      const reserve = String(item?.key) === String(reserveKey) && quantity === 0 ? 1 : 0;
      const copies = Math.min(MAX_COPIES_PER_GIFT, quantity + reserve, remaining);
      for (let copy = 0; copy < copies; copy += 1) {
        entries.push({ item, copy, id: `${String(item.key)}:${copy}` });
      }
      remaining -= copies;
      if (remaining <= 0) break;
    }
    return entries;
  }

  function render(items) {
    const entries = pileEntries(items);
    const stage = floor.closest(".stage");
    const floorRect = floor.getBoundingClientRect();
    const stageRect = stage?.getBoundingClientRect();
    const width = floorRect.width;
    const height = Math.max(1, Math.min(floor.clientHeight || 150, (stageRect?.bottom || floorRect.bottom + 150) - floorRect.top));
    const activeIds = new Set(entries.map(entry => entry.id));
    for (const [id, node] of instances) {
      if (activeIds.has(id)) continue;
      node.remove();
      instances.delete(id);
    }
    entries.forEach((entry, index) => {
      let node = instances.get(entry.id);
      if (!node) {
        node = createNode(entry.item);
        instances.set(entry.id, node);
      }
      node.title = String(entry.item.name || "Presente");
      setVisual(node, entry.item);
      const position = pilePosition(index, entry.item.key, entry.copy, width, height);
      node.style.left = `${position.x}px`;
      node.style.top = `${position.y}px`;
      node.style.width = `${position.size}px`;
      node.style.zIndex = String(10 + index);
      node.style.setProperty("--pile-rotation", `${position.rotation}deg`);
      if (floor.children[index] !== node) floor.insertBefore(node, floor.children[index] || null);
    });
  }

  function target(key, items = []) {
    const keyText = String(key);
    const existing = [...instances.entries()].filter(([id]) => id.startsWith(`${keyText}:`)).at(-1)?.[1];
    if (existing?.isConnected) {
      const rect = existing.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    const entries = pileEntries(items, keyText);
    const index = entries.findIndex(entry => String(entry.item.key) === keyText);
    if (index < 0) return null;
    const rect = floor.getBoundingClientRect();
    const stage = floor.closest(".stage");
    const height = Math.max(1, Math.min(floor.clientHeight || 150, (stage?.getBoundingClientRect().bottom || rect.bottom + 150) - rect.top));
    const item = entries[index];
    const position = pilePosition(index, item.item.key, item.copy, rect.width, height);
    return { x: rect.left + position.x, y: rect.top + position.y };
  }

  window.TikPlayChristmasFloor = { render, target };
})();
