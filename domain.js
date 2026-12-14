/* Offline domain model ported from lib/domain.py (no network, no backend). */
(function (global) {
  "use strict";

  const DRONES = {
    t30: {
      model: "t30",
      name: "DJI Agras T30",
      tank_l: 30.0,
      width_m: 9.0,
      speed_kmh: 21.6,
      battery_mah: 29000.0,
      battery_count: 1,
      flight_time_min: 18.0,
      fuel_l_h: 2.0,
      nozzles: 16,
      pump_l_min: 8.0,
      charge_time_min: 12.0,
      source: "DJI Agras T30: бак 30 л, захват 9 м (на высоте 3 м), скорость до 6,5 м/с, АКБ 29000 мА·ч, 16 форсунок, насос до 8 л/мин."
    },
    t40: {
      model: "t40",
      name: "DJI Agras T40",
      tank_l: 40.0,
      width_m: 11.0,
      speed_kmh: 21.6,
      battery_mah: 15000.0,
      battery_count: 2,
      flight_time_min: 18.0,
      fuel_l_h: 2.5,
      nozzles: 16,
      pump_l_min: 12.0,
      charge_time_min: 15.0,
      source: "DJI Agras T40: бак 40 л, захват 11 м (на высоте 3 м), скорость до 6,5 м/с, 2 АКБ по 15000 мА·ч, 16 форсунок, насос до 12 л/мин."
    },
    p100: {
      model: "p100",
      name: "XAG P100",
      tank_l: 40.0,
      width_m: 10.0,
      speed_kmh: 21.6,
      battery_mah: 13500.0,
      battery_count: 2,
      flight_time_min: 18.0,
      fuel_l_h: 2.5,
      nozzles: 4,
      pump_l_min: 12.0,
      charge_time_min: 15.0,
      source: "XAG P100: бак 40 л, захват 10 м, скорость до 6,5 м/с, 2 АКБ по 13500 мА·ч, 4 форсунки, насос до 12 л/мин."
    }
  };

  const MANUAL_SPECS = {
    tank_l: 30.0,
    width_m: 9.0,
    speed_kmh: 21.6,
    battery_mah: 29000.0,
    battery_count: 1,
    flight_time_min: 18.0,
    fuel_l_h: 2.0,
    nozzles: 16,
    pump_l_min: 8.0,
    charge_time_min: 12.0
  };

  const FIELD_DEFAULTS = {
    field_length_m: 500.0,
    field_width_m: 300.0,
    angle_deg: 0.0,
    norm_l_ha: 10.0,
    wind_ms: 2.0,
    temp_c: 20.0,
    turn_s: 10.0,
    approach_s: 30.0,
    refuel_min: 3.0,
    swap_min: 2.0
  };

  const SPEC_KEYS = Object.keys(MANUAL_SPECS);
  const FIELD_KEYS = Object.keys(FIELD_DEFAULTS);
  const PARAM_KEYS = ["model"].concat(SPEC_KEYS, FIELD_KEYS);

  const BOUNDS = {
    tank_l: [1.0, 500.0, false, "Объём бака"],
    width_m: [0.5, 50.0, false, "Ширина захвата"],
    speed_kmh: [1.0, 60.0, false, "Рабочая скорость"],
    battery_mah: [100.0, 200000.0, false, "Ёмкость АКБ"],
    battery_count: [1, 12, true, "Количество батарей"],
    flight_time_min: [1.0, 180.0, false, "Время полёта"],
    fuel_l_h: [0.0, 100.0, false, "Расход топлива генератора"],
    nozzles: [1, 64, true, "Число форсунок"],
    pump_l_min: [0.1, 100.0, false, "Производительность насоса"],
    charge_time_min: [1.0, 600.0, false, "Время зарядки комплекта"],
    field_length_m: [5.0, 100000.0, false, "Длина поля"],
    field_width_m: [5.0, 100000.0, false, "Ширина поля"],
    angle_deg: [-360.0, 360.0, false, "Угол направления гона"],
    norm_l_ha: [0.1, 200.0, false, "Норма внесения"],
    wind_ms: [0.0, 50.0, false, "Скорость ветра"],
    temp_c: [-50.0, 60.0, false, "Температура воздуха"],
    turn_s: [0.0, 600.0, false, "Время разворота"],
    approach_s: [0.0, 600.0, false, "Время подлёта"],
    refuel_min: [0.0, 120.0, false, "Время дозаправки"],
    swap_min: [0.0, 120.0, false, "Время замены АКБ"]
  };

  const pi = Math.PI;

  // Exact round-half-even of an IEEE-754 double to `digits` decimal places (matches Python round/format).
  const _dv = new DataView(new ArrayBuffer(8));
  const _pow5 = [1n];
  function _fivePow(d) {
    while (_pow5.length <= d) _pow5.push(_pow5[_pow5.length - 1] * 5n);
    return _pow5[d];
  }
  function pyRound(value, digits) {
    const n = Number(value);
    if (!Number.isFinite(n)) return n;
    if (digits === undefined) digits = 0;
    if (digits < 0) return n;
    const neg = n < 0;
    const absN = Math.abs(n);
    if (absN === 0) return n;
    _dv.setFloat64(0, absN, false);
    const hi = _dv.getUint32(0, false);
    const lo = _dv.getUint32(4, false);
    const expBits = (hi >>> 20) & 0x7ff;
    const mantHi = hi & 0xfffff;
    let mantissa, exp;
    if (expBits === 0) {
      mantissa = BigInt(mantHi) * 4294967296n + BigInt(lo);
      exp = -1074;
    } else {
      mantissa = 4503599627370496n + BigInt(mantHi) * 4294967296n + BigInt(lo);
      exp = expBits - 1075;
    }
    const num = mantissa * _fivePow(digits);
    const shift = exp + digits;
    let rounded;
    if (shift >= 0) {
      rounded = num << BigInt(shift);
    } else {
      const div = 1n << BigInt(-shift);
      const q = num / div;
      const r = num % div;
      const twice = r * 2n;
      if (twice > div) rounded = q + 1n;
      else if (twice < div) rounded = q;
      else rounded = (q % 2n === 0n) ? q : q + 1n;
    }
    const result = Number(rounded) / Math.pow(10, digits);
    return neg ? -result : result;
  }

  function fmtNumber(value, digits) {
    if (digits === undefined) digits = 2;
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
    const n = Number(value);
    const neg = n < 0;
    const rounded = pyRound(Math.abs(n), digits);
    const fixed = rounded.toFixed(digits);
    const parts = fixed.split(".");
    const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
    return (neg && rounded !== 0 ? "-" : "") + intPart + (parts.length > 1 ? "," + parts[1] : "");
  }

  function _fmt(value, digits) {
    if (digits === undefined) digits = 2;
    if (value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value))) return "—";
    return fmtNumber(value, digits);
  }

  function _number(value, label, lo, hi, integer) {
    if (typeof value === "boolean" || value === null || value === undefined || value === "") {
      throw new Error("Поле «" + label + "»: укажите число");
    }
    const cleaned = String(value).replace(",", ".").trim();
    let result = Number(cleaned);
    if (cleaned === "" || !Number.isFinite(result)) {
      throw new Error("Поле «" + label + "»: укажите число");
    }
    if (result < lo || result > hi) {
      throw new Error("Поле «" + label + "»: допустимо от " + fmtG(lo) + " до " + fmtG(hi));
    }
    if (integer) {
      if (Math.abs(result - Math.round(result)) > 1e-9) {
        throw new Error("Поле «" + label + "»: укажите целое число");
      }
      result = Math.round(result);
    }
    return result;
  }

  // Python's "g" format for typical bounds.
  function fmtG(value) {
    if (Number.isInteger(value)) return String(value);
    return String(Number(value.toPrecision(6)));
  }

  function default_params() {
    const params = { model: "t30", model_name: DRONES.t30.name };
    Object.assign(params, DRONES.t30);
    params.model = "t30";
    Object.assign(params, FIELD_DEFAULTS);
    return params;
  }

  function normalize(raw, base) {
    raw = raw || {};
    base = base || default_params();
    const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
    const rawModel = has(raw, "model") ? raw.model : base.model;
    const model = String(rawModel || "t30").trim().toLowerCase();
    if (!DRONES[model] && model !== "manual") {
      throw new Error("Выберите модель дрона из базы или ручной ввод");
    }
    const merged = Object.assign({}, base);
    if (model !== "manual") {
      Object.assign(merged, DRONES[model]);
      merged.model = model;
      merged.model_name = DRONES[model].name;
    } else {
      merged.model = "manual";
      merged.model_name = "Ручной ввод ТТХ";
      for (const key of SPEC_KEYS) {
        if (has(raw, key) && raw[key] !== null && raw[key] !== undefined && raw[key] !== "") {
          merged[key] = raw[key];
        } else if (has(raw, "model") && base.model !== "manual") {
          const source = DRONES[base.model] || DRONES.t30;
          merged[key] = source[key];
        } else if (!has(merged, key)) {
          merged[key] = MANUAL_SPECS[key];
        }
      }
    }
    for (const key of FIELD_KEYS) {
      if (has(raw, key) && raw[key] !== null && raw[key] !== undefined && raw[key] !== "") {
        merged[key] = raw[key];
      } else if (!has(merged, key)) {
        merged[key] = FIELD_DEFAULTS[key];
      }
    }
    const params = { model: model, model_name: merged.model_name };
    for (const key of SPEC_KEYS.concat(FIELD_KEYS)) {
      const b = BOUNDS[key];
      const fallback = MANUAL_SPECS[key] !== undefined ? MANUAL_SPECS[key] : FIELD_DEFAULTS[key];
      const rawVal = merged[key] !== undefined ? merged[key] : fallback;
      params[key] = _number(rawVal, b[3], b[0], b[1], b[2]);
    }
    if (params.fuel_l_h < 0) {
      throw new Error("Поле «Расход топлива генератора»: число вне допустимого диапазона");
    }
    let angle = params.angle_deg % 180.0;
    if (angle < 0) angle += 180.0;
    if (Math.abs(angle - 180.0) < 1e-9 || Math.abs(angle) < 1e-9) angle = 0.0;
    params.angle_deg = pyRound(angle, 4);
    return params;
  }

  function _ceil(value) {
    return Math.max(1, Math.ceil(value - 1e-9));
  }

  function _segment_for_line(offset, dvec, nvec, length, width) {
    let s0 = -1e18, s1 = 1e18;
    const p0x = offset * nvec[0], p0y = offset * nvec[1];
    const axes = [[p0x, dvec[0], length], [p0y, dvec[1], width]];
    for (const ax of axes) {
      const a = ax[0], d = ax[1], hi = ax[2];
      if (Math.abs(d) < 1e-12) {
        if (a < -1e-9 || a > hi + 1e-9) return null;
      } else {
        let t0 = (0.0 - a) / d;
        let t1 = (hi - a) / d;
        if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
        s0 = Math.max(s0, t0);
        s1 = Math.min(s1, t1);
      }
    }
    if (s1 - s0 < 1e-6) return null;
    let axx = p0x + s0 * dvec[0], ayy = p0y + s0 * dvec[1];
    let bxx = p0x + s1 * dvec[0], byy = p0y + s1 * dvec[1];
    axx = Math.min(Math.max(axx, 0.0), length); bxx = Math.min(Math.max(bxx, 0.0), length);
    ayy = Math.min(Math.max(ayy, 0.0), width); byy = Math.min(Math.max(byy, 0.0), width);
    return [axx, ayy, bxx, byy, s1 - s0];
  }

  function build_layout(length, width, angle_deg, swath, eff_area_ha, total_area_ha, flights) {
    const theta = angle_deg * pi / 180.0;
    const dvec = [Math.cos(theta), Math.sin(theta)];
    const nvec = [-Math.sin(theta), Math.cos(theta)];
    const corners = [[0.0, 0.0], [length, 0.0], [length, width], [0.0, width]];
    const projections = corners.map((c) => c[0] * nvec[0] + c[1] * nvec[1]);
    const pmin = Math.min.apply(null, projections);
    const pmax = Math.max.apply(null, projections);
    const extent = pmax - pmin;
    const count = Math.max(1, Math.ceil(extent / swath - 1e-9));
    const spacing = extent / count;
    const raw_passes = [];
    for (let i = 0; i < count; i++) {
      const offset = pmin + (i + 0.5) * spacing;
      const seg = _segment_for_line(offset, dvec, nvec, length, width);
      if (seg === null) continue;
      let ax = seg[0], ay = seg[1], bx = seg[2], by = seg[3];
      const seg_len = seg[4];
      if (i % 2 === 1) {
        const tx = ax, ty = ay;
        ax = bx; ay = by; bx = tx; by = ty;
      }
      raw_passes.push({
        order: raw_passes.length + 1,
        x1: pyRound(ax, 3), y1: pyRound(ay, 3),
        x2: pyRound(bx, 3), y2: pyRound(by, 3),
        length: seg_len
      });
    }
    const total_length = raw_passes.reduce((s, p) => s + p.length, 0) || 1.0;
    const avg_length = total_length / Math.max(1, raw_passes.length);

    function point_at_fraction(fraction) {
      const target = Math.max(0.0, Math.min(1.0, fraction)) * total_length;
      let acc = 0.0;
      for (let i = 0; i < raw_passes.length; i++) {
        const p = raw_passes[i];
        if (acc + p.length >= target || i === raw_passes.length - 1) {
          let local = p.length <= 0 ? 0.0 : (target - acc) / p.length;
          local = Math.max(0.0, Math.min(1.0, local));
          return [p.x1 + (p.x2 - p.x1) * local, p.y1 + (p.y2 - p.y1) * local];
        }
        acc += p.length;
      }
      const p = raw_passes[raw_passes.length - 1];
      return [p.x2, p.y2];
    }

    const markers = [];
    if (flights > 1 && total_area_ha > 0) {
      for (let k = 1; k < flights; k++) {
        const fraction = Math.min(0.995, (k * eff_area_ha) / total_area_ha);
        const mp = point_at_fraction(fraction);
        markers.push({ x: pyRound(mp[0], 2), y: pyRound(mp[1], 2), label: String(k), type: "refuel", flight: k });
      }
    }
    const first = raw_passes.length ? raw_passes[0] : { x1: 0.0, y1: 0.0 };
    const cx = length / 2.0, cy = width / 2.0;
    const vx = first.x1 - cx, vy = first.y1 - cy;
    const dist = Math.hypot(vx, vy) || 1.0;
    const margin = Math.max(length, width) * 0.07;
    const takeoff = {
      x: pyRound(first.x1 + vx / dist * margin, 2),
      y: pyRound(first.y1 + vy / dist * margin, 2)
    };
    const xs = [0.0, length].concat(raw_passes.map((p) => p.x1), raw_passes.map((p) => p.x2), [takeoff.x]);
    const ys = [0.0, width].concat(raw_passes.map((p) => p.y1), raw_passes.map((p) => p.y2), [takeoff.y]);
    const pad = Math.max(length, width) * 0.06;
    const bounds = {
      min_x: Math.min.apply(null, xs) - pad,
      min_y: Math.min.apply(null, ys) - pad,
      max_x: Math.max.apply(null, xs) + pad,
      max_y: Math.max.apply(null, ys) + pad
    };
    const passes = raw_passes.map((p) => ({
      order: p.order, x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2
    }));
    return {
      length_m: length, width_m: width, angle_deg: angle_deg,
      passes: passes, passes_count: passes.length,
      avg_pass_length_m: pyRound(avg_length, 2),
      markers: markers, takeoff: takeoff, bounds: bounds,
      spacing_m: pyRound(spacing, 3)
    };
  }

  function compute_core(params, speed_override, runs_override, avg_len_override, layout) {
    const p = Object.assign({}, params);
    if (speed_override !== undefined && speed_override !== null) p.speed_kmh = speed_override;
    const B = p.width_m;
    const V = p.speed_kmh;
    const Q = p.norm_l_ha;
    const tank = p.tank_l;
    const battery_time = p.flight_time_min;
    const length = p.field_length_m, width = p.field_width_m;
    const area = length * width / 10000.0;
    const q = Q * B * V / 600.0;
    const q_nozzle = q / p.nozzles;
    const s_tank = tank / Q;
    const w_ch = 0.1 * B * V;
    const tank_spray_time = q > 0 ? tank / q : 0.0;
    const s_eff = Math.min(s_tank, w_ch * battery_time / 60.0);
    const flights = _ceil(area / s_eff);
    const tank_fills = _ceil(area / s_tank);
    const total_solution = area * Q;
    const pure_time = w_ch > 0 ? area / w_ch * 60.0 : 0.0;
    let passes_count, avg_len;
    if (layout !== undefined && layout !== null && runs_override === undefined) {
      passes_count = Math.max(1, layout.passes_count);
      avg_len = layout.avg_pass_length_m;
    } else {
      avg_len = (avg_len_override !== undefined && avg_len_override !== null) ? avg_len_override : 200.0;
      if (runs_override !== undefined && runs_override !== null) {
        passes_count = Math.max(1, Math.trunc(runs_override));
      } else {
        passes_count = Math.max(1, Math.ceil(area * 10000.0 / Math.max(1e-6, avg_len * B) - 1e-9));
      }
    }
    const turns = Math.max(0, passes_count - flights);
    const turn_time = (turns * p.turn_s + flights * p.approach_s) / 60.0;
    const airborne_time = pure_time + turn_time;
    const battery_sets = Math.max(1, Math.ceil(airborne_time / battery_time - 1e-9));
    const refuel_time = Math.max(0, flights - 1) * p.refuel_min;
    const swap_time = Math.max(0, battery_sets - 1) * p.swap_min;
    const service_time = refuel_time + swap_time;
    const total_time = pure_time + turn_time + service_time;
    const tau = total_time > 0 ? pure_time / total_time : 0.0;
    const w_e = w_ch * tau;
    const fuel = p.fuel_l_h * battery_sets * p.charge_time_min / 60.0;
    return {
      area_ha: area,
      q_l_min: q,
      q_per_nozzle_l_min: q_nozzle,
      s_tank_ha: s_tank,
      s_eff_ha: s_eff,
      w_ch_ha_h: w_ch,
      tank_spray_time_min: tank_spray_time,
      passes_count: passes_count,
      avg_pass_length_m: avg_len,
      turns_count: turns,
      flights: flights,
      tank_fills: tank_fills,
      total_solution_l: total_solution,
      t_pure_spray_min: pure_time,
      t_turn_min: turn_time,
      t_refuel_min: refuel_time,
      t_swap_min: swap_time,
      t_service_min: service_time,
      t_airborne_min: airborne_time,
      t_total_min: total_time,
      t_total_h: total_time / 60.0,
      tau: tau,
      w_e_ha_h: w_e,
      battery_sets: battery_sets,
      fuel_l: fuel
    };
  }

  function compute_all(raw, base) {
    const params = normalize(raw, base);
    const length = params.field_length_m, width = params.field_width_m;
    const area = length * width / 10000.0;
    const theta = params.angle_deg * pi / 180.0;
    const nvec = [-Math.sin(theta), Math.cos(theta)];
    const corners = [[0.0, 0.0], [length, 0.0], [length, width], [0.0, width]];
    const proj = corners.map((c) => c[0] * nvec[0] + c[1] * nvec[1]);
    const extent = Math.max.apply(null, proj) - Math.min.apply(null, proj);
    // geometry count is computed inside build_layout; kept for parity with Python
    void Math.max(1, Math.ceil(extent / params.width_m - 1e-9));
    let layout = build_layout(length, width, params.angle_deg, params.width_m, 0.0, area, 1);
    const core = compute_core(params, null, null, null, layout);
    layout = build_layout(length, width, params.angle_deg, params.width_m,
      core.s_eff_ha, area, core.flights);
    core.passes_count = layout.passes_count;
    core.avg_pass_length_m = layout.avg_pass_length_m;
    const turns = Math.max(0, layout.passes_count - core.flights);
    const turn_time = (turns * params.turn_s + core.flights * params.approach_s) / 60.0;
    const pure_time = core.t_pure_spray_min;
    const airborne = pure_time + turn_time;
    const battery_sets = Math.max(1, Math.ceil(airborne / params.flight_time_min - 1e-9));
    const refuel_time = Math.max(0, core.flights - 1) * params.refuel_min;
    const swap_time = Math.max(0, battery_sets - 1) * params.swap_min;
    const service = refuel_time + swap_time;
    const total = pure_time + turn_time + service;
    const tau = total > 0 ? pure_time / total : 0.0;
    const w_e = core.w_ch_ha_h * tau;
    Object.assign(core, {
      passes_count: layout.passes_count, avg_pass_length_m: layout.avg_pass_length_m,
      turns_count: turns, t_turn_min: turn_time, t_airborne_min: airborne,
      battery_sets: battery_sets, t_refuel_min: refuel_time, t_swap_min: swap_time,
      t_service_min: service, t_total_min: total, t_total_h: total / 60.0,
      tau: tau, w_e_ha_h: w_e,
      fuel_l: params.fuel_l_h * battery_sets * params.charge_time_min / 60.0
    });

    const v = params.speed_kmh;
    const v_lo = Math.max(2.0, v * 0.35);
    const v_hi = Math.max(v_lo + 2.0, Math.min(35.0, v * 1.6));
    const speed_series = [];
    for (let i = 0; i < 31; i++) {
      const sv = v_lo + (v_hi - v_lo) * i / 30.0;
      const c = compute_core(params, sv, undefined, undefined, layout);
      speed_series.push({ x: pyRound(sv, 2), y: pyRound(c.w_e_ha_h, 4) });
    }
    const avg_l = Math.max(10.0, layout.avg_pass_length_m);
    const l_lo = Math.max(10.0, avg_l * 0.1);
    const l_hi = Math.max(1000.0, avg_l * 2.0);
    const pass_series = [];
    for (let i = 0; i < 41; i++) {
      const sl = l_lo + (l_hi - l_lo) * i / 40.0;
      const runs = Math.max(1, Math.ceil(area * 10000.0 / (sl * params.width_m) - 1e-9));
      const c = compute_core(params, null, runs, sl, layout);
      pass_series.push({ x: pyRound(sl, 2), y: pyRound(c.w_e_ha_h, 4) });
    }

    const warnings = [];
    const wind = params.wind_ms;
    if (wind > 4.0) {
      warnings.push({ level: "critical", title: "Сильный ветер",
        text: "Ветер " + _fmt(wind, 1) + " м/с (> 4 м/с): сильный снос капель, опрыскивание не рекомендуется." });
    } else if (wind > 3.0) {
      warnings.push({ level: "warning", title: "Ветер выше нормы",
        text: "Ветер " + _fmt(wind, 1) + " м/с (> 3 м/с): возможен снос капель, работайте с поправкой на снос." });
    }
    const temp = params.temp_c;
    if (temp > 30.0) {
      warnings.push({ level: "critical", title: "Высокая температура",
        text: "Температура " + _fmt(temp, 1) + " °C (> 30 °C): сильное испарение раствора, обработку лучше перенести." });
    } else if (temp > 28.0) {
      warnings.push({ level: "warning", title: "Температура выше нормы",
        text: "Температура " + _fmt(temp, 1) + " °C (> 28 °C): повышенное испарение, сократите время между вылетами." });
    }
    if (core.q_l_min > params.pump_l_min + 1e-9) {
      warnings.push({ level: "critical", title: "Перегрузка насоса",
        text: "Требуемый расход q = " + _fmt(core.q_l_min) + " л/мин превышает производительность насоса " + _fmt(params.pump_l_min) + " л/мин." });
    } else if (core.q_l_min > 0.9 * params.pump_l_min) {
      warnings.push({ level: "warning", title: "Насос у предела",
        text: "Расход q = " + _fmt(core.q_l_min) + " л/мин близок к пределу насоса " + _fmt(params.pump_l_min) + " л/мин (более 90%)." });
    }
    if (core.tank_spray_time_min > params.flight_time_min + 1e-9) {
      warnings.push({ level: "warning", title: "Бака больше, чем времени полёта",
        text: "Полный бак опрыскивается за " + _fmt(core.tank_spray_time_min, 1) + " мин, а комплекта АКБ хватает на " + _fmt(params.flight_time_min, 1) + " мин. Вылетов больше, чем баков." });
    }

    const steps = _build_steps(params, core);
    const table = _build_table(params, core);
    const figures = [
      { key: "w_e_ha_h", label: "Эксплуатационная производительность", value: _fmt(core.w_e_ha_h) + " га/ч" },
      { key: "t_total_min", label: "Общее время обработки", value: _fmt(core.t_total_min, 1) + " мин" },
      { key: "flights", label: "Вылетов", value: String(core.flights) },
      { key: "tank_fills", label: "Баков раствора", value: String(core.tank_fills) },
      { key: "battery_sets", label: "Комплектов АКБ / зарядок", value: String(core.battery_sets) },
      { key: "total_solution_l", label: "Литров раствора", value: _fmt(core.total_solution_l, 1) + " л" },
      { key: "fuel_l", label: "Топливо генератора", value: _fmt(core.fuel_l) + " л" },
      { key: "area_ha", label: "Площадь поля", value: _fmt(core.area_ha, 2) + " га" }
    ];
    const results = {};
    for (const k of Object.keys(core)) {
      const val = core[k];
      results[k] = typeof val === "number" ? pyRound(val, 6) : val;
    }
    return {
      params: params,
      results: results,
      steps: steps,
      table: table,
      figures: figures,
      warnings: warnings,
      layout: layout,
      series: {
        speed: speed_series, pass_length: pass_series,
        current_speed: params.speed_kmh, current_pass_length: layout.avg_pass_length_m,
        current_w_e: pyRound(core.w_e_ha_h, 4)
      },
      drone: {
        model: params.model, name: params.model_name,
        source: (DRONES[params.model] && DRONES[params.model].source) || "Ручной ввод ТТХ: параметры заданы пользователем.",
        specs: SPEC_KEYS.reduce((acc, k) => { acc[k] = params[k]; return acc; }, {})
      }
    };
  }

  function _build_steps(p, r) {
    return [
      { id: "area", title: "Площадь участка",
        formula: "S = L · W / 10000",
        substitution: "S = " + _fmt(p.field_length_m, 1) + " · " + _fmt(p.field_width_m, 1) + " / 10000",
        result: "S = " + _fmt(r.area_ha) + " га" },
      { id: "q", title: "Суммарный минутный расход через форсунки",
        formula: "q = Q · B · V / 600",
        substitution: "q = " + _fmt(p.norm_l_ha) + " · " + _fmt(p.width_m) + " · " + _fmt(p.speed_kmh) + " / 600",
        result: "q = " + _fmt(r.q_l_min, 3) + " л/мин" },
      { id: "q_nozzle", title: "Расход на одну форсунку",
        formula: "q₁ = q / n_форс",
        substitution: "q₁ = " + _fmt(r.q_l_min, 3) + " / " + p.nozzles,
        result: "q₁ = " + _fmt(r.q_per_nozzle_l_min, 3) + " л/мин" },
      { id: "s_tank", title: "Площадь за один вылет (бак)",
        formula: "S_бак = V_бак / Q",
        substitution: "S_бак = " + _fmt(p.tank_l, 1) + " / " + _fmt(p.norm_l_ha),
        result: "S_бак = " + _fmt(r.s_tank_ha) + " га" },
      { id: "w_ch", title: "Чистая часовая производительность",
        formula: "W_ч = 0,1 · B · V",
        substitution: "W_ч = 0,1 · " + _fmt(p.width_m) + " · " + _fmt(p.speed_kmh),
        result: "W_ч = " + _fmt(r.w_ch_ha_h) + " га/ч" },
      { id: "flight_capacity", title: "Площадь за вылет с учётом АКБ",
        formula: "S_эфф = min(S_бак; W_ч · T_полёта / 60)",
        substitution: "S_эфф = min(" + _fmt(r.s_tank_ha) + "; " + _fmt(r.w_ch_ha_h) + " · " + _fmt(p.flight_time_min, 1) + " / 60)",
        result: "S_эфф = " + _fmt(r.s_eff_ha) + " га; n_выл = ceil(S / S_эфф) = " + r.flights + "; N_бак = ceil(S / S_бак) = " + r.tank_fills },
      { id: "turns", title: "Время на развороты и подлёт",
        formula: "T_разв = ((N_гон − n_выл) · t_разв + n_выл · t_подл) / 60",
        substitution: "T_разв = ((" + r.passes_count + " − " + r.flights + ") · " + _fmt(p.turn_s, 0) + " + " + r.flights + " · " + _fmt(p.approach_s, 0) + ") / 60",
        result: "N_гон = " + r.passes_count + " (l_ср = " + _fmt(r.avg_pass_length_m, 1) + " м); T_разв = " + _fmt(r.t_turn_min) + " мин" },
      { id: "service", title: "Время на дозаправку и замену АКБ",
        formula: "T_обсл = (n_выл − 1) · t_запр + (n_АКБ − 1) · t_зам",
        substitution: "T_обсл = (" + r.flights + " − 1) · " + _fmt(p.refuel_min, 1) + " + (" + r.battery_sets + " − 1) · " + _fmt(p.swap_min, 1),
        result: "T_обсл = " + _fmt(r.t_service_min) + " мин (дозаправка " + _fmt(r.t_refuel_min) + " + замена АКБ " + _fmt(r.t_swap_min) + ")" },
      { id: "tau", title: "Коэффициент использования времени смены",
        formula: "τ = T_опр / (T_опр + T_разв + T_обсл)",
        substitution: "τ = " + _fmt(r.t_pure_spray_min) + " / (" + _fmt(r.t_pure_spray_min) + " + " + _fmt(r.t_turn_min) + " + " + _fmt(r.t_service_min) + ")",
        result: "τ = " + _fmt(r.tau, 3) },
      { id: "w_e", title: "Эксплуатационная производительность",
        formula: "W_э = W_ч · τ",
        substitution: "W_э = " + _fmt(r.w_ch_ha_h) + " · " + _fmt(r.tau, 3),
        result: "W_э = " + _fmt(r.w_e_ha_h) + " га/ч" },
      { id: "total_time", title: "Общее время обработки поля",
        formula: "T_общ = S / W_э · 60",
        substitution: "T_общ = " + _fmt(r.area_ha) + " / " + _fmt(r.w_e_ha_h) + " · 60",
        result: "T_общ = " + _fmt(r.t_total_min, 1) + " мин = " + _fmt(r.t_total_h, 2) + " ч" },
      { id: "solution", title: "Количество раствора",
        formula: "V_р-ра = S · Q",
        substitution: "V_р-ра = " + _fmt(r.area_ha) + " · " + _fmt(p.norm_l_ha),
        result: "V_р-ра = " + _fmt(r.total_solution_l, 1) + " л" },
      { id: "batteries", title: "Число комплектов АКБ и зарядок",
        formula: "n_АКБ = ceil((T_опр + T_разв) / T_полёта)",
        substitution: "n_АКБ = ceil((" + _fmt(r.t_pure_spray_min) + " + " + _fmt(r.t_turn_min) + ") / " + _fmt(p.flight_time_min, 1) + ")",
        result: "n_АКБ = " + r.battery_sets + " комплектов" },
      { id: "fuel", title: "Расход топлива генератора",
        formula: "G = g_ген · n_АКБ · t_зар / 60",
        substitution: "G = " + _fmt(p.fuel_l_h) + " · " + r.battery_sets + " · " + _fmt(p.charge_time_min, 1) + " / 60",
        result: "G = " + _fmt(r.fuel_l) + " л" }
    ];
  }

  function _build_table(p, r) {
    return [
      { label: "Площадь поля", symbol: "S", value: _fmt(r.area_ha), unit: "га" },
      { label: "Суммарный минутный расход", symbol: "q", value: _fmt(r.q_l_min, 3), unit: "л/мин" },
      { label: "Расход на форсунку", symbol: "q₁", value: _fmt(r.q_per_nozzle_l_min, 3), unit: "л/мин" },
      { label: "Площадь за один бак", symbol: "S_бак", value: _fmt(r.s_tank_ha), unit: "га" },
      { label: "Чистая производительность", symbol: "W_ч", value: _fmt(r.w_ch_ha_h), unit: "га/ч" },
      { label: "Эксплуатационная производительность", symbol: "W_э", value: _fmt(r.w_e_ha_h), unit: "га/ч" },
      { label: "Коэффициент использования времени", symbol: "τ", value: _fmt(r.tau, 3), unit: "—" },
      { label: "Время чистого опрыскивания", symbol: "T_опр", value: _fmt(r.t_pure_spray_min), unit: "мин" },
      { label: "Время на развороты и подлёт", symbol: "T_разв", value: _fmt(r.t_turn_min), unit: "мин" },
      { label: "Время на дозаправку и замену АКБ", symbol: "T_обсл", value: _fmt(r.t_service_min), unit: "мин" },
      { label: "Общее время обработки поля", symbol: "T_общ", value: _fmt(r.t_total_min, 1), unit: "мин" },
      { label: "Общее время обработки поля", symbol: "T_общ", value: _fmt(r.t_total_h, 2), unit: "ч" },
      { label: "Число вылетов", symbol: "n_выл", value: String(r.flights), unit: "вылетов" },
      { label: "Число баков раствора", symbol: "N_бак", value: String(r.tank_fills), unit: "баков" },
      { label: "Объём раствора", symbol: "V_р-ра", value: _fmt(r.total_solution_l, 1), unit: "л" },
      { label: "Число комплектов АКБ / зарядок", symbol: "n_АКБ", value: String(r.battery_sets), unit: "компл." },
      { label: "Расход топлива генератора", symbol: "G", value: _fmt(r.fuel_l), unit: "л" },
      { label: "Число гонов", symbol: "N_гон", value: String(r.passes_count), unit: "гонов" },
      { label: "Средняя длина гона", symbol: "l_ср", value: _fmt(r.avg_pass_length_m, 1), unit: "м" }
    ];
  }

  function state(saved) {
    let params;
    const hasSaved = saved && typeof saved === "object" && Object.keys(saved).length > 0;
    const base = default_params();
    if (hasSaved) {
      try {
        params = normalize(saved, base);
      } catch (error) {
        params = base;
      }
    } else {
      params = base;
    }
    const drones = Object.keys(DRONES).map((key) => {
      const item = DRONES[key];
      const specs = {};
      for (const k of SPEC_KEYS) specs[k] = item[k];
      return { model: key, name: item.name, specs: specs, source: item.source };
    });
    const defaults = Object.assign({}, FIELD_DEFAULTS);
    const manualDefaults = Object.assign({}, MANUAL_SPECS);
    return {
      params: params,
      drones: drones,
      defaults: defaults,
      manualDefaults: manualDefaults,
      thresholds: { wind: 3.0, wind_critical: 4.0, temp: 28.0, temp_critical: 30.0 },
      saved: Boolean(hasSaved)
    };
  }

  global.AgroDomain = {
    DRONES: DRONES,
    MANUAL_SPECS: MANUAL_SPECS,
    FIELD_DEFAULTS: FIELD_DEFAULTS,
    SPEC_KEYS: SPEC_KEYS,
    FIELD_KEYS: FIELD_KEYS,
    PARAM_KEYS: PARAM_KEYS,
    BOUNDS: BOUNDS,
    default_params: default_params,
    normalize: normalize,
    build_layout: build_layout,
    compute_core: compute_core,
    compute_all: compute_all,
    state: state,
    fmtNumber: fmtNumber,
    _fmt: _fmt,
    _ceil: _ceil
  };
})(typeof window !== "undefined" ? window : globalThis);
