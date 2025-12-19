(function () {
  const CFG = {
    DRAG_SPEED: 14,
    BURST_MS: 160,
    DROP_PER_FRAME: 2,

    CANVAS_Z: 9997,

    // 흡입 전체 최대 시간
    FINISH_TIMEOUT_MS: 2600,

    // ✅ 글자 다 사라져도 최소 이 시간은 finishing 유지(여운)
    FINISH_MIN_MS: 900,

    // ✅ 뚜껑 닫힘을 보여주는 최소 시간
    CLOSE_MIN_MS: 520,

    // 흡입 힘(느리게 보이도록 상한 낮춤)
    SUCTION_MIN: 0.004,
    SUCTION_MAX: 0.095,

    // UI
    TRASH_Z: 10001,
    TRASH_TOP: 20,
    TRASH_RIGHT: 20,
    TRASH_W: 48,
    TRASH_H: 48,

    // Lid anim
    LID_OPEN_ANGLE: 55,
    LID_EASE: 0.18,

    // 뚜껑 닫힘 판정(각도)
    LID_CLOSE_EPS: 1.2,
  };

  const state = {
    enabled: false,
    pointerDown: false,
    lastX: 0,
    lastY: 0,
    activePointerId: null,

    dropUntil: 0,

    // suction phase
    finishing: false,
    finishUntil: 0,
    finishStartedAt: 0,

    // ✅ closing phase
    closing: false,
    closeStartedAt: 0,

    suctionTargetGetter: null,

    rootEl: null,
    touched: new Set(),
    usedSpans: [],

    canvas: null,
    ctx: null,
    dpr: 1,
    w: 0,
    h: 0,

    Engine: null,
    World: null,
    Bodies: null,
    Body: null,
    Vector: null,
    engine: null,
    world: null,
    boundaries: [],
    physChars: [],

    trashBtn: null,
    trashLid: null,
    lidAngle: 0,

    raf: 0,
  };

  // ------------------------------
  // Style
  // ------------------------------
  function ensureStyle() {
    if (document.getElementById("cstrash-style")) return;

    const st = document.createElement("style");
    st.id = "cstrash-style";
    st.textContent = `
      html, body, canvas, *{
        -webkit-user-select: none !important;
        user-select: none !important;
        -webkit-touch-callout: none !important;
      }
      .cstrash-char{
        display:inline-block;
        position:relative;
        will-change: transform;
      }
      .cstrash-char[data-used="1"]{
        color: transparent !important;
        -webkit-text-fill-color: transparent !important;
        text-shadow: none !important;
      }

      .cstrash-bin{
        width:${CFG.TRASH_W}px;
        height:${CFG.TRASH_H}px;
        background:#6899dd;
        border-radius:6px;
        position:fixed;
        top:${CFG.TRASH_TOP}px;
        right:${CFG.TRASH_RIGHT}px;
        z-index:${CFG.TRASH_Z};
        pointer-events:auto;
        cursor:pointer;
      }
      .cstrash-lid{
        width:${CFG.TRASH_W + 4}px;
        height:${Math.floor(CFG.TRASH_H * 0.54)}px;
        background:#457dca;
        border-radius:8px;
        position:fixed;
        top:${CFG.TRASH_TOP - 4}px;
        right:${CFG.TRASH_RIGHT - 2}px;
        z-index:${CFG.TRASH_Z + 1};
        pointer-events:none;
        transform-origin:90% 90%;
        transform: rotate(0deg);
        will-change: transform;
      }
    `;
    document.head.appendChild(st);

    window.addEventListener(
      "selectstart",
      (e) => {
        if (state.enabled) e.preventDefault();
      },
      { passive: false }
    );
    window.addEventListener(
      "dragstart",
      (e) => {
        if (state.enabled) e.preventDefault();
      },
      { passive: false }
    );
  }

  // ------------------------------
  // Trash UI
  // ------------------------------
  function createTrashUI() {
    if (state.trashBtn && state.trashLid) return;

    const body = document.createElement("div");
    body.className = "cstrash-bin";

    const lid = document.createElement("div");
    lid.className = "cstrash-lid";

    // ✅ 쓰레기통 클릭 => 흡입 시작(종료 모드)
    body.addEventListener(
      "pointerdown",
      (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (!state.enabled) return;
        if (state.finishing || state.closing) return;

        startFinishSuction();
      },
      { passive: false }
    );

    document.body.appendChild(body);
    document.body.appendChild(lid);

    state.trashBtn = body;
    state.trashLid = lid;

    state.lidAngle = 0;
    applyLidTransform();
  }

  function removeTrashUI() {
    if (state.trashBtn && state.trashBtn.parentNode) {
      state.trashBtn.parentNode.removeChild(state.trashBtn);
    }
    if (state.trashLid && state.trashLid.parentNode) {
      state.trashLid.parentNode.removeChild(state.trashLid);
    }
    state.trashBtn = null;
    state.trashLid = null;
    state.lidAngle = 0;
  }

  function applyLidTransform() {
    if (!state.trashLid) return;
    state.trashLid.style.transform = `rotate(${state.lidAngle}deg)`;
  }

  function updateLidAnim() {
    // ✅ finishing일 때만 열리고, closing/idle이면 닫힘 목표(0)
    const target = state.finishing ? CFG.LID_OPEN_ANGLE : 0;
    state.lidAngle = lerp(state.lidAngle, target, CFG.LID_EASE);
    applyLidTransform();
  }

  // ------------------------------
  // Root
  // ------------------------------
  function ensureRoot() {
    if (state.rootEl && document.body.contains(state.rootEl)) return;
    state.rootEl = document.getElementById("wikiContent");
  }
  function inRoot(node) {
    return !!(state.rootEl && node && state.rootEl.contains(node));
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

  function randomPointInRoot() {
    ensureRoot();
    if (!state.rootEl) return null;

    const r = state.rootEl.getBoundingClientRect();
    const pad = 16;

    if (r.bottom < 0 || r.top > window.innerHeight) return null;

    const x1 = Math.max(pad, r.left + pad);
    const x2 = Math.min(window.innerWidth - pad, r.right - pad);
    const y1 = Math.max(pad, Math.max(r.top + pad, pad));
    const y2 = Math.min(
      window.innerHeight - pad,
      Math.min(r.bottom - pad, window.innerHeight - pad)
    );

    if (x2 <= x1 || y2 <= y1) return null;

    return {
      x: x1 + Math.random() * (x2 - x1),
      y: y1 + Math.random() * (y2 - y1),
    };
  }

  function wrapChar(textNode, index) {
    const text = textNode.nodeValue || "";
    if (index < 0 || index >= text.length) return null;

    const ch = text[index];
    if (!ch || ch.trim() === "") return null;

    if (!textNode.__cstrash_id) {
      textNode.__cstrash_id = "t" + Math.random().toString(36).slice(2);
    }
    const key = textNode.__cstrash_id + ":" + index;
    if (state.touched.has(key)) return null;
    state.touched.add(key);

    const before = textNode.splitText(index);
    before.splitText(1);

    const span = document.createElement("span");
    span.className = "cstrash-char";
    span.textContent = before.nodeValue;

    before.parentNode.replaceChild(span, before);
    return span;
  }

  function pickOneCharSpan() {
    const p = randomPointInRoot();
    if (!p) return null;

    const range = getRangeFromPoint(p.x, p.y);
    if (!range) return null;

    let node = range.startContainer;
    let offset = range.startOffset;

    if (node && node.nodeType === 1) {
      const child = node.childNodes[offset] || node.childNodes[offset - 1];
      if (child && child.nodeType === 3) {
        node = child;
        offset = 0;
      }
    }

    if (!node || node.nodeType !== 3) return null;
    if (!inRoot(node)) return null;

    const idx = Math.max(
      0,
      Math.min((node.nodeValue || "").length - 1, offset)
    );

    return wrapChar(node, idx);
  }

  // ------------------------------
  // Overlay canvas
  // ------------------------------
  function ensureCanvas() {
    if (state.canvas) return;

    const c = document.createElement("canvas");
    c.style.position = "fixed";
    c.style.left = "0";
    c.style.top = "0";
    c.style.width = "100vw";
    c.style.height = "100vh";
    c.style.zIndex = String(CFG.CANVAS_Z);
    c.style.pointerEvents = "none";
    c.style.background = "transparent";
    c.setAttribute("aria-hidden", "true");
    document.body.appendChild(c);

    state.canvas = c;
    state.ctx = c.getContext("2d");
    resizeCanvas();
  }

  function resizeCanvas() {
    if (!state.canvas) return;
    state.dpr = Math.max(1, window.devicePixelRatio || 1);
    state.w = window.innerWidth;
    state.h = window.innerHeight;
    state.canvas.width = Math.floor(state.w * state.dpr);
    state.canvas.height = Math.floor(state.h * state.dpr);
    state.ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  }

  // ------------------------------
  // Matter
  // ------------------------------
  function loadMatterIfNeeded() {
    return new Promise((resolve) => {
      if (window.Matter && window.Matter.Engine) return resolve(true);

      const s = document.createElement("script");
      s.src =
        "https://cdnjs.cloudflare.com/ajax/libs/matter-js/0.19.0/matter.min.js";
      s.onload = () => resolve(!!(window.Matter && window.Matter.Engine));
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  function initMatter() {
    const M = window.Matter;
    state.Engine = M.Engine;
    state.World = M.World;
    state.Bodies = M.Bodies;
    state.Body = M.Body;
    state.Vector = M.Vector;

    state.engine = state.Engine.create();
    state.world = state.engine.world;
    state.world.gravity.y = 1.0;

    createBoundaries();
  }

  function createBoundaries() {
    if (!state.world) return;

    for (const b of state.boundaries) state.World.remove(state.world, b);
    state.boundaries = [];

    const thick = 70;
    state.boundaries.push(
      state.Bodies.rectangle(
        state.w / 2,
        state.h + thick / 2,
        state.w + 400,
        thick,
        { isStatic: true }
      ),
      state.Bodies.rectangle(-thick / 2, state.h / 2, thick, state.h + 400, {
        isStatic: true,
      }),
      state.Bodies.rectangle(
        state.w + thick / 2,
        state.h / 2,
        thick,
        state.h + 400,
        { isStatic: true }
      )
    );

    state.World.add(state.world, state.boundaries);
  }

  // ------------------------------
  // Spawn
  // ------------------------------
  function extractFontCssFrom(el) {
    if (!el) return "18px Arial";
    const cs = window.getComputedStyle(el);
    return `${cs.fontStyle} ${cs.fontVariant} ${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`;
  }

  function spawnOnePhysicalChar() {
    ensureRoot();
    if (!state.rootEl) return;

    const span = pickOneCharSpan();
    if (!span) return;

    const ch = span.textContent || "";
    if (!ch || ch.trim() === "") return;

    span.dataset.used = "1";
    state.usedSpans.push(span);

    const rect = span.getBoundingClientRect();
    const fontCSS = extractFontCssFrom(span);

    const fontPx = Math.max(
      12,
      parseFloat(window.getComputedStyle(span).fontSize || "18") || 18
    );

    const bw = Math.max(fontPx * 0.45, rect.width * 0.85);
    const bh = Math.max(fontPx * 0.8, rect.height * 0.9);

    const body = state.Bodies.rectangle(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      bw,
      bh,
      {
        friction: 0.98,
        restitution: 0.02,
        density: 0.003,
        frictionAir: 0.02,
        slop: 0.15,
        chamfer: { radius: Math.min(6, fontPx * 0.25) },
      }
    );

    state.Body.setAngularVelocity(body, rand(-0.12, 0.12));
    state.Body.setVelocity(body, { x: rand(-1, 1), y: rand(0.2, 1) });

    state.World.add(state.world, body);
    state.physChars.push({ ch, body, font: fontCSS });
  }

  // ------------------------------
  // Render
  // ------------------------------
  function render() {
    if (!state.ctx) return;

    const ctx = state.ctx;
    ctx.clearRect(0, 0, state.w, state.h);

    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.92)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const pc of state.physChars) {
      const p = pc.body.position;
      const a = pc.body.angle;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.font = pc.font || "18px Arial";
      ctx.fillText(pc.ch, 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  function cleanupFarBodies() {
    for (let i = state.physChars.length - 1; i >= 0; i--) {
      if (state.physChars[i].body.position.y > state.h + 800) {
        state.World.remove(state.world, state.physChars[i].body);
        state.physChars.splice(i, 1);
      }
    }
  }

  // ------------------------------
  // Input (drag)
  // ------------------------------
  function onDragMove(dx, dy) {
    if (state.finishing || state.closing) return;
    const spd = Math.abs(dx) + Math.abs(dy);
    if (spd > CFG.DRAG_SPEED) {
      state.dropUntil = nowMs() + CFG.BURST_MS;
    }
  }

  function handlePointerDown(e) {
    if (!state.enabled) return;
    if (state.finishing || state.closing) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;

    state.pointerDown = true;
    state.activePointerId = e.pointerId;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
  }

  function handlePointerMove(e) {
    if (!state.enabled) return;
    if (state.finishing || state.closing) return;
    if (!state.pointerDown) return;
    if (state.activePointerId !== null && e.pointerId !== state.activePointerId)
      return;

    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;

    state.lastX = e.clientX;
    state.lastY = e.clientY;

    onDragMove(dx, dy);
  }

  function handlePointerUp(e) {
    if (!state.enabled) return;
    if (state.activePointerId !== null && e.pointerId !== state.activePointerId)
      return;

    state.pointerDown = false;
    state.activePointerId = null;
  }

  function attach() {
    window.addEventListener("pointerdown", handlePointerDown, {
      passive: true,
    });
    window.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    window.addEventListener("pointercancel", handlePointerUp, {
      passive: true,
    });
    window.addEventListener("blur", handlePointerUp, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
  }

  function detach() {
    window.removeEventListener("pointerdown", handlePointerDown);
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerUp);
    window.removeEventListener("blur", handlePointerUp);
    window.removeEventListener("resize", onResize);
  }

  // ------------------------------
  // Suction target = trash "mouth"
  // ------------------------------
  function getTrashMouthTarget() {
    if (!state.trashBtn) return null;

    const rect = state.trashBtn.getBoundingClientRect();
    const openAmt = clamp(
      Math.abs(state.lidAngle) / Math.abs(CFG.LID_OPEN_ANGLE),
      0,
      1
    );

    const x = rect.left + rect.width * (0.5 - 0.22 * openAmt);
    const y = rect.top + rect.height * 0.18;

    const slitW = rect.width * (0.3 + 0.18 * openAmt);
    const slitH = 6 + 10 * openAmt;

    return { x, y, slit: { w: slitW, h: slitH } };
  }

  function getSuctionTarget() {
    if (typeof state.suctionTargetGetter === "function") {
      const t = state.suctionTargetGetter();
      if (t && typeof t.x === "number" && typeof t.y === "number") {
        return { x: t.x, y: t.y, r: typeof t.r === "number" ? t.r : 42 };
      }
    }
    return getTrashMouthTarget();
  }

  // ------------------------------
  // Finish suction + close
  // ------------------------------
  function startFinishSuction() {
    if (!state.enabled) return;

    // 입력 끊고 스폰 멈춤
    detach();
    state.pointerDown = false;
    state.activePointerId = null;
    state.dropUntil = 0;

    // finishing 시작
    state.finishing = true;
    state.closing = false;

    const now = nowMs();
    state.finishStartedAt = now;
    state.finishUntil = now + CFG.FINISH_TIMEOUT_MS;
  }

  function startClosing() {
    if (state.closing) return;
    state.finishing = false;
    state.closing = true;
    state.closeStartedAt = nowMs();
  }

  function stepFinishSuction() {
    if (!state.finishing) return;

    const now = nowMs();
    const minDone = now - state.finishStartedAt >= CFG.FINISH_MIN_MS;

    const t = getSuctionTarget();
    if (!t) {
      // 타겟 못 찾으면 여운 지나면 닫고 종료
      if (minDone) startClosing();
      return;
    }

    const slit = t.slit || null;
    const slitX1 = slit ? t.x - slit.w / 2 : t.x - 12;
    const slitX2 = slit ? t.x + slit.w / 2 : t.x + 12;
    const slitY1 = slit ? t.y - slit.h / 2 : t.y - 8;
    const slitY2 = slit ? t.y + slit.h / 2 : t.y + 8;

    for (let i = state.physChars.length - 1; i >= 0; i--) {
      const pc = state.physChars[i];
      const b = pc.body;
      const pos = b.position;

      const dx = t.x - pos.x;
      const dy = t.y - pos.y;
      const d = Math.hypot(dx, dy) || 1;

      const inSlit =
        pos.x >= slitX1 &&
        pos.x <= slitX2 &&
        pos.y >= slitY1 &&
        pos.y <= slitY2;

      if (inSlit && d < 28) {
        state.World.remove(state.world, b);
        state.physChars.splice(i, 1);
        continue;
      }

      const strength = clamp(
        0.08 / Math.max(d, 20),
        CFG.SUCTION_MIN,
        CFG.SUCTION_MAX
      );

      state.Body.applyForce(b, pos, {
        x: (dx / d) * strength,
        y: (dy / d) * strength,
      });

      if (d < 160) {
        state.Body.setVelocity(b, { x: (dx / d) * 7.5, y: (dy / d) * 7.5 });
      }

      b.frictionAir = 0.06;
    }

    const empty = state.physChars.length === 0;
    const timeout = now > state.finishUntil;

    // ✅ 글자 0개라도 minDone 전엔 유지, minDone 이후엔 closing으로
    if ((empty && minDone) || timeout) {
      // timeout인데 글자가 남아있으면 그냥 제거하고 닫힘으로 넘김
      if (timeout && state.physChars.length) {
        for (let i = state.physChars.length - 1; i >= 0; i--) {
          try {
            state.World.remove(state.world, state.physChars[i].body);
          } catch (e) {}
        }
        state.physChars.length = 0;
      }
      startClosing();
    }
  }

  function stepClosing() {
    if (!state.closing) return;

    const now = nowMs();
    const minCloseDone = now - state.closeStartedAt >= CFG.CLOSE_MIN_MS;
    const angleClosed = Math.abs(state.lidAngle) <= CFG.LID_CLOSE_EPS;

    // 뚜껑이 충분히 닫혔고 최소 닫힘 시간도 지나면 완전 종료
    if (minCloseDone && angleClosed) {
      state.closing = false;
      setEnabled(false);
    }
  }

  // ------------------------------
  // Loop
  // ------------------------------
  function loop() {
    state.raf = requestAnimationFrame(loop);
    if (!state.enabled) return;

    if (state.engine) state.Engine.update(state.engine);

    // ✅ finishing이면 열리고, closing이면 닫히는 애니메이션이 자연스럽게 돌아감
    updateLidAnim();

    if (!state.finishing && !state.closing && nowMs() < state.dropUntil) {
      for (let i = 0; i < CFG.DROP_PER_FRAME; i++) spawnOnePhysicalChar();
    }

    cleanupFarBodies();

    stepFinishSuction();
    stepClosing();

    render();
  }

  // ------------------------------
  // Reset / Enable
  // ------------------------------
  function reset() {
    state.pointerDown = false;
    state.activePointerId = null;
    state.dropUntil = 0;

    state.finishing = false;
    state.finishUntil = 0;
    state.finishStartedAt = 0;

    state.closing = false;
    state.closeStartedAt = 0;

    if (state.world && state.physChars.length) {
      for (const pc of state.physChars) {
        try {
          state.World.remove(state.world, pc.body);
        } catch (e) {}
      }
    }
    state.physChars.length = 0;

    for (const sp of state.usedSpans) {
      if (!sp || !sp.isConnected) continue;
      sp.dataset.used = "0";
    }
    state.usedSpans.length = 0;

    state.touched.clear();

    if (state.ctx) state.ctx.clearRect(0, 0, state.w, state.h);

    state.lidAngle = 0;
    applyLidTransform();
  }

  async function bootIfNeeded() {
    ensureStyle();
    ensureRoot();
    ensureCanvas();
    resizeCanvas();

    const ok = await loadMatterIfNeeded();
    if (!ok) {
      console.warn("[CSTrash] Matter.js 로드 실패");
      return false;
    }

    if (!state.engine) initMatter();
    if (!state.raf) state.raf = requestAnimationFrame(loop);

    return true;
  }

  function setEnabled(v) {
    const next = !!v;
    if (state.enabled === next) return;

    state.enabled = next;

    if (state.enabled) {
      bootIfNeeded().then((ok) => {
        if (!ok) {
          state.enabled = false;
          return;
        }
        createTrashUI();
        reset();
        attach();
      });
    } else {
      detach();
      reset();

      if (state.canvas && state.canvas.parentNode) {
        state.canvas.parentNode.removeChild(state.canvas);
      }
      state.canvas = null;
      state.ctx = null;

      removeTrashUI();
    }
  }

  // ------------------------------
  // toggle = OFF 요청 시 흡입 종료 모드
  // ------------------------------
  function toggle() {
    if (!state.enabled) {
      setEnabled(true);
      return true;
    }
    if (!state.finishing && !state.closing) startFinishSuction();
    return true;
  }

  function onResize() {
    if (!state.enabled) return;
    resizeCanvas();
    createBoundaries();
  }

  // utils
  function rand(a, b) {
    return a + Math.random() * (b - a);
  }
  function nowMs() {
    return performance.now ? performance.now() : Date.now();
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  // ------------------------------
  // Public API
  // ------------------------------
  window.CSTrash = {
    setEnabled,
    toggle,
    reset,
    setSuctionTarget(fn) {
      state.suctionTargetGetter = typeof fn === "function" ? fn : null;
    },
    get enabled() {
      return state.enabled;
    },
  };
})();
