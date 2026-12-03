/* Gaia DR4 · 三维银河
 * Layers of 8-byte records (int16 x3 position in the layer bbox, uint8 colour code, uint8 brightness code),
 * stored in random order: any prefix is a uniform random subsample, so chunks stream in progressively
 * and the point budget is simply a draw range.  Units: kpc, Galactocentric; three.js y = north Galactic pole.
 */
(function () {
  'use strict';
  // bump VER (here and in index.html) whenever app.js, style.css or data/ change: GitHub Pages lets browsers cache
  // files for 10 minutes, and an old app.js or old data chunks mixed with new files break the page
  var VER = '20261203h';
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
    pl: { name: '周光关系', color: '#ffc24a' }, hip: { name: '依巴谷视差', color: '#7fb8ff' }, cluster: { name: '星团距离', color: '#ff8fb8' }, geometry: { name: '几何模型', color: '#c8a2ff' }
  };
  // tracer: exponent of the significance gain (1 = full gain); hr: swatch colour of the layer's region on the HR legend
  var LAYERS = [
    { id: 'br', name: '肉眼亮星', hr: '#fff6e8', size: 0.012, maxPx: 6, share: 1, star: true,
      desc: '地球夜空中比 7 等亮的全部恒星（约两万颗，每点一颗）：Gaia DR4 视差，过亮或缺测的用依巴谷星表补齐。保留<b>观测到的</b>颜色与亮度（不扣除消光），从太阳看出去就是真实的星空；其余各层不再重复收录它们。' },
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
    { id: 'gc', name: '球状星团成员', hr: '#ff8fb8', tracer: 0.8, emph: 5, size: 0.012, maxPx: 5, minPx: 3, share: 2,
      desc: '149 个球状星团中按自行挑出的成员星，放在星团的已知距离上；消光按 Harris 星表改正。为了好找，画成加大、加亮 5 倍的点（“肉眼”模式下按真实亮度）；“按测距方法”着色时为粉色。' },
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
        '  vec3 o = h * m + vec3(0.5) * max(m - 0.86, 0.0);',
        '  o = pow(o, vec3(1.0 / 1.12)) + vec3(0.012, 0.016, 0.03);',
        '  gl_FragColor = vec4(o, 1.0);',
        '}'].join('\n')
    })));
  }
  var camera = new THREE.PerspectiveCamera(50, 1, 0.0002, 3000);   // near plane 0.2 pc: alpha Centauri is 1.3 pc away
  camera.rotation.order = 'YXZ';   // yaw about the Galactic pole, then pitch: no roll in fly mode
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
    'uniform float uFlat; uniform float uKm; uniform float uEye; uniform float uWt; uniform float uMlim; uniform float uDiff; uniform float uSharp;',
    'uniform float uColMode; uniform vec3 uColor; uniform sampler2D uRamp;',
    'varying vec3 vCol; varying float vA; varying float vS; varying float vK;',
    'void main(){',
    '  vS = 0.0;',
    '  vec3 p = uLo + (position * 0.5 + 0.5) * uSpan;',
    '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float M = 16.0 - cm.y * 26.0;',
    '  float px, a;',
    '  if (uEye > 0.5) {',
    // naked eye: the apparent magnitude of the point's light seen from the camera, relative to the limiting magnitude uMlim.
    // Every star is a point of fixed size whatever its distance (it is never resolved); brighter stars get a slightly larger image,
    // and the logarithm-like tone curve (asinh, see the post-processing pass) compresses brightness the way the eye and a photograph do:
    // a star at the limit is barely visible, a first-magnitude star bright, Sirius dazzling. Light of stars below the limit still adds up
    // into the diffuse glow of the Milky Way. A point standing for many sampled stars (uWt > 1) is never one star: its light is spread
    // over a soft disc.
    '    float lf = uWt * pow(10.0, -0.4 * (M + 5.0 * log(max(length(mv.xyz), 1e-6) * 100.0) / 2.302585 - uMlim));',
    '    float I;',
    '    I = lf;',
    '    if (uWt < 1.5) {',   // a star: sharp core, and a soft halo that grows with brightness
    '      px = uMinPx * clamp(pow(max(I, 1.0), 0.25), 1.0, 7.0); vS = clamp((px / uMinPx - 1.0) / 2.0, 0.0, 1.0);',
    '      a = uK * I * (uMinPx * uMinPx) / (px * px);',
    '    } else {',           // a point standing for many fainter stars; the eye is far more sensitive to their summed glow than to one of them (uDiff)
    // drawn as small sharp dots (a soft disc reads as fog): where they are dense they add up to the Milky Way's glow
    '      I *= uDiff; px = uMinPx * clamp(sqrt(I / 0.25), 1.0, 2.2);',
    '      a = uK * I * (uMinPx * uMinPx) / (px * px) * smoothstep(0.08, 0.4, length(mv.xyz));',   // the nearest cells would only add a uniform veil
    '    }',
    '  } else {',
    '    float L = mix(1.0, pow(10.0, -0.4 * (M - 4.67)), uLum);',
    '    float px0 = uSize * uPx / max(-mv.z, 1e-4);',
    '    px = clamp(px0, uMinPx * (1.0 + 0.5 * uFlat), uMaxPx);',   // slightly larger dots in the distribution map: reads as density
    '    a = uK * L * (px0 * px0) / (px * px) * (1e-4 / (uSize * uSize));',
    '  }',
    // high significance blends (geometrically) towards a distribution map: every point of a part gets the same brightness uKm,
    // whatever its distance or luminosity, so sparse far structures read as clearly as near ones
    '  if (uFlat > 0.0) a = exp(mix(log(max(a, 1e-12)), log(uKm), uFlat));',
    '  gl_PointSize = px;',
    // sharpness: the profile of a dot, from a soft Gaussian (uSharp 0) to a point-like core (1). Its core never gets narrower than
    // about a pixel (no flicker), and the brightness is rescaled so that the dot keeps its total light.
    '  vK = max(3.2, min(mix(3.2, 40.0, uSharp), px * px / 1.4));',
    '  a *= mix(vK / 3.2, 1.0, uFlat) * (1.0 + 0.7 * vS);',   // not in the distribution map, where every dot has the same peak
    '  vA = min(a, uCap);',
    '  vCol = uColMode > 0.5 ? uColor : texture2D(uRamp, vec2(cm.x, 0.5)).rgb;',
    '  if (mv.z > -1e-4) vA = 0.0;',
    '}'].join('\n');
  var FS = [
    'varying vec3 vCol; varying float vA; varying float vS; varying float vK;',
    'void main(){',
    '  vec2 d = gl_PointCoord - 0.5; float r2 = dot(d, d) * 4.0;',
    '  if (r2 > 1.0 || vA < 1e-6) discard;',
    '  float g = exp(-r2 * vK) + 0.22 * vS * exp(-r2 * 3.0);',   // core, and a soft halo around the brightest stars
    '  gl_FragColor = vec4(vCol * vA * g, 1.0);',
    '}'].join('\n');

  function makeMat(P) {
    return new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: {
        uLo: { value: new THREE.Vector3().fromArray(P.lo) }, uSpan: { value: new THREE.Vector3(P.hi[0] - P.lo[0], P.hi[1] - P.lo[1], P.hi[2] - P.lo[2]) },
        uSize: { value: P.size }, uK: { value: 0 }, uLum: { value: 1 }, uFlat: { value: 0 }, uKm: { value: 0 }, uEye: { value: 0 }, uWt: { value: 1 }, uMlim: { value: 6.5 }, uDiff: { value: 5 }, uSharp: { value: 0.8 },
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

  // ---------------- nebulae (true-colour mode only): soft pink sketches of a few well-known H II regions, not Gaia data ----------------
  // size = rough diameter in kpc; the glow fades when the camera gets inside, so flying through one does not paint the screen pink
  var nebGroup = new THREE.Group(), nebs = []; nebGroup.renderOrder = -1; scene.add(nebGroup);
  function nebTexture(seed) {
    var N = 128, cv = document.createElement('canvas'); cv.width = cv.height = N; var g = cv.getContext('2d');
    var r = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (var i = 0; i < 9; i++) {   // a few overlapping soft blobs: irregular, cloud-like
      var x = N / 2 + (r() - 0.5) * N * 0.36, y = N / 2 + (r() - 0.5) * N * 0.36, R = N * (0.16 + r() * 0.2);
      var gr = g.createRadialGradient(x, y, 0, x, y, R); gr.addColorStop(0, 'rgba(255,255,255,' + (0.25 + r() * 0.25).toFixed(2) + ')'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, N, N);
    }
    var t = new THREE.CanvasTexture(cv); return t;
  }
  function makeNebulae(list) {
    (list || []).forEach(function (n, i) {
      var m = new THREE.SpriteMaterial({ map: nebTexture(1000 + i * 7919), color: 0xff8fb4, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        depthTest: false, depthWrite: false, rotation: i * 1.7 });
      var sp = new THREE.Sprite(m); sp.position.set(n[1], n[2], n[3]); sp.scale.setScalar(n[4] * 1.6); nebGroup.add(sp);
      nebs.push({ s: sp, r: n[4] / 2, o: HDR ? 0.22 : 0.3 });
      addLabel(n[0], [n[1], n[2], n[3]], 'neb', 0, 1e9, Math.max(0.03, n[4] * 2.5), { pr: 5.5, home: 0.6, obj: Math.max(0.15, n[4] * 8) });
    });
  }
  function nebOn() { return !st.method && $('neb').checked; }
  function nebFade() {   // fade each glow out as the camera gets inside it
    nebGroup.visible = nebOn(); if (!nebGroup.visible) return;
    nebs.forEach(function (n) { var d = camera.position.distanceTo(n.s.position), t = Math.min(1, Math.max(0, (d - n.r) / (2 * n.r))); n.s.material.opacity = n.o * t * t * (3 - 2 * t); });
  }

  // ---------------- labels ----------------
  // One scheduler for all labels (placeLabels): a label is a candidate when its rule allows it and it is in view; candidates are then
  // taken by priority (pr, plus a bonus for those already shown, so labels do not flicker), skipping any that would overlap one
  // already placed, up to a maximum number on screen. Rules: near / far bound the zoom distance (沙盘) or the distance to the label (漫游);
  // labels of single stars, nebulae and clusters (home / obj) appear only near the Sun (within `home` kpc) or near the object (`obj` kpc).
  var labelsEl = $('labels'), labels = [];
  // go: viewing distance (kpc) when the label is clicked or tapped -> fly there
  var PR = { sun: 10, big: 9, ring: 2, model: 3 };
  function addLabel(text, pos, cls, near, far, go, o) {
    o = o || {};
    var el = document.createElement('div'); el.className = 'lb ' + (cls || ''); el.textContent = text; labelsEl.appendChild(el);
    var l = { el: el, p: new THREE.Vector3().fromArray(pos), near: near || 0, far: far || 1e9, vis: null, go: go || 0,
      pr: o.pr || PR[cls] || 4, home: o.home || 0, obj: o.obj || 0, neb: cls === 'neb', kind: cls || '' };
    if (go) {
      el.classList.add('go'); el.title = '飞到' + text; el.setAttribute('role', 'button');
      el.addEventListener('click', function (e) { e.stopPropagation(); goTo(l.p, l.go); });
    }
    labels.push(l);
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
        return d.multiplyScalar(36).add(side.multiplyScalar(14)).toArray(); })() },
      // fly view: the camera sits on the Sun (t + c) looking towards the Galactic centre, in 漫游 mode
      sky: { name: '从太阳看星空', fly: true, eye: true, t: [sun[0] + 1, sun[1], sun[2]], c: [-1, 0, 0], s: 0, ex: 0 }
    };
  }
  // s = significance of the step (0 = true proportions; see applyGains), L = layers shown (null = all)
  var TOUR = [
    { v: 'overview', k: '1 / 8 · 全景', t: '银河与它的邻居', L: null, x: '每个光点都是 Gaia DR4 中的一颗真实恒星，颜色是恒星本身的颜色。中央的亮斑是太阳周围几千秒差距内能逐颗测出距离的恒星，只是银河系的一角。更远处靠稀少的变星示踪：这一站把“显著度”调到 ×63，让它们勾出核球、恒星晕和右下方远处的大、小麦哲伦云。' },
    { v: 'sun', k: '2 / 8 · 视差', t: '视差能看多远', L: POPS.concat(['br']), x: 'Gaia 的核心本领是测视差：地球绕太阳公转时，近处恒星相对遥远背景来回摆动。DR4 能逐颗定位到约 4 千秒差距（更远处用 BP/RP 光谱推算的 GSP-Phot 距离）。星海中的暗带与空洞是星际尘埃挡住了视线。面板里的小赫罗图标出了五类恒星，点击即可单独开关。' },
    { v: 'arms', k: '3 / 8 · 旋臂', t: '年轻大质量星标出旋臂', L: ['ob'], x: '从银河北极俯视太阳周围。蓝白色的亮星是表面温度超过一万五千度的 O、B 型星，比太阳亮数千到数十万倍，诞生不过几千万年，仍聚在一个个星协里，连成几段弧：太阳所在的猎户臂、靠银心一侧的人马臂（船底座方向）。指向太阳的放射状条纹来自距离误差。这一站只显示 O、B 型星：按光度看，太阳附近的光其实主要来自红巨星，旋臂反而不显眼。' },
    { v: 'edge', k: '4 / 8 · 翘曲', t: '银盘并不平', L: ['cep', 'ob'], x: '侧过来看，造父变星勾出的银盘在外侧向上、向下翘起，像一顶宽檐帽。这是 Gaia 时代被清楚测出的“银盘翘曲”。造父变星的周期告诉我们它的真实亮度，和看起来的亮度一比就得到距离，精度约 3%。它们极其稀少，这一站把显著度调到 ×126。' },
    { v: 'bulge', k: '5 / 8 · 核球', t: '银心周围的老年恒星', L: ['rr'], x: 'RR 天琴变星都超过一百亿岁，是黄白色的脉动星。它们在银心周围聚成一团核球，在银盘方向被尘埃挡住了一条带。银心本身（十字处）离太阳约 8.1 千秒差距。（显著度 ×63）' },
    { v: 'halo', k: '6 / 8 · 晕', t: '恒星晕与人马座星流', L: ['rr', 'gc'], x: '把视野拉远，顺着银河系旋转的方向看过去。老年恒星组成包裹银河的“晕”，加亮的小团是球状星团。右上方那道弧是人马座星流：人马座矮星系（银盘右下方那一团，M54 是它的核心）正被银河潮汐撕碎，星星沿轨道拖出一个绕银河的大环。这一站显著度开到最大，画面变成分布图：每颗变星一样亮，不分远近。远处几个小亮点是玉夫座、天龙座等矮星系。' },
    { v: 'mc', k: '7 / 8 · 麦哲伦云', t: '大、小麦哲伦云', L: ['mc', 'rr', 'cep'], x: '五万秒差距外，单颗恒星的视差已与零无法区分；DR4 靠自行把上千万颗成员星挑出来，按倾斜圆盘（大麦云）与平均距离（小麦云）放置。混在其中的变星由周光关系各自定距（显著度 ×63）：它们勾出大麦云的倾斜和小麦云沿视线方向的纵深。' },
    { v: 'sky', k: '8 / 8 · 回到太阳', t: '从太阳看出去：全天的星空', L: null, spin: true, x: '回到出发点。现在你就站在太阳的位置，页面切换到了“漫游”模式与“肉眼”亮度：比 6.5 等亮的恒星（Gaia DR4 与依巴谷星表的全部亮星）画成星点，更暗的星汇成弥漫的光，大致就是晴朗无光害的夜空。Gaia 一边自转一边进动，约半年扫遍全天；DR4 汇集了 66 个月的观测，天上每个方向都有它测过的星。横贯视野的光带是从内部看到的银盘，也就是我们头顶的银河：朝银心（人马座）方向最亮，其间的暗带是尘埃；淡粉色的是几片著名星云的示意。转到银盘下方能看到大、小麦哲伦云。导览到此结束：拖动环顾，W 或摇杆向前飞，按 F 或右上角按钮回到沙盘。' }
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
    if (!!s.spin !== $('spin').checked) { $('spin').checked = !!s.spin; $('spin').onchange(); }
  }
  function endTour() {
    if (tourIdx < 0) return; tourIdx = -1; $('capNav').hidden = true;
    LAYERS.forEach(function (L) { setLayer(L, true); }); allocate();
  }
  $('tourStart').onclick = function () { showTour(0); };
  // ---------------- navigation: 沙盘 (orbit around a centre) and 漫游 (fly through the stars) ----------------
  // keyboard, both modes: F switch mode · 1-9 views · space auto-rotate · [ ] or PageUp/PageDown tour · Esc end tour
  //   沙盘: arrows / WASD orbit (Shift: pan) · + - / Q E zoom          漫游: WASD move · Q E down / up · arrows turn · Shift fast · + - speed
  // mouse: drag rotates (沙盘) or looks around (漫游, "grab the sky"); wheel zooms / glides; double-click centres on a point / turns to it
  // touch: one finger rotates / looks, two fingers pinch (zoom / glide forward-back) and pan; double-tap as double-click; joystick moves in 漫游
  // labels with a ◦ can be clicked or tapped to fly there
  var held = {};
  var MOVE = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1, KeyA: 1, KeyD: 1, KeyW: 1, KeyS: 1, KeyQ: 1, KeyE: 1, Equal: 1, Minus: 1, NumpadAdd: 1, NumpadSubtract: 1 };
  var SPEEDKEY = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1 };
  function typing(e) { var t = e.target; return t.closest && (t.closest('select,textarea,dialog,input[type=range]') || (t.matches('input') && !/checkbox|radio/.test(t.type))); }
  addEventListener('keydown', function (e) {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (nav.mode === 'fly' && SPEEDKEY[e.code]) { e.preventDefault(); speedStep(SPEEDKEY[e.code]); return; }
    if (MOVE[e.code]) { held[e.code] = true; held.shift = e.shiftKey; tween = null; lookTween = null; e.preventDefault(); dirty(); return; }
    if (e.key === 'Shift') { held.shift = true; return; }
    if (e.target.closest && e.target.closest('button,#hrd,a')) { if (e.key === ' ' || e.key === 'Enter') return; }
    var vk = Object.keys(V);
    if (/^Digit[1-9]$/.test(e.code) && vk[+e.code.slice(5) - 1]) { var k = vk[+e.code.slice(5) - 1]; endTour(); goView(k); setCaptionForView(k); history.replaceState(null, '', '#' + k); }
    else if (e.code === 'KeyF') { e.preventDefault(); setMode(nav.mode === 'fly' ? 'orbit' : 'fly'); }
    else if (e.code === 'Space') { e.preventDefault(); $('spin').checked = !$('spin').checked; $('spin').onchange(); }
    else if (e.key === ']' || e.key === 'PageDown') { e.preventDefault(); showTour(tourIdx < 0 ? 0 : tourIdx + 1); }
    else if (e.key === '[' || e.key === 'PageUp') { e.preventDefault(); if (tourIdx >= 0) showTour(tourIdx - 1); }
    else if (e.key === 'Escape' && tourIdx >= 0) $('tourExit').onclick();
  });
  addEventListener('keyup', function (e) { delete held[e.code]; held.shift = e.shiftKey; });
  addEventListener('blur', function () { held = {}; });
  var kbSph = new THREE.Spherical(), kbOff = new THREE.Vector3(), kbV = new THREE.Vector3();
  function keyMove(dt) {   // 沙盘
    var h = (held.ArrowLeft || held.KeyA ? 1 : 0) - (held.ArrowRight || held.KeyD ? 1 : 0);
    var v = (held.ArrowUp || held.KeyW ? 1 : 0) - (held.ArrowDown || held.KeyS ? 1 : 0);
    var z = (held.Equal || held.NumpadAdd || held.KeyE ? 1 : 0) - (held.Minus || held.NumpadSubtract || held.KeyQ ? 1 : 0);
    if (!h && !v && !z) return false;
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

  // ---- 漫游 ----
  // The speed follows the scale of the place: 0.4 x the distance to the nearest landmark (Sun, Galactic centre, Magellanic Clouds,
  // Sagittarius dwarf) per second, so one can drift among nearby stars and still cross the halo in seconds; + - doubles / halves it.
  var nav = { mode: 'orbit', yaw: 0, pitch: 0, vel: new THREE.Vector3(), lvl: 0, joy: [0, 0], touch: matchMedia('(pointer:coarse)').matches, hudT: 0 };
  var FOV = { orbit: 50, fly: 68 }, LANDMARKS = [], lookTween = null;
  var vF = new THREE.Vector3(), vR = new THREE.Vector3(), vD = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  function nearD(p) { var d = 1e9; for (var i = 0; i < LANDMARKS.length; i++) d = Math.min(d, p.distanceTo(LANDMARKS[i])); return d; }
  function flySpeed() { return Math.min(60, Math.max(0.03, 0.4 * nearD(camera.position))) * Math.pow(2, nav.lvl); }
  function focusR() { return Math.min(150, Math.max(0.3, 0.8 * nearD(camera.position))); }   // orbit radius when switching back to 沙盘
  function fwd(v) { return v.set(-Math.sin(nav.yaw) * Math.cos(nav.pitch), Math.sin(nav.pitch), -Math.cos(nav.yaw) * Math.cos(nav.pitch)); }
  function syncYawPitch() { camera.getWorldDirection(vF); nav.yaw = Math.atan2(-vF.x, -vF.z); nav.pitch = Math.asin(Math.max(-1, Math.min(1, vF.y))); }
  function setMode(m, quiet) {
    if (m !== nav.mode) {
      nav.mode = m;
      if (m === 'fly') { syncYawPitch(); nav.vel.set(0, 0, 0); controls.enabled = false; }
      else { lookTween = null; controls.target.copy(camera.position).add(fwd(vF).multiplyScalar(focusR())); controls.enabled = true; }
      dirty();
    }
    document.body.classList.toggle('fly', m === 'fly');
    document.body.classList.toggle('touch', nav.touch);
    Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) { var on = b.dataset.m === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    if (!quiet && tourIdx < 0) modeCaption();
    hud(); placeJoy();
  }
  function modeCaption() {
    var fly = nav.mode === 'fly', t = nav.touch;
    $('capKicker').textContent = fly ? '漫游模式' : '沙盘模式';
    $('capTitle').textContent = fly ? '在星海中飞行' : '围绕一个中心观察';
    $('capText').textContent = fly
      ? (t ? '左下角摇杆前后左右移动，单指拖动环顾四周，双指张开向前滑行、捏合后退；双击某处转向那里，点带圆圈的名称飞过去。速度随所在位置的尺度自动调整，右上角 − + 再整体减速、加速。'
           : '拖动鼠标环顾四周；W S 前进后退，A D 左右平移，Q E 下降上升，方向键转向，按住 Shift 加速，滚轮向前滑行一段。双击某处转向那里，点带圆圈的名称飞过去。速度随所在位置的尺度（离太阳、银心、麦哲伦云的远近）自动调整，+ − 再整体加减速。按 F 回到沙盘。')
      : (t ? '单指拖动旋转，双指开合缩放、双指拖动平移；双击某处把它设为中心并拉近，点带圆圈的名称飞过去。点右上角“漫游”可以在星海中飞行。'
           : '拖动旋转，滚轮缩放，右键或 Shift + 拖动平移；双击某处把它设为中心并拉近，点带圆圈的名称飞过去。键盘：方向键 / WASD 旋转，Shift + 方向键平移，Q E 或 + − 缩放。按 F 或点右上角“漫游”在星海中飞行。');
    markView(null);
  }
  function speedStep(d) { nav.lvl = Math.max(-5, Math.min(5, nav.lvl + d)); hud(); }
  function hud() {
    if (nav.mode !== 'fly') return;
    var f = Math.pow(2, nav.lvl), v = flySpeed(), p = camera.position;
    $('spd').textContent = '×' + (f >= 1 ? f : '1/' + (1 / f));
    $('spd').title = '当前速度约 ' + (v < 1 ? (v * 1000).toFixed(0) + ' pc' : v.toFixed(v < 10 ? 1 : 0) + ' kpc') + ' / 秒';
    var ds = p.distanceTo(LANDMARKS[0] || p), dc = p.length(), km = function (d) { return d < 1 ? (d * 1000).toFixed(0) + ' pc' : d.toFixed(d < 10 ? 1 : 0) + ' kpc'; };
    $('where').textContent = '距太阳 ' + km(ds) + ' · 距银心 ' + km(dc);
  }
  function flyUpdate(dt, now) {
    var act = false;
    if (tween) { if (now - nav.hudT > 150) { nav.hudT = now; hud(); } return true; }   // a camera flight (view, label) is under way
    if (lookTween) {
      var u = Math.min(1, (now - lookTween.s) / 700), e = 1 - Math.pow(1 - u, 3);
      nav.yaw = lookTween.y0 + (lookTween.y1 - lookTween.y0) * e; nav.pitch = lookTween.p0 + (lookTween.p1 - lookTween.p0) * e;
      if (u >= 1) lookTween = null; act = true;
    }
    var mx = (held.KeyD ? 1 : 0) - (held.KeyA ? 1 : 0) + nav.joy[0], my = (held.KeyE ? 1 : 0) - (held.KeyQ ? 1 : 0), mz = (held.KeyW ? 1 : 0) - (held.KeyS ? 1 : 0) - nav.joy[1];
    var ty = (held.ArrowLeft ? 1 : 0) - (held.ArrowRight ? 1 : 0), tp = (held.ArrowUp ? 1 : 0) - (held.ArrowDown ? 1 : 0);
    var input = mx || my || mz || ty || tp || drag.n;
    if (ty || tp) { nav.yaw += ty * 1.1 * dt; nav.pitch += tp * 0.9 * dt; act = true; }
    if ($('spin').checked && !input && !lookTween) { nav.yaw -= 0.035 * dt; act = true; }   // a slow sweep across the sky
    nav.pitch = Math.max(-1.55, Math.min(1.55, nav.pitch));
    var sp = flySpeed() * (held.shift ? 4 : 1);
    fwd(vF); vR.set(Math.cos(nav.yaw), 0, -Math.sin(nav.yaw));
    vD.set(0, 0, 0).addScaledVector(vF, mz).addScaledVector(vR, mx).addScaledVector(UP, my);
    if (vD.lengthSq() > 1) vD.normalize();
    nav.vel.lerp(vD.multiplyScalar(sp), 1 - Math.exp(-dt * 5));
    if (nav.vel.lengthSq() < sp * sp * 1e-6) nav.vel.set(0, 0, 0); else { camera.position.addScaledVector(nav.vel, dt); act = true; }
    camera.rotation.set(nav.pitch, nav.yaw, 0, 'YXZ');
    controls.target.copy(camera.position).addScaledVector(vF, focusR());
    if (act && now - nav.hudT > 150) { nav.hudT = now; hud(); }
    return act || !!input;
  }
  function glide(k) { nav.vel.addScaledVector(fwd(vF), flySpeed() * k); tween = null; dirty(); }   // a push that coasts to a stop

  // ---- pointer gestures ----
  var drag = { p: {}, n: 0, d0: 0, tap: null };
  var ray = new THREE.Vector3();
  function rayAt(x, y) { return ray.set(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1, 0.5).unproject(camera).sub(camera.position).normalize(); }
  function pinchD() { var k = Object.keys(drag.p), a = drag.p[k[0]], b = drag.p[k[1]]; return Math.hypot(a.x - b.x, a.y - b.y); }
  canvas.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'touch' && !nav.touch) { nav.touch = true; document.body.classList.add('touch'); placeJoy(); }
    if (e.pointerType !== 'mouse') drag.t0 = { x: e.clientX, y: e.clientY, s: performance.now() };
    if (nav.mode !== 'fly') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    drag.p[e.pointerId] = { x: e.clientX, y: e.clientY }; drag.n = Object.keys(drag.p).length;
    if (drag.n === 2) drag.d0 = pinchD();
    tween = null; lookTween = null; dirty();
  });
  canvas.addEventListener('pointermove', function (e) {
    var q = drag.p[e.pointerId]; if (!q || nav.mode !== 'fly') return;
    if (drag.n === 1) {
      var k = camera.fov * D2R / innerHeight;   // grab the sky: the point under the finger stays under it
      nav.yaw += (e.clientX - q.x) * k; nav.pitch += (e.clientY - q.y) * k;
    }
    q.x = e.clientX; q.y = e.clientY;
    if (drag.n === 2) { var d = pinchD(); if (drag.d0 > 0 && d > 0) glide(Math.log(d / drag.d0) * 10); drag.d0 = d; }
    dirty();
  });
  function up(e) {
    if (drag.t0 && e.pointerType !== 'mouse') {   // double tap (touch / pen): the same as a double click
      var t = drag.t0, now = performance.now();
      if (now - t.s < 300 && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 12) {
        if (drag.tap && now - drag.tap.s < 350 && Math.hypot(e.clientX - drag.tap.x, e.clientY - drag.tap.y) < 40) { drag.tap = null; drag.lastDbl = now; focusAt(e.clientX, e.clientY); }
        else drag.tap = { x: e.clientX, y: e.clientY, s: now };
      }
      drag.t0 = null;
    }
    if (drag.p[e.pointerId]) { delete drag.p[e.pointerId]; drag.n = Object.keys(drag.p).length; if (drag.n === 2) drag.d0 = pinchD(); }
  }
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('dblclick', function (e) { if (performance.now() - (drag.lastDbl || 0) > 800) focusAt(e.clientX, e.clientY); });
  canvas.addEventListener('wheel', function (e) {
    if (nav.mode !== 'fly') return;
    e.preventDefault();
    var dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    glide(-Math.max(-300, Math.min(300, dy)) / 100 * 1.6);
  }, { passive: false });
  // double click / tap: 沙盘 -> that point (at the current depth) becomes the centre and the camera moves in; 漫游 -> turn to it
  function focusAt(x, y) {
    rayAt(x, y);
    if (nav.mode === 'fly') {
      var y1 = Math.atan2(-ray.x, -ray.z), dy = y1 - nav.yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
      lookTween = { s: performance.now(), y0: nav.yaw, p0: nav.pitch, y1: nav.yaw + dy, p1: Math.asin(Math.max(-1, Math.min(1, ray.y))) };
    } else {
      var D = pickDepth(ray, 9) || camera.position.distanceTo(controls.target), t1 = camera.position.clone().addScaledVector(ray, D);
      tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: t1, c1: t1.clone().addScaledVector(ray, -Math.max(controls.minDistance, D * 0.55)), s: performance.now(), d: 900 };
    }
    dirty();
  }
  // depth of what lies under the cursor: the median distance of the drawn stars within `rpx` pixels of the ray
  // (median, so a click on a galaxy finds the galaxy and not a foreground star); 0 if there are none
  function pickDepth(dir, rpx) {
    var tan = rpx * 2 * Math.tan(camera.fov * D2R / 2) / innerHeight, t2 = tan * tan, c = camera.position, ds = [];
    PARTS.forEach(function (P) {
      if (!P.L.on || !active(P) || !P.drawn) return;
      var lo = P.lo, hi = P.hi, acc = 0;
      P.chunks.forEach(function (ch, i) {
        if (!ch || !ch.visible) return;
        var a = ch.geometry.attributes.position.array, n = Math.min(ch.geometry.drawRange.count, a.length / 3);
        for (var k = 0; k < n; k++) {
          var x = lo[0] + (a[k * 3] / 32767 * 0.5 + 0.5) * (hi[0] - lo[0]) - c.x, y = lo[1] + (a[k * 3 + 1] / 32767 * 0.5 + 0.5) * (hi[1] - lo[1]) - c.y,
            z = lo[2] + (a[k * 3 + 2] / 32767 * 0.5 + 0.5) * (hi[2] - lo[2]) - c.z, al = x * dir.x + y * dir.y + z * dir.z;
          if (al > 0.003 && x * x + y * y + z * z - al * al < t2 * al * al) ds.push(al);
        }
      });
    });
    if (ds.length < 3) return 0;
    ds.sort(function (a, b) { return a - b; });
    return ds[ds.length >> 1];
  }
  // click a label: fly to it, ending `R` kpc from it (or closer, if already closer) on the side we come from
  function goTo(p, R) {
    var dir = camera.position.clone().sub(p), d = dir.length();
    if (d < 1e-3) dir.copy(fwd(vF)).negate(); dir.normalize();
    var r1 = Math.max(0.05, Math.min(d, R));
    tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: p.clone(), c1: p.clone().addScaledVector(dir, r1), s: performance.now(), d: 2000 };
    lookTween = null; nav.vel.set(0, 0, 0); markView(null); dirty();
  }
  // joystick (touch, 漫游): drag the knob; the deflection sets the direction and the fraction of the speed
  var joy = $('joy'), joyId = null;
  function joyAt(e) {
    var r = joy.getBoundingClientRect(), R = r.width / 2, x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R, l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    nav.joy = [x, y]; joy.firstChild.style.transform = 'translate(' + (x * R * 0.6).toFixed(1) + 'px,' + (y * R * 0.6).toFixed(1) + 'px)'; dirty();
  }
  joy.addEventListener('pointerdown', function (e) { e.preventDefault(); joyId = e.pointerId; try { joy.setPointerCapture(e.pointerId); } catch (_) {} tween = null; joyAt(e); });
  joy.addEventListener('pointermove', function (e) { if (e.pointerId === joyId) joyAt(e); });
  function joyUp(e) { if (e.pointerId !== joyId) return; joyId = null; nav.joy = [0, 0]; joy.firstChild.style.transform = ''; }
  joy.addEventListener('pointerup', joyUp); joy.addEventListener('pointercancel', joyUp);
  function placeJoy() { joy.style.bottom = ($('caption').offsetHeight + 28) + 'px'; }
  if (window.ResizeObserver) new ResizeObserver(placeJoy).observe($('caption'));   // keep the joystick above the caption
  Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) { b.onclick = function () { setMode(b.dataset.m); }; });
  $('spdUp').onclick = function () { speedStep(1); };
  $('spdDn').onclick = function () { speedStep(-1); };
  $('tourNext').onclick = function () { showTour(tourIdx + 1); };
  $('tourPrev').onclick = function () { showTour(tourIdx - 1); };
  $('tourExit').onclick = function () { endTour(); modeCaption(); };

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
  // flat overlays in the Galactic plane (reference rings, disc sketch) collapse into a line when seen edge-on from inside the disc,
  // so they are hidden while flying close to the plane
  var edgeOn = false;
  function overlays() {
    if (!modelGroup && $('model').checked) makeModel();
    ringGroup.visible = $('rings').checked && !edgeOn;
    if (modelGroup) modelGroup.visible = $('model').checked && !edgeOn;
    labels.forEach(function (l) {
      if (l.el.classList.contains('ring')) l.el.style.display = ringGroup.visible ? '' : 'none';
      if (l.el.classList.contains('model')) l.el.style.display = modelGroup && modelGroup.visible ? '' : 'none';
    });
    dirty();
  }
  $('model').onchange = overlays;
  $('rings').onchange = overlays;
  $('sys').onchange = function () { st.sys = this.checked; allocate(); };
  $('neb').onchange = function () { dirty(); };
  $('lbls').onchange = function () { labelsEl.style.display = this.checked ? '' : 'none'; dirty(); };
  $('spin').onchange = function () { controls.autoRotate = this.checked; controls.autoRotateSpeed = 0.35; dirty(); };
  $('exposure').oninput = function () { syncUI(); applyGains(); };
  $('sharp').oninput = function () { syncUI(); applyGains(); };
  // display state: brightness (eye: as seen from the camera; lum: light; count: star counts), significance (0 = true proportions),
  // colouring (intrinsic colour / distance method)
  var st = { lum: true, eye: false, sig: 0, method: false, sys: true };
  function segInit(id, key, map) {
    var bs = document.querySelectorAll('#' + id + ' button');
    Array.prototype.forEach.call(bs, function (b) {
      b.onclick = function () { st[key] = map(b.dataset.v); syncUI(); applyGains(); };
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('#segW button'), function (b) {
    b.onclick = function () { st.eye = b.dataset.v === 'eye'; st.lum = b.dataset.v !== 'count'; syncUI(); applyGains(); };
  });
  segInit('segC', 'method', function (v) { return v === 'method'; });
  $('sig').oninput = function () { st.sig = +this.value; syncUI(); applyGains(); };
  // significance t in [0, 1]: tracer gain 1000^t (globular clusters: its square root), ordinary stars dimmed by 10^-t,
  // and from t ~ 0.35 on the 1/d^2 dimming is progressively undone (t = 1: a distribution map)
  function sigGain(L) { var t = st.sig; return (st.eye ? 1 : L.emph || 1) * (L.tracer ? Math.pow(1000, t * L.tracer) : Math.pow(10, -t)); }
  // naked-eye mode: the brightness slider sets the limiting magnitude (0 = 6.5, the naked eye under a dark sky)
  function mlim() { return 6.5 + 2.5 * +$('exposure').value; }
  function sigFlat() { var t = Math.min(1, Math.max(0, (st.sig - 0.35) / 0.65)); return t * t * (3 - 2 * t); }
  function syncUI() {
    var wm = st.eye ? 'eye' : st.lum ? 'lum' : 'count';
    document.querySelectorAll('#segW button').forEach(function (b) { var on = b.dataset.v === wm; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    var ev = +$('exposure').value;
    $('expVal').textContent = st.eye ? '极限 ' + mlim().toFixed(1) + ' 等' : '×' + Math.pow(2, ev).toFixed(ev < -1 ? 2 : 1);
    $('expVal').title = st.eye ? '能看到的最暗恒星的星等；6.5 等约为晴朗无光害夜空里肉眼的极限' : '曝光倍数';
    document.querySelectorAll('#segC button').forEach(function (b) { var on = (b.dataset.v === 'method') === st.method; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    var G = Math.round(Math.pow(1000, st.sig));
    var sh = +$('sharp').value; $('sharpVal').textContent = sh < 0.2 ? '柔和' : sh < 0.5 ? '适中' : sh < 0.85 ? '锐利' : '极锐';
    $('sig').value = st.sig; $('sigVal').textContent = '×' + G;
    LAYERS.forEach(function (L) {
      if (!L.swEl) return;
      var cs = (L.methods || []).map(function (m) { return METHOD[m].color; });
      L.swEl.style.background = st.method ? (cs.length > 1 ? 'linear-gradient(90deg,' + cs.join(',') + ')' : cs[0]) : GRAD;
      L.swEl.style.color = st.method ? cs[0] : '#ffd7a8';
    });
    var used = {}; PARTS.forEach(function (P) { used[P.method] = 1; });
    $('modeHint').innerHTML = (st.eye
      ? '肉眼：从当前位置看去的视亮度。恒星永远是点，不随距离变大；亮度按近似对数的曲线压缩，像眼睛和照片一样：极限星等的星刚好可见，一等星明亮，天狼星耀眼。更暗的星看不出单颗，它们的光累加成弥漫的银河。一个点代表多颗抽样星时，光摊成柔和的光斑。“亮度”滑块在这里调的是极限星等。'
      : st.lum
      ? '光度：每个点的亮度 = 它代表的星数 × 光度，按距离平方变暗，像长时间曝光的照片：光主要来自少数明亮的大质量星与巨星。'
      : '每个点的亮度只取决于它代表的星数，相当于恒星普查：数量最多的是暗弱的主序星与 M 矮星。') +
      ' 近处的视差样本一点约代表 67 颗星，更远的 GSP-Phot 样本约 333 颗；肉眼亮星、热 O、B 星、白矮星与变星一点即一颗。' +
      (st.sig > 0 ? ' 显著度 ×' + G + '：变星放大 ' + G + ' 倍、球状星团 ' + Math.round((st.eye ? 1 : 5) * Math.pow(G, 0.8)) + ' 倍，普通恒星调暗到 ' + Math.round(100 * Math.pow(10, -st.sig)) + '%' +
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
    var full = [byId.cep, byId.br], nc = 0;   // small layers that are always drawn complete
    full.forEach(function (L) { if (L.on) L.parts.forEach(function (P) { P.target = P.count; nc += P.count; }); });
    var rest = Math.max(0, B - nc), ps = PARTS.filter(function (P) { return P.L.on && full.indexOf(P.L) < 0 && active(P); });
    var want = function (P, f) { return Math.min(P.count, Math.round(P.count * f * (P.L.share || 1))); };
    var sum = function (f) { return ps.reduce(function (s, P) { return s + want(P, f); }, 0); };
    var lo = 0, hi = 1;
    if (sum(1) <= rest) lo = 1; else for (var k = 0; k < 40; k++) { var mid = (lo + hi) / 2; if (sum(mid) > rest) hi = mid; else lo = mid; }
    ps.forEach(function (P) { P.target = want(P, lo); });
    if (MAN) { pump(); updateDraw(); }
  }
  var K0 = 9e-4, KE = 0.05, LREF = 1;   // KE: brightness of a star at the limiting magnitude in naked-eye mode
  function applyGains() {
    var ex = Math.pow(2, +$('exposure').value), fl = sigFlat();
    PARTS.forEach(function (P) {
      var u = P.mat.uniforms;
      u.uK.value = st.eye ? KE * sigGain(P.L) * (HDR ? 1 : 0.5) : ex * K0 * perPoint(P) * sigGain(P.L) * (st.lum ? 1 / LREF : 1) * (HDR ? 1 : 0.3);
      u.uKm.value = (st.eye ? 1 : ex) * mapB(P) * (HDR ? 1 : 0.3);
      u.uEye.value = st.eye ? 1 : 0; u.uWt.value = perPoint(P); u.uMlim.value = mlim();
      u.uSharp.value = +$('sharp').value;
      u.uLum.value = st.lum ? 1 : 0; u.uColMode.value = st.method ? 1 : 0; u.uFlat.value = fl;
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
  function look(v) { st.sig = v.s || 0; $('exposure').value = v.ex || 0; st.eye = !!v.eye; if (v.eye) st.lum = true; setPx(); syncUI(); applyGains(); }
  function goView(k) {
    var v = V[k]; if (!v) return;
    look(v); setMode(v.fly ? 'fly' : 'orbit', true); lookTween = null; nav.vel.set(0, 0, 0);
    var t1 = new THREE.Vector3().fromArray(v.t), c1 = t1.clone().add(new THREE.Vector3().fromArray(v.c).multiplyScalar(v.fly ? 1 : fitK()));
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
    if (nav.mode === 'fly') { camera.lookAt(controls.target); syncYawPitch(); }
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
    setPx(); placeJoy();
  }
  function setPx() {   // pixels per unit of (size / depth): depends on the window height and the field of view
    var px = innerHeight * DPR / (2 * Math.tan(camera.fov * Math.PI / 360));
    // when flying (wide field), nearby stars become smaller, sharper dots: a starry sky rather than a blizzard of discs
    var f = Math.min(1, Math.max(0, (camera.fov - FOV.orbit) / (FOV.fly - FOV.orbit))), mx = 1 - 0.55 * f;
    PARTS.forEach(function (P) { var u = P.mat.uniforms; u.uPx.value = px; u.uMinPx.value = (st.eye ? 1.5 : P.L.minPx || 1.35) * DPR; u.uMaxPx.value = Math.max(u.uMinPx.value, P.L.maxPx * DPR * mx); });
    dirty();
  }
  addEventListener('resize', resize);
  var LMAX = isMobile ? 9 : 14, KCAP = { star: isMobile ? 5 : 7, neb: isMobile ? 3 : 4 };   // at most this many on screen (in all, per kind)
  function hideLabel(l) { if (l.vis !== false) { l.el.style.opacity = 0; l.el.style.pointerEvents = 'none'; l.vis = false; } }
  function placeLabels() {
    if (labelsEl.style.display === 'none') return;
    var w = innerWidth, h = innerHeight, fly = nav.mode === 'fly', cp = camera.position, dist = cp.distanceTo(controls.target);
    var dSun = LANDMARKS[0] ? cp.distanceTo(LANDMARKS[0]) : 1e9, cand = [], neb = nebOn();
    for (var i = 0; i < labels.length; i++) {
      var l = labels[i];
      if (l.el.style.display === 'none' || (l.neb && !neb)) { hideLabel(l); continue; }
      var dl = cp.distanceTo(l.p), ok;
      if (l.home || l.obj) ok = dSun < l.home || dl < l.obj;                     // stars, nebulae, clusters: only nearby
      else ok = fly ? dl > 0.02 && dl <= l.far : dist >= l.near && dist <= l.far;
      if (ok && dl > 1e-4) { tmp.copy(l.p).project(camera); ok = tmp.z < 1 && tmp.z > -1 && Math.abs(tmp.x) < 1.02 && Math.abs(tmp.y) < 1.02; } else ok = false;
      if (!ok) { hideLabel(l); continue; }
      l.sx = (tmp.x + 1) / 2 * w; l.sy = (1 - tmp.y) / 2 * h; l.sc = l.pr + (l.vis ? 1.5 : 0);
      cand.push(l);
    }
    cand.sort(function (a, b) { return b.sc - a.sc; });
    var boxes = [], per = {};
    for (var k = 0; k < cand.length; k++) {
      var c = cand[k];
      if (KCAP[c.kind] && (per[c.kind] || 0) >= KCAP[c.kind]) { hideLabel(c); continue; }
      if (!c.wpx) c.wpx = c.el.offsetWidth || 70;
      var x0 = c.sx - 6, x1 = c.sx + c.wpx + 6, y0 = c.sy - 11, y1 = c.sy + 11, hit = boxes.length >= LMAX;
      for (var j = 0; !hit && j < boxes.length; j++) { var q = boxes[j]; hit = x0 < q[2] && x1 > q[0] && y0 < q[3] && y1 > q[1]; }
      if (hit) { hideLabel(c); continue; }
      boxes.push([x0, y0, x1, y1]); per[c.kind] = (per[c.kind] || 0) + 1;
      c.el.style.transform = 'translate(' + c.sx.toFixed(1) + 'px,' + c.sy.toFixed(1) + 'px) translateY(-50%)';
      if (!c.vis) { c.el.style.opacity = 1; c.el.style.pointerEvents = c.go ? 'auto' : 'none'; c.vis = true; }
    }
  }
  var lastT = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - (lastT || now)) / 1000); lastT = now;
    var moving = stepTween(now), ch;
    if (nav.mode === 'fly') ch = flyUpdate(dt, now);
    else { moving = keyMove(dt) || moving; ch = controls.update() || controls.autoRotate; }
    var f = FOV[nav.mode];   // the field of view eases between the modes (wider when flying)
    if (Math.abs(camera.fov - f) > 0.02) { camera.fov += (f - camera.fov) * (1 - Math.exp(-dt * 5)); camera.updateProjectionMatrix(); setPx(); moving = true; }
    if (nebs.length) nebFade();
    var eo = nav.mode === 'fly' && Math.abs(camera.position.y) < 0.6;
    if (eo !== edgeOn) { edgeOn = eo; overlays(); }
    if (!(needs || moving || ch)) return;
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
    var sgr = (M.gc_catalogue || []).filter(function (g) { return g[0] === 'NGC_6715'; })[0];
    LANDMARKS = [M.sun, [0, 0, 0], M.places.lmc, M.places.smc].concat(sgr ? [sgr.slice(1)] : []).map(function (a) { return new THREE.Vector3().fromArray(a); });
    addLabel('太阳', M.sun, 'sun', 0, 400, 3.4);
    addLabel('银心 · 人马座 A*', [0, 0, 0], 'big', 2, 400, 6);
    addLabel('大麦哲伦云', M.places.lmc, 'big', 8, 1000, 22);
    addLabel('人马座星流', [36, 38, 6], '', 40, 1000);
    var DW = { Sculptor: '玉夫座矮星系', Fornax: '天炉座矮星系', Draco: '天龙座矮星系', 'Ursa Minor': '小熊座矮星系', Carina: '船底座矮星系', Sextans: '六分仪座矮星系', 'Bootes I': '牧夫座矮星系 I' };
    (M.dwarfs || []).forEach(function (d) { if (DW[d[0]] && d[4] >= 50) addLabel(DW[d[0]], [d[1], d[2], d[3]], '', 30, 1000, 6); });
    addLabel('小麦哲伦云', M.places.smc, 'big', 8, 1000, 14);
    addLabel('猎户座星协', M.places.orion, '', 0, 9, 0.6);
    addLabel('船底座 OB 星协', M.places.carina, '', 0, 14, 0.8);
    addLabel('天鹅座 OB 星协', M.places.cygnus, '', 0, 14, 0.8);
    addLabel('天蝎–半人马星协', M.places.scocen, '', 0, 4, 0.3);
    if (M.places.pleiades) addLabel('昴星团', M.places.pleiades, 'cl', 0, 1e9, 0.02, { pr: 6.5, home: 0.6, obj: 0.12 });
    // the brightest stars of the night sky: named only when seen from near the Sun (or close to the star itself)
    (M.stars || []).forEach(function (a) { addLabel(a[0], [a[1], a[2], a[3]], 'star', 0, 1e9, 0.004, { pr: 8.2 - 0.5 * a[4], home: 0.08, obj: 0.03 }); });
    makeNebulae(M.nebulae);
    (M.gc_catalogue || []).forEach(function (g) { if (GC_NAMES[g[0]]) addLabel(GC_NAMES[g[0]], [g[1], g[2], g[3]], '', 3, 75, 0.25); });
    [8.122, 16, 30].forEach(function (R) { addLabel(R === 8.122 ? '太阳轨道 8.1 kpc' : R + ' kpc', [-R * Math.cos(0.5), 0, R * Math.sin(0.5)], 'ring', 5, 500); });
    setMode('orbit', true); resize(); allocate();
    var start = (location.hash || '').slice(1);
    if (V[start]) {
      var v = V[start]; controls.target.fromArray(v.t); camera.position.fromArray(v.t).add(new THREE.Vector3().fromArray(v.c).multiplyScalar(v.fly ? 1 : fitK()));
      camera.lookAt(controls.target); look(v); setCaptionForView(start);
      if (v.fly) { camera.fov = FOV.fly; camera.updateProjectionMatrix(); setPx(); setMode('fly', true); }
    }
    else {
      controls.target.fromArray(V.overview.t); camera.position.fromArray(V.overview.t).add(new THREE.Vector3().fromArray(sph(260, 70, 230)));
      goView('overview'); markView('overview');
      $('capKicker').textContent = 'Gaia DR4'; $('capTitle').textContent = '银河与它的邻居';
      $('capText').textContent = '每个光点都是 Gaia DR4 中的一颗真实恒星，按真实的星数、光度与颜色显示。稀少的变星是远处结构的示踪者，开场把“显著度”调到 ×63 让它们显形（面板里可调回 ×1 的真实比例）。拖动旋转、滚轮或双指缩放；点“开始导览”看八个看点。';
    }
    requestAnimationFrame(frame);
  }).catch(function (e) { console.error(e); $('capTitle').textContent = '数据载入失败'; $('capText').textContent = String(e); });
})();
