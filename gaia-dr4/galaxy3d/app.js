/* Gaia DR4 · 三维银河
 * Layers of 8-byte records (int16 x3 position in the layer bbox, uint8 colour code, uint8 brightness code),
 * stored in random order: any prefix is a uniform random subsample, so chunks stream in progressively
 * and the point budget is simply a draw range.  Units: kpc, Galactocentric; three.js y = north Galactic pole.
 */
(function () {
  'use strict';
  // bump VER (here and in index.html) whenever app.js, style.css or data/ change: GitHub Pages lets browsers cache
  // files for 10 minutes, and an old app.js or old data chunks mixed with new files break the page
  var VER = '20261203f';
  var DATA = 'data/';
  var $ = function (id) { return document.getElementById(id); };
  var isMobile = matchMedia('(pointer:coarse)').matches || innerWidth < 760;

  // ---------------- layers ----------------
  // Layers are disjoint.  Ordinary stars are split by their place on the HR diagram ((BP-RP)0, M_G); every layer holds
  // "parts" that differ in sampling weight (real Gaia stars per point) and distance method, each with its own material.
  // colour = intrinsic BP-RP (same scale as the HR diagram), or the part's distance method.
  var GRAD = 'linear-gradient(90deg,#a4beff,#eef0ff,#fff1dc,#ffc98a,#ff9a4a)';
  var METHOD = {
    parallax: { name: '视差', color: '#e6ebf5' }, gspphot: { name: 'GSP-Phot', color: '#5fd38f' },
    pl: { name: '周光关系', color: '#ffc24a' }, cluster: { name: '星团距离', color: '#ff8fb8' }, geometry: { name: '几何模型', color: '#c8a2ff' }
  };
  // tracer: exponent of the significance gain (1 = full gain); hr: swatch colour of the layer's region on the HR legend
  var LAYERS = [
    { id: 'ob', name: 'O、B 型星', hr: '#8fb0ff', size: 0.02, maxPx: 6, share: 4,
      desc: '主序上端的炽热大质量星。温度 &gt; 15 000 K、视差信噪比 &gt; 10 的<b>全部收录</b>；它们只活几千万年，聚在星协里标出旋臂。' },
    { id: 'ms', name: 'A–K 型主序星', hr: '#fff1dc', size: 0.012, maxPx: 6, share: 1,
      desc: '太阳这样的主序星（含略微演化的亚巨星），数量与光都占大头。' },
    { id: 'md', name: 'M 型矮星', hr: '#ff9a4a', size: 0.012, maxPx: 6, share: 1,
      desc: '银河系里最多的恒星，但很暗，只在太阳附近几百秒差距内看得到。' },
    { id: 'gi', name: '红巨星', hr: '#ffc98a', size: 0.016, maxPx: 6, share: 2,
      desc: '比同色主序星亮 2.5 等以上的演化晚期恒星。数量少，却贡献了太阳附近的大部分星光，也最远可见。' },
    { id: 'wd', name: '白矮星与热亚矮星', hr: '#c3d4ff', size: 0.012, maxPx: 6, share: 2,
      desc: '主序下方的致密星，只取视差信噪比 &gt; 10 的；都在一两百秒差距内。' },
    { id: 'cep', name: '经典造父变星', hr: '#ffc24a', tracer: 1, size: 0.06, maxPx: 6, minPx: 1.8,
      desc: '年轻的脉动巨星，<b>周光关系测距</b>，精度约 3%。能看到几十千秒差距外的银盘与它的翘曲。' },
    { id: 'rr', name: 'RR 天琴变星等老年脉动星', hr: '#7fd4ff', tracer: 1, size: 0.06, maxPx: 5, minPx: 1.6, share: 3,
      desc: '一百多亿岁的老年星，<b>周光关系测距</b>，精度约 8%。描出核球、恒星晕、人马座矮星系与麦哲伦云。' },
    { id: 'gc', name: '球状星团成员', hr: '#ff8fb8', tracer: 0.8, emph: 5, size: 0.012, maxPx: 5, minPx: 3, share: 2, tint: true,
      desc: '149 个球状星团中按自行挑出的成员星，放在星团的已知距离上；消光按 Harris 星表改正。为了好找，统一画成加大、加亮 5 倍的粉色点。' },
    { id: 'mc', name: '大、小麦哲伦云成员', hr: '#c8a2ff', size: 0.05, maxPx: 4.5, share: 2,
      desc: 'DR4 成员星表中的 2% 均匀样本。50–62 kpc 外视差已不可用，按<b>倾斜圆盘模型</b>（大麦云）和平均距离（小麦云）放置。' }
  ];
  var POPS = ['ob', 'ms', 'md', 'gi', 'wd'];
  var byId = {}; LAYERS.forEach(function (L) { byId[L.id] = L; L.on = true; L.parts = []; L.count = 0; L.drawn = 0; });
  var PARTS = [];

  // ---------------- renderer ----------------
  var canvas = $('gl');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: false, powerPreference: 'high-performance' });
  var DPR = Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2);
  renderer.setPixelRatio(DPR);
  renderer.setClearColor(0x03050a, 1);
  var scene = new THREE.Scene();
  // HDR: accumulate additive light in a half-float buffer, then tone-map (no hard clipping in dense cores)
  var gl2 = renderer.capabilities.isWebGL2, ext = renderer.extensions;
  var HDR = gl2 && (ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float'));
  var rt = null, post = null, postCam = null;
  if (HDR) {
    rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    post = new THREE.Scene(); postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    post.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: rt.texture } }, depthTest: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: [
        'uniform sampler2D tSrc; varying vec2 vUv;',
        'void main(){',
        '  vec3 c = texture2D(tSrc, vUv).rgb;',
        '  float l = max(max(c.r, c.g), c.b);',
        // asinh stretch (as for astronomical images): linear for faint light, logarithmic for bright, so a diffuse disc
        // and individual luminous stars stay visible together; hue is preserved, saturated cores whiten gently
        '  float q = 6.0, x = q * l;',
        '  float m = clamp(log(x + sqrt(x * x + 1.0)) / log(q * 3.0 + sqrt(q * q * 9.0 + 1.0)), 0.0, 1.0);',
        '  vec3 h = l > 1e-6 ? c / l : vec3(0.0);',
        '  vec3 o = h * m + vec3(0.6) * max(m - 0.82, 0.0);',
        '  o = pow(o, vec3(1.0 / 1.12)) + vec3(0.012, 0.016, 0.03);',
        '  gl_FragColor = vec4(o, 1.0);',
        '}'].join('\n')
    })));
  }
  var camera = new THREE.PerspectiveCamera(50, 1, 0.005, 3000);
  var controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 1.1; controls.minDistance = 0.05; controls.maxDistance = 600;
  controls.screenSpacePanning = true;

  // colour ramps -> 256x1 textures
  function rampTex(stops) {
    var n = 256, a = new Uint8Array(n * 4), cs = stops.map(function (s) { return [s[0], new THREE.Color(s[1])]; });
    for (var i = 0; i < n; i++) {
      var x = i / (n - 1), j = 0; while (j < cs.length - 2 && x > cs[j + 1][0]) j++;
      var t = Math.min(1, Math.max(0, (x - cs[j][0]) / (cs[j + 1][0] - cs[j][0]))), c = cs[j][1].clone().lerp(cs[j + 1][1], t);
      a[i * 4] = c.r * 255; a[i * 4 + 1] = c.g * 255; a[i * 4 + 2] = c.b * 255; a[i * 4 + 3] = 255;
    }
    var tx = new THREE.DataTexture(a, n, 1, THREE.RGBAFormat); tx.needsUpdate = true; tx.magFilter = tx.minFilter = THREE.LinearFilter; return tx;
  }
  // BP-RP code: bprp = c*5.1 - 0.6
  var bp = function (v) { return (v + 0.6) / 5.1; };
  var RAMP_BPRP = rampTex([[0, '#8fb0ff'], [bp(-0.2), '#a4beff'], [bp(0.0), '#c3d4ff'], [bp(0.35), '#eef0ff'], [bp(0.65), '#fffaf2'], [bp(0.85), '#fff1dc'],
    [bp(1.05), '#ffe0b5'], [bp(1.45), '#ffc98a'], [bp(1.85), '#ffb466'], [bp(2.5), '#ff9a4a'], [bp(3.2), '#ff7f38'], [1, '#ff5a2c']]);

  // Each point carries energy  uK * L  (uK = exposure x stars-per-point x tracer boost; L = luminosity in L_sun, or 1 when counting stars).
  // Points have a fixed world size; when clamped to [uMinPx, uMaxPx] pixels the intensity is rescaled so the energy is conserved,
  // i.e. received flux falls off as 1/d^2 and a resolved cloud keeps its surface brightness.
  var VS = [
    'attribute vec2 cm;',
    'uniform vec3 uLo; uniform vec3 uSpan; uniform float uSize; uniform float uK; uniform float uLum; uniform float uPx; uniform float uMinPx; uniform float uMaxPx; uniform float uCap;',
    'uniform float uFlat; uniform float uKm;',
    'uniform float uColMode; uniform vec3 uColor; uniform sampler2D uRamp;',
    'varying vec3 vCol; varying float vA;',
    'void main(){',
    '  vec3 p = uLo + (position * 0.5 + 0.5) * uSpan;',
    '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float M = 16.0 - cm.y * 26.0;',
    '  float L = mix(1.0, pow(10.0, -0.4 * (M - 4.67)), uLum);',
    '  float px0 = uSize * uPx / max(-mv.z, 1e-4);',
    '  float px = clamp(px0, uMinPx * (1.0 + 0.5 * uFlat), uMaxPx);',   // slightly larger dots in the distribution map: reads as density
    '  float a = uK * L * (px0 * px0) / (px * px) * (1e-4 / (uSize * uSize));',
    // high significance blends (geometrically) towards a distribution map: every point of a part gets the same brightness uKm,
    // whatever its distance or luminosity, so sparse far structures read as clearly as near ones
    '  if (uFlat > 0.0) a = exp(mix(log(max(a, 1e-12)), log(uKm), uFlat));',
    '  gl_PointSize = px;',
    '  vA = min(a, uCap);',
    '  vCol = uColMode > 0.5 ? uColor : texture2D(uRamp, vec2(cm.x, 0.5)).rgb;',
    '  if (mv.z > -0.002) vA = 0.0;',
    '}'].join('\n');
  var FS = [
    'varying vec3 vCol; varying float vA;',
    'void main(){',
    '  vec2 d = gl_PointCoord - 0.5; float r2 = dot(d, d) * 4.0;',
    '  if (r2 > 1.0 || vA < 1e-6) discard;',
    '  float g = exp(-r2 * 3.2);',
    '  gl_FragColor = vec4(vCol * vA * g, 1.0);',
    '}'].join('\n');

  function makeMat(P) {
    return new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: {
        uLo: { value: new THREE.Vector3().fromArray(P.lo) }, uSpan: { value: new THREE.Vector3(P.hi[0] - P.lo[0], P.hi[1] - P.lo[1], P.hi[2] - P.lo[2]) },
        uSize: { value: P.size }, uK: { value: 0 }, uLum: { value: 1 }, uFlat: { value: 0 }, uKm: { value: 0 },
        uPx: { value: 1 }, uMinPx: { value: 1.5 }, uMaxPx: { value: 6 }, uCap: { value: HDR ? 2000 : 1 }, uColMode: { value: 0 },
        uColor: { value: new THREE.Color((METHOD[P.method] || METHOD.parallax).color) }, uRamp: { value: RAMP_BPRP }
      }
    });
  }
  LAYERS.forEach(function (L) { L.group = new THREE.Group(); scene.add(L.group); });

  // ---------------- reference rings in the Galactic plane ----------------
  var ringGroup = new THREE.Group(); scene.add(ringGroup);
  var RINGS = [4, 8.122, 12, 16, 20, 30];
  RINGS.forEach(function (R) {
    var pts = []; for (var i = 0; i <= 256; i++) { var a = i / 256 * Math.PI * 2; pts.push(new THREE.Vector3(R * Math.cos(a), 0, R * Math.sin(a))); }
    var g = new THREE.BufferGeometry().setFromPoints(pts);
    var solar = Math.abs(R - 8.122) < 0.01;
    ringGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: solar ? 0x8a7a55 : 0x3d4a5e, transparent: true, opacity: solar ? 0.45 : 0.4, depthWrite: false })));
  });
  (function () { // cross at the Galactic centre
    var g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.6, 0, 0), new THREE.Vector3(0.6, 0, 0), new THREE.Vector3(0, 0, -0.6), new THREE.Vector3(0, 0, 0.6)]);
    ringGroup.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x6d7c93, transparent: true, opacity: 0.6 })));
  })();

  // ---------------- inferred structure of the disc (optional sketch, not Gaia data) ----------------
  // Spiral arms: log-spiral fits to maser parallaxes of Reid et al. (2019, ApJ 885, 131, Table 2):
  //   ln(R / R_kink) = -(beta - beta_kink) tan(psi),  psi = psi_< or psi_> on either side of the kink; widths at the kink.
  //   beta = Galactocentric azimuth, 0 towards the Sun, increasing in the direction of rotation (astropy +Y).
  // Measured beta ranges are drawn solid, the extrapolation fades out. Bar: half-length 5 kpc, 27 deg from the Sun-centre line,
  // near end at positive longitudes; exponential disc with a 2.6 kpc scale length (typical literature values).
  var ARMS = [
    { n: '矩尺–外臂', b0: -6, b1: 54, bk: 18, rk: 4.46, p1: -1.0, p2: 19.5, w: 0.14, ex: [40, 160] },
    { n: '外臂', b0: -16, b1: 71, bk: 18, rk: 12.24, p1: 3.0, p2: 9.4, w: 0.65, ex: [40, 120] },
    { n: '盾牌–半人马臂', b0: 0, b1: 104, bk: 23, rk: 4.91, p1: 14.1, p2: 12.1, w: 0.23, ex: [40, 170] },
    { n: '人马–船底臂', b0: 2, b1: 97, bk: 24, rk: 6.04, p1: 17.1, p2: 1.0, w: 0.27, ex: [50, 170] },
    { n: '本地臂（猎户臂）', b0: -8, b1: 34, bk: 9, rk: 8.26, p1: 11.4, p2: 11.4, w: 0.31, ex: [15, 15] },
    { n: '英仙臂', b0: -23, b1: 115, bk: 40, rk: 8.87, p1: 10.3, p2: 8.7, w: 0.35, ex: [40, 170] }
  ];
  var D2R = Math.PI / 180;
  function armR(a, b) { return a.rk * Math.exp(-(b - a.bk) * D2R * Math.tan((b < a.bk ? a.p1 : a.p2) * D2R)); }
  function armXZ(a, b) { var R = armR(a, b); return [-R * Math.cos(b * D2R), -R * Math.sin(b * D2R)]; }   // three.js (x, z)
  var modelGroup = null;
  function makeModel() {
    var N = 1024, S = 44, k = N / S, c = N / 2, cv = document.createElement('canvas'); cv.width = cv.height = N;
    var g = cv.getContext('2d');
    var rg = g.createRadialGradient(c, c, 0, c, c, 21 * k);
    for (var i = 0; i <= 14; i++) { var R = i * 1.5; rg.addColorStop(R / 21, 'rgba(255,224,182,' + (0.24 * Math.exp(-R / 2.6)).toFixed(4) + ')'); }
    g.fillStyle = rg; g.fillRect(0, 0, N, N);
    // bar and arms are drawn on a coarse canvas (0.17 kpc per pixel) and scaled up with smoothing: soft edges in every browser
    var M = 256, km = M / S, cm = M / 2, sc = document.createElement('canvas'); sc.width = sc.height = M;
    var h = sc.getContext('2d'), Q = function (xz) { return [cm + xz[0] * km, cm + xz[1] * km]; };
    h.save(); h.translate(cm, cm); h.rotate(27 * D2R); h.scale(1, 0.32);
    var bg = h.createRadialGradient(0, 0, 0, 0, 0, 5 * km); bg.addColorStop(0, 'rgba(255,214,160,0.45)'); bg.addColorStop(0.55, 'rgba(255,214,160,0.16)'); bg.addColorStop(1, 'rgba(255,214,160,0)');
    h.fillStyle = bg; h.beginPath(); h.arc(0, 0, 5 * km, 0, 2 * Math.PI); h.fill(); h.restore();
    h.lineCap = 'round'; h.lineJoin = 'round';
    ARMS.forEach(function (a) {
      // complete arms: follow each log spiral beyond its measured range (both ways) while 3 < R < 16 kpc;
      // the measured range is drawn a little stronger than the extrapolation
      var lo = a.b0, hi = a.b1, local = a.ex[0] < 20;
      if (local) { lo -= a.ex[0]; hi += a.ex[1]; }
      else { while (lo > a.b0 - 150 && armR(a, lo - 2) < 16) lo -= 2; while (hi < a.b1 + 220 && armR(a, hi + 2) > 3) hi += 2; }
      var path = function (b0, b1) { h.beginPath(); var p = Q(armXZ(a, b0)); h.moveTo(p[0], p[1]); for (var b = b0 + 1; b <= b1; b += 1) { p = Q(armXZ(a, b)); h.lineTo(p[0], p[1]); } };
      [[lo, hi, 0.55], [a.b0, a.b1, 0.45]].forEach(function (seg) {
        for (var pass = 0; pass < 4; pass++) {
          h.lineWidth = Math.max(0.35, a.w) * km * (1 + pass * 1.1);
          h.strokeStyle = 'rgba(160,195,255,' + (0.05 * seg[2]).toFixed(4) + ')';
          path(seg[0], seg[1]); h.stroke();
        }
      });
    });
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(sc, 0, 0, N, N);
    var tex = new THREE.CanvasTexture(cv);
    var mesh = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: HDR ? 0.32 : 0.6,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }));
    mesh.rotation.x = -Math.PI / 2; mesh.renderOrder = -1;
    modelGroup = new THREE.Group(); modelGroup.add(mesh); scene.add(modelGroup);
    ARMS.forEach(function (a) {
      var b = a.n === '外臂' ? 20 : a.n === '本地臂（猎户臂）' ? 22 : Math.min(a.b1, a.bk + 30), xz = armXZ(a, b);
      addLabel(a.n, [xz[0], 0, xz[1]], 'model', 0, 60);
    });
    addLabel('银棒', [-3.6 * Math.cos(27 * D2R), 0, -3.6 * Math.sin(27 * D2R)], 'model', 0, 60);
    placeLabels();
  }

  // ---------------- labels ----------------
  var labelsEl = $('labels'), labels = [];
  function addLabel(text, pos, cls, near, far) {
    var el = document.createElement('div'); el.className = 'lb ' + (cls || ''); el.textContent = text; labelsEl.appendChild(el);
    labels.push({ el: el, p: new THREE.Vector3().fromArray(pos), near: near || 0, far: far || 1e9, vis: null });
  }
  var GC_NAMES = { NGC_5139: 'ω 半人马座', NGC_104: '杜鹃座 47', NGC_6121: 'M4', NGC_6205: 'M13', NGC_6656: 'M22', NGC_2419: 'NGC 2419', NGC_7078: 'M15', NGC_5272: 'M3', NGC_6715: 'M54（人马座矮星系核心）' };

  // ---------------- views & tour ----------------
  var V = {};
  function sph(r, polarDeg, azDeg) { var p = polarDeg * Math.PI / 180, a = azDeg * Math.PI / 180; return [r * Math.sin(p) * Math.cos(a), r * Math.cos(p), r * Math.sin(p) * Math.sin(a)]; }
  function defineViews(M) {
    var sun = M.sun, lmc = M.places.lmc, smc = M.places.smc;
    var mid = [(lmc[0] + smc[0]) / 2, (lmc[1] + smc[1]) / 2, (lmc[2] + smc[2]) / 2];
    V = {
      overview: { name: '银河全景', t: [0, -12, 18], c: sph(88, 62, 200), s: 0.6, ex: 1.6 },
      sun: { name: '太阳邻域', t: sun, c: sph(3.4, 38, 200), s: 0, ex: -1.6 },
      face: { name: '俯视银盘', t: [-3, 0, 0], c: sph(46, 0.5, 180), s: 0.4, ex: 1.0 },
      arms: { name: '旋臂近景', t: [sun[0] + 0.4, 0, 0], c: sph(10.5, 0.5, 180), s: 0, ex: 0.3 },
      edge: { name: '侧看银盘', t: [0, 0, 0], c: sph(42, 88, 90), s: 0.7, ex: 0 },
      bulge: { name: '银心与核球', t: [0, 0, 0], c: sph(16, 66, 170), s: 0.6, ex: 0 },
      halo: { name: '晕与人马座星流', t: [18, 8, 2], c: sph(150, 88, 90), s: 1, ex: 0 },
      mc: { name: '麦哲伦云', t: mid, s: 0.6, ex: 0.8, c: (function () { // look roughly from the Sun's direction, offset to reveal depth
        var d = new THREE.Vector3().fromArray(sun).sub(new THREE.Vector3().fromArray(mid)).normalize();
        var side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
        return d.multiplyScalar(36).add(side.multiplyScalar(14)).toArray(); })() }
    };
  }
  // s = significance of the step (0 = true proportions; see applyGains), L = layers shown (null = all)
  var TOUR = [
    { v: 'overview', k: '1 / 7 · 全景', t: '银河与它的邻居', L: null, x: '每个光点都是 Gaia DR4 中的一颗真实恒星，颜色是恒星本身的颜色。中央的亮斑是太阳周围几千秒差距内能逐颗测出距离的恒星，只是银河系的一角。更远处靠稀少的变星示踪：这一站把“显著度”调到 ×63，让它们勾出核球、恒星晕和右下方远处的大、小麦哲伦云。' },
    { v: 'sun', k: '2 / 7 · 视差', t: '视差能看多远', L: POPS, x: 'Gaia 的核心本领是测视差：地球绕太阳公转时，近处恒星相对遥远背景来回摆动。DR4 能逐颗定位到约 4 千秒差距（更远处用 BP/RP 光谱推算的 GSP-Phot 距离）。星海中的暗带与空洞是星际尘埃挡住了视线。面板里的小赫罗图标出了五类恒星，点击即可单独开关。' },
    { v: 'arms', k: '3 / 7 · 旋臂', t: '年轻大质量星标出旋臂', L: ['ob'], x: '从银河北极俯视太阳周围。蓝白色的亮星是表面温度超过一万五千度的 O、B 型星，比太阳亮数千到数十万倍，诞生不过几千万年，仍聚在一个个星协里，连成几段弧：太阳所在的猎户臂、靠银心一侧的人马臂（船底座方向）。指向太阳的放射状条纹来自距离误差。这一站只显示 O、B 型星：按光度看，太阳附近的光其实主要来自红巨星，旋臂反而不显眼。' },
    { v: 'edge', k: '4 / 7 · 翘曲', t: '银盘并不平', L: ['cep', 'ob'], x: '侧过来看，造父变星勾出的银盘在外侧向上、向下翘起，像一顶宽檐帽。这是 Gaia 时代被清楚测出的“银盘翘曲”。造父变星的周期告诉我们它的真实亮度，和看起来的亮度一比就得到距离，精度约 3%。它们极其稀少，这一站把显著度调到 ×126。' },
    { v: 'bulge', k: '5 / 7 · 核球', t: '银心周围的老年恒星', L: ['rr'], x: 'RR 天琴变星都超过一百亿岁，是黄白色的脉动星。它们在银心周围聚成一团核球，在银盘方向被尘埃挡住了一条带。银心本身（十字处）离太阳约 8.1 千秒差距。（显著度 ×63）' },
    { v: 'halo', k: '6 / 7 · 晕', t: '恒星晕与人马座星流', L: ['rr', 'gc'], x: '把视野拉远，顺着银河系旋转的方向看过去。老年恒星组成包裹银河的“晕”，粉色小团是球状星团。右上方那道弧是人马座星流：人马座矮星系（银盘右下方那一团，M54 是它的核心）正被银河潮汐撕碎，星星沿轨道拖出一个绕银河的大环。这一站显著度开到最大，画面变成分布图：每颗变星一样亮，不分远近。远处几个小亮点是玉夫座、天龙座等矮星系。' },
    { v: 'mc', k: '7 / 7 · 麦哲伦云', t: '大、小麦哲伦云', L: ['mc', 'rr', 'cep'], x: '五万秒差距外，单颗恒星的视差已与零无法区分；DR4 靠自行把上千万颗成员星挑出来，按倾斜圆盘（大麦云）与平均距离（小麦云）放置。混在其中的变星由周光关系各自定距（显著度 ×63）：它们勾出大麦云的倾斜和小麦云沿视线方向的纵深。' }
  ];

  // ---------------- UI ----------------
  function fmt(n) { return n >= 1e4 ? (n / 1e4).toFixed(n >= 1e5 ? 0 : 1) + ' 万' : String(n); }
  function setLayer(L, on) { L.on = on; if (L.cb) L.cb.checked = on; L.group.visible = on; if (L.hrEl) L.hrEl.classList.toggle('off', !on); }
  function buildUI(M) {
    buildHRD(M);
    var ul = $('layers');
    LAYERS.forEach(function (L) {
      if (!L.parts.length) return;
      var ms = []; L.parts.forEach(function (P) { if (ms.indexOf(P.method) < 0) ms.push(P.method); });
      L.methods = ms;
      var li = document.createElement('li');
      li.innerHTML = '<input type="checkbox" checked aria-label="' + L.name + '"><span class="nm"><span class="sw"></span>' + L.name +
        '</span><span class="ct" id="ct_' + L.id + '"></span><span class="mt">' +
        ms.map(function (m) { return '<i style="color:' + METHOD[m].color + '">' + METHOD[m].name + '</i>'; }).join(' · ') + '</span><span class="ds">' + L.desc + '</span>';
      var cb = li.querySelector('input');
      L.cb = cb;
      cb.addEventListener('change', function () { setLayer(L, cb.checked); allocate(); });
      li.addEventListener('click', function (e) { if (e.target !== cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); } });
      L.swEl = li.querySelector('.sw'); ul.appendChild(li);
    });
    var vw = $('views');
    Object.keys(V).forEach(function (k) {
      var b = document.createElement('button'); b.textContent = V[k].name; b.dataset.v = k;
      b.onclick = function () { endTour(); goView(k); setCaptionForView(k); history.replaceState(null, '', '#' + k); }; vw.appendChild(b);
    });
    // fits table
    var rows = [];
    ['cep', 'rr'].forEach(function (id) {
      var f = M.layers[id] && M.layers[id].fits; if (!f) return;
      Object.keys(f).forEach(function (c) { var v = f[c]; rows.push('<tr><td>' + c.replace('_FU', ' 基频').replace('_FI', ' 第一泛音').replace('_MU', ' 多模').replace('_NO', '') + '</td><td>' + v.slope.toFixed(3) + '</td><td>' + (v.zp_lmc + v.dzp_mw).toFixed(3) + '</td><td>' + v.zp_lmc.toFixed(3) + '</td><td>' + v.sigma.toFixed(3) + '</td><td>' + v.n_lmc + '</td><td>' + v.n_mw + '</td></tr>'); });
    });
    $('fits').innerHTML = '<table><tr><th>类型</th><th>斜率</th><th>零点（银河系）</th><th>零点（麦哲伦云）</th><th>弥散</th><th>LMC 标定星</th><th>银河系定标星</th></tr>' + rows.join('') +
      '</table><p class="hint">关系式：<i>W</i><sub>abs</sub> = 零点 + 斜率 × log<sub>10</sub>(<i>P</i> / 天)。弥散为大麦云内的残差（星等）。</p>';
  }
  // mini HR diagram: density of nearby stars with precise parallaxes, with clickable population regions
  var HR_NAMES = { ob: 'O、B', ms: '主序 A–K', md: 'M 矮星', gi: '巨星', wd: '白矮星', rr: 'RR', cep: '造父' };
  var HR_AT = { ob: [-0.3, -4.6], ms: [0.62, 3.2], md: [2.45, 10.4], gi: [2.0, -1.6], wd: [0.2, 13.4], rr: [0.5, 0.65], cep: [0.78, -4.35] };
  function buildHRD(M) {
    var h = M.hrd; if (!h) return;
    var W = 420, H = 460, X = function (c) { return ((c - h.xr[0]) / (h.xr[1] - h.xr[0]) * W).toFixed(1); }, Y = function (m) { return ((m - h.yr[0]) / (h.yr[1] - h.yr[0]) * H).toFixed(1); };
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="group" aria-label="赫罗图图例">';
    ['ob', 'ms', 'md', 'gi', 'wd', 'rr', 'cep'].forEach(function (id) {
      var L = byId[id], poly = h.regions[id]; if (!poly || !L || !L.parts.length) return;
      svg += '<g class="reg" data-id="' + id + '" style="--c:' + L.hr + '" tabindex="0" role="button" aria-label="' + L.name + '"><title>' + L.name + '（点击开关）</title><polygon points="' +
        poly.map(function (p) { return X(p[0]) + ',' + Y(p[1]); }).join(' ') + '"/>' +
        '<text x="' + X(HR_AT[id][0]) + '" y="' + Y(HR_AT[id][1]) + '">' + HR_NAMES[id] + '</text></g>';
    });
    svg += '</svg>';
    $('hrd').innerHTML = '<img src="' + DATA + h.img + '?v=' + VER + '" alt="">' + svg +
      '<span class="ax ax-x">蓝 ← 本征颜色 → 红</span><span class="ax ax-y">亮 ↑</span>';
    Array.prototype.forEach.call($('hrd').querySelectorAll('.reg'), function (g) {
      var L = byId[g.dataset.id]; L.hrEl = g;
      var tog = function () { setLayer(L, !L.on); allocate(); };
      g.addEventListener('click', tog);
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tog(); } });
    });
  }
  function setCaptionForView(k) {
    var t = TOUR.filter(function (s) { return s.v === k; })[0];
    $('capKicker').textContent = '视角'; $('capTitle').textContent = V[k].name;
    $('capText').textContent = t ? t.x : '';
    markView(k);
  }
  function markView(k) { Array.prototype.forEach.call($('views').children, function (b) { b.classList.toggle('on', b.dataset.v === k); }); }

  var tourIdx = -1;
  function showTour(i) {
    tourIdx = (i + TOUR.length) % TOUR.length; var s = TOUR[tourIdx];
    $('capNav').hidden = false; $('capKicker').textContent = '导览 ' + s.k; $('capTitle').textContent = s.t; $('capText').textContent = s.x;
    $('tourStep').textContent = (tourIdx + 1) + ' / ' + TOUR.length;
    LAYERS.forEach(function (L) { setLayer(L, !s.L || s.L.indexOf(L.id) >= 0); });
    st.method = !!s.m; st.lum = s.lum !== false; syncUI(); allocate();
    goView(s.v); markView(s.v); closePanelMobile();
  }
  function endTour() {
    if (tourIdx < 0) return; tourIdx = -1; $('capNav').hidden = true;
    LAYERS.forEach(function (L) { setLayer(L, true); }); allocate();
  }
  $('tourStart').onclick = function () { showTour(0); };
  // ---------------- keyboard ----------------
  // arrows / WASD: orbit (Shift: pan) · + - / Q E: zoom · 1-8: views · space: auto-rotate · [ ] or PageUp/PageDown: tour · Esc: end tour
  var held = {};
  var MOVE = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1, KeyA: 1, KeyD: 1, KeyW: 1, KeyS: 1, KeyQ: 1, KeyE: 1, Equal: 1, Minus: 1, NumpadAdd: 1, NumpadSubtract: 1 };
  function typing(e) { var t = e.target; return t.closest && (t.closest('select,textarea,dialog,input[type=range]') || (t.matches('input') && !/checkbox|radio/.test(t.type))); }
  addEventListener('keydown', function (e) {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (MOVE[e.code]) { held[e.code] = true; held.shift = e.shiftKey; tween = null; e.preventDefault(); dirty(); return; }
    if (e.target.closest && e.target.closest('button,#hrd,a')) { if (e.key === ' ' || e.key === 'Enter') return; }
    var vk = Object.keys(V);
    if (/^Digit[1-8]$/.test(e.code) && vk[+e.code.slice(5) - 1]) { var k = vk[+e.code.slice(5) - 1]; endTour(); goView(k); setCaptionForView(k); history.replaceState(null, '', '#' + k); }
    else if (e.code === 'Space') { e.preventDefault(); $('spin').checked = !$('spin').checked; $('spin').onchange(); }
    else if (e.key === ']' || e.key === 'PageDown') { e.preventDefault(); showTour(tourIdx < 0 ? 0 : tourIdx + 1); }
    else if (e.key === '[' || e.key === 'PageUp') { e.preventDefault(); if (tourIdx >= 0) showTour(tourIdx - 1); }
    else if (e.key === 'Escape' && tourIdx >= 0) $('tourExit').onclick();
  });
  addEventListener('keyup', function (e) { delete held[e.code]; held.shift = e.shiftKey; });
  addEventListener('blur', function () { held = {}; });
  var kbSph = new THREE.Spherical(), kbOff = new THREE.Vector3(), kbV = new THREE.Vector3(), kbLast = 0;
  function keyMove(now) {
    var dt = Math.min(0.05, (now - (kbLast || now)) / 1000); kbLast = now;
    var h = (held.ArrowLeft || held.KeyA ? 1 : 0) - (held.ArrowRight || held.KeyD ? 1 : 0);
    var v = (held.ArrowUp || held.KeyW ? 1 : 0) - (held.ArrowDown || held.KeyS ? 1 : 0);
    var z = (held.Equal || held.NumpadAdd || held.KeyE ? 1 : 0) - (held.Minus || held.NumpadSubtract || held.KeyQ ? 1 : 0);
    if (!h && !v && !z) { kbLast = 0; return false; }
    kbOff.copy(camera.position).sub(controls.target);
    if (held.shift && (h || v)) {          // pan in the screen plane, speed proportional to the distance
      var r = kbOff.length() * 0.7 * dt;
      kbV.setFromMatrixColumn(camera.matrix, 0).multiplyScalar(-h * r); controls.target.add(kbV); camera.position.add(kbV);
      kbV.setFromMatrixColumn(camera.matrix, 1).multiplyScalar(v * r); controls.target.add(kbV); camera.position.add(kbV);
    } else if (h || v) {
      kbSph.setFromVector3(kbOff); kbSph.theta += h * 1.3 * dt; kbSph.phi = Math.min(Math.PI - 0.01, Math.max(0.01, kbSph.phi - v * 1.1 * dt));
      kbOff.setFromSpherical(kbSph); camera.position.copy(controls.target).add(kbOff);
    }
    if (z) {
      kbOff.copy(camera.position).sub(controls.target);
      var len = Math.min(controls.maxDistance, Math.max(controls.minDistance, kbOff.length() * Math.exp(-z * 1.4 * dt)));
      camera.position.copy(controls.target).add(kbOff.setLength(len));
    }
    return true;
  }
  $('tourNext').onclick = function () { showTour(tourIdx + 1); };
  $('tourPrev').onclick = function () { showTour(tourIdx - 1); };
  $('tourExit').onclick = function () { endTour(); $('capKicker').textContent = '自由浏览'; $('capTitle').textContent = '拖动旋转，滚轮或双指缩放'; $('capText').textContent = '右侧面板可切换图层与视角；“数据与方法”说明每一层距离的来源。'; };

  // panel: bottom sheet on phones (open / closed), side panel on desktop (shown / collapsed)
  var mobileQ = matchMedia('(max-width:760px)');
  function closePanelMobile() { if (mobileQ.matches) { $('panel').classList.remove('open'); $('panelToggle').setAttribute('aria-expanded', 'false'); } }
  $('panelToggle').onclick = function () {
    var o = mobileQ.matches ? $('panel').classList.toggle('open') : !document.body.classList.toggle('pcol');
    this.setAttribute('aria-expanded', String(o));
  };
  $('panelClose').onclick = function () {
    if (mobileQ.matches) $('panel').classList.remove('open'); else document.body.classList.add('pcol');
    $('panelToggle').setAttribute('aria-expanded', 'false'); $('panelToggle').focus();
  };
  $('capMin').onclick = function () {
    var m = $('caption').classList.toggle('min');
    this.textContent = m ? '+' : '–'; this.setAttribute('aria-label', m ? '展开说明' : '收起说明'); this.setAttribute('aria-expanded', String(!m));
  };
  $('aboutBtn').onclick = function () { $('about').showModal(); };
  $('infoBtn').onclick = function () { var on = document.body.classList.toggle('verbose'); this.setAttribute('aria-pressed', String(on)); };
  $('model').onchange = function () { if (!modelGroup) makeModel(); modelGroup.visible = this.checked; labels.forEach(function (l) { if (l.el.classList.contains('model')) l.el.style.display = modelGroup.visible ? '' : 'none'; }); dirty(); };
  $('rings').onchange = function () { ringGroup.visible = this.checked; labels.forEach(function (l) { if (l.el.classList.contains('ring')) l.el.style.display = ringGroup.visible ? '' : 'none'; }); dirty(); };
  $('sys').onchange = function () { st.sys = this.checked; allocate(); };
  $('lbls').onchange = function () { labelsEl.style.display = this.checked ? '' : 'none'; dirty(); };
  $('spin').onchange = function () { controls.autoRotate = this.checked; controls.autoRotateSpeed = 0.35; dirty(); };
  $('exposure').oninput = function () { applyGains(); };
  // display state: weighting (light / star counts), significance (0 = true proportions), colouring (intrinsic colour / distance method)
  var st = { lum: true, sig: 0, method: false, sys: true };
  function segInit(id, key, map) {
    var bs = document.querySelectorAll('#' + id + ' button');
    Array.prototype.forEach.call(bs, function (b) {
      b.onclick = function () { st[key] = map(b.dataset.v); syncUI(); applyGains(); };
    });
  }
  segInit('segW', 'lum', function (v) { return v === 'lum'; });
  segInit('segC', 'method', function (v) { return v === 'method'; });
  $('sig').oninput = function () { st.sig = +this.value; syncUI(); applyGains(); };
  // significance t in [0, 1]: tracer gain 1000^t (globular clusters: its square root), ordinary stars dimmed by 10^-t,
  // and from t ~ 0.35 on the 1/d^2 dimming is progressively undone (t = 1: a distribution map)
  function sigGain(L) { var t = st.sig; return (L.emph || 1) * (L.tracer ? Math.pow(1000, t * L.tracer) : Math.pow(10, -t)); }
  function sigFlat() { var t = Math.min(1, Math.max(0, (st.sig - 0.35) / 0.65)); return t * t * (3 - 2 * t); }
  function syncUI() {
    document.querySelectorAll('#segW button').forEach(function (b) { var on = (b.dataset.v === 'lum') === st.lum; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    document.querySelectorAll('#segC button').forEach(function (b) { var on = (b.dataset.v === 'method') === st.method; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    var G = Math.round(Math.pow(1000, st.sig));
    $('sig').value = st.sig; $('sigVal').textContent = '×' + G;
    LAYERS.forEach(function (L) {
      if (!L.swEl) return;
      var cs = (L.methods || []).map(function (m) { return METHOD[m].color; });
      L.swEl.style.background = st.method ? (cs.length > 1 ? 'linear-gradient(90deg,' + cs.join(',') + ')' : cs[0]) : L.tint ? L.hr : GRAD;
      L.swEl.style.color = st.method ? cs[0] : L.tint ? L.hr : '#ffd7a8';
    });
    var used = {}; PARTS.forEach(function (P) { used[P.method] = 1; });
    $('modeHint').innerHTML = (st.lum
      ? '每个点的亮度 = 它代表的星数 × 光度，相当于用眼睛（相机）看：光主要来自少数明亮的大质量星与巨星。'
      : '每个点的亮度只取决于它代表的星数，相当于恒星普查：数量最多的是暗弱的主序星与 M 矮星。') +
      ' 近处的视差样本一点约代表 67 颗星，更远的 GSP-Phot 样本约 333 颗，热 O、B 星、白矮星与变星一点即一颗。' +
      (st.sig > 0 ? ' 显著度 ×' + G + '：变星放大 ' + G + ' 倍、球状星团 ' + Math.round(5 * Math.pow(G, 0.8)) + ' 倍，普通恒星调暗到 ' + Math.round(100 * Math.pow(10, -st.sig)) + '%' +
        (sigFlat() > 0.01 ? '，并' + (sigFlat() > 0.99 ? '完全' : '逐渐') + '变成分布图：每颗变星一样亮，不分远近与光度。' : '。') : ' 显著度 ×1：真实比例（只有球状星团为便于辨认加亮了 5 倍）。') +
      '';
    $('mleg').innerHTML = st.method ? Object.keys(METHOD).filter(function (m) { return used[m]; }).map(function (m) { return '<i style="color:' + METHOD[m].color + '">● ' + METHOD[m].name + '</i>'; }).join('') : '';
  }
  var budgetSel = $('budget');
  budgetSel.value = isMobile ? '800000' : '1600000';
  budgetSel.onchange = function () { allocate(); };

  // ---------------- budget & gains ----------------
  var MAN = null;
  function allocate() {
    // the budget goes to the visible layers only; the small Cepheid layer is always complete,
    // rarer layers keep a larger share (L.share) of the rest; within a layer every part gets the same fraction
    var B = +budgetSel.value;
    PARTS.forEach(function (P) { P.target = 0; });
    var cep = byId.cep, nc = 0;
    if (cep.on) cep.parts.forEach(function (P) { P.target = P.count; nc += P.count; });
    var rest = Math.max(0, B - nc), ps = PARTS.filter(function (P) { return P.L.on && P.L !== cep && active(P); });
    var want = function (P, f) { return Math.min(P.count, Math.round(P.count * f * (P.L.share || 1))); };
    var sum = function (f) { return ps.reduce(function (s, P) { return s + want(P, f); }, 0); };
    var lo = 0, hi = 1;
    if (sum(1) <= rest) lo = 1; else for (var k = 0; k < 40; k++) { var mid = (lo + hi) / 2; if (sum(mid) > rest) hi = mid; else lo = mid; }
    ps.forEach(function (P) { P.target = want(P, lo); });
    if (MAN) { pump(); updateDraw(); }
  }
  var K0 = 9e-4, LREF = 1;
  function applyGains() {
    var ex = Math.pow(2, +$('exposure').value), fl = sigFlat();
    PARTS.forEach(function (P) {
      var u = P.mat.uniforms;
      u.uK.value = ex * K0 * perPoint(P) * sigGain(P.L) * (st.lum ? 1 / LREF : 1) * (HDR ? 1 : 0.3);
      u.uKm.value = ex * mapB(P) * (HDR ? 1 : 0.3);
      u.uLum.value = st.lum ? 1 : 0; u.uColMode.value = st.method || P.L.tint ? 1 : 0; u.uFlat.value = fl;
    });
    dirty();
  }
  // brightness of one point in the distribution map: tracers stand out star by star, ordinary stars (and Magellanic members)
  // form a faint backdrop proportional to the stars each point represents
  var MAP_TR = 0.2, MAP_ORD = 0.002;
  function mapB(P) { return P.L.tracer ? MAP_TR * perPoint(P) : MAP_ORD * perPoint(P) / 67; }
  // members of clusters and dwarf galaxies exist twice: as measured ("raw") and at their system's distance ("sys")
  function active(P) { return !P.alt || (P.alt === 'sys') === st.sys; }
  function perPoint(P) { return P.w * (P.count / Math.max(1, P.drawn || P.count)); }

  // ---------------- data loading ----------------
  // Every part starts with a small chunk, so the first round of requests paints the whole sky quickly;
  // later chunks are requested only up to each part's share of the point budget.
  var queue = [], inflight = 0, MAXF = 6, bytesTotal = 0, bytesDone = 0, ptsDone = 0, doneTimer = 0;
  function pump() {
    var need = [];
    PARTS.forEach(function (P) {
      var acc = 0;
      P.files.forEach(function (f, i) { if (acc < P.target && !P.req[i]) need.push({ P: P, i: i, k: acc / Math.max(1, P.target) }); acc += f[1]; });
    });
    need.sort(function (a, b) { return a.k - b.k; });   // breadth first: every part's next slice before anyone's later ones
    need.forEach(function (n) { n.P.req[n.i] = true; queue.push(n); bytesTotal += n.P.files[n.i][1] * 8; });
    while (inflight < MAXF && queue.length) load(queue.shift());
    progress();
  }
  function load(n) {
    inflight++;
    fetch(DATA + n.P.files[n.i][0] + '?v=' + VER).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(function (buf) {
      addChunk(n.P, n.i, buf); bytesDone += buf.byteLength; ptsDone += buf.byteLength / 8;
    }).catch(function (e) { console.error('chunk', n.P.files[n.i][0], e); n.P.req[n.i] = false; bytesTotal -= n.P.files[n.i][1] * 8; })
      .then(function () { inflight--; if (queue.length) load(queue.shift()); progress(); });
  }
  function addChunk(P, i, buf) {
    var n = buf.byteLength / 8, src16 = new Int16Array(buf), src8 = new Uint8Array(buf);
    var qp = new Int16Array(n * 3), cm = new Uint8Array(n * 2);
    for (var k = 0, s = 0; k < n; k++, s += 4) { qp[k * 3] = src16[s]; qp[k * 3 + 1] = src16[s + 1]; qp[k * 3 + 2] = src16[s + 2]; cm[k * 2] = src8[s * 2 + 6]; cm[k * 2 + 1] = src8[s * 2 + 7]; }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(qp, 3, true));
    g.setAttribute('cm', new THREE.BufferAttribute(cm, 2, true));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    var pts = new THREE.Points(g, P.mat); pts.frustumCulled = false;
    P.chunks[i] = pts; P.L.group.add(pts);
    drawSoon();
  }
  var drawPending = false;   // coalesce bursts of arriving chunks into one update per frame
  function drawSoon() { if (!drawPending) { drawPending = true; requestAnimationFrame(function () { drawPending = false; updateDraw(); }); } }
  function updateDraw() {
    var shown = 0;
    PARTS.forEach(function (P) {
      var acc = 0, drawn = 0;
      P.files.forEach(function (f, i) {
        var c = P.chunks[i], want = Math.max(0, Math.min(f[1], P.target - acc));
        if (c) { c.geometry.setDrawRange(0, want); c.visible = want > 0; drawn += want; }
        acc += f[1];
      });
      P.drawn = drawn;
    });
    LAYERS.forEach(function (L) {
      var d = 0; L.parts.forEach(function (P) { d += P.drawn; }); L.drawn = d; shown += L.on ? d : 0;
      var ct = $('ct_' + L.id); if (ct) ct.textContent = fmt(d) + (d < L.count ? ' / ' + fmt(L.count) : '');
    });
    $('nshown').textContent = shown.toLocaleString('zh-CN');
    syncUI(); applyGains();
  }
  function progress() {
    var p = bytesTotal ? bytesDone / bytesTotal : 0, bar = $('progress').firstChild, busy = inflight > 0 || queue.length > 0;
    bar.style.width = (p * 100).toFixed(1) + '%'; bar.style.opacity = busy ? 1 : 0;
    var mb = function (b) { return (b / 1048576).toFixed(1); }, li = $('loadInfo');
    clearTimeout(doneTimer);
    if (busy) { li.textContent = '正在载入 ' + mb(bytesDone) + ' / ' + mb(bytesTotal) + ' MB · 已到 ' + fmt(ptsDone) + '颗星'; li.classList.add('on'); }
    else if (bytesTotal) { li.textContent = '已载入 ' + mb(bytesDone) + ' MB'; doneTimer = setTimeout(function () { li.classList.remove('on'); }, 2500); }
  }

  // ---------------- camera animation ----------------
  var tween = null;
  // every view carries the significance and exposure that suit it (see the captions)
  function look(v) { st.sig = v.s || 0; $('exposure').value = v.ex || 0; syncUI(); applyGains(); }
  function goView(k) {
    var v = V[k]; if (!v) return;
    look(v);
    var t1 = new THREE.Vector3().fromArray(v.t), c1 = t1.clone().add(new THREE.Vector3().fromArray(v.c).multiplyScalar(fitK()));
    tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: t1, c1: c1, s: performance.now(), d: 2200 };
    dirty();
  }
  function fitK() { var a = innerWidth / innerHeight; return a < 1.2 ? Math.pow(1.2 / a, 0.75) : 1; } // pull back on portrait screens
  function stepTween(now) {
    if (!tween) return false;
    var u = Math.min(1, (now - tween.s) / tween.d), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    // interpolate in log-distance so long zooms feel even
    var r0 = tween.c0.distanceTo(tween.t0), r1 = tween.c1.distanceTo(tween.t1);
    var tg = tween.t0.clone().lerp(tween.t1, e);
    var d0 = tween.c0.clone().sub(tween.t0).normalize(), d1 = tween.c1.clone().sub(tween.t1).normalize();
    var dir = d0.lerp(d1, e); if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0); dir.normalize();
    var r = Math.exp(Math.log(r0) + (Math.log(r1) - Math.log(r0)) * e);
    controls.target.copy(tg); camera.position.copy(tg).add(dir.multiplyScalar(r));
    if (u >= 1) tween = null;
    return true;
  }

  // ---------------- render loop (on demand) ----------------
  var needs = true; function dirty() { needs = true; }
  controls.addEventListener('change', dirty);
  controls.addEventListener('start', function () { tween = null; });
  var tmp = new THREE.Vector3();
  function resize() {
    var w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (rt) rt.setSize(Math.round(w * DPR), Math.round(h * DPR));
    var px = h * DPR / (2 * Math.tan(camera.fov * Math.PI / 360));
    PARTS.forEach(function (P) { var u = P.mat.uniforms; u.uPx.value = px; u.uMinPx.value = (P.L.minPx || 1.35) * DPR; u.uMaxPx.value = P.L.maxPx * DPR; });
    dirty();
  }
  addEventListener('resize', resize);
  function placeLabels() {
    if (labelsEl.style.display === 'none') return;
    var w = innerWidth, h = innerHeight, dist = camera.position.distanceTo(controls.target);
    for (var i = 0; i < labels.length; i++) {
      var l = labels[i]; tmp.copy(l.p).project(camera);
      var on = tmp.z < 1 && tmp.z > -1 && Math.abs(tmp.x) < 1.05 && Math.abs(tmp.y) < 1.05 && dist >= l.near && dist <= l.far;
      if (on) { l.el.style.transform = 'translate(' + ((tmp.x + 1) / 2 * w).toFixed(1) + 'px,' + ((1 - tmp.y) / 2 * h).toFixed(1) + 'px) translateY(-50%)'; }
      if (on !== l.vis) { l.el.style.opacity = on ? 1 : 0; l.vis = on; }
    }
  }
  function frame(now) {
    requestAnimationFrame(frame);
    var moving = stepTween(now) | keyMove(now);
    var ch = controls.update();
    if (!(needs || moving || ch || controls.autoRotate)) return;
    needs = false;
    if (rt) { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, camera); renderer.setRenderTarget(null); renderer.render(post, postCam); }
    else renderer.render(scene, camera);
    placeLabels();
  }

  // ---------------- boot ----------------
  if (!renderer.capabilities.isWebGL2 && !renderer.getContext()) { $('capTitle').textContent = '此浏览器不支持 WebGL'; return; }
  fetch(DATA + 'manifest.json?v=' + VER).then(function (r) { return r.json(); }).then(function (M) {
    MAN = M;
    LAYERS.forEach(function (L) {
      var m = M.layers[L.id]; if (!m) return;
      m.parts.forEach(function (p) {
        // sparse (heavily weighted) samples get larger points so that they read as a similar surface density
        var P = { L: L, w: p.w, method: p.method, count: p.count, files: p.files, lo: p.lo, hi: p.hi, lmean: p.lmean,
          size: L.size * (p.w > 100 ? 2.2 : 1), chunks: [], req: [], target: 0, drawn: 0 };
        P.alt = p.alt; P.mat = makeMat(P); L.parts.push(P); if (P.alt !== 'raw') L.count += P.count; PARTS.push(P);
      });
    });
    // reference luminosity: mean light per star of the ordinary-star layers, so both weightings start at a similar exposure
    var sw_ = 0, sl_ = 0; PARTS.forEach(function (P) { if (POPS.indexOf(P.L.id) >= 0) { sw_ += P.w * P.count; sl_ += P.w * P.count * P.lmean; } });
    LREF = sw_ ? sl_ / sw_ : 1;
    defineViews(M); buildUI(M); syncUI();
    addLabel('太阳', M.sun, 'sun', 0, 400);
    addLabel('银心 · 人马座 A*', [0, 0, 0], 'big', 2, 400);
    addLabel('大麦哲伦云', M.places.lmc, 'big', 8, 1000);
    addLabel('人马座星流', [36, 38, 6], '', 40, 1000);
    var DW = { Sculptor: '玉夫座矮星系', Fornax: '天炉座矮星系', Draco: '天龙座矮星系', 'Ursa Minor': '小熊座矮星系', Carina: '船底座矮星系', Sextans: '六分仪座矮星系', 'Bootes I': '牧夫座矮星系 I' };
    (M.dwarfs || []).forEach(function (d) { if (DW[d[0]] && d[4] >= 50) addLabel(DW[d[0]], [d[1], d[2], d[3]], '', 30, 1000); });
    addLabel('小麦哲伦云', M.places.smc, 'big', 8, 1000);
    addLabel('猎户座星协', M.places.orion, '', 0, 9);
    addLabel('船底座星云', M.places.carina, '', 0, 14);
    addLabel('天鹅座 OB 星协', M.places.cygnus, '', 0, 14);
    addLabel('天蝎–半人马星协', M.places.scocen, '', 0, 4);
    (M.gc_catalogue || []).forEach(function (g) { if (GC_NAMES[g[0]]) addLabel(GC_NAMES[g[0]], [g[1], g[2], g[3]], '', 3, 75); });
    [8.122, 16, 30].forEach(function (R) { addLabel(R === 8.122 ? '太阳轨道 8.1 kpc' : R + ' kpc', [-R * Math.cos(0.5), 0, R * Math.sin(0.5)], 'ring', 5, 500); });
    resize(); allocate();
    var start = (location.hash || '').slice(1);
    if (V[start]) { var v = V[start]; controls.target.fromArray(v.t); camera.position.fromArray(v.t).add(new THREE.Vector3().fromArray(v.c).multiplyScalar(fitK())); look(v); setCaptionForView(start); }
    else {
      controls.target.fromArray(V.overview.t); camera.position.fromArray(V.overview.t).add(new THREE.Vector3().fromArray(sph(260, 70, 230)));
      goView('overview'); markView('overview');
      $('capKicker').textContent = 'Gaia DR4'; $('capTitle').textContent = '银河与它的邻居';
      $('capText').textContent = '每个光点都是 Gaia DR4 中的一颗真实恒星，按真实的星数、光度与颜色显示。稀少的变星是远处结构的示踪者，开场把“显著度”调到 ×63 让它们显形（面板里可调回 ×1 的真实比例）。拖动旋转、滚轮或双指缩放；点“开始导览”看七个看点。';
    }
    requestAnimationFrame(frame);
  }).catch(function (e) { console.error(e); $('capTitle').textContent = '数据载入失败'; $('capText').textContent = String(e); });
})();
