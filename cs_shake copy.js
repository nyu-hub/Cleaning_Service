(function () {
  const CFG = {
    // 흔들림
    SHAKE_DURATION_MS: 1400,
    DROP_PER_FRAME: 2,

    // ✅ FIX: 데스크탑 흔들림 감지 강화 (기존 40은 너무 높아서 안 터질 때 많음)
    MOUSE_SHAKE_SPEED: 14, // 에너지 임계값
    DEV_SHAKE_THRESHOLD: 18, // 가속도(대충) 기준, 필요하면 조절

    // 흡입(아이콘2로 빨려들기)
    SUCTION_BASE: 0.08,
    SUCTION_MIN: 0.005,
    SUCTION_MAX: 0.12,
    SUCTION_NEAR_DIST: 160,
    SUCTION_NEAR_VEL: 10,
    ABSORB_DIST: 26,

    // 렌더
    CANVAS_Z: 9997,
  };

  const state = {
    enabled: false,

    // 센서/입력
    sensorsGranted: false,
    shaking: false,
    shakeUntil: 0,
    lastMouseX: 0,
    lastMouseY: 0,

    // ✅ FIX: 마우스 흔들림 에너지 누적
    lastMouseT: 0,
    mouseEnergy: 0,

    // DOM
    rootEl: null, // #wikiContent
    touched: new Set(), // textNode+index 중복 방지
    uiBtn: null,
    uiMounted: false,
    uiRaf: 0,

    // 캔버스
    canvas: null,
    ctx: null,
    dpr: 1,
    w: 0,
    h: 0,

    // Matter
    Engine: null,
    World: null,
    Bodies: null,
    Body: null,
    Vector: null,
    engine: null,
    world: null,
    boundaries: [],
    physChars: [], // { ch, body, font }
    fontCSS: null,

    // 애니 루프
    raf: 0,
  };

  // ------------------------------
  // CSS (1회)
  // ------------------------------
  function ensureStyle() {
    if (document.getElementById("csshake-style")) return;

    const st = document.createElement("style");
    st.id = "csshake-style";
    st.textContent = `
      .csshake-btn{
        width:42px; height:42px;
        border-radius:999px;
        background: rgba(20,60,120,0);
        box-shadow: 0 6px 18px rgba(0,0,0,0.12);
        display:grid; place-items:center;
        cursor:pointer;
        user-select:none;
        -webkit-user-select:none;
        font-family: Arial, 'Apple SD Gothic Neo', 'Noto Sans KR';
        color:#fff;
        font-size:10px;
        letter-spacing:0.2px;
        line-height:1.05;
        text-align:center;
      }
      .csshake-btn[data-ok="1"]{
        background: rgba(20,60,120,0);
        box-shadow: 0 10px 22px rgba(0,0,0,0.16);
      }
      /* 원본 글자 1개를 span으로 감싸서 '투명' 처리(자리 유지) */
      .csshake-char{
        display:inline-block;
        position:relative;
        will-change: transform;
      }
      .csshake-char[data-used="1"]{
        color: transparent !important;
        text-shadow: none !important;
      }
    `;
    document.head.appendChild(st);
  }

  // ------------------------------
  // DOM helpers
  // ------------------------------
  function ensureRoot() {
    if (state.rootEl && document.body.contains(state.rootEl)) return;
    state.rootEl = document.getElementById("wikiContent");
    if (state.rootEl) {
      const cs = window.getComputedStyle(state.rootEl);
      // 캔버스에 같은 폰트 느낌으로 찍기 위한 font shorthand
      state.fontCSS = `${cs.fontStyle} ${cs.fontVariant} ${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`;
    }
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

    // root가 화면에 안 보이면 spawn 불가(의도된 동작)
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

  // textNode의 특정 index 글자를 span으로 감싸기 + 좌표 확보
  function wrapChar(textNode, index) {
    const text = textNode.nodeValue || "";
    if (index < 0 || index >= text.length) return null;

    const ch = text[index];
    if (!ch || ch.trim() === "") return null;

    if (!textNode.__csshake_id) {
      textNode.__csshake_id = "s" + Math.random().toString(36).slice(2);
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
  // Matter loader + setup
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

    state.engine.positionIterations = 8;
    state.engine.velocityIterations = 6;
    state.engine.constraintIterations = 2;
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
  // Suction target = icon2 rect
  // ------------------------------
  function getIcon2Rect() {
    const img = document.querySelector('img[src*="icon2"]');
    if (!img) return null;
    return img.getBoundingClientRect();
  }

  function applySuctionToIcon2() {
    const r = getIcon2Rect();
    if (!r) return;

    const target = state.Vector.create(
      r.left + r.width / 2,
      r.top + r.height / 2
    );

    for (let i = state.physChars.length - 1; i >= 0; i--) {
      const body = state.physChars[i].body;
      const pos = body.position;

      const dir = state.Vector.sub(target, pos);
      const dist = state.Vector.magnitude(dir);

      // 흡수
      if (dist < CFG.ABSORB_DIST) {
        state.World.remove(state.world, body);
        state.physChars.splice(i, 1);
        continue;
      }

      const strength = clamp(
        CFG.SUCTION_BASE / Math.max(dist, 20),
        CFG.SUCTION_MIN,
        CFG.SUCTION_MAX
      );
      const force = state.Vector.mult(state.Vector.normalise(dir), strength);
      state.Body.applyForce(body, pos, force);

      if (dist < CFG.SUCTION_NEAR_DIST) {
        const v = state.Vector.mult(
          state.Vector.normalise(dir),
          CFG.SUCTION_NEAR_VEL
        );
        state.Body.setVelocity(body, { x: v.x, y: v.y });
      }
    }
  }

  // ------------------------------
  // Spawn physical char from DOM span
  // ------------------------------
  function spawnOnePhysicalChar() {
    ensureRoot();
    if (!state.rootEl) return;

    const span = pickOneCharSpan();
    if (!span) return;

    const ch = span.textContent || "";
    if (!ch || ch.trim() === "") return;

    // 원본 자리 “구멍” (레이아웃 유지)
    span.dataset.used = "1";

    const rect = span.getBoundingClientRect();
    const fontPx = extractFontPx();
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
    state.physChars.push({
      ch,
      body,
      font: state.fontCSS || `${fontPx}px Arial`,
    });
  }

  function extractFontPx() {
    if (!state.rootEl) return 18;
    const cs = window.getComputedStyle(state.rootEl);
    const px = parseFloat(cs.fontSize || "18");
    return isFinite(px) ? px : 18;
  }

  // ------------------------------
  // Render
  // ------------------------------
  function render() {
    if (!state.ctx) return;

    const ctx = state.ctx;
    ctx.clearRect(0, 0, state.w, state.h);

    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.92)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const pc of state.physChars) {
      const p = pc.body.position;
      const a = pc.body.angle;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(a);
      ctx.font = pc.font || state.fontCSS || "18px Arial";
      ctx.fillText(pc.ch, 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  // ------------------------------
  // Input: shake detection
  // ------------------------------
  function triggerShake() {
    if (!state.enabled) return;
    state.shaking = true;
    state.shakeUntil = nowMs() + CFG.SHAKE_DURATION_MS;
  }

  // ✅ FIX: movementX/Y + 에너지 누적으로 안정적인 “흔들림” 감지
  function onMouseMove(e) {
    if (!state.enabled) return;

    const t = nowMs();

    const mx =
      typeof e.movementX === "number"
        ? e.movementX
        : e.clientX - state.lastMouseX;
    const my =
      typeof e.movementY === "number"
        ? e.movementY
        : e.clientY - state.lastMouseY;

    state.lastMouseX = e.clientX;
    state.lastMouseY = e.clientY;

    const impulse = Math.abs(mx) + Math.abs(my);

    const dt = state.lastMouseT ? t - state.lastMouseT : 16;
    state.lastMouseT = t;

    // 멈췄다 움직이면 약하게, 연속 흔들면 강하게
    const gain = dt < 50 ? 1.0 : 0.6;

    // 감쇠(0.82) + 임펄스 누적
    state.mouseEnergy = state.mouseEnergy * 0.82 + impulse * gain;

    if (state.mouseEnergy > CFG.MOUSE_SHAKE_SPEED) {
      state.mouseEnergy = 0; // 연속 폭주 방지
      triggerShake();
    }
  }

  function onDeviceMotion(e) {
    if (!state.enabled) return;
    if (!state.sensorsGranted) return;

    const a = e.accelerationIncludingGravity || e.acceleration;
    if (!a) return;

    const ax = a.x || 0;
    const ay = a.y || 0;
    const az = a.z || 0;

    const mag = Math.sqrt(ax * ax + ay * ay + az * az);
    if (mag > CFG.DEV_SHAKE_THRESHOLD) triggerShake();
  }

  // ------------------------------
  // Loop
  // ------------------------------
  function loop() {
    state.raf = requestAnimationFrame(loop);
    if (!state.enabled) return;

    if (state.engine) state.Engine.update(state.engine);

    const t = nowMs();
    if (state.shaking) {
      if (t > state.shakeUntil) {
        state.shaking = false;
      } else {
        for (let i = 0; i < CFG.DROP_PER_FRAME; i++) spawnOnePhysicalChar();
      }
    }

    if (state.physChars.length) applySuctionToIcon2();

    cleanupFarBodies();
    render();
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
  // UI: Active Sensors 버튼 (extraBtnDom 옆)
  // ------------------------------
  function mountButton() {
    if (state.uiMounted) return;
    ensureStyle();

    const d = typeof createDiv === "function" ? createDiv("") : null;
    let el;

    if (d) {
      d.class("csshake-btn");
      d.elt.dataset.ok = "0";
      d.mousePressed(requestSensors);
      el = d.elt;
      state.uiBtn = d;
    } else {
      el = document.createElement("div");
      el.innerHTML = "";
      el.className = "csshake-btn";
      el.dataset.ok = "0";
      el.addEventListener("click", requestSensors);
      document.body.appendChild(el);
      state.uiBtn = { elt: el };
    }

    el.style.position = "fixed";
    el.style.zIndex = "9998";
    el.style.left = "0px";
    el.style.top = "0px";

    state.uiMounted = true;
    renderBtn();
    followExtraButton();
  }

  function getExtraButtonElement() {
    // uiLayout.js에서 extraBtnDom는 p5.Element로 전역 생성됨
    if (window.extraBtnDom && window.extraBtnDom.elt)
      return window.extraBtnDom.elt;

    // fallback: 곤색 원형 버튼이 따로 class/id 없으면 잡기 어렵기 때문에 “가능한 후보”만 탐색
    // (혹시 extraBtnDom에 id를 준 적 있으면 여기서 잡힘)
    const byId = document.getElementById("extraBtnDom");
    if (byId) return byId;

    // 마지막 fallback: 너무 위험한 div 전체 선택은 제거(기존 코드의 버그 가능성)
    return null;
  }

  function followExtraButton() {
    cancelAnimationFrame(state.uiRaf);

    const tick = () => {
      state.uiRaf = requestAnimationFrame(tick);

      const extraEl = getExtraButtonElement();
      if (!extraEl || !state.uiBtn || !state.uiBtn.elt) return;

      const r = extraEl.getBoundingClientRect();

      const SIZE = 42;
      const GAP = 12;

      const x = Math.round(r.right + GAP);
      const y = Math.round(r.top + r.height / 2 - SIZE / 2);

      state.uiBtn.elt.style.left = `${x}px`;
      state.uiBtn.elt.style.top = `${y}px`;
    };

    tick();
  }

  async function requestSensors() {
    try {
      if (
        typeof DeviceMotionEvent !== "undefined" &&
        typeof DeviceMotionEvent.requestPermission === "function"
      ) {
        const res = await DeviceMotionEvent.requestPermission();
        state.sensorsGranted = res === "granted";
      } else {
        state.sensorsGranted = true;
      }
    } catch (e) {
      state.sensorsGranted = false;
    }

    renderBtn();
  }

  function renderBtn() {
    if (!state.uiBtn) return;
    state.uiBtn.elt.dataset.ok = state.sensorsGranted ? "1" : "0";
    state.uiBtn.elt.innerHTML = state.sensorsGranted
      ? "SEN<br>ON"
      : "SEN<br>OFF";
  }

  // ------------------------------
  // Public API
  // ------------------------------
  function setEnabled(v) {
    state.enabled = !!v;

    if (state.enabled) {
      // ✅ 마우스 흔들림 초기화(첫 반응 안정화)
      state.lastMouseX = 0;
      state.lastMouseY = 0;
      state.lastMouseT = 0;
      state.mouseEnergy = 0;

      ensureRoot();
      ensureCanvas();
      resizeCanvas();
    } else {
      // OFF 시 물리/DOM은 유지 (원하면 여기서 클리어 가능)
    }
  }

  function toggle() {
    setEnabled(!state.enabled);
    return state.enabled;
  }

  // ------------------------------
  // Boot
  // ------------------------------
  async function boot() {
    mountButton();

    const ok = await loadMatterIfNeeded();
    if (!ok) {
      console.warn("[CSShake] Matter.js 로드 실패");
      return;
    }

    ensureRoot();
    ensureCanvas();
    initMatter();

    window.addEventListener("resize", () => {
      resizeCanvas();
      createBoundaries();
    });

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("devicemotion", onDeviceMotion, { passive: true });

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
  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }
  function rand(a, b) {
    return a + Math.random() * (b - a);
  }
  function nowMs() {
    return performance.now ? performance.now() : Date.now();
  }

  window.CSShake = {
    setEnabled,
    toggle,
    get enabled() {
      return state.enabled;
    },
  };
})();
