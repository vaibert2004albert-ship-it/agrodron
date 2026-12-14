/* Client-side DOCX report builder: minimal OOXML + ZIP (store), charts on canvas. */
(function (global) {
  "use strict";

  const encoder = new TextEncoder();

  function strBytes(s) { return encoder.encode(s); }

  function xmlEscape(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }

  // ---------- CRC32 / ZIP (store) ----------
  const crcTable = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function u16(v) { return [v & 0xff, (v >>> 8) & 0xff]; }
  function u32(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }

  function makeZip(files) {
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((Math.floor(now.getSeconds() / 2)) & 0x1f);
    const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const file of files) {
      const nameBytes = strBytes(file.name);
      const data = file.data instanceof Uint8Array ? file.data : strBytes(file.data);
      const crc = crc32(data);
      const size = data.length;
      const local = new Uint8Array(30 + nameBytes.length);
      let p = 0;
      local.set(u32(0x04034b50), p); p += 4;
      local.set(u16(20), p); p += 2;
      local.set(u16(0x0800), p); p += 2;
      local.set(u16(0), p); p += 2;
      local.set(u16(dosTime), p); p += 2;
      local.set(u16(dosDate), p); p += 2;
      local.set(u32(crc), p); p += 4;
      local.set(u32(size), p); p += 4;
      local.set(u32(size), p); p += 4;
      local.set(u16(nameBytes.length), p); p += 2;
      local.set(u16(0), p); p += 2;
      local.set(nameBytes, p);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      p = 0;
      central.set(u32(0x02014b50), p); p += 4;
      central.set(u16(20), p); p += 2;
      central.set(u16(20), p); p += 2;
      central.set(u16(0x0800), p); p += 2;
      central.set(u16(0), p); p += 2;
      central.set(u16(dosTime), p); p += 2;
      central.set(u16(dosDate), p); p += 2;
      central.set(u32(crc), p); p += 4;
      central.set(u32(size), p); p += 4;
      central.set(u32(size), p); p += 4;
      central.set(u16(nameBytes.length), p); p += 2;
      central.set(u16(0), p); p += 2;
      central.set(u16(0), p); p += 2;
      central.set(u16(0), p); p += 2;
      central.set(u16(0), p); p += 2;
      central.set(u32(0), p); p += 4;
      central.set(u32(offset), p); p += 4;
      central.set(nameBytes, p);
      centralParts.push(central);

      offset += local.length + data.length;
    }
    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;
    const end = new Uint8Array(22);
    let p = 0;
    end.set(u32(0x06054b50), p); p += 4;
    end.set(u16(0), p); p += 2;
    end.set(u16(0), p); p += 2;
    end.set(u16(files.length), p); p += 2;
    end.set(u16(files.length), p); p += 2;
    end.set(u32(centralSize), p); p += 4;
    end.set(u32(offset), p); p += 4;
    end.set(u16(0), p);
    const all = localParts.concat(centralParts, [end]);
    let total = 0;
    for (const part of all) total += part.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const part of all) { out.set(part, pos); pos += part.length; }
    return out;
  }

  // ---------- Minimal PNG fallback (stored zlib) ----------
  function adler32(bytes) {
    let a = 1, b = 0;
    for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; }
    return ((b << 16) | a) >>> 0;
  }

  function pngChunk(tag, data) {
    const tagBytes = strBytes(tag);
    const out = new Uint8Array(12 + data.length);
    out.set(u32(data.length), 0);
    out.set(tagBytes, 4);
    out.set(data, 8);
    const crcInput = new Uint8Array(4 + data.length);
    crcInput.set(tagBytes, 0);
    crcInput.set(data, 4);
    out.set(u32(crc32(crcInput)), 8 + data.length);
    return out;
  }

  function makeSolidPng(width, height, bg) {
    bg = bg || [245, 247, 250];
    const stride = width * 3 + 1;
    const raw = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
      const base = y * stride;
      raw[base] = 0;
      for (let x = 0; x < width; x++) {
        raw[base + 1 + x * 3] = bg[0];
        raw[base + 2 + x * 3] = bg[1];
        raw[base + 3 + x * 3] = bg[2];
      }
    }
    const blocks = [];
    const maxBlock = 65535;
    for (let pos = 0; pos < raw.length;) {
      const len = Math.min(maxBlock, raw.length - pos);
      const final = pos + len >= raw.length ? 1 : 0;
      const header = new Uint8Array(5);
      header[0] = final;
      header[1] = len & 0xff;
      header[2] = (len >>> 8) & 0xff;
      header[3] = (~len) & 0xff;
      header[4] = ((~len) >>> 8) & 0xff;
      blocks.push(header, raw.subarray(pos, pos + len));
      pos += len;
    }
    const zlib = new Uint8Array(2 + blocks.reduce((s, b) => s + b.length, 0) + 4);
    let p = 0;
    zlib[p++] = 0x78; zlib[p++] = 0x01;
    for (const b of blocks) { zlib.set(b, p); p += b.length; }
    zlib.set(u32(adler32(raw)), p);
    const ihdr = new Uint8Array(13);
    ihdr.set(u32(width), 0);
    ihdr.set(u32(height), 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const parts = [strBytes("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib), pngChunk("IEND", new Uint8Array(0))];
    let total = 0;
    for (const part of parts) total += part.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const part of parts) { out.set(part, off); off += part.length; }
    return out;
  }

  // ---------- PNG helpers ----------
  function dataUrlToBytes(value) {
    if (!value || typeof value !== "string") return null;
    const raw = value.trim();
    const comma = raw.indexOf(",");
    if (raw.slice(0, raw.indexOf(",")).indexOf("image/png") < 0) return null;
    const b64 = raw.slice(comma + 1);
    let bin;
    try { bin = atob(b64); } catch (error) { return null; }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) return null;
    return bytes;
  }

  function pngSize(bytes) {
    if (!bytes || bytes.length < 24) return { width: 1100, height: 680 };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }

  function canvasToPngBytes(canvas) {
    try {
      const url = canvas.toDataURL("image/png");
      return dataUrlToBytes(url);
    } catch (error) {
      return null;
    }
  }

  function fmtRu(value, digits) {
    digits = digits === undefined ? 2 : digits;
    return global.AgroDomain ? global.AgroDomain.fmtNumber(value, digits) : Number(value).toFixed(digits).replace(".", ",");
  }

  // ---------- Report charts (canvas 2D) ----------
  function drawLineChartCanvas(points, currentX, currentY, title, xLabel, yLabel, xInteger, yDigits) {
    const width = 1100, height = 680;
    let canvas, ctx;
    try {
      canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      ctx = canvas.getContext("2d");
    } catch (error) { ctx = null; }
    if (!ctx) return makeSolidPng(width, height, [255, 255, 255]);

    const ink = "#181e26", muted = "#687280", grid = "#dee4eb", blue = "#296cb2", red = "#d04434";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    const left = 110, right = 70, top = 78, bottom = 100;
    const plotW = width - left - right, plotH = height - top - bottom;
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    let xmin = Math.min.apply(null, xs), xmax = Math.max.apply(null, xs);
    if (xmax <= xmin) xmax = xmin + 1;
    let ymax = ys.length ? Math.max.apply(null, ys) : 1;
    ymax = Math.max(1e-6, ymax * 1.12);
    if (ymax < 1) ymax = Math.ceil(ymax * 10) / 10;
    const px = (x) => left + (x - xmin) / (xmax - xmin) * plotW;
    const py = (y) => top + plotH - (y / ymax) * plotH;

    ctx.font = "600 22px Arial, Helvetica, sans-serif";
    ctx.fillStyle = ink;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(title, left, 42);

    ctx.font = "18px Arial, Helvetica, sans-serif";
    ctx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const val = ymax * i / 5.0;
      const y = py(val);
      ctx.strokeStyle = grid;
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + plotW, y); ctx.stroke();
      ctx.fillStyle = muted;
      ctx.textAlign = "right"; ctx.textBaseline = "middle";
      ctx.fillText(val.toFixed(yDigits), left - 14, y);
    }
    for (let i = 0; i < 6; i++) {
      const val = xmin + (xmax - xmin) * i / 5.0;
      const x = px(val);
      ctx.strokeStyle = grid;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + plotH); ctx.stroke();
      ctx.fillStyle = muted;
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      const label = (xInteger || xmax >= 100) ? val.toFixed(0) : val.toFixed(1);
      ctx.fillText(label, x, top + plotH + 12);
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(left, top); ctx.lineTo(left, top + plotH); ctx.lineTo(left + plotW, top + plotH); ctx.stroke();

    ctx.strokeStyle = blue;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const x = px(points[i].x), y = py(points[i].y);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    if (currentX !== null && currentX !== undefined && currentX >= xmin && currentX <= xmax) {
      const cx = px(currentX);
      const cy = py(Math.min(currentY, ymax));
      ctx.save();
      ctx.strokeStyle = "#aab4be";
      ctx.lineWidth = 1;
      ctx.setLineDash([7, 7]);
      ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, top + plotH); ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, 11, 0, Math.PI * 2);
      ctx.fillStyle = red; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = red;
      ctx.beginPath(); ctx.arc(cx, cy, 15, 0, Math.PI * 2); ctx.stroke();
      ctx.font = "600 20px Arial, Helvetica, sans-serif";
      ctx.fillStyle = red;
      const leftSide = cx > left + plotW - 110;
      ctx.textAlign = leftSide ? "right" : "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(Number(currentY).toFixed(1), cx + (leftSide ? -20 : 20), cy - 14);
    }

    ctx.font = "18px Arial, Helvetica, sans-serif";
    ctx.fillStyle = ink;
    ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    ctx.fillText(xLabel, left + plotW / 2, height - 42);
    ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillText(yLabel, left - 86, top - 34);
    return canvasToPngBytes(canvas) || makeSolidPng(width, height, [255, 255, 255]);
  }

  function drawSceneFallbackCanvas(layout) {
    const width = 1200, height = 760;
    let canvas, ctx;
    try {
      canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      ctx = canvas.getContext("2d");
    } catch (error) { ctx = null; }
    if (!ctx) return makeSolidPng(width, height, [245, 247, 250]);

    const ink = "#181e26", muted = "#687280", blue = "#296cb2", green = "#2e8b57", red = "#d04434";
    ctx.fillStyle = "#f5f7fa"; ctx.fillRect(0, 0, width, height);
    ctx.font = "600 24px Arial, Helvetica, sans-serif";
    ctx.fillStyle = ink; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillText("3D FIELD FLIGHT SCHEME", 30, 42);
    ctx.font = "18px Arial, Helvetica, sans-serif";
    ctx.fillStyle = muted;
    ctx.fillText("L=" + Math.round(layout.length_m) + " M, W=" + Math.round(layout.width_m) + " M, ANGLE=" + Math.round(layout.angle_deg) + " DEG, PASSES=" + layout.passes_count, 30, 70);

    const b = layout.bounds;
    const worldW = Math.max(1e-6, b.max_x - b.min_x), worldH = Math.max(1e-6, b.max_y - b.min_y);
    const left = 70, right = 70, top = 100, bottom = 140;
    const availW = width - left - right, availH = height - top - bottom;
    const scale = Math.min(availW / worldW, availH / worldH);
    const ox = left + (availW - worldW * scale) / 2, oy = top + (availH - worldH * scale) / 2;
    const px = (x) => ox + (x - b.min_x) * scale;
    const py = (y) => oy + (b.max_y - y) * scale;

    ctx.fillStyle = "#d7e3cc";
    ctx.fillRect(px(0), py(layout.width_m), layout.length_m * scale, layout.width_m * scale);
    ctx.strokeStyle = ink; ctx.lineWidth = 3;
    ctx.strokeRect(px(0), py(layout.width_m), layout.length_m * scale, layout.width_m * scale);

    layout.passes.forEach((p, i) => {
      ctx.strokeStyle = i % 2 === 0 ? blue : "#5c90c6";
      ctx.lineWidth = layout.passes.length < 45 ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(px(p.x1), py(p.y1)); ctx.lineTo(px(p.x2), py(p.y2)); ctx.stroke();
      if (i + 1 < layout.passes.length) {
        const nxt = layout.passes[i + 1];
        ctx.strokeStyle = "#7aa6d2"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(px(p.x2), py(p.y2)); ctx.lineTo(px(nxt.x1), py(nxt.y1)); ctx.stroke();
      }
    });
    const tx = px(layout.takeoff.x), ty = py(layout.takeoff.y);
    ctx.beginPath(); ctx.arc(tx, ty, 13, 0, Math.PI * 2);
    ctx.fillStyle = green; ctx.fill(); ctx.strokeStyle = ink; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = ink; ctx.font = "600 20px Arial, Helvetica, sans-serif"; ctx.fillText("H", tx + 18, ty - 8);
    for (const marker of layout.markers) {
      const mx = px(marker.x), my = py(marker.y);
      ctx.beginPath(); ctx.arc(mx, my, 12, 0, Math.PI * 2);
      ctx.fillStyle = red; ctx.fill(); ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = "#ffffff"; ctx.font = "600 18px Arial, Helvetica, sans-serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(marker.label, mx, my);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    }
    ctx.fillStyle = ink; ctx.font = "18px Arial, Helvetica, sans-serif";
    ctx.fillText("L = " + Math.round(layout.length_m) + " M", width / 2 - 40, height - 78);
    ctx.fillText("W = " + Math.round(layout.width_m) + " M", 32, height / 2);

    const ly = height - 40;
    ctx.strokeStyle = blue; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(40, ly); ctx.lineTo(80, ly); ctx.stroke();
    ctx.fillStyle = ink; ctx.fillText("PASSES / SNAKE", 92, ly + 6);
    ctx.beginPath(); ctx.arc(332, ly, 9, 0, Math.PI * 2); ctx.fillStyle = green; ctx.fill();
    ctx.fillStyle = ink; ctx.fillText("TAKEOFF / LANDING (H)", 352, ly + 6);
    ctx.beginPath(); ctx.arc(722, ly, 9, 0, Math.PI * 2); ctx.fillStyle = red; ctx.fill();
    ctx.fillStyle = ink; ctx.fillText("REFUEL STOP NUMBER", 742, ly + 6);
    return canvasToPngBytes(canvas) || makeSolidPng(width, height, [245, 247, 250]);
  }

  // ---------- OOXML builders ----------
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

  function run(text, opts) {
    opts = opts || {};
    const props = [];
    if (opts.bold) props.push("<w:b/>");
    if (opts.color) props.push('<w:color w:val="' + opts.color + '"/>');
    if (opts.size) props.push('<w:sz w:val="' + opts.size + '"/><w:szCs w:val="' + opts.size + '"/>');
    const rPr = props.length ? "<w:rPr>" + props.join("") + "</w:rPr>" : "";
    const parts = String(text === null || text === undefined ? "" : text).split("\n");
    return parts.map((line, idx) => "<w:r>" + rPr + (idx > 0 ? "<w:br/>" : "") + '<w:t xml:space="preserve">' + xmlEscape(line) + "</w:t></w:r>").join("");
  }

  function paragraph(text, opts) {
    opts = opts || {};
    const pPr = [];
    if (opts.style) pPr.push('<w:pStyle w:val="' + opts.style + '"/>');
    if (opts.align) pPr.push('<w:jc w:val="' + opts.align + '"/>');
    if (opts.spaceBefore !== undefined) pPr.push('<w:spacing w:before="' + opts.spaceBefore + '"/>');
    if (opts.indent) pPr.push('<w:ind w:left="' + opts.indent + '"/>');
    const pPrXml = pPr.length ? "<w:pPr>" + pPr.join("") + "</w:pPr>" : "";
    return "<w:p>" + pPrXml + (opts.runs || run(text, opts)) + "</w:p>";
  }

  function tableXml(headers, rows, widthsInInches) {
    const twips = widthsInInches.map((w) => Math.round(w * 1440));
    const grid = twips.map((w) => '<w:gridCol w:w="' + w + '"/>').join("");
    const border = '<w:tblBorders>'
      + '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '</w:tblBorders>';
    function cell(text, width, bold) {
      return "<w:tc><w:tcPr><w:tcW w:w=\"" + width + '" w:type="dxa"/></w:tcPr>'
        + "<w:p><w:pPr><w:spacing w:after=\"40\"/></w:pPr>" + run(text, { bold: bold, size: 20 }) + "</w:p></w:tc>";
    }
    let out = "<w:tbl><w:tblPr><w:tblStyle w:val=\"TableGrid\"/><w:tblW w:w=\"0\" w:type=\"auto\"/>"
      + "<w:tblLayout w:type=\"fixed\"/>" + border + "</w:tblPr><w:tblGrid>" + grid + "</w:tblGrid>";
    out += '<w:tr><w:trPr><w:tblHeader/></w:trPr>';
    headers.forEach((h, i) => { out += cell(h, twips[i], true); });
    out += "</w:tr>";
    for (const row of rows) {
      out += "<w:tr>";
      row.forEach((val, i) => { out += cell(val, twips[i], false); });
      out += "</w:tr>";
    }
    out += "</w:tbl>";
    return out;
  }

  function imageParagraph(relId, docPrId, name, cx, cy) {
    return '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'
      + '<wp:inline distT="0" distB="0" distL="0" distR="0">'
      + '<wp:extent cx="' + cx + '" cy="' + cy + '"/>'
      + '<wp:effectExtent l="0" t="0" r="0" b="0"/>'
      + '<wp:docPr id="' + docPrId + '" name="' + xmlEscape(name) + '"/>'
      + '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>'
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
      + '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
      + '<pic:nvPicPr><pic:cNvPr id="' + docPrId + '" name="' + xmlEscape(name) + '"/><pic:cNvPicPr/></pic:nvPicPr>'
      + '<pic:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
      + '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>'
      + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
      + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  }

  const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="png" ContentType="image/png"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + '</Types>';

  const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  const DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image3.png"/>'
    + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
    + '</Relationships>';

  function stylesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>'
      + '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>'
      + '<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
      + '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>'
      + '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>'
      + '</w:tblBorders></w:tblPr></w:style>'
      + '</w:styles>';
  }

  const NUMBERING_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
    + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>'
    + '<w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr>'
    + '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>'
    + '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

  // ---------- Report document ----------
  function num(value, digits) {
    digits = digits === undefined ? 2 : digits;
    return fmtRu(value, digits);
  }

  function buildDocumentXml(data, images) {
    const p = data.params;
    const body = [];
    body.push(paragraph("Технологический расчёт опрыскивания полей агродроном", { style: "Title", align: "center" }));
    body.push(paragraph("Лабораторная работа. Отчёт сформирован калькулятором агродрона.", { align: "center" }));

    body.push(paragraph("1. Исходные данные", { style: "Heading1" }));
    body.push(paragraph("Модель дрона: " + p.model_name + "."));
    if (data.drone && data.drone.source) body.push(paragraph(data.drone.source));
    const specRows = [
      ["Объём бака, л", num(p.tank_l, 1)],
      ["Ширина захвата, м", num(p.width_m, 1)],
      ["Рабочая скорость, км/ч", num(p.speed_kmh, 1)],
      ["Ёмкость АКБ, мА·ч / батарей", num(p.battery_mah, 0) + " / " + p.battery_count],
      ["Время полёта на комплекте, мин", num(p.flight_time_min, 1)],
      ["Расход топлива генератора, л/ч", num(p.fuel_l_h, 2)],
      ["Число форсунок, шт", String(p.nozzles)],
      ["Производительность насоса, л/мин", num(p.pump_l_min, 1)],
      ["Время зарядки комплекта АКБ, мин", num(p.charge_time_min, 1)],
      ["Длина поля, м", num(p.field_length_m, 1)],
      ["Ширина поля, м", num(p.field_width_m, 1)],
      ["Угол направления гона, °", num(p.angle_deg, 1)],
      ["Норма внесения Q, л/га", num(p.norm_l_ha, 2)],
      ["Скорость ветра, м/с", num(p.wind_ms, 1)],
      ["Температура воздуха, °C", num(p.temp_c, 1)],
      ["Время разворота, с / подлёта, с", num(p.turn_s, 0) + " / " + num(p.approach_s, 0)],
      ["Дозаправка, мин / замена АКБ, мин", num(p.refuel_min, 1) + " / " + num(p.swap_min, 1)]
    ];
    body.push(tableXml(["Параметр", "Значение"], specRows, [4.4, 2.1]));

    body.push(paragraph("2. Ход расчёта", { style: "Heading1" }));
    data.steps.forEach((step, index) => {
      body.push(paragraph((index + 1) + ". " + step.title, { style: "Heading2", spaceBefore: 160 }));
      body.push(paragraph("", { runs: run("Формула: ", { bold: true }) + run(step.formula) }));
      body.push(paragraph("", { runs: run("Подстановка: ", { bold: true }) + run(step.substitution) }));
      body.push(paragraph("", { runs: run("Результат: ", { bold: true }) + run(step.result, { bold: true }) }));
    });

    body.push(paragraph("3. Итоговая таблица", { style: "Heading1" }));
    const tableRows = data.table.map((row) => [row.label, row.symbol, row.value, row.unit]);
    body.push(tableXml(["Показатель", "Обозначение", "Значение", "Ед. изм."], tableRows, [3.1, 1.05, 1.2, 0.95]));

    body.push(paragraph("4. Графики и схема", { style: "Heading1" }));
    const captionTexts = [
      "Рис. 1. 3D-схема маршрута облёта поля.",
      "Рис. 2. Зависимость эксплуатационной производительности W_э (га/ч) от скорости полёта V (км/ч).",
      "Рис. 3. Зависимость эксплуатационной производительности W_э (га/ч) от длины гона L (м); на коротких гонах эффективность падает из-за разворотов и подлётов."
    ];
    images.forEach((img, i) => {
      const cx = Math.round(6.3 * 914400);
      const cy = Math.round(cx * img.height / img.width);
      body.push(imageParagraph("rId" + (i + 1), i + 1, "image" + (i + 1) + ".png", cx, cy));
      body.push(paragraph(captionTexts[i], { align: "center" }));
    });

    body.push(paragraph("5. Предупреждения", { style: "Heading1" }));
    if (data.warnings && data.warnings.length) {
      for (const warning of data.warnings) {
        const color = warning.level === "critical" ? "BE281E" : "AA6E00";
        body.push(paragraph("", { style: "ListBullet", runs: run(warning.title + ": ", { bold: true, color: color }) + run(warning.text) }));
      }
    } else {
      body.push(paragraph("Предупреждений нет: параметры в допустимых пределах."));
    }
    body.push(paragraph(""));
    body.push(paragraph(
      "Примечание. Расчёт использует инженерные допущения: время разворота на 180°, время подлёта к гону, время дозаправки и замены АКБ задаются в исходных данных; "
      + "зарядка АКБ для расчёта топлива генератора не добавляется в время обработки поля. Формулы соответствуют методике технологического расчёта авиационных химработ.",
      { size: 18, color: "5A5A5A" }
    ));
    const sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<w:document ' + NS + '><w:body>' + body.join("") + sect + '</w:body></w:document>';
  }

  function buildReport(data, scenePngDataUrl, flightHeightM) {
    const sceneBytes = dataUrlToBytes(scenePngDataUrl) || drawSceneFallbackCanvas(data.layout);
    const speedBytes = drawLineChartCanvas(
      data.series.speed, data.series.current_speed, data.series.current_w_e,
      "W_E VS SPEED", "SPEED V, KM/H", "W_E, HA/H", false, 1
    );
    const passBytes = drawLineChartCanvas(
      data.series.pass_length, data.series.current_pass_length, data.series.current_w_e,
      "W_E VS PASS LENGTH", "PASS LENGTH L, M", "W_E, HA/H", true, 1
    );
    const images = [sceneBytes, speedBytes, passBytes].map((bytes) => {
      const size = pngSize(bytes);
      return { bytes: bytes, width: size.width, height: size.height };
    });
    const documentXml = buildDocumentXml(data, images);
    const files = [
      { name: "[Content_Types].xml", data: CONTENT_TYPES },
      { name: "_rels/.rels", data: ROOT_RELS },
      { name: "word/document.xml", data: documentXml },
      { name: "word/styles.xml", data: stylesXml() },
      { name: "word/numbering.xml", data: NUMBERING_XML },
      { name: "word/_rels/document.xml.rels", data: DOC_RELS }
    ];
    images.forEach((img, i) => {
      files.push({ name: "word/media/image" + (i + 1) + ".png", data: img.bytes });
    });
    const zipBytes = makeZip(files);
    return {
      filename: "agrodron_report.docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: zipBytes,
      size: zipBytes.length
    };
  }

  global.AgroReport = {
    build: buildReport,
    drawLineChartCanvas: drawLineChartCanvas,
    drawSceneFallbackCanvas: drawSceneFallbackCanvas,
    makeSolidPng: makeSolidPng,
    makeZip: makeZip
  };
})(typeof window !== "undefined" ? window : globalThis);
