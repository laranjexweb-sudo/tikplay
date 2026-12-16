"use strict";

(() => {
  const stage = document.querySelector(".stage");
  if (!stage || !window.TikPlayChristmas) return;

  const queue = [];
  const layer = document.createElement("div");
  layer.className = "tp-sleigh-layer";
  layer.setAttribute("aria-hidden", "true");
  const snow = document.createElement("div");
  snow.className = "tp-sleigh-snow";
  const flight = document.createElement("div");
  flight.className = "tp-sleigh-flight";
  flight.innerHTML = `<svg viewBox="0 0 600 230" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <linearGradient id="tp-sleigh-red" x2="0" y2="1"><stop stop-color="#e44d4c"/><stop offset="1" stop-color="#721c28"/></linearGradient>
      <linearGradient id="tp-sleigh-gold"><stop stop-color="#a66b28"/><stop offset=".5" stop-color="#ffe5a0"/><stop offset="1" stop-color="#ba8539"/></linearGradient>
    </defs>
    <path class="tp-sleigh-banner" d="M225 69 Q206 45 8 49 L25 74 8 102 Q145 93 225 106Z" fill="url(#tp-sleigh-red)" stroke="#e5bf72" stroke-width="2"/>
    <path d="M225 70 260 105 M225 105 260 115" stroke="#e5bf72" fill="none"/>
    <text class="tp-sleigh-banner-label" x="116" y="80" font-size="22"></text>
    <path d="M232 177 Q224 199 251 202 H370 Q393 200 401 177 M265 168 255 196 M351 168 365 196" fill="none" stroke="url(#tp-sleigh-gold)" stroke-width="7" stroke-linecap="round"/>
    <path d="M244 130 Q211 109 236 76 Q254 55 279 82 Q303 111 286 139Z" fill="#b98955" stroke="#e5bf72" stroke-width="2"/>
    <path d="M297 132 Q286 95 321 91 Q353 95 357 134" fill="url(#tp-sleigh-red)" stroke="#f9ead4" stroke-width="5"/><circle cx="323" cy="78" r="19" fill="#e7b29b"/>
    <path d="M304 78 Q323 99 342 77 Q350 111 322 112 Q300 104 304 78" fill="#fff5df"/><path d="M302 70 Q307 36 344 59 L350 72Z" fill="#c83240"/>
    <path d="M302 72 344 72" stroke="#fff5df" stroke-width="8" stroke-linecap="round"/><circle cx="347" cy="58" r="7" fill="#fff5df"/>
    <path d="M228 118 Q255 143 280 137 L351 137 Q375 137 379 111 Q405 116 391 149 Q376 178 337 179 H263 Q235 172 228 118Z" fill="url(#tp-sleigh-red)" stroke="url(#tp-sleigh-gold)" stroke-width="4"/>
    <path d="M251 155 Q312 177 373 151" fill="none" stroke="#f1cc82" stroke-width="3"/><path d="M353 110 Q420 96 472 115" stroke="#dfbd73" stroke-width="2" fill="none"/>
    <g fill="#ad7950" stroke="#754928" stroke-width="2"><ellipse cx="479" cy="125" rx="42" ry="21"/><path d="M504 123 Q516 104 516 82 L532 85 528 128Z"/><ellipse cx="534" cy="78" rx="22" ry="13" transform="rotate(15 534 78)"/><path d="M520 70 508 52 525 62 M531 65 542 48 541 70 M448 119 434 107 441 128"/><g fill="none" stroke-linecap="round" stroke-width="8"><path d="M450 139 429 160 409 151 M466 141 455 166 431 176 M499 140 526 158 548 149 M511 135 541 139 561 128"/></g><g fill="none" stroke="#e4c296" stroke-width="4" stroke-linecap="round"><path d="M522 65 515 42 501 29 M515 42 528 30 M538 65 546 37 561 27 M546 37 540 21"/></g><circle cx="543" cy="75" r="3" fill="#211913"/><circle cx="554" cy="83" r="5" fill="#d93d42"/><path d="M513 99 530 103" stroke="#c73540" stroke-width="7"/></g>
  </svg>`;
  const cargo = document.createElement("div");
  cargo.className = "tp-sleigh-cargo";
  const dropLayer = document.createElement("div");
  layer.append(snow, flight, dropLayer);
  flight.append(cargo);
  stage.append(layer);

  const banner = flight.querySelector(".tp-sleigh-banner");
  const bannerLabel = flight.querySelector(".tp-sleigh-banner-label");
  let running = false;
  let currentAnimations = [];
  let snowCleanupTimer = 0;
  let generation = 0;
  let currentJob = null;
  const arrivalSound = new Audio("/overlays/diamond-tree/sleigh-arrival.wav?v=20261216-v1");
  arrivalSound.preload = "auto";
  arrivalSound.volume = 0.72;

  function playArrivalSound() {
    arrivalSound.pause();
    arrivalSound.currentTime = 0;
    const playback = arrivalSound.play();
    if (playback && typeof playback.catch === "function") playback.catch(() => {});
  }

  function safeGiftImage(value) {
    const image = String(value || "");
    return /^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(image) ? image : "";
  }

  function makeGiftVisual(container, imagePath) {
    container.replaceChildren();
    if (imagePath) {
      const image = new Image();
      image.alt = "Presente recebido";
      image.src = imagePath;
      image.onerror = () => image.replaceWith(makeFallback());
      container.append(image);
      return;
    }
    container.append(makeFallback());
  }

  function makeFallback() {
    const parcel = document.createElement("span");
    parcel.className = "tp-sleigh-gift-fallback";
    return parcel;
  }

  function makeSnow() {
    clearTimeout(snowCleanupTimer);
    snow.replaceChildren();
    for (let index = 0; index < 48; index += 1) {
      const flake = document.createElement("span");
      const dot = index % 3 !== 0;
      const size = dot ? 2 + Math.random() * 4 : 8 + Math.random() * 7;
      flake.className = `tp-sleigh-snowflake${dot ? " dot" : ""}`;
      if (!dot) flake.textContent = "❄";
      flake.style.left = `${Math.random() * 100}%`;
      flake.style.fontSize = `${size}px`;
      if (dot) {
        flake.style.width = `${size}px`;
        flake.style.height = `${size}px`;
      }
      flake.style.setProperty("--tp-duration", `${3 + Math.random() * 4}s`);
      flake.style.setProperty("--tp-delay", `${-Math.random() * 7}s`);
      flake.style.setProperty("--tp-drift", `${-35 + Math.random() * 70}px`);
      flake.style.setProperty("--tp-opacity", `${0.25 + Math.random() * 0.65}`);
      snow.append(flake);
    }
    snow.classList.add("active");
  }

  function setBanner(user) {
    const rawName = String(user || "Visitante");
    const name = rawName.length > 46 ? `${rawName.slice(0, 45)}…` : rawName;
    const width = Math.max(160, Math.min(300, 86 + [...name].length * 10));
    const start = 260 - width;
    banner.setAttribute("d", `M225 69 Q206 45 ${start} 49 L${start + 17} 74 ${start} 102 Q145 93 225 106Z`);
    bannerLabel.setAttribute("x", String(start + width / 2));
    bannerLabel.setAttribute("font-size", String(Math.max(8, Math.min(22, (width - 24) / Math.max(5, [...name].length * 0.58)))));
    bannerLabel.textContent = name;
  }

  function animate(element, frames, duration, easing = "ease-in-out") {
    const animation = element.animate(frames, { duration, easing, fill: "forwards" });
    currentAnimations.push(animation);
    return animation.finished.catch(() => undefined);
  }

  function sleep(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  function commitJob(job) {
    const events = Array.isArray(job.events) && job.events.length ? job.events : [job.event];
    let committed = false;
    for (const event of events) committed = window.TikPlayChristmas.commitGift(event) || committed;
    return committed;
  }

  async function deliver(job, currentGeneration) {
    const target = window.TikPlayChristmas.getGiftTarget(job.key);
    if (!target) {
      if (!commitJob(job)) window.TikPlayChristmas.revealGift(job.key);
      return;
    }
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    const duration = milliseconds => reducedMotion ? Math.max(350, Math.round(milliseconds * 0.45)) : milliseconds;

    const stageRect = stage.getBoundingClientRect();
    const width = Math.min(460, stageRect.width * 0.65);
    const height = width * (230 / 600);
    flight.style.width = `${width}px`;
    setBanner(job.event.user);
    makeGiftVisual(cargo, safeGiftImage(job.event.image));
    const targetX = target.x - stageRect.left;
    const targetY = target.y - stageRect.top;
    const cargoOffsetX = width * 0.4275;
    const cargoOffsetY = height * 0.1535;
    const launchCargoX = targetX - Math.min(stageRect.width * 0.16, 175);
    const launchCargoY = targetY - Math.min(stageRect.height * 0.1, 145);
    const launchX = launchCargoX - cargoOffsetX;
    const launchY = launchCargoY - cargoOffsetY;
    // O trenó cruza pela faixa inferior e só sobe junto à árvore. Assim ele
    // evita atravessar o centro da câmera, onde costuma ficar o rosto.
    const flightStartX = -width;
    const flightStartY = Math.max(height * 0.35, Math.min(stageRect.height - height, stageRect.height * 0.62 - cargoOffsetY));
    const midX = Math.max(-width * 0.15, launchX - Math.min(stageRect.width * 0.16, width * 0.35));
    const midY = flightStartY;
    flight.style.opacity = "1";
    flight.style.transform = `translate3d(${flightStartX}px, ${flightStartY}px, 0)`;
    if (!reducedMotion) makeSnow();

    await animate(flight, [
      { transform: `translate3d(${flightStartX}px, ${flightStartY}px, 0) rotate(-5deg)`, opacity: 0.3 },
      { transform: `translate3d(${midX}px, ${midY}px, 0) rotate(1deg)`, opacity: 1 },
    ], duration(1500), "cubic-bezier(.18,.7,.25,1)");
    if (currentGeneration !== generation) return;
    await animate(flight, [
      { transform: `translate3d(${midX}px, ${midY}px, 0) rotate(1deg)` },
      { transform: `translate3d(${launchX}px, ${launchY}px, 0) rotate(0deg)` },
    ], duration(1500), "cubic-bezier(.3,.55,.35,1)");
    if (currentGeneration !== generation) return;

    playArrivalSound();
    const cargoRect = cargo.getBoundingClientRect();
    const dropSize = Math.max(30, Math.min(58, stageRect.width * 0.05));
    const startX = cargoRect.left - stageRect.left + cargoRect.width / 2;
    const startY = cargoRect.top - stageRect.top + cargoRect.height / 2;
    const drop = document.createElement("div");
    drop.className = "tp-sleigh-drop";
    drop.style.width = `${dropSize}px`;
    makeGiftVisual(drop, safeGiftImage(job.event.image));
    dropLayer.append(drop);
    const destinationX = target.x - stageRect.left;
    const destinationY = target.y - stageRect.top;
    drop.style.transform = `translate3d(${startX - dropSize / 2}px, ${startY - dropSize / 2}px, 0) scale(.85)`;
    cargo.style.opacity = "0";

    const hovering = animate(flight, [
      { transform: `translate3d(${launchX}px, ${launchY}px, 0) rotate(0deg)` },
      { transform: `translate3d(${launchX}px, ${launchY - 7}px, 0) rotate(1deg)` },
      { transform: `translate3d(${launchX}px, ${launchY}px, 0) rotate(0deg)` },
    ], duration(1500), "ease-in-out");
    await animate(drop, [
      { transform: `translate3d(${startX - dropSize / 2}px, ${startY - dropSize / 2}px, 0) scale(.85) rotate(0deg)`, opacity: 1 },
      { transform: `translate3d(${startX + (destinationX - startX) * 0.38 - dropSize / 2}px, ${startY + (destinationY - startY) * 0.28 - dropSize / 2}px, 0) scale(1.1) rotate(14deg)`, opacity: 1 },
      { transform: `translate3d(${destinationX - dropSize / 2}px, ${destinationY - dropSize / 2}px, 0) scale(.78) rotate(-5deg)`, opacity: 0.15 },
    ], duration(1500), "cubic-bezier(.24,.55,.4,1)");
    await hovering;
    drop.remove();
    if (currentGeneration !== generation) return;
    if (job.result.deferred) commitJob(job);
    else window.TikPlayChristmas.pulseGift(job.key);
    await animate(flight, [
      { transform: `translate3d(${launchX}px, ${launchY}px, 0) rotate(0deg)`, opacity: 1 },
      { transform: `translate3d(${stageRect.width + width}px, ${Math.max(0, launchY - 100)}px, 0) rotate(-6deg)`, opacity: 0 },
    ], duration(1500), "cubic-bezier(.3,.05,.8,.35)");
    await sleep(10);
  }

  async function drain() {
    if (running) return;
    running = true;
    const currentGeneration = generation;
    while (queue.length && currentGeneration === generation) {
      const job = queue.shift();
      currentJob = job;
      currentAnimations = [];
      try { await deliver(job, currentGeneration); } catch {
        if (job.result.deferred && !commitJob(job)) window.TikPlayChristmas.revealGift(job.key);
      } finally {
        for (const animation of currentAnimations) animation.cancel();
        currentAnimations = [];
        flight.style.opacity = "0";
        flight.style.transform = "translate3d(-120vw, 0, 0)";
        cargo.style.opacity = "1";
        snow.classList.remove("active");
        snowCleanupTimer = window.setTimeout(() => snow.replaceChildren(), 700);
        currentJob = null;
      }
    }
    running = false;
    if (queue.length) void drain();
  }

  function enqueue(event, result) {
    if (!event || !result?.item) return false;
    const key = result.item.key;
    const pending = queue.find(job => job.key === key);
    if (pending) {
      pending.quantity += Math.max(1, Number(event.quantity) || 1);
      pending.diamonds += Math.max(0, Number(event.diamonds) || 0) * Math.max(1, Number(event.quantity) || 1);
      pending.events.push({ ...event, image: safeGiftImage(event.image) });
      pending.event.user = String(event.user || pending.event.user);
      pending.event.quantity = pending.quantity;
      pending.event.image = safeGiftImage(event.image) || pending.event.image;
      return true;
    }
    queue.push({
      key,
      event: { ...event, image: safeGiftImage(event.image) },
      events: [{ ...event, image: safeGiftImage(event.image) }],
      result,
      quantity: Math.max(1, Number(event.quantity) || 1),
      diamonds: Math.max(0, Number(event.diamonds) || 0) * Math.max(1, Number(event.quantity) || 1),
    });
    void drain();
    return true;
  }

  function updateGiftImage(key, image) {
    if (!image) return;
    const pending = queue.find(job => job.key === String(key));
    if (pending) {
      pending.event.image = safeGiftImage(image);
      for (const event of pending.events) event.image = safeGiftImage(image);
    }
    if (currentJob?.key === String(key)) makeGiftVisual(cargo, safeGiftImage(image));
  }

  function clear() {
    generation += 1;
    queue.length = 0;
    clearTimeout(snowCleanupTimer);
    for (const animation of currentAnimations) animation.cancel();
    currentAnimations = [];
    dropLayer.replaceChildren();
    flight.style.opacity = "0";
    flight.style.transform = "translate3d(-120vw, 0, 0)";
    cargo.style.opacity = "1";
    snow.classList.remove("active");
    snow.replaceChildren();
  }

  window.TikPlaySleigh = { enqueue, updateGiftImage, clear };
})();
