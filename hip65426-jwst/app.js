"use strict";
// HIP 65426 b reproduction page.  All images are decoded from data/arrays.bin (real
// pipeline products) and rendered here, so the stretch and colour map are live.

const $ = s => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function h(tag, attrs = {}, parent, text) {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}
const cssv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const C = { s1: cssv("--s1"), s2: cssv("--s2"), s3: cssv("--s3"), gray: cssv("--gray"), grid: cssv("--grid"), axis: cssv("--axis"),
  muted: cssv("--muted"), ink: cssv("--ink"), accent: cssv("--accent"), card: cssv("--card"), line: cssv("--line") };
const fmt = (x, d = 0) => x == null || !isFinite(x) ? "—" : Number(x).toFixed(d);
const sup = s => String(s).replace(/-/g, "⁻").replace(/\d/g, c => "⁰¹²³⁴⁵⁶⁷⁸⁹"[c]);
const sci = (x, d = 1) => { if (!isFinite(x)) return "—"; const e = Math.floor(Math.log10(Math.abs(x))); return (x / 10 ** e).toFixed(d) + "×10" + sup(e); };

// ---------- tooltip
const tip = $("#tip");
function showTip(ev, node) { tip.replaceChildren(node); tip.style.opacity = 1; moveTip(ev); }
function moveTip(ev) {
  const x = ev.clientX + 14, y = ev.clientY + 14, w = tip.offsetWidth, hh = tip.offsetHeight;
  tip.style.left = Math.min(x, innerWidth - w - 8) + "px";
  tip.style.top = (y + hh > innerHeight - 8 ? ev.clientY - hh - 10 : y) + "px";
}
function hideTip() { tip.style.opacity = 0; }
function tipNode(lines) { // [[value, label], ...] -> value leads, label follows
  const d = document.createElement("div");
  for (const [v, l] of lines) { const r = h("div", {}, d); h("b", {}, r, v); if (l) r.append(" " + l); }
  return d;
}

// ---------- data
let IDX, BIN, S;
const cache = {};
function A(name) {
  if (cache[name]) return cache[name];
  const e = IDX[name];
  if (!e) return null;
  const n = e.shape.reduce((a, b) => a * b, 1);
  let data;
  if (e.enc === "f32") data = new Float32Array(BIN, e.off, n);
  else if (e.enc === "u8") data = new Uint8Array(BIN, e.off, n);
  else {
    const q = new Uint16Array(BIN, e.off, n);
    data = new Float32Array(n);
    const k = (e.a1 - e.a0) / 65534;
    for (let i = 0; i < n; i++) data[i] = q[i] === 65535 ? NaN : e.s * Math.sinh(e.a0 + q[i] * k);
  }
  return (cache[name] = { data, shape: e.shape });
}
function plane(a, k) { // k-th 2-D plane of a 3-D array
  const [, hh, w] = a.shape;
  return { data: a.data.subarray(k * hh * w, (k + 1) * hh * w), shape: [hh, w] };
}
function cropImg(a, x0, y0, w, hh) {
  const [, W] = a.shape, out = new Float32Array(w * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) out[y * w + x] = a.data[(y0 + y) * W + x0 + x];
  return { data: out, shape: [hh, w] };
}

// ---------- colour maps & stretch
function lut(stops) {
  const rgb = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0; while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
    const [t0, c0] = stops[j], [t1, c1] = stops[j + 1];
    const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    const a = rgb(c0), b = rgb(c1);
    for (let k = 0; k < 3; k++) out[i * 3 + k] = a[k] + (b[k] - a[k]) * f;
  }
  return out;
}
const CMAP = {
  inferno: lut([[0, "#000004"], [0.15, "#1f0c48"], [0.32, "#550f6d"], [0.5, "#932667"], [0.66, "#cb4149"], [0.8, "#ef7d1a"], [0.9, "#f9b917"], [1, "#fcffa4"]]),
  gray: lut([[0, "#000000"], [1, "#ffffff"]]),
  // diverging: two hues, neutral grey midpoint
  div: lut([[0, "#cfe2ff"], [0.18, "#4b97f0"], [0.5, "#24282f"], [0.82, "#ec7a3a"], [1, "#ffe0c7"]]),
};
function quantile(arr, q) {
  const v = [];
  const step = Math.max(1, Math.floor(arr.length / 40000));
  for (let i = 0; i < arr.length; i += step) if (isFinite(arr[i])) v.push(arr[i]);
  v.sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))] : 0;
}
const STRETCH = {
  linear: t => t,
  sqrt: t => Math.sqrt(t),
  asinh: t => Math.asinh(t * 12) / Math.asinh(12),
  log: t => Math.log10(1 + 999 * t) / 3,
};
function limits(img, o) {
  if (o.lo != null && o.hi != null) return [o.lo, o.hi];
  const d = img.data;
  if (o.sym) {
    const abs = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) abs[i] = Math.abs(d[i]);
    const m = quantile(abs, o.q ?? 0.995) || 1;
    return [-m, m];
  }
  return [o.lo ?? quantile(d, o.qlo ?? 0.005), o.hi ?? quantile(d, o.q ?? 0.995)];
}
function render(canvas, img, o = {}) {
  const [hh, w] = img.shape;
  canvas.width = w; canvas.height = hh;
  const ctx = canvas.getContext("2d");
  const id = ctx.createImageData(w, hh);
  const [lo, hi] = limits(img, o);
  const map = CMAP[o.cmap || "inferno"], f = STRETCH[o.stretch || "linear"];
  const d = img.data;
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
    const v = d[y * w + x], p = ((hh - 1 - y) * w + x) * 4; // flip: row 0 is the bottom
    if (!isFinite(v)) { id.data[p + 3] = 255; continue; }
    let t = (v - lo) / (hi - lo);
    if (o.sym) { t = t * 2 - 1; t = Math.sign(t) * f(Math.min(1, Math.abs(t))); t = (t + 1) / 2; }
    else t = f(Math.min(1, Math.max(0, t)));
    const k = Math.round(Math.min(1, Math.max(0, t)) * 255) * 3;
    id.data[p] = map[k]; id.data[p + 1] = map[k + 1]; id.data[p + 2] = map[k + 2]; id.data[p + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return [lo, hi];
}
function rgbRender(canvas, chans, scale) { // chans: [R,G,B] images, common asinh scale
  const [hh, w] = chans[0].shape;
  canvas.width = w; canvas.height = hh;
  const ctx = canvas.getContext("2d"), id = ctx.createImageData(w, hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
    const p = ((hh - 1 - y) * w + x) * 4;
    for (let k = 0; k < 3; k++) {
      const v = chans[k].data[y * w + x];
      const t = isFinite(v) ? Math.asinh(Math.max(0, v) / scale.soft) / Math.asinh(scale.max / scale.soft) : 0;
      id.data[p + k] = Math.min(255, t * 255);
    }
    id.data[p + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
}

// ---------- figure: canvas + svg overlay (pixel coordinates, y up)
function fig(container, label, label2) {
  const box = typeof container === "string" ? $(container) : container;
  box.replaceChildren();
  const cv = h("canvas", {}, box);
  const ov = el("svg", { class: "ov", preserveAspectRatio: "none" }, box);
  if (label) h("div", { class: "lab" }, box, label);
  const l2 = h("div", { class: "lab2" }, box, label2 || "");
  return {
    box, cv, ov, l2,
    draw(img, o) {
      const r = render(cv, img, o);
      const [hh, w] = img.shape;
      ov.setAttribute("viewBox", `0 0 ${w} ${hh}`);
      this.w = w; this.h = hh;
      return r;
    },
    X: x => x + 0.5, Y(y) { return this.h - (y + 0.5); },
  };
}
function markStar(F, c) {
  const s = Math.max(1.5, F.w / 40);
  el("path", { d: `M${F.X(c) - s} ${F.Y(c)}h${2 * s}M${F.X(c)} ${F.Y(c) - s}v${2 * s}`, stroke: "#fff", "stroke-width": F.w / 220, opacity: 0.85 }, F.ov);
}
function markPlanet(F, c, sepPx, pa, color = "#cfd6df") {
  const x = c - sepPx * Math.sin(pa * Math.PI / 180), y = c + sepPx * Math.cos(pa * Math.PI / 180);
  el("circle", { cx: F.X(x), cy: F.Y(y), r: Math.max(2.5, F.w / 16), fill: "none", stroke: color, "stroke-width": F.w / 260, opacity: 0.7, "stroke-dasharray": `${F.w / 90} ${F.w / 130}` }, F.ov);
}
function compass(F, scale) { // north up, east left; scale bar 1"
  const L = F.w * 0.11, x0 = F.w * 0.9, y0 = F.h * 0.12, sw = F.w / 230;
  const g = el("g", { stroke: "#dfe6ef", "stroke-width": sw, fill: "none", opacity: 0.85 }, F.ov);
  el("path", { d: `M${x0} ${y0 + L}V${y0}M${x0} ${y0 + L}H${x0 - L}` }, g);
  const t1 = el("text", { x: x0, y: y0 - F.w * 0.015, "text-anchor": "middle", style: `font-size:${F.w * 0.05}px;fill:#dfe6ef` }, F.ov); t1.textContent = "N";
  const t2 = el("text", { x: x0 - L - F.w * 0.035, y: y0 + L + F.w * 0.018, "text-anchor": "middle", style: `font-size:${F.w * 0.05}px;fill:#dfe6ef` }, F.ov); t2.textContent = "E";
  if (scale) {
    const px = 1 / scale, bx = F.w * 0.06, by = F.h * 0.93;
    el("path", { d: `M${bx} ${by}h${px}`, stroke: "#dfe6ef", "stroke-width": sw * 2 }, F.ov);
    const t = el("text", { x: bx + px / 2, y: by - F.w * 0.02, "text-anchor": "middle", style: `font-size:${F.w * 0.045}px;fill:#dfe6ef` }, F.ov); t.textContent = "1″";
  }
}

// ---------- small chart helper (single y axis, optional log scales)
function axes(svg, o) {
  svg.replaceChildren();
  const [W, H] = svg.getAttribute("viewBox").split(" ").slice(2).map(Number);
  const m = Object.assign({ l: 58, r: 16, t: 14, b: 42 }, o.m || {});
  const tx = o.logx ? v => Math.log10(v) : v => v, ty = o.logy ? v => Math.log10(v) : v => v;
  const [x0, x1] = o.x.map(tx), [y0, y1] = o.y.map(ty);
  const X = v => m.l + (tx(v) - x0) / (x1 - x0) * (W - m.l - m.r);
  const Y = v => H - m.b - (ty(v) - y0) / (y1 - y0) * (H - m.t - m.b);
  const g = el("g", {}, svg);
  for (const v of o.yticks) {
    el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), stroke: C.grid }, g);
    const t = el("text", { x: m.l - 6, y: Y(v) + 4, "text-anchor": "end", class: "tick" }, g); t.textContent = o.yfmt ? o.yfmt(v) : v;
  }
  for (const v of o.xticks) {
    el("line", { x1: X(v), x2: X(v), y1: H - m.b, y2: H - m.b + 4, stroke: C.axis }, g);
    const t = el("text", { x: X(v), y: H - m.b + 17, "text-anchor": "middle", class: "tick" }, g); t.textContent = o.xfmt ? o.xfmt(v) : v;
  }
  el("line", { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, stroke: C.axis }, g);
  if (o.xlabel) { const t = el("text", { x: (m.l + W - m.r) / 2, y: H - 6, "text-anchor": "middle" }, g); t.textContent = o.xlabel; }
  if (o.ylabel) { const t = el("text", { x: 14, y: (m.t + H - m.b) / 2, "text-anchor": "middle", transform: `rotate(-90 14 ${(m.t + H - m.b) / 2})` }, g); t.textContent = o.ylabel; }
  return { X, Y, W, H, m, g };
}
function legend(box, items) {
  box.replaceChildren();
  for (const it of items) {
    const s = h("span", {}, box);
    const i = h("i", it.dot ? { class: "dot" } : {}, s);
    i.style.background = it.color;
    s.append(it.label);
  }
}
function segButtons(box, options, current, onChange) {
  box.replaceChildren();
  const btns = options.map(([v, label]) => {
    const b = h("button", { class: "btn", "aria-pressed": String(v === current) }, box, label);
    b.onclick = () => { btns.forEach(x => x.setAttribute("aria-pressed", "false")); b.setAttribute("aria-pressed", "true"); onChange(v); };
    return b;
  });
}

