(function () {
  const CFG = {
    // pointer spawn
    MOVE_SPACING_PX: 14, // 이동 중 몇 px마다 한번씩 뽑을지
    BURST_ON_DOWN: 2, // 누르는 순간 살짝 터뜨리기(0~)

    // spawn
    TRY_PER_SPAWN: 2, // 포인터 위치 근처에서 뽑기 재시도
    MAX_PARTICLES: 1600,

    // fall physics
    GRAVITY: 0.3,
    AIR_DRAG: 0.995,
    BOUNCE: 0.16, // 0이면 무튕김
    FLOOR_FRICTION: 0.86,

    // cleanup
    OUT_PAD: 520,
    REST_REMOVE_FRAMES: 220,

    // core marking
    CORE_MARK_COOLDOWN_MS: 900,
    CORE_ANCHOR_LEN: 18,
  };

  const state = {
    enabled: false,

    rootEl: null, // #wikiContent
    summaryEl: null, // summaryP.elt

    // pointer
    down: false,
    px: 0,
    py: 0,
    lastSpawnX: 0,
    lastSpawnY: 0,

    // ghost physics
    particles: new Map(), // ghostEl -> particle
    touched: new Set(),
    raf: 0,

    // core protect
    coreSentences: [],
    coreKeys: new Set(),
    coreStamp: "",
    lastCoreBuildMs: 0,

    lastCoreMarkMs: 0,
    coreMarkedStamp: "",
  };

  // ------------------------------
  // CSS
  // ------------------------------
  function ensureStyle() {
    if (document.getElementById("csshake-style")) return;

    const st = document.createElement("style");
    st.id = "csshake-style";
    st.textContent = `
      .csshake-char{
        display:inline-block;
        position:relative;
        will-change: transform;
      }
      .csshake-placeholder{
        color: transparent !important;
        text-shadow: none !important;
        -webkit-text-fill-color: transparent !important;
        opacity: 1 !important;
      }
      .csshake-core{
        color:#111 !important;
        -webkit-text-fill-color:#111 !important;
      }
      .csshake-ghost{
        position: fixed;
        pointer-events:none;
        margin:0; padding:0;
        will-change: transform;
        z-index: 9999;
        white-space: pre;
      }
    `;
    document.head.appendChild(st);
  }

  // ------------------------------
  // Root / Summary helpers
  // ------------------------------
  function ensureRoot() {
    if (!state.rootEl || !document.body.contains(state.rootEl)) {
      state.rootEl = document.getElementById("wikiContent");
    }
  }

  function ensureSummaryEl() {
    state.summaryEl =
      window.summaryP && window.summaryP.elt ? window.summaryP.elt : null;
  }

  function inRoot(node) {
    return !!(state.rootEl && node && state.rootEl.contains(node));
  }

  function isInSummary(node) {
    const s = state.summaryEl;
    return !!(s && node && s.contains(node));
  }

  function getRangeFromPoint(x, y) {
    if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
    if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(x, y);
      if (!pos) return null;
      const r = document.createRange();
      r.setStart(pos.offsetNode, pos.offset);
      r.collapse(true);
      return r;
    }
    return null;
  }

  // ------------------------------
  // Core sentence build + DOM marking
  // ------------------------------
  function _normKey(s) {
    return (s || "")
      .toString()
      .replace(/\s+/g, "")
      .replace(/[“”"'‘’]/g, "")
      .replace(/[^\uAC00-\uD7A3a-zA-Z0-9]/g, "")
      .trim()
      .toLowerCase();
  }

  function rebuildCoreIfNeeded(force = false) {
    const now = perfNow();
    if (!force && now - state.lastCoreBuildMs < 700) return;

    const fe = typeof window.fullExtract === "string" ? window.fullExtract : "";
    const ct =
      typeof window.currentTitle === "string" ? window.currentTitle : "";
    const stamp = `${ct}::${fe.length}`;

    if (!force && stamp === state.coreStamp && state.coreKeys.size) return;

    state.coreStamp = stamp;
    state.lastCoreBuildMs = now;

    state.coreSentences = [];
    state.coreKeys.clear();

    if (typeof window.pickTopSentences === "function" && fe) {
      const arr = window.pickTopSentences(fe, 6) || [];
      state.coreSentences = arr;
      for (const s of arr) {
        const k = _normKey(s);
        if (k) state.coreKeys.add(k);
      }
    }

    markCoreInDOM(true);
  }

  function markCoreInDOM(force = false) {
    ensureRoot();
    ensureSummaryEl();
    if (!state.rootEl) return;
    if (!state.coreSentences.length) return;

    const now = perfNow();
    if (!force && now - state.lastCoreMarkMs < CFG.CORE_MARK_COOLDOWN_MS)
      return;

    const fe = typeof window.fullExtract === "string" ? window.fullExtract : "";
    const ct =
      typeof window.currentTitle === "string" ? window.currentTitle : "";
    const stamp = `${ct}::${fe.length}::${
      state.coreSentences.join("|").length
    }`;
    if (!force && stamp === state.coreMarkedStamp) return;

    state.lastCoreMarkMs = now;
    state.coreMarkedStamp = stamp;

    const anchors = state.coreSentences
      .map((s) => {
        const nk = _normKey(s);
        if (!nk) return null;
        const a = nk.slice(0, Math.min(CFG.CORE_ANCHOR_LEN, nk.length));
        if (a.length < 10) return null;
        return a;
      })
      .filter(Boolean);

    if (!anchors.length) return;

    const walker = document.createTreeWalker(
      state.rootEl,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node || !node.nodeValue) return NodeFilter.FILTER_REJECT;
          if (isInSummary(node)) return NodeFilter.FILTER_REJECT;
          if (node.parentElement && node.parentElement.closest(".csshake-core"))
            return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      }
    );

    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);

    for (const tn of textNodes) {
      const raw = tn.nodeValue || "";
      if (raw.length < 6) continue;

      const map = buildNormMap(raw);
      const norm = map.norm;
      if (!norm) continue;

      for (const anc of anchors) {
        const i = norm.indexOf(anc);
        if (i === -1) continue;

        const approxRawIdx = map.normToRaw[i] ?? 0;
        const seg = expandSentenceRange(raw, approxRawIdx);
        if (seg.end - seg.start < 8) continue;

        tryWrapTextNodeRange(tn, seg.start, seg.end);
      }
    }
  }

  function buildNormMap(raw) {
    const normToRaw = [];
    let norm = "";
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (/\s/.test(c)) continue;
      if (/[“”"'‘’]/.test(c)) continue;
      const ok = /[\uAC00-\uD7A3a-zA-Z0-9]/.test(c);
      if (!ok) continue;
      normToRaw[norm.length] = i;
      norm += c.toLowerCase();
    }
    return { norm, normToRaw };
  }

  function expandSentenceRange(raw, idx) {
    let L = idx;
    while (L > 0) {
      const c = raw[L - 1];
      if (c === "." || c === "?" || c === "!" || c === "\n") break;
      L--;
    }
    let R = idx;
    while (R < raw.length) {
      const c = raw[R];
      if (c === "." || c === "?" || c === "!" || c === "\n") {
        R++;
        break;
      }
      R++;
    }
    return { start: L, end: R };
  }

  function tryWrapTextNodeRange(textNode, start, end) {
    if (!textNode || textNode.nodeType !== 3) return false;
    const txt = textNode.nodeValue || "";
    if (start < 0 || end > txt.length || end <= start) return false;

    const parent = textNode.parentElement;
    if (parent && parent.closest(".csshake-core")) return false;

    const head = textNode.splitText(start);
    head.splitText(end - start);

    const span = document.createElement("span");
    span.className = "csshake-core";
    span.textContent = head.nodeValue;

    head.parentNode.replaceChild(span, head);
    return true;
  }

  function isCoreChar(textNode, index) {
    if (!textNode || textNode.nodeType !== 3) return false;
    if (
      textNode.parentElement &&
      textNode.parentElement.closest(".csshake-core")
    )
      return true;

    if (!state.coreKeys.size) return false;

    const t = textNode.nodeValue || "";
    const local = extractLocalSentence(t, index);
    if (!local) return false;

    const lk = _normKey(local);
    if (!lk) return false;

    if (state.coreKeys.has(lk)) return true;
    for (const ck of state.coreKeys) {
      if (!ck) continue;
      if (lk.includes(ck) || ck.includes(lk)) return true;
    }
    return false;
  }

  function extractLocalSentence(text, idx) {
    const s = text || "";
    if (!s) return "";
    let L = idx;
    while (L > 0) {
      const c = s[L - 1];
      if (c === "." || c === "?" || c === "!" || c === "\n") break;
      L--;
    }
    let R = idx;
    while (R < s.length) {
      const c = s[R];
      if (c === "." || c === "?" || c === "!" || c === "\n") break;
      R++;
    }
    return s.slice(Math.max(0, L), Math.min(s.length, R + 1)).trim();
  }

  // ------------------------------
  // Wrap char -> ghost particle
  // ------------------------------
  function wrapChar(textNode, index) {
    const text = textNode.nodeValue || "";
    if (index < 0 || index >= text.length) return null;

    const ch = text[index];
    if (!ch || ch.trim() === "") return null;

    if (isCoreChar(textNode, index)) return null;

    if (!textNode.__csshake_id) {
      textNode.__csshake_id = "sh" + Math.random().toString(36).slice(2);
    }
    const key = textNode.__csshake_id + ":" + index;
    if (state.touched.has(key)) return null;
    state.touched.add(key);

    const before = textNode.splitText(index);
    before.splitText(1);

    const span = document.createElement("span");
    span.className = "csshake-char";
    span.textContent = before.nodeValue;

    before.parentNode.replaceChild(span, before);
    return span;
  }

  function makePlaceholder(span) {
    span.classList.add("csshake-placeholder");
    span.dataset.csshakePlaceholder = "1";
  }

  function detachToFixed(span) {
    if (!span || !span.isConnected) return null;
    if (span.dataset.csshakePlaceholder === "1") return null;

    const ch = span.textContent || "";
    if (!ch.trim()) return null;

    const r = span.getBoundingClientRect();

    const ghost = document.createElement("span");
    ghost.className = "csshake-char csshake-ghost";
    ghost.textContent = ch;

    ghost.style.left = `${r.left}px`;
    ghost.style.top = `${r.top}px`;

    const cs = window.getComputedStyle(span);
    ghost.style.font = cs.font;
    ghost.style.letterSpacing = cs.letterSpacing;

    document.body.appendChild(ghost);
    makePlaceholder(span);

    return { ghost, x: r.left, y: r.top };
  }

  function spawnParticleFromSpan(span) {
    if (!span) return false;
    if (state.particles.size >= CFG.MAX_PARTICLES) return false;

    const out = detachToFixed(span);
    if (!out) return false;

    const { ghost, x, y } = out;

    const vx = Math.random() * 0.35 - 0.175;
    const vy = Math.random() * 0.6;
    const rot = Math.random() * 0.6 - 0.3;
    const rv = Math.random() * 0.08 - 0.04;

    state.particles.set(ghost, {
      x,
      y,
      vx,
      vy,
      rot,
      rv,
      seed: Math.random() * 999,
      restFrames: 0,
      baseLeft: x,
      baseTop: y,
    });

    return true;
  }

  function fallCharAt(x, y) {
    ensureRoot();
    ensureSummaryEl();
    if (!state.rootEl) return false;

    rebuildCoreIfNeeded(false);
    markCoreInDOM(false);

    const range = getRangeFromPoint(x, y);
    if (!range) return false;

    let node = range.startContainer;
    let offset = range.startOffset;

    if (node && node.nodeType === 1) {
      const child = node.childNodes[offset] || node.childNodes[offset - 1];
      if (child && child.nodeType === 3) {
        node = child;
        offset = 0;
      }
    }

    if (!node || node.nodeType !== 3) return false;
    if (!inRoot(node)) return false;
    if (isInSummary(node)) return false;

    const idx = Math.max(
      0,
      Math.min((node.nodeValue || "").length - 1, offset)
    );

    if (isCoreChar(node, idx)) return false;

    const span = wrapChar(node, idx);
    if (!span) return false;

    return spawnParticleFromSpan(span);
  }

  // ------------------------------
  // Pointer interaction (NO BUTTON)
  // ------------------------------
  function onPointerDown(e) {
    if (!state.enabled) return;

    // 텍스트 선택/드래그 방지 느낌
    e.preventDefault();

    state.down = true;
    state.px = e.clientX;
    state.py = e.clientY;
    state.lastSpawnX = state.px;
    state.lastSpawnY = state.py;

    // 누르는 순간 살짝
    for (let i = 0; i < CFG.BURST_ON_DOWN; i++) {
      trySpawnNear(state.px, state.py);
    }
  }

  function onPointerMove(e) {
    if (!state.enabled) return;
    if (!state.down) return;

    e.preventDefault();

    state.px = e.clientX;
    state.py = e.clientY;

    const dx = state.px - state.lastSpawnX;
    const dy = state.py - state.lastSpawnY;
    const dist = Math.hypot(dx, dy);

    if (dist >= CFG.MOVE_SPACING_PX) {
      // 이동한 만큼 여러 번 스폰(부드럽게 이어지게)
      const steps = Math.max(1, Math.floor(dist / CFG.MOVE_SPACING_PX));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const x = state.lastSpawnX + dx * t;
        const y = state.lastSpawnY + dy * t;
        trySpawnNear(x, y);
      }
      state.lastSpawnX = state.px;
      state.lastSpawnY = state.py;
    }
  }

  function onPointerUp() {
    state.down = false;
  }

  function trySpawnNear(x, y) {
    for (let tries = 0; tries < CFG.TRY_PER_SPAWN; tries++) {
      const ok = fallCharAt(
        x + (Math.random() * 10 - 5),
        y + (Math.random() * 10 - 5)
      );
      if (ok) return true;
    }
    return false;
  }

  function bindPointer() {
    // passive:false로 preventDefault 가능하게
    window.addEventListener("pointerdown", onPointerDown, { passive: false });
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    window.addEventListener("blur", onPointerUp, { passive: true });
  }

  function unbindPointer() {
    window.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
    window.removeEventListener("blur", onPointerUp);
  }

  // ------------------------------
  // Loop: update falling ghosts
  // ------------------------------
  function loop() {
    state.raf = requestAnimationFrame(loop);
    if (!state.enabled) return;

    const floorY = window.innerHeight - 6;
    const tBase = perfNow() * 0.001;

    for (const [ghost, P] of state.particles) {
      if (!ghost || !ghost.isConnected) {
        state.particles.delete(ghost);
        continue;
      }

      // gravity
      P.vy += CFG.GRAVITY;
      P.vx *= CFG.AIR_DRAG;
      P.vy *= CFG.AIR_DRAG;

      // tiny wobble
      P.vx += Math.sin(tBase * 6 + P.seed) * 0.06;

      P.x += P.vx;
      P.y += P.vy;

      // floor collide
      if (P.y > floorY) {
        P.y = floorY;

        if (CFG.BOUNCE > 0.0001 && Math.abs(P.vy) > 0.6) {
          P.vy = -Math.abs(P.vy) * CFG.BOUNCE;
          P.vx *= CFG.FLOOR_FRICTION;
          P.restFrames = 0;
        } else {
          P.vy = 0;
          P.vx *= CFG.FLOOR_FRICTION;
          P.restFrames++;
        }
      } else {
        P.restFrames = 0;
      }

      // rotation
      P.rv += rand(-0.002, 0.002);
      P.rot += P.rv;

      const dx = P.x - P.baseLeft;
      const dy = P.y - P.baseTop;

      ghost.style.transform = `translate(${dx.toFixed(2)}px, ${dy.toFixed(
        2
      )}px) rotate(${P.rot.toFixed(3)}rad)`;

      // cleanup
      const rect = ghost.getBoundingClientRect();
      const OUT = CFG.OUT_PAD;

      if (
        rect.right < -OUT ||
        rect.left > window.innerWidth + OUT ||
        rect.bottom < -OUT ||
        rect.top > window.innerHeight + OUT ||
        P.restFrames > CFG.REST_REMOVE_FRAMES
      ) {
        ghost.remove();
        state.particles.delete(ghost);
      }
    }

    // touched 메모리 절약
    if (state.touched.size > 24000) {
      const keep = new Set();
      let i = 0;
      for (const k of state.touched) if (i++ % 2 === 0) keep.add(k);
      state.touched = keep;
    }
  }

  function resetParticles() {
    for (const [ghost] of state.particles) {
      if (ghost && ghost.isConnected) ghost.remove();
    }
    state.particles.clear();
  }

  // ------------------------------
  // Public API
  // ------------------------------
  function setEnabled(v) {
    const next = !!v;
    if (state.enabled === next) return;

    state.enabled = next;

    if (state.enabled) {
      ensureStyle();
      ensureRoot();
      ensureSummaryEl();

      rebuildCoreIfNeeded(true);
      markCoreInDOM(true);

      bindPointer();
      if (!state.raf) state.raf = requestAnimationFrame(loop);
    } else {
      // ✅ 즉시 정지 + 고스트 제거
      state.down = false;
      unbindPointer();
      resetParticles();
    }
  }

  function toggle() {
    setEnabled(!state.enabled);
    return state.enabled;
  }

  // ------------------------------
  // Boot
  // ------------------------------
  function boot() {
    ensureStyle();
    ensureRoot();
    ensureSummaryEl();
    if (!state.raf) state.raf = requestAnimationFrame(loop);
  }

  if (
    document.readyState === "complete" ||
    document.readyState === "interactive"
  ) {
    setTimeout(boot, 0);
  } else {
    window.addEventListener("DOMContentLoaded", boot, { once: true });
  }

  // utils
  function rand(a, b) {
    return a + Math.random() * (b - a);
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }
  function perfNow() {
    return performance.now ? performance.now() : Date.now();
  }

  window.CSShake = {
    setEnabled,
    toggle,
    reset: resetParticles,
    get enabled() {
      return state.enabled;
    },
    markCoreNow() {
      rebuildCoreIfNeeded(true);
      markCoreInDOM(true);
    },
  };
})();
