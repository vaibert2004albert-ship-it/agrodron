/* Fully offline UI: calculations and DOCX report run in the browser. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const SPEC_KEYS = ["tank_l", "width_m", "speed_kmh", "battery_mah", "battery_count",
    "flight_time_min", "fuel_l_h", "nozzles", "pump_l_min", "charge_time_min"];
  const FIELD_KEYS = ["field_length_m", "field_width_m", "angle_deg", "norm_l_ha",
    "wind_ms", "temp_c", "turn_s", "approach_s", "refuel_min", "swap_min"];
  const PARAM_KEYS = ["model"].concat(SPEC_KEYS, FIELD_KEYS);
  const MANUAL_FIELDS = [
    ["tank_l", "Объём бака, л", "0.1", "any"],
    ["width_m", "Ширина захвата, м", "0.5", "any"],
    ["speed_kmh", "Рабочая скорость, км/ч", "1", "any"],
    ["battery_mah", "Ёмкость АКБ, мА·ч", "100", "any"],
    ["battery_count", "Количество батарей, шт", "1", "1"],
    ["flight_time_min", "Время полёта на комплекте, мин", "1", "any"],
    ["fuel_l_h", "Расход топлива генератора, л/ч", "0", "any"],
    ["nozzles", "Число форсунок, шт", "1", "1"],
    ["pump_l_min", "Производительность насоса, л/мин", "0.1", "any"],
    ["charge_time_min", "Время зарядки комплекта, мин", "1", "any"]
  ];

  const state = {
    drones: [],
    draft: {},
    result: null,
    tab: "input",
    calcSeq: 0,
    calcTimer: null,
    reportBusy: false,
    ready: false,
    scene: null,
    sceneResult: null,
    heightM: 4,
    prevFigureTexts: {},
    pendingShimmer: false,
    sceneRaf: null,
    counterToken: 0
  };

  const reduceMotionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  function prefersReduced() { return Boolean(reduceMotionQuery.matches); }

  function fmt(value, digits = 2) {
    if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "—";
    return Number(value).toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  function fmtInt(value) {
    return fmt(value, 0).replace(/\u00a0/g, " ");
  }
  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + " Б";
    return (bytes / 1024).toLocaleString("ru-RU", { maximumFractionDigits: 0 }) + " КБ";
  }
  function setStatus(text, kind = "") {
    const el = $("status");
    el.textContent = text;
    el.className = "status" + (kind ? " " + kind : "");
  }

  function decorateFields(root = document) {
    root.querySelectorAll(".field").forEach((field) => {
      if (field.dataset.decorated) return;
      const label = field.querySelector("label");
      const input = field.querySelector("input, select");
      if (!label || !input) return;
      const text = label.textContent.trim();
      const idx = text.lastIndexOf(",");
      if (idx > 0) {
        label.textContent = text.slice(0, idx).trim();
        const unit = document.createElement("span");
        unit.className = "field-unit";
        unit.textContent = text.slice(idx + 1).trim();
        unit.setAttribute("aria-hidden", "true");
        field.classList.add("has-unit");
        field.append(unit);
      }
      field.dataset.decorated = "1";
    });
  }

  function modelName() {
    const model = state.draft.model || "t30";
    if (model === "manual") return "Ручной ввод ТТХ";
    const drone = state.drones.find((item) => item.model === model);
    return drone ? drone.name : model;
  }

  function updateWelcomeMeta() {
    const el = $("welcome-meta");
    if (!el) return;
    const p = state.draft;
    let area = null;
    if (state.result && state.result.results && Number.isFinite(Number(state.result.results.area_ha))) {
      area = Number(state.result.results.area_ha);
    } else {
      const length = Number(String(p.field_length_m ?? "").replace(",", "."));
      const width = Number(String(p.field_width_m ?? "").replace(",", "."));
      if (Number.isFinite(length) && Number.isFinite(width) && length > 0 && width > 0) {
        area = length * width / 10000;
      }
    }
    el.textContent = modelName() + " · " + (area !== null ? fmt(area, 2) + " га" : "площадь —");
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function collectParams() {
    const out = {};
    for (const key of PARAM_KEYS) {
      if (state.draft[key] !== undefined) out[key] = state.draft[key];
    }
    return out;
  }

  function populateModels() {
    const select = $("model");
    select.replaceChildren();
    for (const drone of state.drones) {
      const option = document.createElement("option");
      option.value = drone.model;
      option.textContent = drone.name;
      select.append(option);
    }
    const manual = document.createElement("option");
    manual.value = "manual";
    manual.textContent = "Ручной ввод ТТХ";
    select.append(manual);
    select.value = state.draft.model || "t30";
  }

  function specSummaryItems(d) {
    return [
      ["Объём бака", fmt(d.tank_l, 1) + " л"],
      ["Ширина захвата", fmt(d.width_m, 1) + " м"],
      ["Рабочая скорость", fmt(d.speed_kmh, 1) + " км/ч"],
      ["АКБ", fmtInt(d.battery_mah) + " мА·ч × " + fmtInt(d.battery_count)],
      ["Время полёта", fmt(d.flight_time_min, 1) + " мин"],
      ["Топливо генератора", fmt(d.fuel_l_h, 2) + " л/ч"],
      ["Число форсунок", fmtInt(d.nozzles) + " шт"],
      ["Производительность насоса", fmt(d.pump_l_min, 1) + " л/мин"],
      ["Зарядка комплекта АКБ", fmt(d.charge_time_min, 1) + " мин"]
    ];
  }

  function renderDrone() {
    const model = state.draft.model || "t30";
    const select = $("model");
    select.value = model;
    const summary = $("spec-summary");
    const inputs = $("spec-inputs");
    const source = $("drone-source");
    if (model === "manual") {
      summary.hidden = true;
      inputs.hidden = false;
      source.textContent = "Ручной ввод ТТХ: задайте параметры дрона; значения используются в формулах расчёта.";
      inputs.replaceChildren();
      for (const [key, labelText, min, step] of MANUAL_FIELDS) {
        const wrap = document.createElement("div");
        wrap.className = "field";
        const label = document.createElement("label");
        label.htmlFor = "spec-" + key;
        label.textContent = labelText;
        const input = document.createElement("input");
        input.id = "spec-" + key;
        input.type = "number";
        input.inputMode = "decimal";
        input.min = min;
        input.step = step;
        input.dataset.param = key;
        input.value = state.draft[key] !== undefined ? state.draft[key] : "";
        wrap.append(label, input);
        inputs.append(wrap);
      }
      decorateFields(inputs);
    } else {
      const drone = state.drones.find((item) => item.model === model);
      inputs.hidden = true;
      inputs.replaceChildren();
      summary.hidden = false;
      source.textContent = drone ? drone.source : "";
      summary.replaceChildren();
      const data = drone ? drone.specs : state.draft;
      for (const [labelText, valueText] of specSummaryItems(data)) {
        const item = document.createElement("div");
        item.className = "spec-item";
        const span = document.createElement("span");
        span.textContent = labelText;
        const strong = document.createElement("strong");
        strong.textContent = valueText;
        item.append(span, strong);
        summary.append(item);
      }
    }
    updateWelcomeMeta();
  }

  function parseNumericText(text) {
    const str = String(text);
    const m = str.match(/-?\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?/);
    if (!m) return null;
    const raw = m[0].replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    const decMatch = m[0].match(/[.,](\d+)$/);
    return {
      num: num,
      decimals: decMatch ? decMatch[1].length : 0,
      prefix: str.slice(0, m.index),
      suffix: str.slice(m.index + m[0].length)
    };
  }

  function animateCounter(el, newText, oldText, animate) {
    const target = parseNumericText(newText);
    if (!target || !animate) { el.textContent = newText; return; }
    const oldParsed = oldText ? parseNumericText(oldText) : null;
    const startVal = oldParsed ? oldParsed.num : 0;
    if (Math.abs(startVal - target.num) < 1e-9) { el.textContent = newText; return; }
    const token = String(++state.counterToken);
    el.dataset.counterToken = token;
    const dur = 650;
    const t0 = performance.now();
    const step = (now) => {
      if (el.dataset.counterToken !== token) return;
      const t = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      const val = startVal + (target.num - startVal) * eased;
      const formatted = val.toLocaleString("ru-RU", { minimumFractionDigits: target.decimals, maximumFractionDigits: target.decimals });
      el.textContent = target.prefix + formatted + target.suffix;
      if (t < 1) requestAnimationFrame(step);
      else el.textContent = newText;
    };
    requestAnimationFrame(step);
  }

  function renderWarnings(el, warnings) {
    el.replaceChildren();
    for (const warning of warnings || []) {
      const box = document.createElement("div");
      box.className = "alert" + (warning.level === "critical" ? " critical" : "");
      const title = document.createElement("strong");
      title.textContent = warning.title;
      const text = document.createElement("span");
      text.textContent = warning.text;
      box.append(title, text);
      el.append(box);
    }
  }

  function renderResult() {
    const data = state.result;
    if (!data) return;
    renderWarnings($("calc-warnings"), data.warnings);

    const figures = $("calc-figures");
    figures.replaceChildren();
    const mainKeys = ["w_e_ha_h", "t_total_min", "flights", "total_solution_l"];
    const shimmer = state.pendingShimmer;
    const animateCounters = !prefersReduced();
    figures.classList.toggle("cascade", !shimmer);
    const figureItems = (data.figures || []).slice().sort((a, b) => {
      const ak = mainKeys.includes(a.key) ? 0 : 1;
      const bk = mainKeys.includes(b.key) ? 0 : 1;
      return ak - bk;
    });
    figureItems.forEach((item, index) => {
      const isMain = mainKeys.includes(item.key);
      const metric = document.createElement("div");
      metric.className = "metric" + (isMain ? " metric-main" : " metric-sub") + (shimmer ? " shimmer" : "");
      metric.style.setProperty("--i", String(Math.min(index, 8)));
      const label = document.createElement("span");
      label.textContent = item.label;
      const value = document.createElement("strong");
      if (isMain) {
        animateCounter(value, item.value, state.prevFigureTexts[item.key], animateCounters);
      } else {
        value.textContent = item.value;
      }
      state.prevFigureTexts[item.key] = item.value;
      metric.append(label, value);
      figures.append(metric);
    });
    state.pendingShimmer = false;

    const steps = $("calc-steps");
    steps.replaceChildren();
    for (const step of data.steps || []) {
      const box = document.createElement("div");
      box.className = "step";
      const title = document.createElement("div");
      title.className = "step-title";
      title.textContent = step.title;
      const formula = document.createElement("code");
      formula.className = "step-formula";
      formula.textContent = step.formula;
      const sub = document.createElement("p");
      sub.className = "step-sub";
      sub.textContent = "Подстановка: " + step.substitution;
      const result = document.createElement("p");
      result.className = "step-result";
      result.textContent = step.result;
      box.append(title, formula, sub, result);
      steps.append(box);
    }

    const tbody = $("calc-table").querySelector("tbody");
    tbody.replaceChildren();
    for (const row of data.table || []) {
      const tr = document.createElement("tr");
      for (const value of [row.label, row.symbol, row.value, row.unit]) {
        const td = document.createElement("td");
        td.textContent = value;
        tr.append(td);
      }
      tbody.append(tr);
    }

    const p = data.params;
    const r = data.results;
    const warningCount = (data.warnings || []).length;
    updateWelcomeMeta();
    updateFieldCaption();
    $("speed-note").textContent =
      `Текущая скорость ${fmt(p.speed_kmh, 1)} км/ч; точка на графике — Wэ = ${fmt(r.w_e_ha_h)} га/ч. ` +
      `Кривая пересчитана для данного поля и ТТХ.`;
    $("pass-note").textContent =
      `Текущая средняя длина гона ${fmt(data.layout.avg_pass_length_m, 1)} м; ` +
      `на коротких гонах доля разворотов и подлётов растёт, поэтому Wэ падает.`;

    const figureMap = {};
    for (const item of data.figures || []) figureMap[item.key] = item.value;
    $("report-summary").innerHTML = "";
    const summary = document.createElement("span");
    summary.append("В отчёт войдут: ");
    const strong = document.createElement("strong");
    strong.textContent = p.model_name;
    summary.append(strong,
      ", площадь " + (figureMap.area_ha || fmt(r.area_ha) + " га") +
      ", Wэ " + (figureMap.w_e_ha_h || fmt(r.w_e_ha_h) + " га/ч") +
      ", время " + (figureMap.t_total_min || fmt(r.t_total_min, 1) + " мин") +
      ", вылетов " + r.flights + ", баков " + r.tank_fills +
      ", комплектов АКБ " + r.battery_sets + ", раствора " + fmt(r.total_solution_l, 1) + " л" +
      ", топлива " + fmt(r.fuel_l) + " л. Предупреждений: " + warningCount + ".");
    $("report-summary").append(summary);

    if (state.tab === "viz") requestAnimationFrame(drawViz);
  }

  function scheduleCalc(delay = 450) {
    clearTimeout(state.calcTimer);
    state.pendingShimmer = true;
    setStatus("Пересчитываем…", "busy");
    state.calcTimer = setTimeout(runCalc, delay);
  }

  async function runCalc() {
    if (!state.ready && !window.AgroDomain) return;
    const seq = ++state.calcSeq;
    setStatus("Пересчитываем…", "busy");
    try {
      const base = state.baseParams || window.AgroDomain.default_params();
      const data = window.AgroDomain.compute_all(collectParams(), base);
      if (seq !== state.calcSeq) return;
      state.result = data;
      state.baseParams = Object.assign({}, data.params);
      try { localStorage.setItem("agrodron.params", JSON.stringify(data.params)); } catch (error) { /* ignore */ }
      // Keep the user's draft values intact while they are typing; keep normalized values for later if untouched.
      renderResult();
      setStatus("Параметры сохранены", "ok");
    } catch (error) {
      if (seq !== state.calcSeq) return;
      setStatus("Проверьте данные: " + (error && error.message ? error.message : "ошибка расчёта"), "error");
    }
  }

  function themeColors() {
    const cs = getComputedStyle(document.documentElement);
    const get = (name, fallback) => (cs.getPropertyValue(name).trim() || fallback);
    const panel = get("--panel", "#eae8e0");
    const hex = panel.replace("#", "");
    let lum = 1;
    if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      if (Number.isFinite(r + g + b)) lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    return {
      ink: get("--ink", "#1c2422"),
      muted: get("--muted", "#55615c"),
      grid: get("--chart-grid", "#d6d3c9"),
      accent: get("--chart-accent", "#2f6b62"),
      red: get("--chart-point", "#a4631c"),
      green: get("--chart-green", "#4f7a5a"),
      panel: panel,
      bg: get("--bg", "#f2f0e9"),
      dark: lum < 0.5
    };
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width));
    const h = Math.max(200, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function ensureScene() {
    if (state.scene) return state.scene;
    if (!window.AgroScene3D) {
      const fb = $("scene-fallback");
      if (fb) { fb.hidden = false; fb.textContent = "3D-сцена недоступна: не загружен модуль WebGL."; }
      return null;
    }
    const scene = window.AgroScene3D.create($("field-canvas"));
    state.scene = scene;
    if (scene.setReducedMotion) scene.setReducedMotion(prefersReduced());
    if (!scene.webgl) {
      const fb = $("scene-fallback");
      if (fb) {
        fb.hidden = false;
        fb.textContent = "WebGL недоступен в этом браузере. Отчёт можно сформировать — будет построена плоская схема.";
      }
    }
    return scene;
  }

  function prepareScene() {
    const scene = ensureScene();
    if (!scene || !scene.webgl || !state.result) return null;
    scene.setColors(themeColors());
    if (state.sceneResult !== state.result) {
      scene.setData(state.result, state.heightM);
      state.sceneResult = state.result;
    } else {
      scene.setHeight(state.heightM);
    }
    return scene;
  }

  function drawScene() {
    if (!state.result || state.tab !== "viz") return;
    const scene = prepareScene();
    if (!scene || !scene.webgl) return;
    const canvas = $("field-canvas");
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    scene.render(Math.round(rect.width * dpr), Math.round(rect.height * dpr));
  }

  function stopSceneLoop() {
    if (state.sceneRaf) {
      cancelAnimationFrame(state.sceneRaf);
      state.sceneRaf = null;
    }
  }

  function startSceneLoop() {
    if (state.sceneRaf) return;
    let last = performance.now();
    const frame = (now) => {
      state.sceneRaf = null;
      if (state.tab !== "viz" || !state.result) return;
      const scene = prepareScene();
      if (!scene || !scene.webgl) return;
      const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
      last = now;
      const changed = scene.update ? scene.update(dt) : true;
      if (changed || scene.dirty) drawScene();
      state.sceneRaf = requestAnimationFrame(frame);
    };
    state.sceneRaf = requestAnimationFrame(frame);
  }

  function captureScenePng() {
    if (!state.result) return null;
    const scene = prepareScene();
    if (!scene || !scene.webgl) return null;
    try {
      return scene.capturePng(1200, 760);
    } catch (error) {
      return null;
    }
  }

  function updateFieldCaption() {
    const data = state.result;
    if (!data) return;
    const p = data.params;
    const layout = data.layout;
    $("field-meta").textContent =
      `Поле L × W: L = ${fmt(p.field_length_m, 0)} м, W = ${fmt(p.field_width_m, 0)} м. ` +
      `Гонов: ${layout.passes_count}, средняя длина гона ${fmt(layout.avg_pass_length_m, 1)} м, ` +
      `угол ${fmt(p.angle_deg, 0)}°, шаг ${fmt(layout.spacing_m, 2)} м. ` +
      `Прерываний на дозаправку: ${layout.markers.length}.`;
    $("field-caption").textContent =
      `3D-схема маршрута: поле L = ${fmt(p.field_length_m, 0)} м, W = ${fmt(p.field_width_m, 0)} м; ` +
      `высота полёта ${fmt(state.heightM, 1)} м; гоны змейкой, развороты, площадка H и дуги дозаправки по вылетам.`;
    const corner = $("scene-corner");
    if (corner) corner.textContent = `L ${fmt(p.field_length_m, 0)} × W ${fmt(p.field_width_m, 0)} м`;
  }

  function drawChart(canvasId, points, currentX, currentY, xLabel, yLabel, integerX) {
    const canvas = $(canvasId);
    const { ctx, w, h } = setupCanvas(canvas);
    const colors = themeColors();
    const fontFamily = getComputedStyle(document.body).fontFamily || "sans-serif";
    const padL = 42, padR = 12, padT = 22, padB = 32;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    let xmin = Math.min(...xs), xmax = Math.max(...xs);
    if (xmax <= xmin) xmax = xmin + 1;
    let ymax = Math.max(...ys, 0.0001) * 1.14;
    if (ymax < 1) ymax = Math.ceil(ymax * 10) / 10;
    const px = (x) => padL + (x - xmin) / (xmax - xmin) * plotW;
    const py = (y) => padT + plotH - (y / ymax) * plotH;

    ctx.font = "9.5px " + fontFamily;
    ctx.lineWidth = 1;
    // Minimal horizontal grid + y labels
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const val = ymax * i / 4;
      const y = py(val);
      if (i > 0) {
        ctx.strokeStyle = colors.grid;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
      }
      ctx.fillStyle = colors.muted;
      ctx.fillText(fmt(val, 1), padL - 7, y);
    }
    // Sparse x labels only, no vertical grid
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i <= 4; i++) {
      const val = xmin + (xmax - xmin) * i / 4;
      const x = px(val);
      ctx.fillStyle = colors.muted;
      const label = integerX || xmax >= 100 ? fmt(val, 0) : fmt(val, 1);
      ctx.fillText(label.replace(/\u00a0/g, " "), x, padT + plotH + 7);
    }
    // Axes
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    // Area under curve
    ctx.beginPath();
    ctx.moveTo(px(points[0].x), py(0));
    for (const p of points) ctx.lineTo(px(p.x), py(p.y));
    ctx.lineTo(px(points[points.length - 1].x), py(0));
    ctx.closePath();
    ctx.fillStyle = colors.accent + "14";
    ctx.fill();

    // Thin curve
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const x = px(points[i].x), y = py(points[i].y);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // Current point
    if (currentX !== null && currentX !== undefined && currentX >= xmin && currentX <= xmax) {
      const cx = px(currentX);
      const cy = py(Math.min(currentY, ymax));
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, padT);
      ctx.lineTo(cx, padT + plotH);
      ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = colors.red;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = colors.panel;
      ctx.stroke();
      ctx.font = "600 10px " + fontFamily;
      ctx.fillStyle = colors.red;
      const label = fmt(currentY, 1);
      const leftSide = cx > padL + plotW - 56;
      ctx.textAlign = leftSide ? "right" : "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(label, cx + (leftSide ? -8 : 8), Math.max(padT + 12, cy - 6));
    }

    // Axis labels, small
    ctx.font = "9.5px " + fontFamily;
    ctx.fillStyle = colors.muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(xLabel, padL + plotW / 2, h - 3);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(yLabel, padL - 34, 4);
  }

  function drawViz() {
    if (!state.result || state.tab !== "viz") return;
    const data = state.result;
    drawScene();
    drawChart("speed-canvas", data.series.speed, data.series.current_speed, data.series.current_w_e,
      "Скорость V, км/ч", "Wэ, га/ч", false);
    drawChart("pass-canvas", data.series.pass_length, data.series.current_pass_length, data.series.current_w_e,
      "Длина гона L, м", "Wэ, га/ч", true);
  }

  function selectTab(name) {
    state.tab = name;
    const tabs = Array.from(document.querySelectorAll(".tab"));
    for (const tab of tabs) {
      const active = tab.dataset.tab === name;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const id of ["input", "calc", "viz", "report"]) {
      $("tab-" + id).hidden = id !== name;
    }
    updateTabIndicator(false);
    const activeTab = tabs.find((tab) => tab.dataset.tab === name);
    const scrollBox = $("tabs");
    if (activeTab && scrollBox && scrollBox.scrollTo) {
      const left = activeTab.offsetLeft - 12;
      if (left < scrollBox.scrollLeft || activeTab.offsetLeft + activeTab.offsetWidth > scrollBox.scrollLeft + scrollBox.clientWidth) {
        scrollBox.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
      }
    }
    if (name === "viz") {
      requestAnimationFrame(() => { drawViz(); startSceneLoop(); });
    } else {
      stopSceneLoop();
    }
  }

  function updateTabIndicator(instant) {
    const indicator = $("tab-indicator");
    const active = document.querySelector('.tab[aria-selected="true"]');
    if (!indicator || !active) return;
    if (instant) indicator.style.transition = "none";
    indicator.style.width = active.offsetWidth + "px";
    indicator.style.transform = "translateX(" + active.offsetLeft + "px)";
    if (instant) requestAnimationFrame(() => { indicator.style.transition = ""; });
  }

  function bindTabs() {
    const tabs = Array.from(document.querySelectorAll(".tab"));
    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => selectTab(tab.dataset.tab));
      tab.addEventListener("keydown", (event) => {
        let next = null;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next !== null) {
          event.preventDefault();
          tabs[next].focus();
          selectTab(tabs[next].dataset.tab);
        }
      });
    });
  }

  function bindInputs() {
    document.addEventListener("input", (event) => {
      const el = event.target.closest("[data-param]");
      if (!el) return;
      state.draft[el.dataset.param] = el.value;
      scheduleCalc();
    });
    $("model").addEventListener("change", (event) => {
      const model = event.target.value;
      state.draft.model = model;
      if (model !== "manual") {
        const drone = state.drones.find((item) => item.model === model);
        if (drone) {
          for (const key of SPEC_KEYS) state.draft[key] = drone.specs[key];
        }
      }
      renderDrone();
      scheduleCalc(0);
    });
    document.querySelectorAll("[data-angle]").forEach((button) => {
      button.addEventListener("click", () => {
        const value = button.dataset.angle;
        $("angle_deg").value = value;
        state.draft.angle_deg = value;
        scheduleCalc(0);
      });
    });
    const themeButton = $("theme-toggle");
    themeButton.addEventListener("click", () => {
      const darkNow = (document.documentElement.dataset.colorScheme || "dark") === "dark";
      const next = darkNow ? "light" : "dark";
      document.documentElement.dataset.colorScheme = next;
      try { localStorage.setItem("agro-theme", next); } catch (error) { /* ignore */ }
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "light" ? "#eef4fb" : "#070c17");
      if (state.result) drawViz();
    });
    const heightInput = $("flight-height");
    try {
      const savedHeight = localStorage.getItem("agro-flight-height");
      if (savedHeight && Number.isFinite(Number(savedHeight))) {
        state.heightM = Math.max(1, Math.min(30, Number(savedHeight)));
        heightInput.value = String(state.heightM);
      }
    } catch (error) { /* storage may be unavailable */ }
    heightInput.addEventListener("input", () => {
      const value = Number(String(heightInput.value).replace(",", "."));
      if (!Number.isFinite(value)) return;
      state.heightM = Math.max(1, Math.min(30, value));
      try { localStorage.setItem("agro-flight-height", String(state.heightM)); } catch (error) { /* ignore */ }
      updateFieldCaption();
      if (state.tab === "viz") drawScene();
    });
    heightInput.addEventListener("blur", () => {
      heightInput.value = String(state.heightM);
    });
    document.querySelectorAll("[data-view]").forEach((button) => {
      button.addEventListener("click", () => {
        const scene = prepareScene();
        if (!scene || !scene.webgl) return;
        scene.setView(button.dataset.view, true);
        document.querySelectorAll("[data-view]").forEach((other) => {
          other.classList.toggle("active", other === button);
        });
      });
    });
    const sceneCanvas = $("field-canvas");
    const clearViewActive = () => {
      document.querySelectorAll("[data-view]").forEach((other) => other.classList.remove("active"));
    };
    sceneCanvas.addEventListener("pointerdown", clearViewActive);
    sceneCanvas.addEventListener("wheel", clearViewActive, { passive: true });
    if (reduceMotionQuery.addEventListener) {
      reduceMotionQuery.addEventListener("change", () => {
        if (state.scene && state.scene.setReducedMotion) state.scene.setReducedMotion(prefersReduced());
        if (state.result) drawViz();
      });
    }
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        updateTabIndicator(true);
        drawViz();
      }, 120);
    });
  }

  async function generateReport() {
    if (state.reportBusy) return;
    const button = $("report-btn");
    const status = $("report-status");
    if (!state.result) {
      status.textContent = "Дождитесь расчёта параметров и повторите.";
      status.className = "report-status error";
      return;
    }
    state.reportBusy = true;
    button.disabled = true;
    button.textContent = "Формируем отчёт…";
    status.textContent = "";
    status.className = "report-status";
    try {
      const base = state.baseParams || window.AgroDomain.default_params();
      const data = window.AgroDomain.compute_all(collectParams(), base);
      state.result = data;
      renderResult();
      const scenePng = captureScenePng();
      const result = window.AgroReport.build(data, scenePng, state.heightM);
      const blob = new Blob([result.bytes], { type: result.mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      status.textContent = "Файл " + result.filename + " (" + fmtSize(result.size) + ") сформирован и скачан.";
      status.className = "report-status ok";
    } catch (error) {
      status.textContent = (error && error.message) || "Не удалось сформировать отчёт. Повторите попытку.";
      status.className = "report-status error";
    } finally {
      state.reportBusy = false;
      button.disabled = false;
      button.textContent = "Сформировать отчёт";
    }
  }

  function fillInputs() {
    document.querySelectorAll("[data-param]").forEach((input) => {
      const key = input.dataset.param;
      if (key in state.draft && !input.closest("#spec-inputs")) input.value = state.draft[key];
    });
  }

  async function init() {
    try {
      const savedTheme = localStorage.getItem("agro-theme");
      document.documentElement.dataset.colorScheme = savedTheme === "light" ? "light" : "dark";
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", savedTheme === "light" ? "#eef4fb" : "#070c17");
    } catch (error) {
      document.documentElement.dataset.colorScheme = "dark";
    }
    decorateFields();
    bindTabs();
    bindInputs();
    requestAnimationFrame(() => updateTabIndicator(true));
    $("report-btn").addEventListener("click", generateReport);
    if (!window.AgroDomain || !window.AgroReport) {
      setStatus("Не удалось загрузить модули приложения. Обновите страницу.", "error");
      return;
    }
    try {
      let savedRaw = null;
      try {
        const stored = localStorage.getItem("agrodron.params");
        if (stored) savedRaw = JSON.parse(stored);
      } catch (error) { savedRaw = null; }
      const data = window.AgroDomain.state(savedRaw);
      state.drones = data.drones || [];
      state.draft = {};
      for (const key of PARAM_KEYS) {
        if (key in data.params) state.draft[key] = data.params[key];
      }
      state.baseParams = Object.assign({}, data.params);
      populateModels();
      renderDrone();
      fillInputs();
      ensureScene();
      state.ready = true;
      await runCalc();
      requestAnimationFrame(() => updateTabIndicator(true));
      const isoBtn = document.querySelector('[data-view="iso"]');
      if (isoBtn && state.scene && state.scene.webgl) isoBtn.classList.add("active");
    } catch (error) {
      setStatus((error && error.message) || "Не удалось загрузить приложение. Обновите страницу.", "error");
    }
  }

  init();
})();