// =====================================================================================
async function main() {
  const [idx, sum, bin] = await Promise.all([
    fetch("data/arrays.json").then(r => r.json()),
    fetch("data/summary.json").then(r => r.json()),
    fetch("data/arrays.bin").then(r => r.arrayBuffer()),
  ]);
  IDX = idx; S = sum; BIN = bin;
  const steps = [facts, timeline, obsTable, stage1Raw, rampViewer, stage1Steps, stage2, alignment, gallery, liveKlip,
    measure, contrast, waves, sed, rgb, diffs];
  for (const f of steps) { try { f(); } catch (e) { console.error(f.name, e); } }
}
main();

const F4 = () => S.filters.F444W;

// ---------- facts
function facts() {
  const f = F4(), box = $("#facts");
  box.replaceChildren();
  const nObs = S.observations.length;
  const items = [
    ["107.5 pc", "距离（约 350 光年；Gaia）"],
    [`${fmt(f.sep_mas / 1000, 3)}″`, `本页测得的角距离（论文 0.820″），投影约 ${fmt(f.sep_mas / 1000 * 107.49, 0)} AU`],
    [`1 / ${fmt(1 / f.contrast, 0)}`, "F444W（4.4 μm）行星与恒星的亮度比"],
    [`${nObs} 次曝光`, "NIRCam 与 MIRI 日冕仪的原始数据，约 17 GB"],
    [`SNR ${fmt(f.snr.ADIRDI[5], 0)}`, "F444W 最终图像中行星的信噪比"],
  ];
  for (const [b, s] of items) { const d = h("div", { class: "fact" }, box); h("b", {}, d, b); h("span", {}, d, s); }
}

// ---------- observation timeline (NIRCam)
const TFRAME = 1.06904; // s, SUB320 subarray
const GROUPFRAMES = { DEEP8: 20, MEDIUM8: 10, RAPID: 1, BRIGHT2: 2, SHALLOW4: 5 };
function timeline() {
  const svg = $("#timeline");
  const obs = S.observations.filter(o => o.inst === "NIRCAM");
  const t = o => Date.parse(o.date + "Z") / 1000;
  const t0 = Math.min(...obs.map(t)), t1 = Math.max(...obs.map(o => t(o) + dur(o)));
  function dur(o) { return o.nints * (o.ngroups * (GROUPFRAMES[o.readpatt] || 10) + 1) * TFRAME; }
  const W = 900, L = 120, R = 12;
  const X = v => L + (v - t0) / (t1 - t0) * (W - L - R);
  const lanes = [["ref", "参考星 HIP 68245", C.s3], ["sci1", "HIP 65426 滚转 1", C.s1], ["sci2", "HIP 65426 滚转 2", C.s2]];
  const laneOf = o => o.kind === "ref" ? 0 : (o.root.startsWith("jw01386002") ? 1 : 2);
  lanes.forEach(([, name], i) => { const tx = el("text", { x: 4, y: 30 + i * 40 + 16 }, svg); tx.textContent = name; });
  // group consecutive exposures of the same filter & lane into one block
  const blocks = [];
  for (const o of obs.sort((a, b) => t(a) - t(b))) {
    const ln = laneOf(o), last = blocks[blocks.length - 1];
    if (last && last.lane === ln && last.filter === o.filter) { last.end = t(o) + dur(o); last.n++; }
    else blocks.push({ lane: ln, filter: o.filter, start: t(o), end: t(o) + dur(o), n: 1, o });
  }
  for (const b of blocks) {
    const y = 30 + b.lane * 40, x = X(b.start), w = Math.max(2, X(b.end) - X(b.start) - 2);
    const r = el("rect", { x, y, width: w, height: 24, rx: 3, fill: lanes[b.lane][2], opacity: b.o.exptype === "NRC_CORON" ? 0.85 : 0.35 }, svg);
    if (w > 40) { const tx = el("text", { x: x + w / 2, y: y + 16, "text-anchor": "middle", style: "fill:#0b0f17;font-size:11px;font-weight:600" }, svg); tx.textContent = b.filter; }
    else { const tx = el("text", { x: x + w / 2, y: y - 3, "text-anchor": "middle", style: "font-size:9.5px" }, svg); tx.textContent = b.filter.replace("F", ""); }
    const hit = el("rect", { x, y: y - 4, width: Math.max(w, 8), height: 32, fill: "transparent", tabindex: 0 }, svg);
    const desc = () => tipNode([[`${b.filter}`, b.o.exptype === "NRC_CORON" ? "日冕仪曝光" : "目标捕获 / 确认"],
      [`${b.n} 次曝光`, b.lane === 0 && b.n > 1 ? "（9 个小偏移位置）" : ""],
      [`${b.o.nints} × ${b.o.ngroups}`, `积分 × group，${b.o.readpatt}`],
      [new Date(b.start * 1000).toISOString().slice(11, 16) + " UTC", b.o.date.slice(0, 10)]]);
    hit.addEventListener("pointermove", e => showTip(e, desc()));
    hit.addEventListener("pointerleave", hideTip);
    hit.addEventListener("focus", e => { const r = hit.getBoundingClientRect(); showTip({ clientX: r.right, clientY: r.top }, desc()); });
    hit.addEventListener("blur", hideTip);
  }
  // hour ticks
  for (let hr = Math.ceil(t0 / 3600) * 3600; hr <= t1; hr += 3600) {
    el("line", { x1: X(hr), x2: X(hr), y1: 150, y2: 155, stroke: C.axis }, svg);
    const tx = el("text", { x: X(hr), y: 167, "text-anchor": "middle", class: "tick" }, svg);
    tx.textContent = new Date(hr * 1000).toISOString().slice(11, 16);
  }
  el("line", { x1: L, x2: W - R, y1: 150, y2: 150, stroke: C.axis }, svg);
}

