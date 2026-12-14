/* Lightweight WebGL 3D scene for the field flight route (no external libraries). */
(function () {
  "use strict";

  function parseColor(value, fallback) {
    let text = String(value || "").trim();
    if (!text) text = fallback;
    if (text.charAt(0) === "#") text = text.slice(1);
    if (text.length === 3) {
      text = text[0] + text[0] + text[1] + text[1] + text[2] + text[2];
    }
    let alpha = 1;
    if (text.length === 8) {
      alpha = parseInt(text.slice(6, 8), 16) / 255;
      text = text.slice(0, 6);
    }
    if (text.length !== 6 || /[^0-9a-f]/i.test(text)) return parseColor(String(fallback), "#000000");
    const r = parseInt(text.slice(0, 2), 16) / 255;
    const g = parseInt(text.slice(2, 4), 16) / 255;
    const b = parseInt(text.slice(4, 6), 16) / 255;
    return [r, g, b, Number.isFinite(alpha) ? alpha : 1];
  }

  function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
  }

  function luminance(rgb) {
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function normalize(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) / (near - far), -1,
      0, 0, (2 * far * near) / (near - far), 0
    ]);
  }

  function lookAt(eye, target, up) {
    const z = normalize(sub(eye, target));
    const x = normalize(cross(up, z));
    const y = cross(z, x);
    return new Float32Array([
      x[0], y[0], z[0], 0,
      x[1], y[1], z[1], 0,
      x[2], y[2], z[2], 0,
      -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
    ]);
  }

  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        out[col * 4 + row] =
          a[row] * b[col * 4] +
          a[row + 4] * b[col * 4 + 1] +
          a[row + 8] * b[col * 4 + 2] +
          a[row + 12] * b[col * 4 + 3];
      }
    }
    return out;
  }

  const VERTEX_SHADER = [
    "attribute vec3 aPos;",
    "attribute vec2 aUV;",
    "attribute vec4 aColor;",
    "uniform mat4 uMVP;",
    "varying vec2 vUV;",
    "varying vec4 vColor;",
    "void main() {",
    "  gl_Position = uMVP * vec4(aPos, 1.0);",
    "  vUV = aUV;",
    "  vColor = aColor;",
    "}"
  ].join("\n");

  const FRAGMENT_SHADER = [
    "precision mediump float;",
    "uniform sampler2D uTex;",
    "uniform float uUseTex;",
    "varying vec2 vUV;",
    "varying vec4 vColor;",
    "void main() {",
    "  if (uUseTex > 0.5) {",
    "    vec4 t = texture2D(uTex, vUV);",
    "    gl_FragColor = vec4(t.rgb * vColor.rgb, t.a * vColor.a);",
    "  } else {",
    "    gl_FragColor = vColor;",
    "  }",
    "}"
  ].join("\n");

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error("WebGL shader: " + info);
    }
    return shader;
  }

  function create(canvas) {
    const controller = {
      canvas: canvas,
      webgl: false,
      colors: null,
      layout: null,
      params: null,
      heightM: 4,
      yaw: -Math.PI / 3,
      pitch: 0.62,
      distance: 1000,
      target: [0, 0, 0],
      maxDim: 500,
      scaleZ: 0.03,
      lastMaxDim: 0,
      dirty: true,
      reducedMotion: false,
      reveal: 1,
      revealActive: false,
      time: 0,
      autoRotate: true,
      fly: null,
      interacting: false,
      userPauseUntil: 0
    };

    let gl = null;
    try {
      gl = canvas.getContext("webgl", { antialias: true, preserveDrawingBuffer: true, alpha: false }) ||
        canvas.getContext("experimental-webgl", { preserveDrawingBuffer: true });
    } catch (error) {
      gl = null;
    }
    if (!gl) return controller;

    let program = null;
    let loc = {};
    let posBuffer = null;
    let uvBuffer = null;
    let colorBuffer = null;
    let soilTexture = null;
    let glowTexture = null;
    let labelCache = new Map();
    let themeKey = "";

    function initGL() {
      program = gl.createProgram();
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error("WebGL link: " + gl.getProgramInfoLog(program));
      }
      gl.useProgram(program);
      loc = {
        pos: gl.getAttribLocation(program, "aPos"),
        uv: gl.getAttribLocation(program, "aUV"),
        color: gl.getAttribLocation(program, "aColor"),
        mvp: gl.getUniformLocation(program, "uMVP"),
        tex: gl.getUniformLocation(program, "uTex"),
        useTex: gl.getUniformLocation(program, "uUseTex")
      };
      posBuffer = gl.createBuffer();
      uvBuffer = gl.createBuffer();
      colorBuffer = gl.createBuffer();
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      controller.webgl = true;
    }

    try {
      initGL();
    } catch (error) {
      controller.webgl = false;
      controller.error = error;
      return controller;
    }

    function palette() {
      const c = controller.colors || {};
      const dark = Boolean(c.dark);
      const ink = parseColor(c.ink, dark ? "#ffffff" : "#111111");
      const muted = parseColor(c.muted, dark ? "#ffffffb3" : "#111111b3");
      const accent = parseColor(c.accent, "#4c92de");
      const red = parseColor(c.red, "#e36c5a");
      const green = parseColor(c.green, "#5ec257");
      const bg = parseColor(c.bg || c.panel, dark ? "#111111" : "#f5f5f5");
      const panel = parseColor(c.panel, dark ? "#1d1d1d" : "#ffffff");
      return {
        dark: dark, ink: ink, muted: muted, accent: accent, red: red, green: green,
        bg: bg, panel: panel,
        soil: dark ? [0.17, 0.24, 0.19, 1] : [0.72, 0.84, 0.71, 1],
        soilSpeckDark: dark ? [0.13, 0.19, 0.15, 1] : [0.61, 0.75, 0.6, 1],
        soilSpeckLight: dark ? [0.21, 0.29, 0.23, 1] : [0.83, 0.91, 0.81, 1],
        soilGrid: dark ? [0.28, 0.37, 0.30, 1] : [0.5, 0.67, 0.48, 1],
        turn: mix(accent, dark ? muted : [0.5, 0.57, 0.65, 1], 0.35),
        white: [1, 1, 1, 1]
      };
    }

    function makeSoilTexture() {
      const pal = palette();
      const size = 512;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const ctx = off.getContext("2d");
      const css = (rgb) => "rgba(" + Math.round(rgb[0] * 255) + "," + Math.round(rgb[1] * 255) + "," + Math.round(rgb[2] * 255) + "," + (rgb[3] === undefined ? 1 : rgb[3]) + ")";
      ctx.fillStyle = css(pal.soil);
      ctx.fillRect(0, 0, size, size);
      // Deterministic soil grain.
      let seed = 1337;
      const rnd = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
      };
      for (let i = 0; i < 5200; i++) {
        const x = rnd() * size;
        const y = rnd() * size;
        const w = 1 + rnd() * 2.4;
        const h = 1 + rnd() * 1.8;
        ctx.fillStyle = rnd() > 0.5 ? css(pal.soilSpeckLight) : css(pal.soilSpeckDark);
        ctx.globalAlpha = 0.32 + rnd() * 0.34;
        ctx.fillRect(x, y, w, h);
      }
      ctx.globalAlpha = 1;
      // Soft patches for a tilled soil feel.
      for (let i = 0; i < 14; i++) {
        const x = rnd() * size;
        const y = rnd() * size;
        const rx = 30 + rnd() * 70;
        const ry = 18 + rnd() * 40;
        const grad = ctx.createRadialGradient(x, y, 2, x, y, rx);
        const col = rnd() > 0.5 ? pal.soilSpeckLight : pal.soilSpeckDark;
        grad.addColorStop(0, css([col[0], col[1], col[2], 0.22]));
        grad.addColorStop(1, css([col[0], col[1], col[2], 0]));
        ctx.fillStyle = grad;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(1, ry / rx);
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      // Grid cells roughly square in world units.
      const layout = controller.layout;
      let nx = 10, ny = 10;
      if (layout) {
        const maxDim = Math.max(layout.length_m, layout.width_m) || 1;
        const step = maxDim / 10;
        nx = Math.max(2, Math.round(layout.length_m / step));
        ny = Math.max(2, Math.round(layout.width_m / step));
      }
      ctx.strokeStyle = css(pal.soilGrid);
      ctx.lineWidth = 1.6;
      for (let i = 1; i < nx; i++) {
        const x = Math.round((i / nx) * size) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, size);
        ctx.stroke();
      }
      for (let j = 1; j < ny; j++) {
        const y = Math.round((j / ny) * size) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(size, y);
        ctx.stroke();
      }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.generateMipmap(gl.TEXTURE_2D);
      return tex;
    }

    function cssColor(rgba) {
      return "rgba(" + Math.round(rgba[0] * 255) + "," + Math.round(rgba[1] * 255) +
        "," + Math.round(rgba[2] * 255) + "," + (rgba[3] === undefined ? 1 : rgba[3]) + ")";
    }

    function roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function makeLabelTexture(spec) {
      const pal = palette();
      const cap = 160;
      const off = document.createElement("canvas");
      const ctx = off.getContext("2d");
      let aspect = 1;
      if (spec.kind === "marker" || spec.kind === "H") {
        const w = 128, h = 128;
        off.width = w; off.height = h;
        const cx = w / 2, cy = h / 2;
        const fill = spec.kind === "H" ? pal.green : pal.red;
        const ring = spec.kind === "H" ? pal.ink : pal.panel;
        ctx.beginPath();
        ctx.arc(cx, cy, 50, 0, Math.PI * 2);
        ctx.fillStyle = cssColor(fill);
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = cssColor(ring);
        ctx.stroke();
        const text = spec.kind === "H" ? "H" : String(spec.label);
        let fontSize = 62;
        if (spec.kind === "H") fontSize = 64;
        else if (text.length >= 2) fontSize = 50;
        ctx.fillStyle = spec.kind === "H" ? cssColor(pal.ink) : "#ffffff";
        ctx.font = "700 " + fontSize + "px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, cx, cy + 2);
      } else {
        const font = "600 " + (spec.font || 30) + "px sans-serif";
        off.width = 512;
        ctx.font = font;
        const text = String(spec.text);
        const measured = Math.ceil(ctx.measureText(text).width) + 44;
        off.width = Math.min(cap * 4, Math.max(120, measured));
        off.height = cap;
        const w = off.width, h = off.height;
        ctx.clearRect(0, 0, w, h);
        roundRect(ctx, 4, 4, w - 8, h - 8, 26);
        ctx.fillStyle = cssColor([pal.panel[0], pal.panel[1], pal.panel[2], 0.86]);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = cssColor([pal.ink[0], pal.ink[1], pal.ink[2], 0.22]);
        ctx.stroke();
        ctx.font = font;
        ctx.fillStyle = cssColor(pal.ink);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, w / 2, h / 2 + 1);
        aspect = w / h;
      }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return { texture: tex, aspect: aspect };
    }

    function makeGlowTexture() {
      const size = 128;
      const off = document.createElement("canvas");
      off.width = size;
      off.height = size;
      const ctx = off.getContext("2d");
      const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.18, "rgba(190,250,255,0.98)");
      grad.addColorStop(0.42, "rgba(48,224,238,0.62)");
      grad.addColorStop(0.72, "rgba(56,230,197,0.22)");
      grad.addColorStop(1, "rgba(56,230,197,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, off);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    }

    function getLabelTexture(spec) {
      const key = JSON.stringify([themeKey, spec.kind, spec.text, spec.label]);
      let item = labelCache.get(key);
      if (!item) {
        item = makeLabelTexture(spec);
        labelCache.set(key, item);
      }
      return item;
    }

    function Batch() {
      this.pos = [];
      this.uv = [];
      this.col = [];
    }
    Batch.prototype.tri = function (a, b, c, color, ua, ub, uc) {
      const u0 = ua || [0, 0], u1 = ub || [0, 0], u2 = uc || [0, 0];
      this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      this.uv.push(u0[0], u0[1], u1[0], u1[1], u2[0], u2[1]);
      for (let i = 0; i < 3; i++) this.col.push(color[0], color[1], color[2], color[3] === undefined ? 1 : color[3]);
    };
    Batch.prototype.quad = function (a, b, c, d, color, ua, ub, uc, ud) {
      this.tri(a, b, c, color, ua, ub, uc);
      this.tri(a, c, d, color, ua, uc, ud);
    };
    Batch.prototype.empty = function () { return this.pos.length === 0; };

    function drawBatch(batch, mvp, textured) {
      if (batch.empty()) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(batch.pos), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc.pos);
      gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(batch.uv), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc.uv);
      gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(batch.col), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc.color);
      gl.vertexAttribPointer(loc.color, 4, gl.FLOAT, false, 0, 0);

      gl.uniformMatrix4fv(loc.mvp, false, mvp);
      gl.uniform1f(loc.useTex, textured ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, batch.pos.length / 3);
    }

    function drawTexturedQuad(quadPos, texture, mvp) {
      const batch = new Batch();
      batch.quad(quadPos[0], quadPos[1], quadPos[2], quadPos[3], [1, 1, 1, 1],
        [0, 1], [1, 1], [1, 0], [0, 0]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(loc.tex, 0);
      drawBatch(batch, mvp, true);
    }

    function beam(batch, a, b, width, color) {
      const dir = normalize(sub(b, a));
      if (!Number.isFinite(dir[0])) return;
      let side = cross(dir, [0, 0, 1]);
      if (Math.hypot(side[0], side[1], side[2]) < 1e-6) side = [1, 0, 0];
      side = normalize(side);
      const upSide = normalize(cross(side, dir));
      const half = width / 2;
      const h = scale(side, half);
      const v = scale(upSide, half);
      // Horizontal ribbon and vertical ribbon make the line readable from any angle.
      const p1 = add(a, h), p2 = add(b, h), p3 = sub(b, h), p4 = sub(a, h);
      batch.quad(p1, p2, p3, p4, color);
      const q1 = add(a, v), q2 = add(b, v), q3 = sub(b, v), q4 = sub(a, v);
      batch.quad(q1, q2, q3, q4, color);
    }

    function bezier(p0, p1, p2, p3, t) {
      const u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      return [
        a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
        a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
        a * p0[2] + b * p1[2] + c * p2[2] + d * p3[2]
      ];
    }

    function curve(batch, p0, p1, p2, p3, color, width, steps) {
      let prev = p0;
      for (let i = 1; i <= steps; i++) {
        const pt = bezier(p0, p1, p2, p3, i / steps);
        beam(batch, prev, pt, width, color);
        prev = pt;
      }
    }

    function ellipseDisc(batch, cx, cy, radius, z, color, segments) {
      const n = segments || 40;
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2;
        const a1 = ((i + 1) / n) * Math.PI * 2;
        batch.tri(
          [cx, cy, z],
          [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, z],
          [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius, z],
          color
        );
      }
    }

    function billboardQuad(center, width, height, eye, target) {
      const fwd = normalize(sub(target, eye));
      const up = [0, 0, 1];
      let right = normalize(cross(fwd, up));
      if (!Number.isFinite(right[0]) || Math.hypot(right[0], right[1], right[2]) < 1e-6) right = [1, 0, 0];
      const camUp = normalize(cross(right, fwd));
      const r = scale(right, width / 2);
      const u = scale(camUp, height / 2);
      return [
        add(add(center, scale(r, -1)), scale(u, -1)),
        add(add(center, r), scale(u, -1)),
        add(add(center, r), u),
        add(add(center, scale(r, -1)), u)
      ];
    }

    function computeCamera() {
      const layout = controller.layout;
      const maxDim = controller.maxDim;
      const target = [layout.length_m / 2, layout.width_m / 2, controller.heightM * controller.scaleZ * 0.72];
      controller.target = target;
      const cp = Math.cos(controller.pitch);
      const eye = [
        target[0] + controller.distance * cp * Math.cos(controller.yaw),
        target[1] + controller.distance * cp * Math.sin(controller.yaw),
        target[2] + controller.distance * Math.sin(controller.pitch)
      ];
      const near = Math.max(0.5, maxDim * 0.01);
      const far = maxDim * 12 + controller.distance * 3;
      return { eye: eye, target: target, near: near, far: far };
    }

    function fitDistance() {
      const layout = controller.layout;
      const maxDim = controller.maxDim;
      const aspect = Math.max(0.35, canvas.width / Math.max(1, canvas.height));
      const fovy = 45 * Math.PI / 180;
      const tan = Math.tan(fovy / 2);
      const L = layout.length_m, W = layout.width_m;
      const Hvis = controller.heightM * controller.scaleZ;
      const target = [L / 2, W / 2, Hvis * 0.72];
      const cp = Math.cos(controller.pitch), sp = Math.sin(controller.pitch);
      const fwd = [-cp * Math.cos(controller.yaw), -cp * Math.sin(controller.yaw), -sp];
      let right = cross(fwd, [0, 0, 1]);
      if (Math.hypot(right[0], right[1], right[2]) < 1e-5) right = [1, 0, 0];
      right = normalize(right);
      const camUp = normalize(cross(right, fwd));
      const pts = [];
      // Field and its perimeter labels.
      const ex = 0.03 * maxDim;
      pts.push([-ex, -ex, 0], [L + ex, -ex, 0], [L + ex, W + ex, 0], [-ex, W + ex, 0]);
      pts.push([L / 2 - maxDim * 0.16, -W * 0.10 - maxDim * 0.085, maxDim * 0.015]);
      pts.push([L / 2 + maxDim * 0.16, -W * 0.10 - maxDim * 0.085, maxDim * 0.015]);
      // Route, takeoff label and refuel arcs.
      const tx = layout.takeoff.x, ty = layout.takeoff.y;
      pts.push([tx, ty, maxDim * 0.10]);
      const markers = layout.markers || [];
      for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        pts.push([m.x, m.y, Hvis + maxDim * 0.08]);
        const peak = Hvis + (0.035 + 0.028 * i) * maxDim;
        pts.push([m.x + (tx - m.x) * 0.28, m.y + (ty - m.y) * 0.28, peak]);
        pts.push([m.x + (tx - m.x) * 0.72, m.y + (ty - m.y) * 0.72, peak]);
      }
      for (const p of (layout.passes || [])) {
        pts.push([p.x1, p.y1, Hvis], [p.x2, p.y2, Hvis]);
      }
      let need = maxDim * 0.2;
      for (const pt of pts) {
        const rel = [pt[0] - target[0], pt[1] - target[1], pt[2] - target[2]];
        const dx = dot(rel, right), dy = dot(rel, camUp), dz = dot(rel, fwd);
        const margin = 0.86;
        const dH = Math.abs(dy) / (tan * margin) - dz;
        const dW = Math.abs(dx) / (tan * aspect * margin) - dz;
        need = Math.max(need, dH, dW);
      }
      return need;
    }

    function resizeBuffer(width, height) {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    }

    controller.setColors = function (colors) {
      controller.colors = colors;
      const key = JSON.stringify(colors);
      if (key !== themeKey) {
        themeKey = key;
        for (const item of labelCache.values()) gl.deleteTexture(item.texture);
        labelCache.clear();
        if (soilTexture) gl.deleteTexture(soilTexture);
        soilTexture = null;
      }
      controller.dirty = true;
    };

    controller.setData = function (result, heightM) {
      controller.layout = result.layout;
      controller.params = result.params;
      if (heightM !== undefined) controller.heightM = Math.max(1, Number(heightM) || 4);
      const maxDim = Math.max(result.layout.length_m, result.layout.width_m, 1);
      controller.maxDim = maxDim;
      // Visual vertical exaggeration so a 3-5 m route is readable over a 500 m field.
      controller.scaleZ = (0.12 * maxDim) / 4;
      if (controller.lastMaxDim > 0 && controller.lastMaxDim !== maxDim) {
        controller.distance *= maxDim / controller.lastMaxDim;
      }
      if (!controller.lastMaxDim) {
        controller.autoView = true;
      }
      controller.lastMaxDim = maxDim;
      if (soilTexture) gl.deleteTexture(soilTexture);
      soilTexture = null;
      controller.reveal = controller.reducedMotion ? 1 : 0;
      controller.revealActive = !controller.reducedMotion;
      controller.dirty = true;
    };

    controller.setReducedMotion = function (flag) {
      controller.reducedMotion = Boolean(flag);
      if (controller.reducedMotion) {
        controller.reveal = 1;
        controller.revealActive = false;
        controller.fly = null;
      }
      controller.dirty = true;
    };

    controller.setHeight = function (heightM) {
      controller.heightM = Math.max(1, Math.min(60, Number(heightM) || 4));
      controller.dirty = true;
    };

    function presetValues(name) {
      const base = fitDistance();
      if (name === "top") {
        return { pitch: 88 * Math.PI / 180, yaw: -Math.PI / 2, distance: base * 1.03, viewName: "top" };
      } else if (name === "along") {
        const angle = (controller.params && controller.params.angle_deg) || 0;
        return { pitch: 15 * Math.PI / 180, yaw: (angle * Math.PI / 180) + Math.PI, distance: base * 0.95, viewName: "along" };
      }
      return { pitch: 35 * Math.PI / 180, yaw: -Math.PI / 3, distance: base * 1.06, viewName: "iso" };
    }

    function applyPreset(name) {
      const p = presetValues(name);
      controller.pitch = p.pitch;
      controller.yaw = p.yaw;
      controller.distance = p.distance;
      controller.viewName = p.viewName;
      controller.fly = null;
    }

    controller.setView = function (name, renderNow) {
      if (!controller.layout) return;
      const to = presetValues(name);
      controller.viewName = name || "iso";
      controller.autoRotate = false;
      if (controller.reducedMotion) {
        controller.pitch = to.pitch;
        controller.yaw = to.yaw;
        controller.distance = to.distance;
        controller.fly = null;
        controller.dirty = true;
        if (renderNow !== false) controller.render();
        return;
      }
      controller.fly = {
        from: { yaw: controller.yaw, pitch: controller.pitch, distance: controller.distance },
        to: to,
        t: 0,
        dur: 0.78
      };
      controller.dirty = true;
    };

    controller.update = function (dt) {
      let changed = false;
      const step = Math.min(0.25, Math.max(0, dt || 0));
      if (controller.fly) {
        const f = controller.fly;
        f.t += step / f.dur;
        const t = Math.min(1, f.t);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        let dyaw = (f.to.yaw - f.from.yaw) % (Math.PI * 2);
        if (dyaw > Math.PI) dyaw -= Math.PI * 2;
        if (dyaw < -Math.PI) dyaw += Math.PI * 2;
        controller.yaw = f.from.yaw + dyaw * e;
        controller.pitch = f.from.pitch + (f.to.pitch - f.from.pitch) * e;
        controller.distance = f.from.distance + (f.to.distance - f.from.distance) * e;
        if (t >= 1) {
          controller.yaw = f.to.yaw;
          controller.pitch = f.to.pitch;
          controller.distance = f.to.distance;
          controller.fly = null;
        }
        changed = true;
      } else if (controller.autoRotate && !controller.reducedMotion && !controller.interacting &&
        performance.now() >= controller.userPauseUntil) {
        controller.yaw += step * 0.16;
        changed = true;
      }
      if (controller.revealActive) {
        controller.reveal = Math.min(1, controller.reveal + step / 2.2);
        if (controller.reveal >= 1) controller.revealActive = false;
        changed = true;
      }
      if (!controller.reducedMotion) {
        controller.time += step;
        if (!controller.revealActive && !controller.fly && controller.interacting === false) changed = true;
      }
      return changed || controller.dirty;
    };

    controller.zoomBy = function (factor) {
      if (!controller.layout) return;
      const base = fitDistance();
      controller.fly = null;
      controller.distance = Math.max(base * 0.22, Math.min(base * 3.6, controller.distance * factor));
      controller.dirty = true;
      controller.render();
    };

    controller.render = function (width, height) {
      if (!controller.webgl || !controller.layout) return;
      if (width && height) resizeBuffer(width, height);
      else if (canvas.width === 300 && canvas.height === 150) {
        resizeBuffer(canvas.clientWidth || 360, canvas.clientHeight || 360);
      }
      const aspectNow = canvas.width / Math.max(1, canvas.height);
      if (controller.autoView || (controller.lastAspect && Math.abs(controller.lastAspect - aspectNow) > 0.01 && controller.viewName)) {
        controller.autoView = false;
        applyPreset(controller.viewName || "iso");
      }
      controller.lastAspect = aspectNow;
      const pal = palette();
      if (!soilTexture) {
        soilTexture = makeSoilTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, soilTexture);
      }
      gl.clearColor(pal.bg[0], pal.bg[1], pal.bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);

      const cam = computeCamera();
      const aspect = canvas.width / Math.max(1, canvas.height);
      const proj = perspective(45 * Math.PI / 180, aspect, cam.near, cam.far);
      const view = lookAt(cam.eye, cam.target, [0, 0, 1]);
      const mvp = multiply(proj, view);

      const layout = controller.layout;
      const L = layout.length_m, W = layout.width_m;
      const maxDim = controller.maxDim;
      const scaleZ = controller.scaleZ;
      const Hvis = controller.heightM * scaleZ;
      const padZ = Math.max(0.004 * maxDim, 0.35) * 0.35;

      // 1. Textured field plane.
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      const fieldBatch = new Batch();
      fieldBatch.quad(
        [0, 0, 0], [L, 0, 0], [L, W, 0], [0, W, 0],
        [1, 1, 1, 1],
        [0, 1], [1, 1], [1, 0], [0, 0]
      );
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, soilTexture);
      gl.uniform1i(loc.tex, 0);
      drawBatch(fieldBatch, mvp, true);
      gl.enable(gl.BLEND);

      // 2. Flat geometry: frame, route, turns, arcs, pad.
      const flat = new Batch();
      const frameW = Math.max(maxDim * 0.0032, 0.18);
      const borderZ = Math.max(0.0015 * maxDim, 0.12);
      const ink = pal.ink;
      // Thin perimeter frame (four strips slightly above the ground).
      flat.quad([-frameW, -frameW, borderZ], [L + frameW, -frameW, borderZ],
        [L + frameW, 0, borderZ], [-frameW, 0, borderZ], ink);
      flat.quad([-frameW, W, borderZ], [L + frameW, W, borderZ],
        [L + frameW, W + frameW, borderZ], [-frameW, W + frameW, borderZ], ink);
      flat.quad([-frameW, 0, borderZ], [0, 0, borderZ],
        [0, W, borderZ], [-frameW, W, borderZ], ink);
      flat.quad([L, 0, borderZ], [L + frameW, 0, borderZ],
        [L + frameW, W, borderZ], [L, W, borderZ], ink);

      // Takeoff / landing pad.
      const tx = layout.takeoff.x, ty = layout.takeoff.y;
      const padR = Math.max(maxDim * 0.026, 1.2);
      ellipseDisc(flat, tx, ty, padR * 1.12, padZ, [ink[0], ink[1], ink[2], 0.9], 36);
      ellipseDisc(flat, tx, ty, padR, padZ + 0.02, pal.green, 36);
      ellipseDisc(flat, tx, ty, padR * 0.8, padZ + 0.04, [pal.green[0], pal.green[1], pal.green[2], 1], 36);
      ellipseDisc(flat, tx, ty, padR * 0.45, padZ + 0.06, [pal.panel[0], pal.panel[1], pal.panel[2], 0.92], 28);

      // Flight route at treatment height, revealed progressively along its length.
      const routeW = Math.max(maxDim * 0.0034, 0.22);
      const passColor = [pal.accent[0], pal.accent[1], pal.accent[2], 0.98];
      const turnColor = [pal.turn[0], pal.turn[1], pal.turn[2], 0.9];
      const passes = layout.passes || [];
      const routeParts = [];
      const pushBeam = (a, b, w, color) => { routeParts.push({ a: a, b: b, w: w, color: color }); };

      // Approach from the helipad to the first pass.
      if (passes.length) {
        const first = passes[0];
        const a0 = [tx, ty, padZ + padR * 0.25];
        const a3 = [first.x1, first.y1, Hvis];
        const c1 = [tx, ty, Hvis * 0.8];
        const c2 = [first.x1, first.y1, Hvis];
        const appColor = [pal.green[0], pal.green[1], pal.green[2], 0.62];
        let prev = a0;
        for (let s = 1; s <= 12; s++) {
          const q = bezier(a0, c1, c2, a3, s / 12);
          pushBeam(prev, q, routeW * 0.62, appColor);
          prev = q;
        }
      }

      for (let i = 0; i < passes.length; i++) {
        const p = passes[i];
        const pa = [p.x1, p.y1, Hvis], pb = [p.x2, p.y2, Hvis];
        const segN = 6;
        for (let s = 0; s < segN; s++) {
          const t0 = s / segN, t1 = (s + 1) / segN;
          const a = [pa[0] + (pb[0] - pa[0]) * t0, pa[1] + (pb[1] - pa[1]) * t0, Hvis];
          const b = [pa[0] + (pb[0] - pa[0]) * t1, pa[1] + (pb[1] - pa[1]) * t1, Hvis];
          pushBeam(a, b, routeW, passColor);
        }
        const next = passes[i + 1];
        if (next) {
          const ax = p.x2, ay = p.y2, bx = next.x1, by = next.y1;
          const d = Math.hypot(bx - ax, by - ay);
          if (d > 1e-3) {
            const mx = (ax + bx) / 2, my = (ay + by) / 2;
            const ox = mx - L / 2, oy = my - W / 2;
            const olen = Math.hypot(ox, oy) || 1;
            const bulge = Math.max(d * 0.75, layout.spacing_m * 0.7);
            const cx = mx + (ox / olen) * bulge;
            const cy = my + (oy / olen) * bulge;
            const steps = 9;
            let prev = [ax, ay, Hvis];
            for (let s = 1; s <= steps; s++) {
              const t = s / steps;
              const u = 1 - t;
              const qx = u * u * ax + 2 * u * t * cx + t * t * bx;
              const qy = u * u * ay + 2 * u * t * cy + t * t * by;
              const q = [qx, qy, Hvis];
              pushBeam(prev, q, routeW * 0.78, turnColor);
              prev = q;
            }
          }
        }
      }

      const routeCum = [];
      let totalLen = 0;
      for (const part of routeParts) {
        const len = Math.hypot(part.b[0] - part.a[0], part.b[1] - part.a[1], part.b[2] - part.a[2]);
        totalLen += len;
        routeCum.push(totalLen);
      }
      const reveal = controller.reducedMotion ? 1 : Math.max(0, Math.min(1, controller.reveal));
      const shownCount = Math.min(routeParts.length, Math.ceil(reveal * routeParts.length));
      const routeBatch = new Batch();
      for (let i = 0; i < shownCount; i++) {
        const part = routeParts[i];
        beam(routeBatch, part.a, part.b, part.w, part.color);
      }

      // Refuel interruption arcs: every marker gets its own arc height to the H pad.
      const markers = layout.markers || [];
      const arcW = Math.max(maxDim * 0.0026, 0.18);
      const arcAlpha = Math.max(0, Math.min(1, (reveal - 0.5) / 0.35));
      if (arcAlpha > 0) {
        for (let i = 0; i < markers.length; i++) {
          const m = markers[i];
          const p0 = [m.x, m.y, Hvis];
          const p3 = [tx, ty, padZ + padR * 0.35];
          const peak = Hvis + (0.035 + 0.028 * i) * maxDim;
          const c1 = [m.x + (tx - m.x) * 0.28, m.y + (ty - m.y) * 0.28, peak];
          const c2 = [m.x + (tx - m.x) * 0.72, m.y + (ty - m.y) * 0.72, peak];
          curve(flat, p0, c1, c2, p3, [pal.red[0], pal.red[1], pal.red[2], 0.78 * arcAlpha], arcW, 26);
          // Thin vertical drop to the field shows where the route is interrupted.
          beam(flat, [m.x, m.y, 0.01 * maxDim], [m.x, m.y, Hvis],
            Math.max(maxDim * 0.0016, 0.1), [pal.red[0], pal.red[1], pal.red[2], 0.34 * arcAlpha]);
        }
      }

      drawBatch(flat, mvp, false);
      drawBatch(routeBatch, mvp, false);

      // Current flight point position along the route (pulsing in the billboard pass).
      let dronePos = null;
      if (routeParts.length && totalLen > 0) {
        let targetDist;
        if (reveal < 1) targetDist = totalLen * reveal;
        else targetDist = totalLen * ((controller.reducedMotion ? 0.35 : (controller.time * 0.045) % 1));
        let idx = routeParts.length - 1;
        for (let i = 0; i < routeCum.length; i++) {
          if (routeCum[i] >= targetDist) { idx = i; break; }
        }
        const prevCum = idx > 0 ? routeCum[idx - 1] : 0;
        const segLen = Math.max(1e-6, routeCum[idx] - prevCum);
        const f = Math.max(0, Math.min(1, (targetDist - prevCum) / segLen));
        const part = routeParts[idx];
        dronePos = [
          part.a[0] + (part.b[0] - part.a[0]) * f,
          part.a[1] + (part.b[1] - part.a[1]) * f,
          part.a[2] + (part.b[2] - part.a[2]) * f
        ];
      }

      // 3. Billboards with labels (drawn without depth test so numbers stay legible).
      gl.disable(gl.DEPTH_TEST);
      const labelBase = maxDim * 0.078;
      const dims = [
        { text: "L = " + formatMeters(L) + " м", position: [L / 2 - maxDim * 0.16, -W * 0.10 - maxDim * 0.085, maxDim * 0.015], size: labelBase * 1.02 },
        { text: "W = " + formatMeters(W) + " м", position: [L / 2 + maxDim * 0.16, -W * 0.10 - maxDim * 0.085, maxDim * 0.015], size: labelBase * 1.02 }
      ];
      for (const dim of dims) {
        const item = getLabelTexture({ kind: "text", text: dim.text, font: 60 });
        const quad = billboardQuad(dim.position, dim.size * 1.5 * item.aspect, dim.size * 1.5, cam.eye, cam.target);
        drawTexturedQuad(quad, item.texture, mvp);
      }
      if (reveal >= 0.8) {
        for (const marker of markers) {
          const item = getLabelTexture({ kind: "marker", label: marker.label });
          const pos = [marker.x, marker.y, Hvis + maxDim * 0.045];
          const size = maxDim * 0.068;
          const quad = billboardQuad(pos, size, size, cam.eye, cam.target);
          drawTexturedQuad(quad, item.texture, mvp);
        }
      }
      const hItem = getLabelTexture({ kind: "H" });
      const hSize = maxDim * 0.085;
      const hPos = [tx, ty, padZ + maxDim * 0.055];
      drawTexturedQuad(billboardQuad(hPos, hSize, hSize, cam.eye, cam.target), hItem.texture, mvp);

      // Soft pulsing point of the current flight.
      if (dronePos) {
        if (!glowTexture) glowTexture = makeGlowTexture();
        const pulse = controller.reducedMotion ? 1 : (1 + 0.2 * Math.sin(controller.time * 4.2));
        const glowSize = maxDim * 0.085 * pulse;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, glowTexture);
        gl.uniform1i(loc.tex, 0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        drawTexturedQuad(billboardQuad(dronePos, glowSize, glowSize, cam.eye, cam.target), glowTexture, mvp);
        const coreSize = maxDim * 0.024;
        drawTexturedQuad(billboardQuad(dronePos, coreSize, coreSize, cam.eye, cam.target), glowTexture, mvp);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      controller.dirty = false;
    };

    function formatMeters(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return "—";
      const digits = Math.abs(n - Math.round(n)) < 0.05 ? 0 : 1;
      return n.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/\u00a0/g, " ");
    }

    controller.capturePng = function (width, height) {
      if (!controller.webgl || !controller.layout) return null;
      const oldW = canvas.width, oldH = canvas.height;
      const oldReveal = controller.reveal;
      const oldRevealActive = controller.revealActive;
      try {
        controller.reveal = 1;
        controller.revealActive = false;
        controller.render(width || 1200, height || 760);
        const data = canvas.toDataURL("image/png");
        return data && data.indexOf("data:image/png") === 0 ? data : null;
      } catch (error) {
        return null;
      } finally {
        controller.reveal = oldReveal;
        controller.revealActive = oldRevealActive;
        resizeBuffer(oldW || 600, oldH || 400);
        controller.render();
      }
    };

    // Pointer / touch / wheel controls only on the scene canvas.
    const pointers = new Map();
    let pinchStart = 0;
    let dragStart = null;

    function pinchDistance() {
      const pts = Array.from(pointers.values());
      if (pts.length < 2) return 0;
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }

    canvas.addEventListener("pointerdown", (event) => {
      if (!controller.layout) return;
      event.preventDefault();
      controller.interacting = true;
      controller.fly = null;
      controller.userPauseUntil = performance.now() + 3000;
      try { canvas.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        dragStart = { x: event.clientX, y: event.clientY, yaw: controller.yaw, pitch: controller.pitch };
        canvas.classList.add("dragging");
      } else if (pointers.size === 2) {
        pinchStart = pinchDistance();
        dragStart = null;
      }
    });

    canvas.addEventListener("pointermove", (event) => {
      if (!pointers.has(event.pointerId)) return;
      event.preventDefault();
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1 && dragStart) {
        const dx = event.clientX - dragStart.x;
        const dy = event.clientY - dragStart.y;
        controller.yaw = dragStart.yaw - dx * 0.0085;
        controller.pitch = Math.max(0.06, Math.min(1.535, dragStart.pitch - dy * 0.0065));
        controller.viewName = null;
        controller.render();
      } else if (pointers.size === 2) {
        const dist = pinchDistance();
        if (pinchStart > 0 && dist > 0) {
          const factor = pinchStart / dist;
          pinchStart = dist;
          const base = fitDistance();
          controller.distance = Math.max(base * 0.22, Math.min(base * 3.6, controller.distance * factor));
          controller.render();
        }
      }
    });

    function endPointer(event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);
      if (pointers.size === 1) {
        const rest = Array.from(pointers.values())[0];
        dragStart = { x: rest.x, y: rest.y, yaw: controller.yaw, pitch: controller.pitch };
      } else if (pointers.size === 0) {
        dragStart = null;
        controller.interacting = false;
        controller.userPauseUntil = performance.now() + 2200;
        canvas.classList.remove("dragging");
      } else {
        pinchStart = pinchDistance();
        dragStart = null;
      }
    }
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("lostpointercapture", endPointer);

    canvas.addEventListener("wheel", (event) => {
      if (!controller.layout) return;
      event.preventDefault();
      controller.fly = null;
      controller.userPauseUntil = performance.now() + 2500;
      const factor = Math.exp(event.deltaY * 0.0012);
      controller.zoomBy(factor);
    }, { passive: false });

    canvas.addEventListener("keydown", (event) => {
      if (!controller.layout) return;
      controller.fly = null;
      controller.userPauseUntil = performance.now() + 1800;
      if (event.key === "ArrowLeft") { controller.yaw += 0.12; controller.render(); event.preventDefault(); }
      else if (event.key === "ArrowRight") { controller.yaw -= 0.12; controller.render(); event.preventDefault(); }
      else if (event.key === "ArrowUp") { controller.pitch = Math.min(1.535, controller.pitch + 0.08); controller.render(); event.preventDefault(); }
      else if (event.key === "ArrowDown") { controller.pitch = Math.max(0.06, controller.pitch - 0.08); controller.render(); event.preventDefault(); }
      else if (event.key === "+" || event.key === "=") { controller.zoomBy(0.9); event.preventDefault(); }
      else if (event.key === "-") { controller.zoomBy(1.1); event.preventDefault(); }
    });

    return controller;
  }

  window.AgroScene3D = { create: create };
})();