function obsTable() {
  const tb = $("#obstable");
  const groups = new Map();
  for (const o of S.observations) {
    const roll = o.kind === "sci" ? `滚转 ${o.roll.toFixed(1)}°` : o.kind === "ref" ? "参考星" : "背景";
    const k = `${o.inst}|${o.target}|${o.filter}|${roll}`;
    if (!groups.has(k)) groups.set(k, { o, roll, n: 0 });
    groups.get(k).n++;
  }
  $("#nobs").textContent = `${S.observations.length} 次曝光，${groups.size} 组`;
  const thead = h("tr", {}, tb);
  for (const c of ["仪器", "目标", "滤光片", "类型", "曝光数", "积分 × group", "读出模式", "日期 (UTC)"]) h("th", {}, thead, c);
  for (const { o, roll, n } of groups.values()) {
    const tr = h("tr", {}, tb);
    for (const c of [o.inst, o.target, o.filter, roll, n, `${o.nints} × ${o.ngroups}`, o.readpatt, o.date.replace("T", " ").slice(0, 16)]) h("td", {}, tr, String(c));
  }
}

// ---------- stage 1: raw frames
function stage1Raw() {
  const a = fig("#f-raw0", "uncal · group 1 · DN", "320 × 320 像素 = 20″");
  a.draw(A("s1_raw0"), { cmap: "gray", qlo: 0.01, q: 0.99 });
  const b = fig("#f-rawlast", "group 15 − group 1 · DN", "asinh 拉伸");
  b.draw(A("s1_rawlast"), { cmap: "inferno", stretch: "asinh", qlo: 0.02, q: 0.9995 });
}

// ---------- ramp viewer
function rampViewer() {
  const raw = A("ramp_raw"), cor = A("ramp_cor"), jmp = A("ramp_jump"), rate = A("ramp_rate");
  const [ng, n] = raw.shape;
  const dt = S.stage1.group_time, [ox, oy] = S.stage1.ramp_origin;
  const F = fig("#f-ramppick", "计数率 DN/s（64×64 像素）");
  F.draw(rate, { stretch: "asinh", qlo: 0.02, q: 0.999 });
  const sel = el("rect", { width: 1, height: 1, fill: "none", stroke: C.accent, "stroke-width": 0.35 }, F.ov);
  const svg = $("#rampplot");
  function pick(x, y) {
    sel.setAttribute("x", x); sel.setAttribute("y", F.h - 1 - y);
    const p = y * n + x;
    const rr = [], cc = [], jj = [];
    for (let g = 0; g < ng; g++) { rr.push(raw.data[g * n * n + p] - raw.data[p]); cc.push(cor.data[g * n * n + p] - cor.data[p]); jj.push(jmp.data[g * n * n + p]); }
    const all = rr.concat(cc);
    let lo = Math.min(...all), hi = Math.max(...all);
    const pad = (hi - lo) * 0.08 || 10; lo -= pad; hi += pad;
    const ax = axes(svg, { x: [0, (ng - 1) * dt], y: [lo, hi], xticks: [0, 60, 120, 180, 240, 300], yticks: niceTicks(lo, hi, 5),
      xlabel: "积分开始后的时间（秒）", ylabel: "读数增量（DN）", m: { l: 62 } });
    const path = (vals, color, w) => el("path", { d: vals.map((v, g) => `${g ? "L" : "M"}${ax.X(g * dt)} ${ax.Y(v)}`).join(""), stroke: color, "stroke-width": w, fill: "none" }, svg);
    path(rr, C.gray, 1.5);
    // fitted slope: anchored on the corrected reads before the first jump
    const r0 = rate.data[p];
    const firstJ = jj.findIndex(v => v) < 0 ? ng : jj.findIndex(v => v);
    let b0 = 0; for (let g = 0; g < firstJ; g++) b0 += cc[g] - r0 * g * dt; b0 /= Math.max(1, firstJ);
    el("path", { d: `M${ax.X(0)} ${ax.Y(b0)}L${ax.X((firstJ - 1) * dt)} ${ax.Y(b0 + r0 * (firstJ - 1) * dt)}`, stroke: C.accent, "stroke-width": 1.5, "stroke-dasharray": "5 4" }, svg);
    if (firstJ < ng) { // second segment, same slope (the ramp fit shares it), own intercept
      let b1 = 0, k = 0; for (let g = firstJ; g < ng; g++) { b1 += cc[g] - r0 * g * dt; k++; } b1 /= k;
      el("path", { d: `M${ax.X(firstJ * dt)} ${ax.Y(b1 + r0 * firstJ * dt)}L${ax.X((ng - 1) * dt)} ${ax.Y(b1 + r0 * (ng - 1) * dt)}`, stroke: C.accent, "stroke-width": 1.5, "stroke-dasharray": "5 4" }, svg);
    }
    path(cc, C.s1, 2);
    cc.forEach((v, g) => {
      el("circle", { cx: ax.X(g * dt), cy: ax.Y(v), r: 3.2, fill: C.s1, stroke: C.card, "stroke-width": 1.5 }, svg);
      if (jj[g]) el("circle", { cx: ax.X(g * dt), cy: ax.Y(v), r: 7, fill: "none", stroke: C.s2, "stroke-width": 2 }, svg);
    });
    const rd = $("#rampread"); rd.replaceChildren();
    const add = (k, v) => { rd.append(k + " "); h("b", {}, rd, v); rd.append("　"); };
    add("探测器像素", `(${ox + x}, ${oy + y})`);
    add("拟合计数率", `${fmt(r0, 3)} DN/s`);
    add("宇宙线跳变", jj.some(v => v) ? `第 ${jj.findIndex(v => v) + 1} 个 group` : "无");
    const lg = h("div", { class: "legend" }, rd);
    legend(lg, [{ color: C.gray, label: "原始读数" }, { color: C.s1, label: "校正后读数" }, { color: C.accent, label: "拟合斜率（虚线）" }, { color: C.s2, label: "跳变（圈）", dot: true }]);
  }
  // default: the jump pixel closest to the centre
  // default: the pixel with the most obvious cosmic-ray jump (step size / expected step)
  let best = null, bs = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const p = y * n + x, r = Math.max(rate.data[p], 0.5) * dt;
    for (let g = 1; g < ng - 2; g++) if (jmp.data[g * n * n + p]) {
      const step = (cor.data[g * n * n + p] - cor.data[(g - 1) * n * n + p]) - r;
      if (step / (r + 20) > bs && step < 3000) { bs = step / (r + 20); best = [x, y]; }
    }
  }
  pick(...(best || [40, 32]));
  F.cv.addEventListener("click", e => {
    const r = F.cv.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) / r.width * n), y = n - 1 - Math.floor((e.clientY - r.top) / r.height * n);
    pick(Math.max(0, Math.min(n - 1, x)), Math.max(0, Math.min(n - 1, y)));
  });
}
function niceTicks(lo, hi, n) {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= step0);
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toPrecision(10));
  return out;
}

// ---------- stage 1 steps
function stage1Steps() {
  const st = S.stage1;
  const steps = [
    ["bias", "① 超偏置", () => {
      p(`每个像素在零曝光时也有一个约 1 万 DN 的基准读数（偏置），各列还不一样。<b>超偏置</b>（superbias）参考文件是许多次零曝光读数的平均，逐像素减掉它。偏置在同一次积分的所有读数里都一样，所以它只影响读数的“零点”，不影响斜率，但后面的非线性校正需要知道真实的电荷量。`);
      pair("s1_raw0", "原始 group 1", { cmap: "gray", qlo: 0.01, q: 0.99 }, "s1_raw0", "（见下一步）", null, true);
    }],
    ["refpix", "② 参考像元与 1/f 噪声", () => {
      p(`读出电路的漂移会让整帧读数一起上下浮动，还会产生沿行方向的条纹（“1/f 噪声”，NIRCam 一行一行地快速读出，低频噪声于是表现为一条条横纹）。全幅探测器的边缘有 4 圈不感光的<b>参考像元</b>专门监测这种漂移，但日冕仪用的 320×320 子阵列没有。论文的办法是把子阵列最外 4 圈像素当作“伪参考像元”。`);
      p(`我照做后发现：用这 4 圈像素修正<b>整帧偏移</b>没问题，但每行只有左右 8 个像素，用来估计<b>逐行</b>条纹反而更差。下面三张图都是相邻两次读数之差（group 3 − group 2，单位 DN），同一色标；行中值的离散度从 ${fmt(st.row_sd_superbias, 2)} DN 变成 ${fmt(st.row_sd_border, 2)} DN（边缘像素修正，变差）和 ${fmt(st.row_sd_flicker, 2)} DN（新版管线的 <code>clean_flicker_noise</code>：先遮住恒星和其他源，再用每行所有剩下的像素拟合条纹）。最终采用后者。`);
      const g = h("div", { class: "three" }, body);
      const lim = { cmap: "gray", lo: -25, hi: 25 };
      for (const [k, t] of [["s1_d_sb", "只减超偏置"], ["s1_d_border", "4 圈边缘像素逐行修正"], ["s1_d_flicker", "clean_flicker_noise"]]) {
        const d = h("div", {}, g), bx = h("div", { class: "fig" }, d);
        fig(bx, t, "±25 DN").draw(A(k), lim);
      }
      rowProfile();
    }],
    ["lin", "③ 非线性", () => {
      p(`像素里的电荷越多，再收集电子就越吃力，读数增长会变慢，上坡变成一条向下弯的曲线。<b>非线性校正</b>参考文件为每个像素给出一个多项式，把读数掰直。只有亮像素才明显：在上面的斜坡查看器里点恒星附近最亮的像素，可以看到灰线（原始）比蓝线（校正后）稍微向下弯。读数接近满阱时（约 6 万 DN）像素会<b>饱和</b>，饱和之后的读数被标记、不参与拟合；这次积分里有 ${st.sat_pixels} 个像素在某个 group 之后饱和，全部在被挡住的恒星中心附近。`);
      const b = h("button", { class: "btn" }, body, "在斜坡查看器里选中最亮的像素");
      b.onclick = () => { pickBrightest(); $("#s2").scrollIntoView({ behavior: "smooth" }); };
    }],
    ["jump", "④ 宇宙线", () => {
      p(`宇宙线粒子打到探测器上，会在一瞬间留下一堆电荷，上坡在那一刻突然跳高一截。管线比较相邻读数之差，偏离预期超过 5σ 的就标为<b>跳变</b>，大的击中还会扩散出一圈“雪球”。这次积分（约 5 分钟）里 ${st.jump_pixels.toLocaleString()} 个像素（占 ${fmt(st.jump_pixels / 1024, 1)}%）至少被标记了一次。斜率拟合时在跳变处把斜坡切成两段，分别拟合后再合并，所以被击中的像素并没有作废。`);
      const g = h("div", { class: "two" }, body);
      const d1 = h("div", {}, g), b1 = h("div", { class: "fig" }, d1);
      const F = fig(b1, "跳变发生在第几个 group", "灰 = 无跳变");
      const jg = A("s1_jumpgroup"), img = { data: new Float32Array(jg.data.length), shape: jg.shape };
      for (let i = 0; i < jg.data.length; i++) img.data[i] = jg.data[i] === 255 ? NaN : jg.data[i];
      F.draw(img, { cmap: "inferno", lo: 0, hi: 15 });
      F.cv.style.background = "#222";
      const d2 = h("div", {}, g);
      h("p", { class: "figcap", style: "margin-top:0" }, d2, "颜色表示跳变发生的时间（早 = 暗紫，晚 = 亮黄）。大多数是单像素或几个像素的小点；“雪球”是被扩展标记的大块。");
    }],
    ["ramp", "⑤ 拟合斜率", () => {
      p(`最后对每个像素、每段干净的斜坡做加权最小二乘直线拟合（“最优加权”：亮像素更信任首尾读数，暗像素更平均），斜率就是计数率（DN/s）。这一步本质上是把 15 次读数“融合”成一张低噪声图像，和手机多帧合成 HDR 是同一个思路：多次读数平均掉读出噪声，饱和或被击中的读数被剔除。`);
      const g = h("div", { class: "two" }, body);
      const d1 = h("div", {}, g), b1 = h("div", { class: "fig" }, d1);
      fig(b1, "rateints · DN/s", "asinh 拉伸").draw(A("s1_rate"), { stretch: "asinh", qlo: 0.02, q: 0.9995 });
      const d2 = h("div", {}, g);
      h("p", { class: "figcap", style: "margin-top:0" }, d2, "第 1 级产物（rateints）：宇宙线不见了，条纹也基本消失，被挡住的恒星漏光清晰可见。左下方的弥散光斑是日冕仪模块里 ND 方块和挡光片边缘的结构。行星此时还完全看不出来。");
    }],
  ];
  const bar = $("#s1steps"), body = $("#s1body");
  function p(html) { const e = h("p", {}, body); e.innerHTML = html; return e; }
  function pair(k1, t1, o1) {
    const g = h("div", { class: "two" }, body);
    const d1 = h("div", {}, g), b1 = h("div", { class: "fig" }, d1);
    fig(b1, t1).draw(A(k1), o1);
    const d2 = h("div", {}, g), b2 = h("div", { class: "fig" }, d2);
    if (IDX.s1_sb0) fig(b2, "减去超偏置后的 group 1").draw(A("s1_sb0"), { cmap: "gray", qlo: 0.01, q: 0.99 });
  }
  function rowProfile() {
    const svg = el("svg", { viewBox: "0 0 720 220", role: "img", "aria-label": "逐行中值" }, h("div", { class: "panel", style: "margin-top:12px" }, body));
    const series = [["s1_d_sb", C.gray, "只减超偏置"], ["s1_d_border", C.s2, "边缘像素逐行修正"], ["s1_d_flicker", C.s1, "clean_flicker_noise"]];
    const prof = series.map(([k]) => { const a = A(k), out = []; for (let y = 0; y < 320; y++) { const v = []; for (let x = 0; x < 100; x++) v.push(a.data[y * 320 + x]); v.sort((a, b) => a - b); out.push(v[50]); } return out; });
    const ax = axes(svg, { x: [0, 319], y: [-8, 8], xticks: [0, 64, 128, 192, 256, 319], yticks: [-8, -4, 0, 4, 8], xlabel: "探测器行号", ylabel: "行中值（DN）" });
    prof.forEach((pr, i) => el("path", { d: pr.map((v, y) => `${y ? "L" : "M"}${ax.X(y)} ${ax.Y(Math.max(-8, Math.min(8, v)))}`).join(""), stroke: series[i][1], "stroke-width": i === 2 ? 2 : 1.2, fill: "none", opacity: i === 2 ? 1 : 0.85 }, svg));
    const lg = h("div", { class: "legend" }, svg.parentNode);
    legend(lg, series.map(([, c, l]) => ({ color: c, label: l })));
    h("p", { class: "cap" }, svg.parentNode, "左侧 100 列（远离恒星）每一行的中值，即条纹的强度。");
  }
  let cur = null;
  function show(k) {
    cur = k; body.replaceChildren();
    for (const b of bar.children) b.setAttribute("aria-pressed", String(b.dataset.k === k));
    steps.find(s => s[0] === k)[2]();
  }
  for (const [k, label] of steps) { const b = h("button", { class: "btn", "data-k": k }, bar, label); b.onclick = () => show(k); }
  show("refpix");
}
function pickBrightest() {
  const rate = A("ramp_rate"), n = 64;
  let best = 0; for (let i = 1; i < rate.data.length; i++) if (rate.data[i] > rate.data[best]) best = i;
  const F = $("#f-ramppick canvas"), r = F.getBoundingClientRect();
  const x = best % n, y = Math.floor(best / n);
  F.dispatchEvent(new MouseEvent("click", { clientX: r.left + (x + 0.5) / n * r.width, clientY: r.top + (n - 1 - y + 0.5) / n * r.height }));
}

// ---------- stage 2: compare slider with masks
function stage2() {
  $("#nhot").textContent = S.stage2.hot;
  const box = $("#cmp-clean");
  const x0 = 69, y0 = 94, w = 160; // 160x160 around the star
  const cal = cropImg(A("s2_cal"), x0, y0, w, w), cln = cropImg(A("s2_clean"), x0, y0, w, w);
  const masks = A("s2_masks");
  const o = { stretch: "asinh", qlo: 0.02, q: 0.999 };
  const lim = limits(cln, o);
  const c1 = h("canvas", {}, box); render(c1, cal, { ...o, lo: lim[0], hi: lim[1] });
  const topBox = h("div", { class: "top" }, box), c2 = h("canvas", {}, topBox); render(c2, cln, { ...o, lo: lim[0], hi: lim[1] });
  // the "top" (clipped) layer shows the LEFT part: put the uncleaned image there
  render(c2, cal, { ...o, lo: lim[0], hi: lim[1] }); render(c1, cln, { ...o, lo: lim[0], hi: lim[1] });
  const ov = el("svg", { class: "ov", viewBox: `0 0 ${w} ${w}`, preserveAspectRatio: "none", style: "position:absolute;inset:0;width:100%;height:100%;pointer-events:none" }, box);
  const cols = [C.s1, C.s2, C.s3, C.accent], names = ["数据质量标记", "积分间异常", "静态离群", "跨滤光片热像元"];
  const counts = [0, 0, 0, 0];
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const m = masks.data[(y0 + y) * 320 + x0 + x];
    for (let b = 3; b >= 0; b--) if (m & (1 << b)) {
      counts[b]++;
      el("rect", { x: x - 0.15, y: w - 1 - y - 0.15, width: 1.3, height: 1.3, fill: "none", stroke: cols[b], "stroke-width": 0.3 }, ov);
      break;
    }
  }
  const bar = h("div", { class: "bar" }, box);
  segButtons($("#cmp-marks"), [[1, "显示"], [0, "隐藏"]], 1, v => { ov.style.display = v ? "" : "none"; });
  function setPos(f) { f = Math.max(0, Math.min(1, f)); topBox.style.clipPath = `inset(0 ${100 - f * 100}% 0 0)`; bar.style.left = `${f * 100}%`; }
  let drag = false;
  const mv = e => { if (!drag) return; const r = box.getBoundingClientRect(); setPos((e.clientX - r.left) / r.width); };
  box.addEventListener("pointerdown", e => { drag = true; box.setPointerCapture(e.pointerId); mv(e); });
  box.addEventListener("pointermove", mv);
  box.addEventListener("pointerup", () => drag = false);
  setPos(0.5);
  legend($("#mask-legend"), names.map((n, i) => ({ color: cols[i], label: `${n}（本区 ${counts[i]}，全幅 ${[S.stage2.flagged, S.stage2.temporal, S.stage2.static, S.stage2.hot][i]}）`, dot: true })));
}

// ---------- alignment
function alignment() {
  const o = { stretch: "asinh", qlo: 0.01, q: 0.999 };
  const d = A("align_first"), lim = limits(d, o);
  fig("#f-al-data", "数据").draw(d, { ...o, lo: lim[0], hi: lim[1] });
  fig("#f-al-model", "模型").draw(A("align_model"), { ...o, lo: lim[0], hi: lim[1] });
  const r = fig("#f-al-resid", "残差");
  r.draw(A("align_resid"), { cmap: "div", sym: true, lo: -lim[1] * 0.25, hi: lim[1] * 0.25 });
  const a = S.align, sc = 62.4;
  const dx = (a.star0[0] - a.mask_centre_f444w[0]) * sc, dy = (a.star0[1] - a.mask_centre_f444w[1]) * sc;
  $("#align-cap").innerHTML = `拟合得到恒星位于探测器像素 (${fmt(a.star0[0], 2)}, ${fmt(a.star0[1], 2)})（从 0 起算）。F444W 下挡光片中心在 (${fmt(a.mask_centre_f444w[0], 2)}, ${fmt(a.mask_centre_f444w[1], 2)})（论文给出的标定值），即恒星偏离挡光片中心约 ${fmt(Math.hypot(dx, dy), 0)} 毫角秒，与论文所说目标捕获误差 12–30 毫角秒同一量级、略大。残差里剩下的结构是模型与真实望远镜之间的差别（波前在 1 天里的漂移、挡光片和 Lyot 光阑的细节），也正是后面必须用真实参考星而不是模型来减星光的原因。`;
  const names = Object.keys(S.filters).filter(f => !f.endsWith("C"));
  segButtons($("#dither-filter"), names.map(n => [n, n]), "F444W", drawDither);
  drawDither("F444W");
}
function drawDither(f) {
  const svg = $("#dither"), r = S.filters[f];
  const pts = r.offsets.map(([x, y], i) => ({ f, x: x * r.scale * 1000, y: y * r.scale * 1000, k: r.frame_kind[i], d: r.frame_dither[i] }));
  const ref = pts.filter(p => p.k === "ref");
  const cx = ref.reduce((s, p) => s + p.x, 0) / ref.length, cy = ref.reduce((s, p) => s + p.y, 0) / ref.length;
  const rads = ref.filter(p => p.d !== 1).map(p => Math.hypot(p.x - cx, p.y - cy));
  const rad = rads.reduce((a, b) => a + b, 0) / rads.length;
  const lim2 = 45;
  const ax = axes(svg, { x: [cx - lim2, cx + lim2], y: [cy - lim2 * 0.85, cy + lim2 * 0.85], xticks: niceTicks(cx - lim2, cx + lim2, 4), yticks: niceTicks(cy - lim2 * 0.85, cy + lim2 * 0.85, 4),
    xlabel: "Δx（毫角秒）", ylabel: "Δy（毫角秒）", xfmt: v => fmt(v, 0), yfmt: v => fmt(v, 0) });
  el("circle", { cx: ax.X(cx), cy: ax.Y(cy), r: Math.abs(ax.X(cx + rad) - ax.X(cx)), fill: "none", stroke: C.axis, "stroke-dasharray": "4 4" }, svg);
  const col = { ref: C.s3, sci1: C.s1, sci2: C.s2 };
  for (const p of pts) {
    const c = el("circle", { cx: ax.X(p.x), cy: ax.Y(p.y), r: 4, fill: col[p.k], stroke: C.card, "stroke-width": 1.5, opacity: 0.9 }, svg);
    const hit = el("circle", { cx: ax.X(p.x), cy: ax.Y(p.y), r: 9, fill: "transparent" }, svg);
    hit.addEventListener("pointermove", e => showTip(e, tipNode([[`(${fmt(p.x, 1)}, ${fmt(p.y, 1)}) mas`, ""], [p.f, p.k === "ref" ? `参考星 第 ${p.d} 个位置` : p.k === "sci1" ? "滚转 1" : "滚转 2"]])));
    hit.addEventListener("pointerleave", hideTip);
  }
  legend($("#dither-legend"), [{ color: C.s1, label: "HIP 65426 滚转 1", dot: true }, { color: C.s2, label: "滚转 2", dot: true }, { color: C.s3, label: "参考星 9 个位置", dot: true }, { color: C.axis, label: `虚线：参考星偏移点的平均半径 ${fmt(rad, 1)} mas` }]);
}

// ---------- gallery
const G = { stretch: "linear", q: 0.995 };
function gallery() {
  segButtons($("#g-stretch"), [["linear", "线性"], ["asinh", "asinh"]], G.stretch, v => { G.stretch = v; drawGallery(); });
  segButtons($("#g-range"), [[0.995, "紧"], [0.9995, "宽"]], G.q, v => { G.q = v; drawGallery(); });
  $("#gallery").className = "three";
  drawGallery();
}
function drawGallery() {
  const box = $("#gallery"); box.replaceChildren();
  const f = F4(), c = 40, sepPx = f.sep_mas / 1000 / f.scale;
  const items = [["F444W_raw", "只叠加", false], ["F444W_adi_classic", "经典 ADI", true], ["F444W_rdi_classic", "经典 RDI", true],
    ["F444W_ADI", "KLIP · ADI", true], ["F444W_RDI", "KLIP · RDI，K=6", true], ["F444W_ADIRDI", "KLIP · ADI+RDI，K=6", true]];
  for (const [k, label, sym] of items) {
    const d = h("div", {}, box), b = h("div", { class: "fig" }, d);
    const F = fig(b, label);
    const img = A(k);
    if (sym) F.draw(maskCentre(img, 5), { cmap: "div", sym: true, stretch: G.stretch, q: G.q });
    else F.draw(img, { stretch: "asinh", qlo: 0.01, q: G.q });
    markStar(F, c); markPlanet(F, c, sepPx, f.pa);
    if (k === "F444W_raw") compass(F, f.scale);
  }
}
function maskCentre(img, r) {
  const [hh, w] = img.shape, c = (w - 1) / 2, out = new Float32Array(img.data);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - c, y - c) < r) out[y * w + x] = NaN;
  return { data: out, shape: img.shape };
}

// ---------- live KLIP
function jacobiEig(Ain, n) { // symmetric n x n -> {vals, vecs(column k = eigenvector k)}
  const A = Float64Array.from(Ain), V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i * n + j] ** 2;
    if (off < 1e-22 * (A.reduce((s, v) => s + v * v, 0) + 1e-300)) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = A[p * n + q]; if (Math.abs(apq) < 1e-300) continue;
      const th = (A[q * n + q] - A[p * n + p]) / (2 * apq);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = A[k * n + p], akq = A[k * n + q]; A[k * n + p] = c * akp - s * akq; A[k * n + q] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = A[p * n + k], aqk = A[q * n + k]; A[p * n + k] = c * apk - s * aqk; A[q * n + k] = s * apk + c * aqk; }
      for (let k = 0; k < n; k++) { const vkp = V[k * n + p], vkq = V[k * n + q]; V[k * n + p] = c * vkp - s * vkq; V[k * n + q] = s * vkp + c * vkq; }
    }
  }
  const vals = Array.from({ length: n }, (_, i) => A[i * n + i]);
  const order = vals.map((v, i) => i).sort((a, b) => vals[b] - vals[a]);
  return { vals: order.map(i => vals[i]), vecs: order.map(i => Array.from({ length: n }, (_, k) => V[k * n + i])) };
}
const KL = { method: "ADIRDI", K: 6, rin: 7, prep: null };
function klipPrepare() {
  const cube = A("klip_cube"), meta = S.klip.frames, n = S.klip.n, c = (n - 1) / 2;
  const idx = []; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const r = Math.hypot(x - c, y - c); if (r >= KL.rin && r <= c) idx.push(y * n + x); }
  const P = idx.length, fr = i => cube.data.subarray(i * n * n, (i + 1) * n * n);
  const sciI = meta.map((m, i) => i).filter(i => meta[i].kind === "sci"), refI = meta.map((m, i) => i).filter(i => meta[i].kind === "ref");
  const out = [];
  for (const i of sciI) {
    const other = sciI.filter(j => meta[j].roll !== meta[i].roll);
    const lib = KL.method === "ADI" ? other : KL.method === "RDI" ? refI : refI.concat(other);
    const m = lib.length, R = new Float64Array(m * P);
    lib.forEach((j, r) => { const f = fr(j); let mu = 0; for (let k = 0; k < P; k++) mu += f[idx[k]]; mu /= P; for (let k = 0; k < P; k++) R[r * P + k] = f[idx[k]] - mu; });
    const T = new Float64Array(P); { const f = fr(i); let mu = 0; for (let k = 0; k < P; k++) mu += f[idx[k]]; mu /= P; for (let k = 0; k < P; k++) T[k] = f[idx[k]] - mu; }
    const Cm = new Float64Array(m * m);
    for (let a = 0; a < m; a++) for (let b = a; b < m; b++) { let s = 0; for (let k = 0; k < P; k++) s += R[a * P + k] * R[b * P + k]; Cm[a * m + b] = Cm[b * m + a] = s; }
    const { vals, vecs } = jacobiEig(Cm, m);
    const good = vals.filter(v => v > vals[0] * 1e-10).length;
    const Z = [], coef = [];
    for (let k = 0; k < good; k++) {
      const z = new Float64Array(P), sc = 1 / Math.sqrt(vals[k]);
      for (let r = 0; r < m; r++) { const w = vecs[k][r] * sc; if (w) for (let q = 0; q < P; q++) z[q] += w * R[r * P + q]; }
      let cf = 0; for (let q = 0; q < P; q++) cf += z[q] * T[q];
      Z.push(z); coef.push(cf);
    }
    out.push({ i, T, Z, coef, M: meta[i].M });
  }
  KL.prep = { idx, P, n, frames: out, kmax: Math.min(...out.map(o => o.Z.length)) };
}
function klipCombine(K) {
  const { idx, P, n, frames } = KL.prep, c = (n - 1) / 2;
  const sum = new Float64Array(n * n), cnt = new Uint16Array(n * n);
  for (const f of frames) {
    const res = Float64Array.from(f.T);
    for (let k = 0; k < Math.min(K, f.Z.length); k++) { const z = f.Z[k], cf = f.coef[k]; for (let q = 0; q < P; q++) res[q] -= cf * z[q]; }
    const img = new Float64Array(n * n).fill(NaN);
    for (let q = 0; q < P; q++) img[idx[q]] = res[q];
    // rotate to north-up, east-left (bilinear)
    const M = f.M, det = M[0][0] * M[1][1] - M[0][1] * M[1][0], s = Math.sqrt(Math.abs(det));
    const inv = [[M[1][1] / det, -M[0][1] / det], [-M[1][0] / det, M[0][0] / det]];
    for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) {
      const E = -(u - c) * s, N = (v - c) * s;
      const dx = inv[0][0] * E + inv[0][1] * N, dy = inv[1][0] * E + inv[1][1] * N;
      const x = c + dx, y = c + dy, x0 = Math.floor(x), y0 = Math.floor(y);
      if (x0 < 0 || y0 < 0 || x0 >= n - 1 || y0 >= n - 1) continue;
      const fx = x - x0, fy = y - y0;
      const a = img[y0 * n + x0], b = img[y0 * n + x0 + 1], cc = img[(y0 + 1) * n + x0], d = img[(y0 + 1) * n + x0 + 1];
      const val = (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + d * fx) * fy;
      if (isFinite(val)) { sum[v * n + u] += val; cnt[v * n + u]++; }
    }
  }
  const out = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) out[i] = cnt[i] ? sum[i] / cnt[i] : NaN;
  return { data: out, shape: [n, n] };
}
function snrAt(img, sepPx, pa, rap) {
  const [, n] = img.shape, c = (n - 1) / 2;
  const nap = Math.floor(2 * Math.PI * sepPx / (2 * rap));
  const fl = [];
  for (let k = 0; k < nap; k++) {
    const a = (pa + k * 360 / nap) * Math.PI / 180, x0 = c - sepPx * Math.sin(a), y0 = c + sepPx * Math.cos(a);
    let s = 0;
    for (let y = Math.floor(y0 - rap) - 1; y <= y0 + rap + 1; y++) for (let x = Math.floor(x0 - rap) - 1; x <= x0 + rap + 1; x++) {
      if (x < 0 || y < 0 || x >= n || y >= n) continue;
      if (Math.hypot(x - x0, y - y0) <= rap) { const v = img.data[y * n + x]; if (isFinite(v)) s += v; }
    }
    fl.push(s);
  }
  const sig = fl[0], bk = fl.slice(2, fl.length - 1);
  const mu = bk.reduce((a, b) => a + b, 0) / bk.length;
  const sd = Math.sqrt(bk.reduce((a, b) => a + (b - mu) ** 2, 0) / (bk.length - 1));
  return { snr: (sig - mu) / (sd * Math.sqrt(1 + 1 / bk.length)), flux: sig - mu };
}
let KF;
function liveKlip() {
  const f = F4(), meta = S.klip.frames;
  const ns = meta.filter(m => m.kind === "sci").length, nr = meta.filter(m => m.kind === "ref").length;
  $("#klip-nfr").textContent = `${ns} 张科学积分（两个滚转角各 ${ns / 2} 张）和 ${nr} 张参考星积分（9 个位置 × 2）`;
  KF = fig("#f-klip", "", "");
  segButtons($("#k-method"), [["ADI", "ADI：另一滚转角"], ["RDI", "RDI：参考星"], ["ADIRDI", "ADI+RDI：两者"]], KL.method, v => { KL.method = v; recompute(true); });
  const sl = $("#k-slider"), rs = $("#rin-slider");
  sl.oninput = () => { KL.K = +sl.value; recompute(false); };
  rs.oninput = () => { KL.rin = +rs.value; recompute(true); };
  // KL modes figure
  const modes = A("klip_modes"), mb = $("#modes"); mb.replaceChildren();
  for (let k = 0; k < 6; k++) {
    const d = h("div", { style: "flex:1 1 90px;max-width:140px" }, mb), b = h("div", { class: "fig" }, d);
    fig(b, `#${k + 1}`, `(${fmt(S.klip.eigenvalues[k] * 100, k ? 2 : 1)}%)`).draw(maskCentre(plane(modes, k), 7), { cmap: "div", sym: true, q: 0.999 });
  }
  recompute(true);
}
function recompute(prep) {
  const f = F4();
  if (prep) klipPrepare();
  const sl = $("#k-slider");
  sl.max = KL.prep.kmax;
  if (KL.K > KL.prep.kmax) { KL.K = KL.prep.kmax; }
  sl.value = KL.K;
  $("#k-val").textContent = KL.K; $("#rin-val").textContent = KL.rin;
  const t0 = performance.now();
  const img = klipCombine(KL.K);
  const ms = performance.now() - t0;
  const c = 40, sepPx = f.sep_mas / 1000 / f.scale;
  KF.ov.replaceChildren();
  KF.draw(img, { cmap: "div", sym: true, q: 0.995 });
  markStar(KF, c); markPlanet(KF, c, sepPx, f.pa); compass(KF, f.scale);
  KF.l2.textContent = `${{ ADI: "ADI", RDI: "RDI", ADIRDI: "ADI+RDI" }[KL.method]} · K=${KL.K}`;
  const s = snrAt(img, sepPx, f.pa, f.rap);
  const rd = $("#klip-read"); rd.replaceChildren();
  const add = (k, v) => { const d = h("div", {}, rd); d.append(k + "："); h("b", {}, d, v); };
  add("行星处信噪比（浏览器计算）", fmt(s.snr, 1));
  add("参考库大小", `${KL.prep.frames[0].Z.length + 0} 个有效模式（最多可用 ${KL.prep.kmax}）`);
  add("计算耗时", `${fmt(ms, 0)} 毫秒（含 ${KL.prep.frames.length} 次投影和旋转）`);
  drawSnrK(s.snr);
}
function drawSnrK(cur) {
  const f = F4(), svg = $("#snrk");
  const ser = [["ADI", C.s1, "ADI"], ["RDI", C.s3, "RDI"], ["ADIRDI", C.s2, "ADI+RDI"]];
  const kmax = Math.max(...ser.map(([k]) => f.snr[k].length));
  const ymax = Math.max(...ser.flatMap(([k]) => f.snr[k]), cur || 0) * 1.12;
  const ax = axes(svg, { x: [1, kmax], y: [0, ymax], xticks: [1, 5, 10, 15, 20].filter(v => v <= kmax), yticks: niceTicks(0, ymax, 4), xlabel: "KL 模式数 K", ylabel: "SNR（Python）", m: { l: 46 } });
  for (const [k, col] of ser) {
    const v = f.snr[k];
    el("path", { d: v.map((s, i) => `${i ? "L" : "M"}${ax.X(i + 1)} ${ax.Y(s)}`).join(""), stroke: col, "stroke-width": 2, fill: "none" }, svg);
    if (v.length === 1 || v.length === 2) v.forEach((s, i) => el("circle", { cx: ax.X(i + 1), cy: ax.Y(s), r: 4, fill: col, stroke: C.card, "stroke-width": 1.5 }, svg));
  }
  if (isFinite(cur)) {
    el("circle", { cx: ax.X(KL.K), cy: ax.Y(cur), r: 6, fill: "none", stroke: C.ink, "stroke-width": 2 }, svg);
  }
  legend($("#snrk-legend"), ser.map(([, c, l]) => ({ color: c, label: l })).concat([{ color: C.ink, label: "白圈：浏览器当前结果", dot: true }]));
}

// ---------- measurement
function measure() {
  const f = F4(), c = 40, sepPx = f.sep_mas / 1000 / f.scale;
  $("#tm082").textContent = `${fmt(interp(0.82, f.mask_radii, f.mask_trans) * 100, 0)}%`;
  const d = A("F444W_ADIRDI"), lim = limits(maskCentre(d, 5), { sym: true, q: 0.998 });
  const F1 = fig("#f-fit-data", "数据"); F1.draw(maskCentre(d, 5), { cmap: "div", sym: true, lo: lim[0], hi: lim[1] }); markStar(F1, c); compass(F1, f.scale);
  const F2 = fig("#f-fit-model", "数据 − 行星模型"); F2.draw(maskCentre(A("F444W_clean"), 5), { cmap: "div", sym: true, lo: lim[0], hi: lim[1] }); markStar(F2, c); markPlanet(F2, c, sepPx, f.pa);
  const F3 = fig("#f-fit-snr", "SNR", "−5 … +15"); F3.draw(maskCentre(A("F444W_snr"), 5), { cmap: "inferno", lo: -5, hi: 15 }); markStar(F3, c);
  // table
  const tb = $("#restable"); tb.replaceChildren();
  const hr = h("tr", {}, tb);
  for (const t of ["滤光片", "λ (μm)", "ρ 本页 (mas)", "ρ 论文", "θ 本页 (°)", "θ 论文", "Δ 本页·当前定标", "Δ 本页·按 2022 定标", "Δ 论文", "SNR"]) h("th", {}, hr, t);
  for (const [name, r] of Object.entries(S.filters)) {
    const P = S.paper[name], tr = h("tr", {}, tb);
    const ok = (a, ea, b, eb) => Math.abs(a - b) <= Math.hypot(ea, eb);
    const d22 = r.cal2022 ? r.cal2022.dmag : NaN;
    const cells = [
      [name], [fmt(r.pivot, 2)],
      [`${fmt(r.sep_mas, 0)} ± ${fmt(r.esep_mas, 0)}`, ok(r.sep_mas, r.esep_mas, P.sep, P.esep)], [`${P.sep} ± ${P.esep}`],
      [`${fmt(r.pa, 1)} ± ${fmt(r.epa, 1)}`, ok(r.pa, r.epa, P.pa, P.epa)], [`${fmt(P.pa, 1)} ± ${fmt(P.epa, 1)}`],
      [`${fmt(r.dmag, 2)} ± ${fmt(r.emb, 2)}`], [`${fmt(d22, 2)}`, ok(d22, r.emb, P.dmag, P.edmag)], [`${fmt(P.dmag, 2)} ± ${fmt(P.edmag, 2)}`],
      [fmt(r.snr.ADIRDI[5], 0)],
    ];
    for (const [v, good] of cells) h("td", good ? { class: "ok" } : {}, tr, v);
  }
}
function interp(x, xs, ys) {
  if (!xs) return NaN;
  for (let i = 0; i < xs.length - 1; i++) if (x >= xs[i] && x <= xs[i + 1]) return ys[i] + (ys[i + 1] - ys[i]) * (x - xs[i]) / (xs[i + 1] - xs[i]);
  return x < xs[0] ? ys[0] : ys[ys.length - 1];
}

// ---------- contrast curves
let CCF = "F444W";
function contrast() {
  const names = Object.keys(S.filters).filter(f => S.filters[f].cc_sep);
  segButtons($("#cc-filter"), names.map(n => [n, n]), CCF, v => { CCF = v; drawContrast(); });
  drawContrast();
}
function drawContrast() {
  const svg = $("#contrast"), r = S.filters[CCF];
  const pts = r.cc_sep.map((s, i) => [s, r.cc_contrast[i]]).filter(([s, v]) => isFinite(v) && v > 0);
  const ax = axes(svg, { x: [0.3, 4.4], y: [3e-7, 3e-3], logy: true, xticks: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], yticks: [1e-6, 1e-5, 1e-4, 1e-3],
    yfmt: v => "10" + sup(Math.round(Math.log10(v))), xlabel: "与恒星的角距离（角秒）", ylabel: "5σ 对比度极限" });
  el("line", { x1: ax.X(0.63), x2: ax.X(0.63), y1: ax.m.t, y2: ax.H - ax.m.b, stroke: C.gray, "stroke-dasharray": "4 4" }, svg);
  el("path", { d: pts.map(([s, v], i) => `${i ? "L" : "M"}${ax.X(s)} ${ax.Y(v)}`).join(""), stroke: C.s1, "stroke-width": 2, fill: "none" }, svg);
  const items = [{ color: C.s1, label: `${CCF} 本页（ADI+RDI，K=6）` }];
  if (CCF === "F444W") {
    const paper = [[0.63, 4e-5], [1.0, 1e-5], [3.0, 2e-6], [4.0, 2e-6]];
    for (const [s, v] of paper) el("circle", { cx: ax.X(s), cy: ax.Y(v), r: 5, fill: C.s2, stroke: C.card, "stroke-width": 2 }, svg);
    items.push({ color: C.s2, label: "论文正文给出的 F444W 参考值", dot: true });
  }
  el("circle", { cx: ax.X(r.sep_mas / 1000), cy: ax.Y(r.contrast), r: 6, fill: C.accent, stroke: C.card, "stroke-width": 2 }, svg);
  const lt = el("text", { x: ax.X(r.sep_mas / 1000) + 9, y: ax.Y(r.contrast) - 7, style: `fill:${C.ink}` }, svg); lt.textContent = "HIP 65426 b";
  items.push({ color: C.accent, label: "行星（本页测得）", dot: true });
  legend($("#cc-legend"), items);
  // crosshair
  const hair = el("line", { y1: ax.m.t, y2: ax.H - ax.m.b, stroke: C.muted, "stroke-width": 1, opacity: 0 }, svg);
  const dot = el("circle", { r: 4, fill: C.s1, stroke: C.ink, "stroke-width": 1.5, opacity: 0 }, svg);
  const hit = el("rect", { x: ax.m.l, y: ax.m.t, width: ax.W - ax.m.l - ax.m.r, height: ax.H - ax.m.t - ax.m.b, fill: "transparent" }, svg);
  hit.addEventListener("pointermove", e => {
    const b = svg.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * ax.W;
    let best = pts[0]; for (const p of pts) if (Math.abs(ax.X(p[0]) - x) < Math.abs(ax.X(best[0]) - x)) best = p;
    hair.setAttribute("x1", ax.X(best[0])); hair.setAttribute("x2", ax.X(best[0])); hair.setAttribute("opacity", 0.6);
    dot.setAttribute("cx", ax.X(best[0])); dot.setAttribute("cy", ax.Y(best[1])); dot.setAttribute("opacity", 1);
    showTip(e, tipNode([[sci(best[1], 1), "5σ 对比度"], [`${fmt(best[0], 2)}″`, "角距离"], [`${fmt(-2.5 * Math.log10(best[1]), 1)} mag`, "星等差"]]));
  });
  hit.addEventListener("pointerleave", () => { hair.setAttribute("opacity", 0); dot.setAttribute("opacity", 0); hideTip(); });
}

// ---------- all wavelengths
let WM = "ADIRDI";
function waves() {
  if (IDX.miri_before) {
    const box = $("#miri-glow"), p = h("div", { class: "panel" }, box), g = h("div", { class: "three" }, p);
    const o = { stretch: "asinh", qlo: 0.01, q: 0.999 };
    const b = A("miri_before"), lim = limits(b, o);
    for (const [k, t, oo] of [["miri_before", "F1140C 一次积分（定标后）", { ...o, lo: lim[0], hi: lim[1] }], ["miri_bg", "空天区背景（中值）", { ...o, lo: lim[0], hi: lim[1] }], ["miri_after", "相减之后（色标放大，正负对称）", { cmap: "div", sym: true, stretch: "asinh", q: 0.998 }]]) {
      const d = h("div", {}, g), bx = h("div", { class: "fig" }, d); fig(bx, t).draw(A(k), oo);
    }
    h("p", { class: "cap" }, p, "MIRI 日冕仪的整个子阵列。左：横贯中央的亮带就是“荧光棒”杂散光，沿四象限掩模的水平分界线分布，比恒星残余亮得多。中：1.5′ 外一块空天区用完全相同的设置拍的背景。右：相减以后，被四象限掩模压暗的恒星残余（中央的四瓣结构）才显露出来。");
  }
  segButtons($("#w-method"), [["ADIRDI", "KLIP ADI+RDI"], ["RDI", "KLIP RDI"], ["ADI", "KLIP ADI"], ["rdi_classic", "经典 RDI"], ["raw", "只叠加"]], WM, v => { WM = v; drawWaves(); });
  drawWaves();
}
function drawWaves() {
  const box = $("#waves"); box.replaceChildren();
  for (const [name, r] of Object.entries(S.filters)) {
    const k = `${name}_${WM}`; if (!IDX[k]) continue;
    const d = h("div", {}, box), b = h("div", { class: "fig" }, d);
    const F = fig(b, `${name} · ${fmt(r.pivot, 1)} μm`, `SNR ${fmt(WM === "ADIRDI" ? r.snr.ADIRDI[5] : WM === "RDI" ? r.snr.RDI[Math.min(5, r.snr.RDI.length - 1)] : WM === "ADI" ? r.snr.ADI[r.snr.ADI.length - 1] : WM === "raw" ? r.snr.raw : r.snr.rdi_classic, 0)}`);
    const img = A(k), c = (img.shape[1] - 1) / 2, sepPx = r.sep_mas / 1000 / r.scale;
    // show 5" x 5" (NIRCam) or the 41-pixel cut-out (MIRI)
    if (WM === "raw") F.draw(img, { stretch: "asinh", qlo: 0.01, q: 0.999 });
    else F.draw(maskCentre(img, name.endsWith("C") ? 2.5 : 5), { cmap: "div", sym: true, q: 0.997 });
    markStar(F, c); markPlanet(F, c, sepPx, r.pa);
  }
}

// ---------- SED
const PIVOT = { F250M: 2.503, F300M: 2.996, F356W: 3.563, F410M: 4.092, F444W: 4.401, F1140C: 11.31, F1550C: 15.52 };
function sed() {
  const svg = $("#sed"), c = 2.99792458e14;
  const ours = [], ours22 = [], paper = [];
  for (const [n, r] of Object.entries(S.filters)) {
    const fl = r.flux_jy * 1e-26 * c / r.pivot ** 2, rel = r.emb * Math.log(10) / 2.5;
    ours.push({ n, x: r.pivot / 1.02, y: fl, lo: fl * (1 - rel), hi: fl * (1 + rel) });
    if (r.cal2022) { const f2 = fl * r.cal2022.factor; ours22.push({ n, x: r.pivot, y: f2, lo: f2 * (1 - rel), hi: f2 * (1 + rel) }); }
  }
  for (const [n, p] of Object.entries(S.paper)) {
    const lam = S.filters[n] ? S.filters[n].pivot : PIVOT[n];
    paper.push({ n, x: lam * 1.02, y: p.flux, lo: p.flux - p.eflux, hi: p.flux + p.eflux });
  }
  const ax = axes(svg, { x: [2, 18], y: [1e-19, 1e-16], logx: true, logy: true, xticks: [2, 3, 4, 5, 7, 10, 15], yticks: [1e-19, 1e-18, 1e-17, 1e-16],
    yfmt: v => "10" + sup(Math.round(Math.log10(v))), xlabel: "波长（μm）", ylabel: "F_λ（W m⁻² μm⁻¹）", m: { l: 58 } });
  const draw = (pts, col, who) => pts.forEach(p => {
    el("line", { x1: ax.X(p.x), x2: ax.X(p.x), y1: ax.Y(Math.max(p.lo, 1e-20)), y2: ax.Y(p.hi), stroke: col, "stroke-width": 1.5 }, svg);
    el("circle", { cx: ax.X(p.x), cy: ax.Y(p.y), r: 5, fill: col, stroke: C.card, "stroke-width": 2 }, svg);
    const hit = el("circle", { cx: ax.X(p.x), cy: ax.Y(p.y), r: 12, fill: "transparent" }, svg);
    hit.addEventListener("pointermove", e => showTip(e, tipNode([[sci(p.y, 2), "W m⁻² μm⁻¹"], [p.n, who]])));
    hit.addEventListener("pointerleave", hideTip);
  });
  draw(paper, C.s2, "论文"); draw(ours22, C.s3, "本页 · 按 2022 定标"); draw(ours, C.s1, "本页 · 当前定标");
  legend($("#sed-legend"), [{ color: C.s1, label: "本页 · 当前定标（略左移）", dot: true }, { color: C.s3, label: "本页 · 按 2022 定标", dot: true }, { color: C.s2, label: "Carter 等 2023（略右移）", dot: true }]);
}

// ---------- RGB composite
function rgb() {
  const k = ["F444W_ADIRDI", "F356W_ADIRDI", "F300M_ADIRDI"];
  if (!k.every(x => IDX[x])) return;
  const ch = k.map(x => maskCentre(A(x), 6));
  const f = F4(), n = 81, c = 40, sepPx = f.sep_mas / 1000 / f.scale;
  const px = Math.round(c - sepPx * Math.sin(f.pa * Math.PI / 180)), py = Math.round(c + sepPx * Math.cos(f.pa * Math.PI / 180));
  let mx = 0; for (let y = py - 3; y <= py + 3; y++) for (let x = px - 3; x <= px + 3; x++) mx = Math.max(mx, ch[0].data[y * n + x]);
  const F = fig("#f-rgb", "R F444W · G F356W · B F300M");
  F.w = n; F.h = n; F.ov.setAttribute("viewBox", `0 0 ${n} ${n}`);
  rgbRender(F.cv, ch, { soft: mx / 25, max: mx });
  markStar(F, c); compass(F, f.scale);
}

// ---------- differences & limits
function diffs() {
  const box = $("#diffs"), rows = Object.entries(S.filters);
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  const sgn = v => (v >= 0 ? "+" : "−") + fmt(Math.abs(v), 2);
  const P = n => S.paper[n];
  const ds = rows.map(([n, r]) => r.sep_mas - P(n).sep), dp = rows.map(([n, r]) => r.pa - P(n).pa);
  const d22 = rows.filter(([, r]) => r.cal2022).map(([n, r]) => [n, r.cal2022.dmag - P(n).dmag, Math.hypot(r.emb, P(n).edmag)]);
  const nIn = d22.filter(([, d, e]) => Math.abs(d) <= e).length;
  const nirc = rows.filter(([n]) => !n.endsWith("C")).map(([, r]) => r.cal2022 ? (r.cal2022.factor - 1) * 100 : NaN).filter(isFinite);
  const miri = rows.filter(([n]) => n.endsWith("C")).map(([, r]) => r.cal2022 ? (r.cal2022.factor - 1) * 100 : NaN).filter(isFinite);
  const items = [
    `<b>结果</b>：${rows.length} 个波段里行星都被清楚地重新探测到。角距离与论文平均相差 ${fmt(mean(ds), 0)} mas，位置角平均相差 ${fmt(mean(dp), 1)}°。换算到论文的定标后，行星亮度逐波段相差 ${d22.map(([n, d]) => `${n} ${sgn(d)}`).join("、")} mag，${nIn} / ${d22.length} 个在 1σ 以内（正值表示本页测得更暗）。`,
    `<b>定标系数变了</b>：同一份原始数据，用当前参考文件（CRDS jwst_1584）和论文当时的参考文件（jwst_1041，2022 年底）得到的亮度不同——NIRCam 日冕仪各滤光片${nirc.length ? `按 2022 系数会${nirc.map(v => (v >= 0 ? "亮 " : "暗 ") + fmt(Math.abs(v), 0) + "%").join("、")}` : "相差几个百分点"}${miri.length ? `，MIRI 按 2022 系数会暗 ${miri.map(v => fmt(Math.abs(v), 0) + "%").join("、")}` : ""}。这几年 STScI 用更多标准星重新标定了绝对流量（MIRI 还包含长波段灵敏度随时间下降的修正），所以“当前定标”一列才是本页推荐的数值，而和论文的比较要先换算。`,
    `<b>恒星亮度不是独立测量的</b>：恒星被挡住，对比度要靠恒星在各波段的模型亮度。这里直接用了论文的恒星模型星等 m★，所以“Δ”的比较检验的是行星流量，不是恒星模型。`,
    `<b>织女星零点</b>：这里用 CALSPEC 织女星光谱与 stpsf 的滤光片曲线算零点；论文表中 m<sub>b</sub> 与流量的换算隐含的零点比这里高 2–6%（带内加权约定不同）。为了不把这个约定差混进来，和论文的亮度比较是在流量密度 F<sub>λ</sub> 上做的。`,
    `<b>位置角</b>：本页各波段的位置角比论文平均${mean(dp) < 0 ? "小" : "大"} ${fmt(Math.abs(mean(dp)), 1)}°，${dp.every(v => v < 0) || dp.every(v => v > 0) ? "方向一致" : "有正有负"}，大多在误差之内。所有波段共用管线 WCS 给出的望远镜滚转角，论文用的是 2022 年的管线版本，本页用的是 jwst 3.0。`,
    (() => {
      const nc = d22.filter(([n]) => !n.endsWith("C")).map(([, d]) => d);
      return nc.length ? `<b>NIRCam 整体偏亮约 ${fmt(-mean(nc), 2)} mag</b>：换算到同一套定标后，5 个 NIRCam 波段本页都比论文亮（${fmt(-Math.max(...nc), 2)}–${fmt(-Math.min(...nc), 2)} mag），方向一致，说明这是一个约 ${fmt((10 ** (-0.4 * mean(nc)) - 1) * 100, 0)}% 的系统差，而不是随机误差。最可能的来源是行星模型的归一化：本页用 stpsf 2.3（Lyot 光阑通过率约 18%），论文用 2022 年的 webbpsf_ext；两者对“挡光片与 Lyot 光阑之后还剩多少光”的建模稍有不同，就会直接变成流量差。本页没有能力独立判定哪一个更准。` : "";
    })(),
    `<b>行星模型</b>：负行星拟合用的是 stpsf 模型，论文用的是 spaceKLIP / webbpsf_ext 的模型加 MCMC。两者都在拟合中包含了 KLIP 自减。误差这里用 12 个方位角的注入—恢复估计（NIRCam 再加 5%、MIRI 15% 的绝对定标误差，与论文相同）。`,
    `<b>1/f 噪声</b>：论文的“伪参考像元”逐行修正在这里实测会加重条纹，所以换成了官方管线后来加入的 clean_flicker_noise 步骤。这是本页与论文流程最主要的差别。`,
    `<b>一个差点没发现的错误</b>：最初的静态坏像素规则（比周围 3×3 中值高出 8 倍局部噪声就替换）在一个滚转角里把行星最亮的两个像素当成坏像素“修掉”了（48 → 28 MJy/sr）。那时测出的 F444W 亮度反而和论文几乎一模一样——是两个误差碰巧抵消。加上“孤立”条件（8 个邻居都不亮）后，行星峰值保留，ADI 的信噪比从 12 升到 27，位置角也更接近论文。`,
    `<b>没有做的</b>：轨道拟合（论文用 orbitize! 结合 SPHERE 历元）、热光度与质量推导、大气模型拟合，以及把灵敏度换算成质量极限。这些都建立在上面的测光与天体测量之上。`,
  ];
  for (const t of items) { const p = h("p", {}, box); p.innerHTML = t; }
}
