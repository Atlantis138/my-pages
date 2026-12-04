/* 宇宙网 · 三维宇宙地图
 * Point layers of 8-byte records (int16 x3 position in the part's bbox, uint8 colour code, uint8 absolute magnitude code),
 * shuffled, so that any prefix is a uniform subsample: chunks stream in progressively and the point budget is a draw range.
 * Units: Mpc.  Frame: Galactocentric, three.js y = north Galactic pole (the "world" group can be turned so that the
 * supergalactic plane is horizontal).  See scripts/build_cosmos.py.
 */
(function () {
  'use strict';
  var VER = '20261204c';
  var DATA = 'data/';
  var $ = function (id) { return document.getElementById(id); };
  var isMobile = matchMedia('(pointer:coarse)').matches || innerWidth < 760;
  var MPC_LY = 3.2616e6;            // light years per Mpc
  var D2R = Math.PI / 180;

  // ---------------- layers ----------------
  // tint: fixed colour in the "galaxy colour" mode (tracers without colours); sc: colour in the "by survey" mode
  // full: always loaded complete; deep: only drawn (and loaded) when zoomed out to cosmological scales
  var LAYERS = [
    { id: 'lg', name: '本星系群', src: 'McConnachie (2012)', dist: '直接测距', sc: '#ffffff', size: 0.012, maxPx: 22, minPx: 2.2, full: true, gain: 2,
      desc: '银河系周围约 300 万光年内的一百个星系：仙女座星系、三角座星系、麦哲伦云和众多矮星系，距离来自造父变星、红巨星支顶端等方法。' },
    { id: 'lv', name: '近邻星系', src: 'Karachentsev 等 (2013)', dist: '直接测距为主', sc: '#ffe7a3', size: 0.012, maxPx: 18, minPx: 2, full: true, gain: 2.5,
      desc: '11 Mpc（3600 万光年）内的星系表，约七成有红巨星支顶端、造父变星、塔利–费舍尔关系等直接测距。' },
    { id: 'mpp', name: '2M++ 全天星系', src: 'Lavaux & Hudson (2011)', dist: '红移，近处按测距修正', sc: '#ffc46b', size: 0.015, maxPx: 14, minPx: 1.6, full: true, gain: 1.6,
      desc: '2MASS 近红外选出的 7.3 万个亮星系，红移来自 2MRS、6dFGS 与 SDSS。近红外几乎不受尘埃影响，是覆盖最完整的全天红移巡天，深约 2 亿秒差距。' },
    { id: 'cf4', name: 'Cosmicflows-4 测距星系', src: 'Tully 等 (2023)', dist: '直接测距（单星误差约 20%）', sc: '#5fe0c0', tint: '#5fe0c0', size: 0.015, maxPx: 10, full: true, off: true, gain: 1.6,
      desc: '不靠红移、直接测距的 5.6 万个星系（塔利–费舍尔、基本面、Ia 型超新星等）。默认关闭，用来与红移距离对照：它们揭示了本动速度，也带着较大的测距误差。' },
    { id: 'sdss', name: 'SDSS 主样本', src: 'Tempel 等 (2017)', dist: '红移，星系群改正', sc: '#ff9f7a', size: 0.012, maxPx: 8,
      desc: '斯隆数字巡天 DR12 主星系样本（r < 17.77），北银冠约 9000 平方度，z < 0.2。与 DESI 重复的星系只保留在 DESI 层。' },
    { id: 'desi', name: 'DESI 亮星系巡天', src: 'DESI DR1', dist: '红移，星系群改正', sc: '#8fd0ff', size: 0.012, maxPx: 8,
      desc: '暗能量光谱仪 DESI 第一期数据（2025 年发布）中的亮星系巡天（r < 19.5），222 万个星系，带官方星系群表。天区还很零碎，完整的数据要等后续发布。' },
    { id: 'boss', name: 'BOSS / eBOSS 星系', src: 'SDSS DR17', dist: '红移', sc: '#ffb070', tint: '#ffb070', size: 0.02, maxPx: 6, minPx: 1.8, deep: true,
      desc: 'SDSS 第三、四期为测重子声学振荡选出的亮红星系与发射线星系，z = 0.15–1，覆盖 1 万平方度。抽样 100 万个，已剔除 DESI 重复观测的。' },
    { id: 'lrg', name: 'DESI 亮红星系', src: 'DESI DR1 LSS', dist: '红移', sc: '#ff6a5a', tint: '#ff7a52', size: 0.02, maxPx: 6, minPx: 1.8, deep: true,
      desc: '大质量、已停止形成恒星的红色星系，z = 0.4–1.1（光行 40–80 亿年）。DR1 聚类星表中的 214 万个，抽样 120 万。' },
    { id: 'elg', name: 'DESI 发射线星系', src: 'DESI DR1 LSS', dist: '红移', sc: '#6f8cff', tint: '#7aa6ff', size: 0.02, maxPx: 6, minPx: 1.8, deep: true,
      desc: '正在活跃形成恒星的星系，靠氧离子发射线测红移，z = 0.8–1.6。DR1 聚类星表中的 243 万个，抽样 80 万。' },
    { id: 'qso', name: '类星体', src: 'DESI DR1 + SDSS DR17', dist: '红移', sc: '#c08cff', tint: '#d2b4ff', size: 0.03, maxPx: 6, minPx: 1.8, deep: true,
      desc: '星系中心吸积物质的超大质量黑洞，最远到 z ≈ 5.5（宇宙约 10 亿岁时）。DESI 聚类星表与 SDSS 全部类星体合并去重，共 172 万，抽样 70 万。' },
    { id: 'void', name: '宇宙空洞', src: 'DESIVAST (DESI DR1)', dist: '空洞星表', sc: '#3d6bff', tint: '#2f5cff', size: 9, maxPx: 60, minPx: 4, sharp: 0, hidden: true, gain: 0.35,
      desc: '' }
  ];
  var byId = {}; LAYERS.forEach(function (L) { byId[L.id] = L; L.on = !L.off && !L.hidden; L.parts = []; L.count = 0; L.drawn = 0; L.fade = 1; L.awake = !L.deep; });
  var PARTS = [];

  // ---------------- renderer ----------------
  var canvas = $('gl');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: false, powerPreference: 'high-performance' });
  var DPR = Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2);
  renderer.setPixelRatio(DPR);
  renderer.setClearColor(0x020308, 1);
  var scene = new THREE.Scene();
  var world = new THREE.Group(); scene.add(world);          // everything in the Galactic frame lives here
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
        // asinh stretch, as for astronomical images: faint filaments and dense cluster cores stay visible together
        '  float q = 6.0, x = q * l;',
        '  float m = clamp(log(x + sqrt(x * x + 1.0)) / log(q * 3.0 + sqrt(q * q * 9.0 + 1.0)), 0.0, 1.0);',
        '  vec3 h = l > 1e-6 ? c / l : vec3(0.0);',
        '  vec3 o = h * m + vec3(0.5) * max(m - 0.86, 0.0);',
        '  o = pow(o, vec3(1.0 / 1.12)) + vec3(0.008, 0.011, 0.022);',
        '  gl_FragColor = vec4(o, 1.0);',
        '}'].join('\n')
    })));
  }
  var camera = new THREE.PerspectiveCamera(50, 1, 1e-5, 2e5);
  camera.rotation.order = 'YXZ';
  var controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.rotateSpeed = 0.6;
  controls.zoomSpeed = 1.2; controls.minDistance = 0.004; controls.maxDistance = 90000;
  controls.screenSpacePanning = true;

  function rampTex(stops) {
    var n = 256, a = new Uint8Array(n * 4), cs = stops.map(function (s) { return [s[0], new THREE.Color(s[1])]; });
    for (var i = 0; i < n; i++) {
      var x = i / (n - 1), j = 0; while (j < cs.length - 2 && x > cs[j + 1][0]) j++;
      var t = Math.min(1, Math.max(0, (x - cs[j][0]) / (cs[j + 1][0] - cs[j][0]))), c = cs[j][1].clone().lerp(cs[j + 1][1], t);
      a[i * 4] = c.r * 255; a[i * 4 + 1] = c.g * 255; a[i * 4 + 2] = c.b * 255; a[i * 4 + 3] = 255;
    }
    var tx = new THREE.DataTexture(a, n, 1, THREE.RGBAFormat); tx.needsUpdate = true; tx.magFilter = tx.minFilter = THREE.LinearFilter; return tx;
  }
  // rest-frame g - r: code = (g-r - 0.1) / 1.0; blue star-forming discs -> white -> golden red sequence
  var gr = function (v) { return (v - 0.1) / 1.0; };
  var RAMP = rampTex([[0, '#7ea6ff'], [gr(0.35), '#9dbaff'], [gr(0.48), '#d6e0ff'], [gr(0.58), '#fff3e2'], [gr(0.66), '#ffe2b4'], [gr(0.74), '#ffcf8a'], [gr(0.82), '#ffbb6e'], [1, '#ff9a55']]);

  // Each point: brightness uK x (selection compensation)^uComp x (luminosity, in the luminosity mode).  The point has a
  // world size (a galaxy is ~ 30 kpc across, scaled with luminosity); far away it is clamped to uMinPx pixels.
  var VS = [
    'attribute vec2 cm;',
    'uniform vec3 uLo; uniform vec3 uSpan; uniform float uSize; uniform float uK; uniform float uLum; uniform float uPx; uniform float uMinPx; uniform float uMaxPx; uniform float uCap;',
    'uniform float uComp; uniform float uSharp; uniform float uColMode; uniform vec3 uColor; uniform sampler2D uRamp; uniform float uSel[64]; uniform float uRmax; uniform vec3 uSun; uniform float uTint; uniform vec3 uSlabN; uniform float uSlabD; uniform float uSlabW; uniform float uFocus; uniform float uFar;',
    'varying vec3 vCol; varying float vA; varying float vK;',
    'void main(){',
    '  vec3 p = uLo + (position * 0.5 + 0.5) * uSpan;',
    '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float M = -25.0 + cm.y * 25.5;',
    '  float L = pow(10.0, -0.4 * (M + 21.5));',
    '  float s = uSize * clamp(pow(L, 0.3), 0.12, 2.5);',
    '  float px0 = s * uPx / max(-mv.z, 1e-7);',
    '  float px = clamp(px0, uMinPx, uMaxPx);',
    '  float t = clamp(length(p - uSun) / uRmax, 0.0, 0.999) * 63.0; int i = int(floor(t));',
    '  float w = mix(uSel[i], uSel[i < 63 ? i + 1 : 63], fract(t));',
    '  float a = uK * pow(w, uComp) * mix(1.0, clamp(L, 0.02, 30.0), uLum);',
    // a resolved galaxy (larger than the maximum dot) keeps its surface brightness instead of growing without bound
    '  if (px0 > uMaxPx) a *= sqrt(uMaxPx / px0);',
    // slice mode: only a slab of fixed thickness through the Milky Way (the apex of every survey cone)
    '  if (uSlabW > 0.0) a *= 1.0 - smoothstep(uSlabW * 0.6, uSlabW, abs(dot(p, uSlabN) - uSlabD));',
    '  gl_PointSize = px;',
    '  vK = max(3.2, min(mix(3.2, 40.0, uSharp), px * px / 1.4));',
    '  a *= vK / 3.2;',
    // depth cue: galaxies far behind the centre of the view fade, so that a cluster is not drowned by everything behind
    // it; the floor uFar (set from 远处补偿) keeps the distant universe visible as a faint sky around close-up views
    '  a *= max(1.0 / (1.0 + pow(max(-mv.z, 0.0) / (uFocus * 1.8), 3.0)), uFar);',
    '  vA = min(a, uCap);',
    '  vCol = uColMode > 0.5 || uTint > 0.5 ? uColor : texture2D(uRamp, vec2(cm.x, 0.5)).rgb;',
    '  if (mv.z > -1e-7) vA = 0.0;',
    '}'].join('\n');
  var FS = [
    'varying vec3 vCol; varying float vA; varying float vK;',
    'void main(){',
    '  vec2 d = gl_PointCoord - 0.5; float r2 = dot(d, d) * 4.0;',
    '  if (r2 > 1.0 || vA < 1e-6) discard;',
    '  gl_FragColor = vec4(vCol * vA * exp(-r2 * vK), 1.0);',
    '}'].join('\n');
  var SUN = new THREE.Vector3(-0.008122, 0.0000208, 0);
  var SLAB = { n: { value: new THREE.Vector3(0, 0, 1) }, d: { value: 0 }, w: { value: 0 }, f: { value: 1000 }, far: { value: 1 } };
  function makeMat(P) {
    var sel = P.sel && P.sel.length === 64 ? P.sel : new Array(64).fill(1);
    return new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: {
        uLo: { value: new THREE.Vector3().fromArray(P.lo) }, uSpan: { value: new THREE.Vector3(P.hi[0] - P.lo[0], P.hi[1] - P.lo[1], P.hi[2] - P.lo[2]) },
        uSize: { value: P.L.size }, uK: { value: 0 }, uLum: { value: 0 }, uComp: { value: 0.6 }, uSharp: { value: 0.6 },
        uPx: { value: 1 }, uMinPx: { value: 1.5 }, uMaxPx: { value: 8 }, uCap: { value: HDR ? 2000 : 1 }, uColMode: { value: 0 }, uTint: { value: P.L.tint ? 1 : 0 },
        uColor: { value: new THREE.Color(P.L.tint || P.L.sc) }, uRamp: { value: RAMP }, uSel: { value: sel }, uRmax: { value: P.rmax || 1 }, uSun: { value: SUN }, uSlabN: SLAB.n, uSlabD: SLAB.d, uSlabW: SLAB.w, uFocus: SLAB.f, uFar: SLAB.far
      }
    });
  }
  LAYERS.forEach(function (L) { L.group = new THREE.Group(); world.add(L.group); });

  // ---------------- sky geometry (same matrices as the build script) ----------------
  var R_EQ2GAL = [[-0.0548755604162154, -0.8734370902348850, -0.4838350155487132], [0.4941094278755837, -0.4448296299600112, 0.7469822444972189], [-0.8676661490190047, -0.1980763734312015, 0.4559837761750669]];
  function galVec(l, b, d) { l *= D2R; b *= D2R; return new THREE.Vector3(d * Math.cos(b) * Math.cos(l), d * Math.sin(b), -d * Math.cos(b) * Math.sin(l)).add(SUN); }
  function eqVec(ra, dec, d) {
    ra *= D2R; dec *= D2R; var e = [Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)], g = [0, 0, 0];
    for (var i = 0; i < 3; i++) g[i] = R_EQ2GAL[i][0] * e[0] + R_EQ2GAL[i][1] * e[1] + R_EQ2GAL[i][2] * e[2];
    return new THREE.Vector3(d * g[0], d * g[2], -d * g[1]).add(SUN);
  }

  // ---------------- cosmology helpers (tables from the manifest) ----------------
  var ZT = null;
  function interp(x, xs, ys) { if (x <= xs[0]) return ys[0]; for (var i = 1; i < xs.length; i++) if (x <= xs[i]) { var t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]); return ys[i - 1] + t * (ys[i] - ys[i - 1]); } return ys[ys.length - 1]; }
  function zOfD(d) { return ZT ? interp(d, ZT.d, ZT.z) : d * 70 / 299792; }
  function tOfD(d) { return ZT ? interp(d, ZT.d, ZT.t) : d * 3.26e-3; }
  function dOfZ(z) { return ZT ? interp(z, ZT.z, ZT.d) : z * 299792 / 70; }
  function fmtLy(ly) {   // light years, Chinese units
    var f = function (v) { return v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(v % 1 < 0.05 || v % 1 > 0.95 ? 0 : 1).replace(/\.0$/, '') : v.toFixed(1).replace(/\.0$/, ''); };
    if (ly < 1e4) return f(ly) + ' 光年';
    if (ly < 1e8) return f(ly / 1e4) + ' 万光年';
    return f(ly / 1e8) + ' 亿光年';
  }
  function fmtGyr(t) { return t < 0.1 ? (t * 1e5).toFixed(0) + ' 万年' : t < 1 ? (t * 10).toFixed(t < 0.3 ? 1 : 0).replace(/\.0$/, '') + ' 亿年' : (t * 10).toFixed(0) + ' 亿年'; }

  // ---------------- Milky Way and the large nearby galaxies (sketches, not data) ----------------
  // a soft spiral disc painted on a canvas: used for the Milky Way (face-on in the Galactic plane, true size) and for
  // a dozen large nearby galaxies, oriented with their measured position angle and inclination (build_cosmos.py BIG)
  function discTexture(kind, seed) {
    var N = 256, cv = document.createElement('canvas'); cv.width = cv.height = N; var g = cv.getContext('2d'), c = N / 2;
    var r = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    var core = kind === 'e' ? 0.9 : 0.55;
    var rg = g.createRadialGradient(c, c, 0, c, c, c);
    rg.addColorStop(0, 'rgba(255,236,205,' + core + ')'); rg.addColorStop(0.12, 'rgba(255,226,190,' + (core * 0.55) + ')');
    rg.addColorStop(kind === 'e' ? 0.5 : 0.45, 'rgba(225,225,255,' + (kind === 'e' ? 0.18 : 0.12) + ')'); rg.addColorStop(1, 'rgba(200,210,255,0)');
    g.fillStyle = rg; g.fillRect(0, 0, N, N);
    if (kind === 'sb' || kind === 'sc') {
      g.globalCompositeOperation = 'lighter';
      for (var arm = 0; arm < 2; arm++) for (var k = 0; k < 520; k++) {
        var tt = k / 520, ang = arm * Math.PI + tt * 4.2 + (r() - 0.5) * 0.35, rad = c * (0.1 + 0.85 * tt) * (1 + (r() - 0.5) * 0.12);
        var x = c + rad * Math.cos(ang), y = c + rad * Math.sin(ang), s = 2 + r() * 5;
        g.fillStyle = 'rgba(170,195,255,' + (0.05 + 0.06 * (1 - tt)).toFixed(3) + ')'; g.beginPath(); g.arc(x, y, s, 0, 6.283); g.fill();
      }
    } else if (kind === 'irr') {
      g.globalCompositeOperation = 'lighter';
      for (var q = 0; q < 160; q++) { var a = r() * 6.283, rr = c * 0.6 * Math.sqrt(r()); g.fillStyle = 'rgba(190,205,255,0.06)'; g.beginPath(); g.arc(c + rr * Math.cos(a) * 1.3, c + rr * Math.sin(a) * 0.8, 3 + r() * 9, 0, 6.283); g.fill(); }
    }
    return new THREE.CanvasTexture(cv);
  }
  var discs = [];
  function addDisc(name, pos, dia, kind, major, normal, opacity) {
    var m = new THREE.Mesh(new THREE.PlaneGeometry(dia, dia), new THREE.MeshBasicMaterial({ map: discTexture(kind, 97 + discs.length * 131), transparent: true, opacity: opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, side: THREE.DoubleSide }));
    m.position.copy(pos);
    var n = new THREE.Vector3().fromArray(normal).normalize(), x = new THREE.Vector3().fromArray(major).normalize();
    x.sub(n.clone().multiplyScalar(x.dot(n))).normalize(); var y = new THREE.Vector3().crossVectors(n, x);
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, n));
    m.renderOrder = -2; world.add(m); discs.push({ m: m, o: opacity, d: dia });
  }

  // ---------------- overlays ----------------
  // distance rings in the horizontal plane of the view (Galactic or supergalactic): powers of ten in light years,
  // and redshift shells on cosmological scales
  var ringGroup = new THREE.Group(); scene.add(ringGroup);
  var rings = [];
  function addRing(R, text, col) {
    var pts = [], n = 256; for (var i = 0; i <= n; i++) { var a = i / n * Math.PI * 2; pts.push(new THREE.Vector3(R * Math.cos(a), 0, R * Math.sin(a))); }
    var line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col || 0x3d4a5e, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false }));
    ringGroup.add(line); var r = { line: line, R: R }; rings.push(r);
    r.lab = addLabel(text, [-R * Math.cos(0.55), 0, R * Math.sin(0.55)], 'ring', 0, 1e9, 0, { ring: r, frame: 'view' });
  }
  // zone of avoidance: the double cone |b| < 8 deg around the Galactic plane, drawn as its outline (circles at b = +-8 deg
  // at 50 .. 800 Mpc): a filled cone would cover the whole screen when seen from inside
  var zoaMesh = null;
  function makeZoA() {
    var B = 8 * D2R, pos = [], n = 192;
    [-1, 1].forEach(function (sg) {
      [50, 100, 200, 400, 800].forEach(function (R) {
        for (var i = 0; i < n; i++) {
          var a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
          pos.push(R * Math.cos(B) * Math.cos(a0), sg * R * Math.sin(B), R * Math.cos(B) * Math.sin(a0), R * Math.cos(B) * Math.cos(a1), sg * R * Math.sin(B), R * Math.cos(B) * Math.sin(a1));
        }
      });
    });
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    zoaMesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff6a4a, transparent: true, opacity: 0, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
    zoaMesh.renderOrder = -3; world.add(zoaMesh);
  }
  // supercluster isosurfaces, filaments, CMB sphere: built on demand
  var ISO_FADE = { value: 1 };
  var isoGroup = null, filLines = null, cmbMesh = null, mwDisc = null;
  function loadIso() {
    if (isoGroup || !MAN.iso) return; isoGroup = new THREE.Group(); world.add(isoGroup);
    var cols = ['#ffb35c', '#fff0c8'], ops = [0.09, 0.12];
    MAN.iso.meshes.forEach(function (m, k) {
      if (m.level < 3) return;                     // the lower level traces every filament: too busy over the galaxies
      fetch(DATA + m.file + '?v=' + VER).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
        var hd = new Uint32Array(buf, 0, 2), nv = hd[0], nf = hd[1], q = new Int16Array(buf, 8, nv * 3), f = new Uint32Array(buf, 8 + nv * 6 + ((nv * 6) % 4 ? 2 : 0), nf * 3);
        var p = new Float32Array(nv * 3);
        for (var i = 0; i < nv; i++) for (var j = 0; j < 3; j++) p[i * 3 + j] = m.lo[j] + (q[i * 3 + j] / 32767 * 0.5 + 0.5) * (m.hi[j] - m.lo[j]);
        var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setIndex(new THREE.BufferAttribute(f, 1)); g.computeVertexNormals();
        var mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
          uniforms: { uCol: { value: new THREE.Color(cols[k]) }, uOp: { value: ops[k] }, uFade: ISO_FADE }, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
          fragmentShader: 'uniform vec3 uCol; uniform float uOp; uniform float uFade; varying vec3 vN; varying vec3 vV; void main(){ float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(uCol * uOp * uFade * (0.02 + 0.6 * pow(f, 3.0)), 1.0); }'
        }));
        mesh.renderOrder = -1; isoGroup.add(mesh); dirty();
      });
    });
  }
  function loadFil() {
    if (filLines || !MAN.filaments) return; var m = MAN.filaments;
    filLines = new THREE.Group(); world.add(filLines);
    fetch(DATA + m.file + '?v=' + VER).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
      var q = new Int16Array(buf), n = q.length / 3, p = new Float32Array(n * 3);
      for (var i = 0; i < n; i++) for (var j = 0; j < 3; j++) p[i * 3 + j] = m.lo[j] + (q[i * 3 + j] / 32767 * 0.5 + 0.5) * (m.hi[j] - m.lo[j]);
      var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      filLines.add(new THREE.LineSegments(g, new THREE.ShaderMaterial({
        uniforms: { uSlabN: SLAB.n, uSlabD: SLAB.d, uSlabW: SLAB.w, uOp: { value: HDR ? 0.6 : 0.6 } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
        vertexShader: 'uniform vec3 uSlabN; uniform float uSlabD; uniform float uSlabW; varying float vA; void main(){ vA = uSlabW > 0.0 ? 1.0 - smoothstep(uSlabW * 0.6, uSlabW, abs(dot(position, uSlabN) - uSlabD)) : 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform float uOp; varying float vA; void main(){ if (vA < 0.01) discard; gl_FragColor = vec4(vec3(0.4, 0.85, 1.0) * uOp * vA, 1.0); }'
      })));
      dirty();
    });
  }
  function makeCmb() {
    if (cmbMesh || !MAN.cmb) return;
    var tex = new THREE.TextureLoader().load(DATA + MAN.cmb.file + '?v=' + VER, dirty);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    cmbMesh = new THREE.Mesh(new THREE.SphereGeometry(MAN.cmb_r, 160, 80), new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, transparent: true, opacity: 0, depthWrite: false, depthTest: false }));
    cmbMesh.position.copy(SUN); cmbMesh.renderOrder = -10; world.add(cmbMesh);
  }
  function makeMilkyWay() {
    // face-on Milky Way sketch at the origin: 30 kpc across, in the Galactic plane (the Gaia page shows the real stars)
    addDisc('银河系', new THREE.Vector3(0, 0, 0), 0.034, 'sb', [1, 0, 0], [0, 1, 0], 0.9);
    mwDisc = discs[discs.length - 1];
  }

  // ---------------- labels ----------------
  var labelsEl = $('labels'), labels = [];
  var PR = { huge: 9, big: 8, gal: 6, sc: 6.5, cl: 5.5, grp: 5, void: 5.2, ring: 2, mw: 10, cmb: 8, deep: 4 };
  function addLabel(text, pos, cls, near, far, go, o) {
    o = o || {};
    var el = document.createElement('div'); el.className = 'lb ' + (cls || ''); el.textContent = text; labelsEl.appendChild(el);
    var l = { el: el, p: pos instanceof THREE.Vector3 ? pos.clone() : new THREE.Vector3().fromArray(pos), wp: new THREE.Vector3(), near: near || 0, far: far || 1e9, vis: null, go: go || 0,
      pr: o.pr || PR[cls] || 4, kind: cls || '', ring: o.ring, frame: o.frame || 'world', test: o.test };
    if (go) {
      el.classList.add('go'); el.title = '飞到' + text; el.setAttribute('role', 'button');
      el.addEventListener('click', function (e) { e.stopPropagation(); goTo(l.wp, l.go); });
    }
    labels.push(l); return l;
  }

  // ---------------- views & tour ----------------
  var V = {}, TOUR = [];
  function sph(r, polarDeg, azDeg) { var p = polarDeg * D2R, a = azDeg * D2R; return [r * Math.sin(p) * Math.cos(a), r * Math.cos(p), r * Math.sin(p) * Math.sin(a)]; }
  function labPos(name) { var l = (MAN.labels || []).filter(function (x) { return x[0] === name; })[0]; return l ? new THREE.Vector3(l[1], l[2], l[3]) : new THREE.Vector3(); }
  function defineViews() {
    var m31 = labPos('仙女座星系 M31'), virgo = labPos('室女座星系团'), ga = labPos('巨引源'), coma = labPos('后发座星系团'), sgw = labPos('斯隆长城');
    var npole = eqVec(0, 90, 1).sub(SUN).normalize();
    // t: target (Galactic frame), c: camera offset (view frame, before fitting to the window), fr: frame (gal / sg)
    V = {
      lg: { name: '本星系群', t: m31.clone().multiplyScalar(0.42).toArray(), c: sph(1.5, 62, 215), fr: 'gal', ex: 0, comp: 0.6 },
      lv: { name: '近邻星系', t: [0, 0, 0], c: sph(22, 70, 200), fr: 'sg', ex: 0, comp: 0.6 },
      virgo: { name: '本超星系团', t: virgo.clone().multiplyScalar(0.55).toArray(), c: sph(95, 64, 240), fr: 'sg', ex: 0, comp: 0.2 },
      lan: { name: '拉尼亚凯亚', t: ga.clone().multiplyScalar(0.45).toArray(), c: sph(380, 55, 230), fr: 'sg', ex: 0, comp: 0.5 },
      zoa: { name: '银道遮挡带', t: [0, 0, 0], c: sph(420, 84, 200), fr: 'gal', ex: 0, comp: 0.5 },
      sc: { name: '近邻超星系团', t: [0, 0, 0], c: sph(900, 50, 235), fr: 'sg', ex: 0, comp: 0.6 },
      web: { name: '宇宙网', t: eqVec(185, 2, 330).toArray(), c: npole.clone().multiplyScalar(1250).add(eqVec(185, 0, 1).sub(SUN).multiplyScalar(-250)).toArray(), fr: 'gal', ex: 0, comp: 0.6, slab: 'eq', thick: 40 },
      fog: { name: '上帝之指', t: coma.toArray(), c: [0, 0, 0], side: coma, ex: 0, comp: 0.3, fr: 'gal', slab: 'view', thick: 20 },
      voids: { name: '宇宙空洞', t: eqVec(185, 30, dOfZ(0.13)).toArray(), c: sph(1100, 25, 140), fr: 'gal', ex: 0, comp: 0.7, slab: 'view', thick: 46 },
      deep: { name: '深空与类星体', t: [0, 0, 0], c: sph(26000, 58, 150), fr: 'gal', ex: 0, comp: 0.8 },
      cmb: { name: '宇宙微波背景', t: [0, 0, 0], c: sph(52000, 62, 150), fr: 'gal', ex: 0, comp: 0.8 }
    };
    // the finger-of-God view looks at Coma from the side, perpendicular to our line of sight
    var los = coma.clone().normalize(), side = new THREE.Vector3().crossVectors(los, new THREE.Vector3(0, 1, 0)).normalize();
    V.fog.c = side.multiplyScalar(70).add(new THREE.Vector3(0, 22, 0)).toArray();
    // the void view looks face-on at the slice that holds both the void field and the RA 12h20m meridian
    var vT = new THREE.Vector3().fromArray(V.voids.t), vN = new THREE.Vector3().crossVectors(vT, eqVec(185, 0, 1).sub(SUN)).normalize();
    if (vN.dot(vT.clone().cross(new THREE.Vector3(0, 1, 0))) < 0) vN.negate();
    V.voids.c = vN.multiplyScalar(1150).addScaledVector(vT.clone().normalize(), -150).toArray();
    var cmbGyr = MAN.ztab ? tOfD(MAN.cmb_r) : 13.8;
    var ALL = ['lg', 'lv', 'mpp', 'sdss', 'desi', 'boss', 'lrg', 'elg', 'qso'];
    V.lan.on = ['iso']; V.zoa.on = ['zoa', 'iso']; V.sc.on = ['iso']; V.web.on = ['fil']; V.voids.on = ['voidCb']; V.cmb.on = ['cmbCb']; V.fog.raw = true; V.deep.off = ['cmbCb'];
    TOUR = [
      { v: 'lg', t: '银河系与本星系群', L: ALL, o: { zoa: false },
        x: '出发点：我们的银河系（中央的示意盘面，直径约 10 万光年；它的真实恒星见本站的“三维银河”）。周围约 300 万光年内是本星系群：仙女座星系、三角座星系、大小麦哲伦云和几十个矮星系，每一个都按造父变星、红巨星支顶端等方法直接测得的距离摆放。银河系和仙女座星系是群里的两个主角，正以每秒约 110 公里相互靠近，约 45 亿年后相撞。' },
      { v: 'lv', t: '近邻星系：本地片与本地空洞', L: ALL, o: { zoa: false },
        x: '放大到 3000 万光年。这里是 Karachentsev 星表里 11 Mpc 内的近八百个星系，已切换到超星系坐标（水平面为超星系面）。附近的星系大多排在一个薄薄的“本地片”里，半人马座 A、M81、玉夫座、马菲等星系群围在本星系群四周；本地片的一侧几乎空无一物，那是宽达上亿光年的本地空洞，我们正被它“推”开。' },
      { v: 'virgo', t: '室女座星系团与本超星系团', L: ALL, o: { zoa: false },
        x: '约 5500 万光年外的室女座星系团有一千多个成员，是本超星系团的核心，本星系群只是它边缘的一个小群，正以每秒两三百公里向它落去。正因为这种下落，单看红移，室女座会被放到 7000 万光年开外；本页在这个范围内用 Cosmicflows-4 的直接测距改正了距离。左右对望的天炉座、波江座星系群在超星系面的另一侧。' },
      { v: 'lan', t: '拉尼亚凯亚与巨引源', L: ALL, o: { iso: true },
        x: '再放大十倍。2M++ 的七万多个星系几乎覆盖全天。金色的轮廓是本页由它们的近红外光度算出的高密度区：超星系团。2014 年 Tully 等人按星系的本动速度划出“拉尼亚凯亚”超星系团（夏威夷语“无尽的天空”）：约十万个星系、直径约 5 亿光年，银河系和室女座星系团都在其中，所有成员都朝着它的引力中心——巨引源（矩尺座、半人马座星系团一带）流去。' },
      { v: 'zoa', t: '银道遮挡带：被银河系挡住的宇宙', L: ALL, o: { zoa: true, iso: true },
        x: '回到银道坐标，从侧面看。星系分布中间横着一道楔形缺口（红色）：银河系盘面的尘埃与密集恒星挡住了银纬 ±8° 内约十分之一的天空，光学与近红外巡天在那里几乎测不到河外星系。巨引源恰好藏在这道缺口后面，所以它的真面目要靠 X 射线、射电（中性氢 21 厘米谱线）巡天才能拼出来。' },
      { v: 'sc', t: '超星系团与长城', L: ALL, o: { iso: true },
        x: '约 3 亿光年外，后发座与狮子座星系团连成 “CfA2 长城”——1989 年第一张大规模红移图上发现的“人形”结构；英仙–双鱼超星系团链在银道遮挡带的另一侧；6.5 亿光年外的沙普利超星系团是近邻宇宙中质量最大的结构，它的引力可能也在拉动我们。注意每个巡天在近处密、远处稀：越远只剩越亮的星系，“远处补偿”滑块可以部分抵消这种选择效应。' },
      { v: 'web', t: '宇宙网与宇宙纤维', L: ALL, o: { fil: true },
        x: '拉远到数十亿光年，并切出穿过银河系、沿天赤道的一层（经典的 SDSS “切片图”）。SDSS 与 DESI 的星系显露出宇宙网：星系沿纤维和墙排列，围出一个个巨大的空洞，像海绵或泡沫。约 10 亿光年外横贯画面的星系墙是斯隆长城（2003 年发现，长约 14 亿光年）。蓝色细线是 Tempel 等人 2014 年用统计模型在 SDSS 星系中找出的纤维“脊线”：星系、星系群像串珠一样挂在纤维上，纤维在交汇处汇成星系团；宇宙中约一半的物质在纤维里，而它们只占约 6% 的体积。两道扇形是 SDSS 与 DESI 的观测锥，顶点就是银河系：我们只能在测过的方向上看见宇宙网。' },
      { v: 'fog', t: '上帝之指', L: ALL, o: { sys: false }, fig: 'fog',
        x: '这是后发座星系团（3.2 亿光年外，上千个成员），现在显示的是原始的红移空间：团内星系以每秒上千公里的速度乱窜，红移混入了这部分速度，整个星系团被拉成一根指向银河系的长“手指”，几乎所有富星系团都是如此。点下面的按钮，用巡天团队的星系群表把成员星系收回团内。' },
      { v: 'voids', t: '宇宙空洞', L: ['sdss', 'desi', 'mpp'], o: { void: true },
        x: '蓝色的雾标出 DESI 第一期数据中找到的三千多个空洞（DESIVAST 星表）：直径多在 4000 万到 2 亿光年之间，里面的星系密度不到平均值的十分之一。空洞占了宇宙体积的大半。著名的牧夫座空洞（7 亿光年外，直径约 3 亿光年）在 DESI 天区之外，只在 2M++ 与 SDSS 中能看到。' },
      { v: 'deep', t: '深空：越远，越早', L: ALL, o: {},
        x: '拉到最远。红色、蓝色、紫色依次是亮红星系（光行 40–80 亿年）、发射线星系和类星体（最远约 120 亿年前，宇宙不到 20 亿岁）。光从那里走到我们需要上百亿年，所以越远的地方我们看到的越是它年轻时的样子；而宇宙在这期间膨胀，它们今天的距离（本页画的共动距离）比光行距离还远。类星体之外的大片空白，是星系巡天还够不到的地方。这些亮红星系里还藏着一个肉眼看不见、只能靠统计上百万对星系才测得出来的尺度——重子声学振荡，见“数据与方法”。' },
      { v: 'cmb', t: '宇宙微波背景', L: ALL, o: { cmb: true },
        x: '最外层是 Planck 卫星测得的宇宙微波背景（红、蓝为 ±几百微开的温度起伏），画在约 ' + fmtLy(MAN.cmb_r * MPC_LY) + '（共动距离）的球面上：那是宇宙约 38 万岁时、光第一次能够自由传播的“最后散射面”，光行约 ' + fmtGyr(cmbGyr) + '。这些微小的起伏就是后来长成星系团、纤维与空洞的种子。拖动旋转，或缩放回到银河系。' },
      { v: 'lg', t: '回到银河系', L: ALL, o: { zoa: false }, link: true,
        x: '一路回到出发点。我们看到的每一个光点都是人类望远镜真实测到的天体，但它们只拼出了宇宙的一角：天区的缺口、远处的稀疏、银道面的遮挡，都是认知的边界。想看银河系里的恒星，请去本站的“三维银河”（Gaia DR4）。导览结束：拖动、缩放，或点右侧的尺度栏自由探索。' }
    ];
    TOUR.forEach(function (s, i) { s.k = (i + 1) + ' / ' + TOUR.length; });
  }

  // ---------------- UI ----------------
  function fmt(n) { return n >= 1e4 ? (n / 1e4).toFixed(n >= 1e5 ? 0 : 1) + ' 万' : String(n); }
  function setLayer(L, on) { L.on = on; if (L.cb) L.cb.checked = on; }
  function buildUI() {
    var ul = $('layers');
    LAYERS.forEach(function (L) {
      if (!L.parts.length || L.hidden) return;
      var li = document.createElement('li');
      li.innerHTML = '<input type="checkbox"' + (L.on ? ' checked' : '') + ' aria-label="' + L.name + '"><span class="nm"><span class="sw"></span>' + L.name +
        '</span><span class="ct" id="ct_' + L.id + '"></span><span class="mt">' + L.src + ' · ' + L.dist + '</span><span class="ds">' + L.desc + '</span>';
      var cb = li.querySelector('input'); L.cb = cb;
      cb.addEventListener('change', function () { setLayer(L, cb.checked); if (cb.checked) L.awake = true; allocate(); });
      li.addEventListener('click', function (e) { if (e.target !== cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); } });
      L.swEl = li.querySelector('.sw'); ul.appendChild(li);
    });
    var vw = $('views');
    Object.keys(V).forEach(function (k) {
      var b = document.createElement('button'); b.textContent = V[k].name; b.dataset.v = k;
      b.onclick = function () { endTour(); goView(k); setCaptionForView(k); history.replaceState(null, '', '#' + k); }; vw.appendChild(b);
    });
    // about: layer table, BAO and CMB numbers
    $('aboutRows').innerHTML = LAYERS.filter(function (L) { return L.parts.length && !L.hidden; }).map(function (L) {
      return '<tr><td>' + L.name + '</td><td>' + L.src + '</td><td>' + L.count.toLocaleString('zh-CN') + (L.wAll > 1.01 ? '（抽样自 ' + Math.round(L.count * L.wAll).toLocaleString('zh-CN') + '）' : '') + '</td><td>' + L.dist + '</td></tr>';
    }).join('');
    if (MAN.bao) $('baoAbout').innerHTML = '本页用 DESI DR1 北银冠的亮红星系（' + MAN.bao.n_data.toLocaleString('zh-CN') + ' 个，0.4 &lt; <i>z</i> &lt; 1.1）与官方随机点星表（' + MAN.bao.n_rand.toLocaleString('zh-CN') + ' 个）按 Landy–Szalay 估计量计算两点相关函数 ξ(<i>s</i>)，权重为 WEIGHT × WEIGHT_FKP，距离用本页的宇宙学参数。<i>s</i><sup>2</sup>ξ 在 ' + Math.round(MAN.bao.peak) + ' Mpc 附近有一个凸起，就是重子声学振荡的特征尺度（DESI 合作组以 Planck 参数给出的声视界约 147 Mpc；本页 <i>H</i><sub>0</sub> = 70 的距离尺度下约 142 Mpc）。这只是一个演示：样本经过抽样、没有做重建，误差也较大，严格的测量见 DESI 合作组 2024、2025 年的论文。' + baoSvg(360, 150);
    $('cmbR').textContent = (MAN.cmb_r / 1000).toFixed(1) + ' Gpc（' + fmtLy(MAN.cmb_r * MPC_LY) + '）';
  }
  function baoSvg(W, H) {
    var b = MAN.bao; if (!b) return '';
    var xs = b.s, ys = b.s2xi, x0 = 20, x1 = 200, y0 = -60, y1 = 220;
    var X = function (x) { return (30 + (x - x0) / (x1 - x0) * (W - 40)).toFixed(1); }, Y = function (y) { return (H - 22 - (Math.max(y0, Math.min(y1, y)) - y0) / (y1 - y0) * (H - 32)).toFixed(1); };
    var path = xs.map(function (x, i) { return (i ? 'L' : 'M') + X(x) + ',' + Y(ys[i]); }).join('');
    var dots = xs.map(function (x, i) { return '<circle cx="' + X(x) + '" cy="' + Y(ys[i]) + '" r="2"/>'; }).join('');
    var ticks = [50, 100, 150, 200].map(function (t) { return '<text x="' + X(t) + '" y="' + (H - 6) + '">' + t + '</text>'; }).join('');
    return '<svg class="bao" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="DESI 亮红星系的相关函数，峰值约 ' + Math.round(b.peak) + ' Mpc">' +
      '<line class="ax" x1="30" x2="' + (W - 10) + '" y1="' + Y(0) + '" y2="' + Y(0) + '"/>' +
      '<line class="pk" x1="' + X(b.peak) + '" x2="' + X(b.peak) + '" y1="6" y2="' + (H - 22) + '"/>' +
      '<path d="' + path + '"/>' + dots + ticks +
      '<text class="yl" x="4" y="12">s²ξ(s)</text><text class="xl" x="' + (W - 10) + '" y="' + (H - 6) + '" text-anchor="end">s (Mpc)</text>' +
      '<text class="pl" x="' + (+X(b.peak) + 4) + '" y="16">' + Math.round(b.peak) + ' Mpc</text></svg>';
  }
  function setCaptionForView(k) {
    var t = TOUR.filter(function (s) { return s.v === k; })[0];
    $('capKicker').textContent = '视角'; $('capTitle').textContent = V[k].name;
    $('capText').textContent = t ? t.x : ''; capFig(t && t.fig);
    markView(k);
  }
  function markView(k) { Array.prototype.forEach.call($('views').children, function (b) { b.classList.toggle('on', b.dataset.v === k); }); }
  function capFig(kind) {
    var el = $('capFig'); el.innerHTML = '';
    if (kind === 'fog') {
      el.innerHTML = '<button id="fogBtn" class="capbtn"></button>';
      var b = $('fogBtn'), lab = function () { b.textContent = st.sys ? '↺ 放开：看原始的红移空间' : '✓ 收回：按星系群消除上帝之指'; };
      lab(); b.onclick = function () { st.sys = !st.sys; $('sys').checked = st.sys; lab(); allocate(); };
    }
  }

  var tourIdx = -1;
  function applyOverlays(o) {
    o = o || {};
    $('fil').checked = !!o.fil; $('voidCb').checked = !!o.void; $('iso').checked = !!o.iso;
    $('zoa').checked = !!o.zoa; $('cmbCb').checked = o.cmb !== undefined ? o.cmb : true;
    st.sys = o.sys !== false; $('sys').checked = st.sys;
    overlays();
  }
  function showTour(i) {
    tourIdx = (i + TOUR.length) % TOUR.length; var s = TOUR[tourIdx];
    $('capNav').hidden = false; $('capKicker').textContent = '导览 ' + s.k; $('capTitle').textContent = s.t; $('capText').textContent = s.x;
    if (s.link) { var a = document.createElement('a'); a.href = '../../gaia-dr4/galaxy3d/'; a.textContent = ' 去看三维银河 →'; a.className = 'caplink'; $('capText').appendChild(a); }
    $('tourStep').textContent = (tourIdx + 1) + ' / ' + TOUR.length;
    LAYERS.forEach(function (L) { if (L.hidden) return; setLayer(L, s.L.indexOf(L.id) >= 0); });
    applyOverlays(s.o);
    capFig(s.fig);
    goView(s.v); markView(s.v); closePanelMobile(); allocate();
  }
  function endTour() {
    if (tourIdx < 0) return; tourIdx = -1; $('capNav').hidden = true; capFig(null);
    LAYERS.forEach(function (L) { if (!L.hidden && !L.off) setLayer(L, true); }); allocate();
  }
  $('tourStart').onclick = function () { showTour(0); };

  // ---------------- frame: Galactic or supergalactic plane horizontal ----------------
  var Q_GAL = new THREE.Quaternion(), Q_SG = new THREE.Quaternion(), frameTw = null, curFrame = 'gal';
  function setFrame(f, instant) {
    if (f === curFrame && !instant) return; curFrame = f; $('sgf').checked = f === 'sg';
    var q1 = f === 'sg' ? Q_SG : Q_GAL;
    if (instant) { world.quaternion.copy(q1); frameTw = null; } else frameTw = { q0: world.quaternion.clone(), q1: q1, s: performance.now() };
    dirty();
  }
  function stepFrame(now) {
    if (!frameTw) return false;
    var u = Math.min(1, (now - frameTw.s) / 1600), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
    world.quaternion.copy(frameTw.q0).slerp(frameTw.q1, e);
    if (u >= 1) frameTw = null; return true;
  }

  // ---------------- navigation ----------------
  var held = {};
  var MOVE = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1, KeyA: 1, KeyD: 1, KeyW: 1, KeyS: 1, KeyQ: 1, KeyE: 1, Equal: 1, Minus: 1, NumpadAdd: 1, NumpadSubtract: 1 };
  var SPEEDKEY = { Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1 };
  function typing(e) { var t = e.target; return t.closest && (t.closest('select,textarea,dialog,input[type=range]') || (t.matches('input') && !/checkbox|radio/.test(t.type))); }
  addEventListener('keydown', function (e) {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (nav.mode === 'fly' && SPEEDKEY[e.code]) { e.preventDefault(); speedStep(SPEEDKEY[e.code]); return; }
    if (MOVE[e.code]) { held[e.code] = true; held.shift = e.shiftKey; tween = null; lookTween = null; e.preventDefault(); dirty(); return; }
    if (e.key === 'Shift') { held.shift = true; return; }
    if (e.target.closest && e.target.closest('button,a')) { if (e.key === ' ' || e.key === 'Enter') return; }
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
  function keyMove(dt) {
    var h = (held.ArrowLeft || held.KeyA ? 1 : 0) - (held.ArrowRight || held.KeyD ? 1 : 0);
    var v = (held.ArrowUp || held.KeyW ? 1 : 0) - (held.ArrowDown || held.KeyS ? 1 : 0);
    var z = (held.Equal || held.NumpadAdd || held.KeyE ? 1 : 0) - (held.Minus || held.NumpadSubtract || held.KeyQ ? 1 : 0);
    if (!h && !v && !z) return false;
    kbOff.copy(camera.position).sub(controls.target);
    if (held.shift && (h || v)) {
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
  // ---- 漫游: speed follows the scale of the place (0.3 x the distance to the nearest landmark per second) ----
  var nav = { mode: 'orbit', yaw: 0, pitch: 0, vel: new THREE.Vector3(), lvl: 0, joy: [0, 0], touch: matchMedia('(pointer:coarse)').matches, hudT: 0 };
  var FOV = { orbit: 50, fly: 66 }, LANDMARKS = [], lookTween = null;
  var vF = new THREE.Vector3(), vR = new THREE.Vector3(), vD = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  function nearD(p) { var d = 1e9; for (var i = 0; i < LANDMARKS.length; i++) d = Math.min(d, p.distanceTo(LANDMARKS[i].wp)); return d; }
  function flySpeed() { return Math.min(30000, Math.max(0.01, 0.3 * nearD(camera.position))) * Math.pow(2, nav.lvl); }
  function focusR() { return Math.min(20000, Math.max(0.05, 0.8 * nearD(camera.position))); }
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
    $('capKicker').textContent = fly ? '漫游模式' : '沙盘模式'; capFig(null);
    $('capTitle').textContent = fly ? '在宇宙中飞行' : '围绕一个中心观察';
    $('capText').textContent = fly
      ? (t ? '左下角摇杆前后左右移动，单指拖动环顾四周，双指张开向前滑行、捏合后退；双击某处转向那里，点带圆圈的名称飞过去。速度随所在位置的尺度自动调整：在本星系群里每秒几十万光年，在宇宙网里每秒上亿光年。'
           : '拖动鼠标环顾四周；W S 前进后退，A D 左右平移，Q E 下降上升，方向键转向，按住 Shift 加速，滚轮向前滑行。速度随所在位置的尺度（离最近的星系团或银河系的远近）自动调整，+ − 再整体加减速。按 F 回到沙盘。')
      : (t ? '单指拖动旋转，双指开合缩放、拖动平移；双击某处把它设为中心并拉近，点带圆圈的名称飞过去。右侧尺度栏一键切换 10⁶ 到 10¹⁰ 光年的尺度。'
           : '拖动旋转，滚轮缩放，右键或 Shift + 拖动平移；双击某处把它设为中心并拉近，点带圆圈的名称飞过去。右侧尺度栏一键切换 10⁶ 到 10¹⁰ 光年的尺度。按 F 或点右上角“漫游”在宇宙中飞行。');
    markView(null);
  }
  function speedStep(d) { nav.lvl = Math.max(-5, Math.min(5, nav.lvl + d)); hud(); }
  function flyUpdate(dt, now) {
    var act = false;
    if (tween) return true;
    if (lookTween) {
      var u = Math.min(1, (now - lookTween.s) / 700), e = 1 - Math.pow(1 - u, 3);
      nav.yaw = lookTween.y0 + (lookTween.y1 - lookTween.y0) * e; nav.pitch = lookTween.p0 + (lookTween.p1 - lookTween.p0) * e;
      if (u >= 1) lookTween = null; act = true;
    }
    var mx = (held.KeyD ? 1 : 0) - (held.KeyA ? 1 : 0) + nav.joy[0], my = (held.KeyE ? 1 : 0) - (held.KeyQ ? 1 : 0), mz = (held.KeyW ? 1 : 0) - (held.KeyS ? 1 : 0) - nav.joy[1];
    var ty = (held.ArrowLeft ? 1 : 0) - (held.ArrowRight ? 1 : 0), tp = (held.ArrowUp ? 1 : 0) - (held.ArrowDown ? 1 : 0);
    var input = mx || my || mz || ty || tp || drag.n;
    if (ty || tp) { nav.yaw += ty * 1.1 * dt; nav.pitch += tp * 0.9 * dt; act = true; }
    if ($('spin').checked && !input && !lookTween) { nav.yaw -= 0.035 * dt; act = true; }
    nav.pitch = Math.max(-1.55, Math.min(1.55, nav.pitch));
    var sp = flySpeed() * (held.shift ? 4 : 1);
    fwd(vF); vR.set(Math.cos(nav.yaw), 0, -Math.sin(nav.yaw));
    vD.set(0, 0, 0).addScaledVector(vF, mz).addScaledVector(vR, mx).addScaledVector(UP, my);
    if (vD.lengthSq() > 1) vD.normalize();
    nav.vel.lerp(vD.multiplyScalar(sp), 1 - Math.exp(-dt * 5));
    if (nav.vel.lengthSq() < sp * sp * 1e-6) nav.vel.set(0, 0, 0); else { camera.position.addScaledVector(nav.vel, dt); act = true; }
    camera.rotation.set(nav.pitch, nav.yaw, 0, 'YXZ');
    controls.target.copy(camera.position).addScaledVector(vF, focusR());
    return act || !!input;
  }
  function glide(k) { nav.vel.addScaledVector(fwd(vF), flySpeed() * k); tween = null; dirty(); }
  function hud() { if (nav.mode !== 'fly') return; var f = Math.pow(2, nav.lvl); $('spd').textContent = '×' + (f >= 1 ? f : '1/' + (1 / f)); $('spd').title = '当前速度约每秒 ' + fmtLy(flySpeed() * MPC_LY); }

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
    if (drag.n === 1) { var k = camera.fov * D2R / innerHeight; nav.yaw += (e.clientX - q.x) * k; nav.pitch += (e.clientY - q.y) * k; }
    q.x = e.clientX; q.y = e.clientY;
    if (drag.n === 2) { var d = pinchD(); if (drag.d0 > 0 && d > 0) glide(Math.log(d / drag.d0) * 10); drag.d0 = d; }
    dirty();
  });
  function up(e) {
    if (drag.t0 && e.pointerType !== 'mouse') {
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
  // depth under the cursor: median distance of the drawn points within rpx pixels of the ray (in the world group's frame)
  var qInv = new THREE.Quaternion();
  function pickDepth(dirW, rpx) {
    qInv.copy(world.quaternion).invert();
    var dir = dirW.clone().applyQuaternion(qInv), c = camera.position.clone().applyQuaternion(qInv);
    var tan = rpx * 2 * Math.tan(camera.fov * D2R / 2) / innerHeight, t2 = tan * tan, ds = [];
    PARTS.forEach(function (P) {
      if (!P.L.on || P.L.fade < 0.05 || !active(P) || !P.drawn || P.L.id === 'void') return;
      var lo = P.lo, hi = P.hi;
      P.chunks.forEach(function (ch) {
        if (!ch || !ch.visible) return;
        var a = ch.geometry.attributes.position.array, n = Math.min(ch.geometry.drawRange.count, a.length / 3);
        for (var k = 0; k < n; k++) {
          var x = lo[0] + (a[k * 3] / 32767 * 0.5 + 0.5) * (hi[0] - lo[0]) - c.x, y = lo[1] + (a[k * 3 + 1] / 32767 * 0.5 + 0.5) * (hi[1] - lo[1]) - c.y,
            z = lo[2] + (a[k * 3 + 2] / 32767 * 0.5 + 0.5) * (hi[2] - lo[2]) - c.z, al = x * dir.x + y * dir.y + z * dir.z;
          if (al > 1e-4 && x * x + y * y + z * z - al * al < t2 * al * al) ds.push(al);
        }
      });
    });
    if (ds.length < 3) return 0;
    ds.sort(function (a, b) { return a - b; });
    return ds[ds.length >> 1];
  }
  function goTo(p, R) {
    var dir = camera.position.clone().sub(p), d = dir.length();
    if (d < 1e-6) dir.copy(fwd(vF)).negate(); dir.normalize();
    var r1 = Math.max(controls.minDistance, Math.min(d, R));
    tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: p.clone(), c1: p.clone().addScaledVector(dir, r1), s: performance.now(), d: 2200 };
    lookTween = null; nav.vel.set(0, 0, 0); markView(null); dirty();
  }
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
  if (window.ResizeObserver) new ResizeObserver(placeJoy).observe($('caption'));
  Array.prototype.forEach.call(document.querySelectorAll('#modeSeg button'), function (b) { b.onclick = function () { setMode(b.dataset.m); }; });
  $('homeBtn').onclick = function () {         // the Milky Way back to the centre of the view, same distance and direction
    var off = camera.position.clone().sub(controls.target), t1 = new THREE.Vector3();
    if (nav.mode === 'fly') setMode('orbit', true);
    tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: t1, c1: t1.clone().add(off), s: performance.now(), d: 1400 }; dirty();
  };
  Array.prototype.forEach.call(document.querySelectorAll('#zoomRail button[data-z]'), function (b) { b.onclick = function () { endTour(); goView(b.dataset.z); setCaptionForView(b.dataset.z); history.replaceState(null, '', '#' + b.dataset.z); }; });
  $('spdUp').onclick = function () { speedStep(1); };
  $('spdDn').onclick = function () { speedStep(-1); };
  $('tourNext').onclick = function () { showTour(tourIdx + 1); };
  $('tourPrev').onclick = function () { showTour(tourIdx - 1); };
  $('tourExit').onclick = function () { endTour(); modeCaption(); };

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

  // overlays: built lazily, faded with the scale of the view in frame()
  function overlays() {
    if ($('iso').checked) loadIso();
    if ($('fil').checked) loadFil();
    if ($('cmbCb').checked) makeCmb();
    byId['void'].on = $('voidCb').checked; if (byId['void'].on) byId['void'].awake = true;
    allocate(); dirty();
  }
  ['iso', 'fil', 'cmbCb', 'zoa', 'voidCb'].forEach(function (id) { $(id).onchange = overlays; });
  $('rings').onchange = function () { dirty(); };
  $('slab').onchange = function () { if (slabCb.checked && !sliceSet) setPlane('eq'); sliceSet = true; slabUI(); dirty(); };
  $('slabPlane').onchange = function () { setPlane(this.value); slabUI(); };
  $('slabTilt').oninput = function () { orientSlice(); slabUI(); };
  $('slabW').oninput = function () { slabUI(); dirty(); };
  $('slabAlign').onclick = function () { setPlane('view'); slabUI(); };
  $('sys').onchange = function () { st.sys = this.checked; allocate(); capFig(tourIdx >= 0 ? TOUR[tourIdx].fig : null); };
  $('sgf').onchange = function () { setFrame(this.checked ? 'sg' : 'gal'); };
  $('lbls').onchange = function () { labelsEl.style.display = this.checked ? '' : 'none'; dirty(); };
  $('spin').onchange = function () { controls.autoRotate = this.checked; controls.autoRotateSpeed = 0.35; dirty(); };
  $('exposure').oninput = function () { syncUI(); applyGains(); };
  $('sharp').oninput = function () { syncUI(); applyGains(); };
  $('comp').oninput = function () { st.comp = +this.value; syncUI(); applyGains(); };
  var st = { lum: false, survey: false, sys: true, comp: 0.6 };
  Array.prototype.forEach.call(document.querySelectorAll('#segW button'), function (b) { b.onclick = function () { st.lum = b.dataset.v === 'lum'; syncUI(); applyGains(); }; });
  Array.prototype.forEach.call(document.querySelectorAll('#segC button'), function (b) { b.onclick = function () { st.survey = b.dataset.v === 'survey'; syncUI(); applyGains(); }; });
  function syncUI() {
    document.querySelectorAll('#segW button').forEach(function (b) { var on = (b.dataset.v === 'lum') === st.lum; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    document.querySelectorAll('#segC button').forEach(function (b) { var on = (b.dataset.v === 'survey') === st.survey; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    var ev = +$('exposure').value; $('expVal').textContent = '×' + Math.pow(2, ev).toFixed(ev < -1 ? 2 : 1);
    var sh = +$('sharp').value; $('sharpVal').textContent = sh < 0.2 ? '柔和' : sh < 0.5 ? '适中' : sh < 0.85 ? '锐利' : '极锐';
    $('comp').value = st.comp; $('compVal').textContent = Math.round(st.comp * 100) + '%';
    LAYERS.forEach(function (L) {
      if (!L.swEl) return;
      L.swEl.style.background = st.survey ? L.sc : L.tint || 'linear-gradient(90deg,#8fb0ff,#fff3e2,#ffbb6e)';
      L.swEl.style.color = st.survey ? L.sc : L.tint || '#ffd7a8';
    });
    $('modeHint').innerHTML = (st.lum ? '光度：亮度正比于星系的光度，星系团中心的大质量椭圆星系最亮，看得出光与质量集中在哪里。' : '星系数：每个星系一样亮，看的是星系分布在哪里。') +
      ' 远处补偿 ' + Math.round(st.comp * 100) + '%：按各巡天自己的密度–距离曲线加亮远处的星系（100% 为完全补偿，最多 200 倍）。';
    $('mleg').innerHTML = st.survey ? LAYERS.filter(function (L) { return L.parts.length && !L.hidden; }).map(function (L) { return '<i style="color:' + L.sc + '">● ' + L.name + '</i>'; }).join('') : '';
  }
  var budgetSel = $('budget');
  budgetSel.value = isMobile ? '1000000' : '3500000';
  budgetSel.onchange = function () { allocate(); };

  // ---------------- budget & gains ----------------
  var MAN = null;
  function allocate() {
    var B = +budgetSel.value;
    PARTS.forEach(function (P) { P.target = 0; });
    var nc = 0, live = function (L) { return L.on && L.awake; };
    PARTS.forEach(function (P) { if (live(P.L) && P.L.full && active(P)) { P.target = P.count; nc += P.count; } });
    var rest = Math.max(0, B - nc), ps = PARTS.filter(function (P) { return live(P.L) && !P.L.full && active(P); });
    var want = function (P, f) { return Math.min(P.count, Math.round(P.count * f * (P.L.share || 1))); };
    var sum = function (f) { return ps.reduce(function (s, P) { return s + want(P, f); }, 0); };
    var lo = 0, hi = 1;
    if (sum(1) <= rest) lo = 1; else for (var k = 0; k < 40; k++) { var mid = (lo + hi) / 2; if (sum(mid) > rest) hi = mid; else lo = mid; }
    ps.forEach(function (P) { P.target = want(P, lo); });
    if (MAN) { pump(); updateDraw(); }
  }
  var K0 = 0.05, autoK = 1, minK = 1;
  // automatic exposure: the number of galaxies behind each pixel grows roughly linearly with the size of the view, so
  // the brightness per galaxy falls with it (close up every galaxy is a distinct dot, far out they merge into a glow);
  // a slice holds only a thin layer of them and is brightened accordingly
  function autoExposure(s) {
    var k = Math.min(40, Math.max(0.12, Math.pow(1000 / Math.max(s, 0.5), 0.75)));
    if (SLAB.w.value > 0) k *= Math.min(5, Math.max(1, Math.sqrt(s / (2 * SLAB.w.value))));
    return k;
  }
  function applyGains() {
    var ex = Math.pow(2, +$('exposure').value);
    PARTS.forEach(function (P) {
      var u = P.mat.uniforms;
      u.uK.value = ex * K0 * autoK * perPoint(P) * (P.L.gain || 1) * (st.lum ? 0.6 : 1) * (HDR ? 1 : 0.35) * P.L.fade;
      u.uLum.value = st.lum ? 1 : 0; u.uColMode.value = st.survey ? 1 : 0;
      u.uColor.value.set(st.survey ? P.L.sc : (P.L.tint || P.L.sc));
      u.uComp.value = P.L.full && P.L.id !== 'mpp' ? 0 : st.comp; u.uSharp.value = P.L.sharp !== undefined ? P.L.sharp : +$('sharp').value;
    });
    dirty();
  }
  function active(P) { return !P.alt || (P.alt === 'sys') === st.sys; }
  function perPoint(P) { return P.w * (P.count / Math.max(1, P.drawn || P.count)); }

  // ---------------- data loading ----------------
  var queue = [], inflight = 0, MAXF = 6, bytesTotal = 0, bytesDone = 0, ptsDone = 0, doneTimer = 0;
  function pump() {
    var need = [];
    PARTS.forEach(function (P) {
      var acc = 0;
      P.files.forEach(function (f, i) { if (acc < P.target && !P.req[i]) need.push({ P: P, i: i, k: acc / Math.max(1, P.target) + (P.L.deep ? 0.5 : 0) }); acc += f[1]; });
    });
    need.sort(function (a, b) { return a.k - b.k; });
    need.forEach(function (n) { n.P.req[n.i] = true; queue.push(n); bytesTotal += n.P.files[n.i][1] * 8; });
    queue.sort(function (a, b) { return a.k - b.k; });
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
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    var pts = new THREE.Points(g, P.mat); pts.frustumCulled = false;
    P.chunks[i] = pts; P.L.group.add(pts);
    drawSoon();
  }
  var drawPending = false;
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
      var d = 0; L.parts.forEach(function (P) { if (active(P)) d += P.drawn; }); L.drawn = d; shown += L.on && L.fade > 0.05 && !L.hidden ? d : 0;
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
    if (busy) { li.textContent = '正在载入 ' + mb(bytesDone) + ' / ' + mb(bytesTotal) + ' MB · 已到 ' + fmt(ptsDone) + '个天体'; li.classList.add('on'); }
    else if (bytesTotal) { li.textContent = '已载入 ' + mb(bytesDone) + ' MB'; doneTimer = setTimeout(function () { li.classList.remove('on'); }, 2500); }
  }

  // ---------------- camera animation ----------------
  var tween = null;
  function look(v) { $('exposure').value = v.ex || 0; st.comp = v.comp !== undefined ? v.comp : st.comp; syncUI(); applyGains(); }
  function viewCam(v) {
    var t1 = new THREE.Vector3().fromArray(v.t);
    if (v.fr === 'sg') t1.applyQuaternion(Q_SG); else t1.applyQuaternion(Q_GAL);
    return { t: t1, c: t1.clone().add(new THREE.Vector3().fromArray(v.c).multiplyScalar(fitK())) };
  }
  function goView(k, instant) {
    var v = V[k]; if (!v) return;
    look(v); deepForce = !!v.deep; slabCb.checked = !!v.slab; if (v.thick) setThick(v.thick);
    var on = v.on || []; ['iso', 'fil', 'voidCb', 'zoa'].forEach(function (id) { $(id).checked = on.indexOf(id) >= 0; }); if (on.indexOf('cmbCb') >= 0) $('cmbCb').checked = true; if ((v.off || []).indexOf('cmbCb') >= 0) $('cmbCb').checked = false; overlays();
    if (v.raw && st.sys) { st.sys = false; rawByView = true; $('sys').checked = false; allocate(); }
    else if (!v.raw && rawByView && !st.sys) { st.sys = true; $('sys').checked = true; allocate(); }
    if (!v.raw) rawByView = false; setMode('orbit', true); lookTween = null; nav.vel.set(0, 0, 0);
    setFrame(v.fr || 'gal');
    var tc = viewCam(v);
    if (v.slab) sliceSet = true;
    if (v.slab) setPlane(v.slab, new THREE.Vector3().fromArray(v.t), tc.t.clone().sub(tc.c).applyQuaternion((v.fr === 'sg' ? Q_SG : Q_GAL).clone().invert()));
    slabUI();
    if (instant) { setFrame(v.fr || 'gal', true); tc = viewCam(v); controls.target.copy(tc.t); camera.position.copy(tc.c); camera.lookAt(controls.target); tween = null; }
    else tween = { t0: controls.target.clone(), c0: camera.position.clone(), t1: tc.t, c1: tc.c, s: performance.now(), d: 2600 };
    dirty();
  }
  function fitK() { var a = innerWidth / innerHeight; return a < 1.2 ? Math.pow(1.2 / a, 0.75) : 1; }
  function stepTween(now) {
    if (!tween) return false;
    var u = Math.min(1, (now - tween.s) / tween.d), e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    // log-distance interpolation of the zoom, and of the target's distance from the camera path: long zooms feel even
    var r0 = tween.c0.distanceTo(tween.t0), r1 = tween.c1.distanceTo(tween.t1);
    var tg = tween.t0.clone().lerp(tween.t1, e);
    var d0 = tween.c0.clone().sub(tween.t0).normalize(), d1 = tween.c1.clone().sub(tween.t1).normalize();
    var dir = d0.lerp(d1, e); if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0); dir.normalize();
    var r = Math.exp(Math.log(r0) + (Math.log(r1) - Math.log(r0)) * e);
    // when zooming out a lot, pull the target along so the new scene is centred early; when zooming in, late
    controls.target.copy(tg); camera.position.copy(tg).add(dir.multiplyScalar(r));
    if (nav.mode === 'fly') { camera.lookAt(controls.target); syncYawPitch(); }
    if (u >= 1) tween = null;
    return true;
  }

  // ---------------- render loop ----------------
  var needs = true; function dirty() { needs = true; }
  controls.addEventListener('change', dirty);
  controls.addEventListener('start', function () { tween = null; });
  var tmp = new THREE.Vector3();
  function resize() {
    var w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (rt) rt.setSize(Math.round(w * DPR), Math.round(h * DPR));
    setPx(); placeJoy();
  }
  function setPx() {
    var px = innerHeight * DPR / (2 * Math.tan(camera.fov * Math.PI / 360));
    PARTS.forEach(function (P) { var u = P.mat.uniforms; u.uPx.value = px; u.uMinPx.value = (P.L.minPx || 1.35) * DPR * (P.L.id === 'void' ? 1 : minK); u.uMaxPx.value = Math.max(u.uMinPx.value, P.L.maxPx * DPR); });
    dirty();
  }
  addEventListener('resize', resize);
  // scale-dependent visibility: s = how far we look (orbit: distance to the target; fly: distance from the Milky Way)
  function sstep(a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
  var deepForce = false, rawByView = false, sliceSet = false;
  function scaleFades(s) {
    var changed = false;
    if (deepForce && s < 800 && !tween) deepForce = false;
    LAYERS.forEach(function (L) {
      var f = L.deep ? (deepForce ? 1 : sstep(1800, 6000, s)) : L.id === 'void' ? sstep(40, 160, s) * (1 - sstep(9000, 20000, s)) : L.id === 'sdss' || L.id === 'desi' ? 1 - 0.75 * sstep(5000, 16000, s) : 1;
      if (Math.abs(f - L.fade) > 0.005) { L.fade = f; changed = true; }
      L.group.visible = L.on && f > 0.004;
      if (L.deep && L.on && f > 0 && !L.awake) { L.awake = true; allocate(); }
    });
    if (changed) applyGains();
    // overlays
    if (zoaMesh) { zoaMesh.material.opacity = $('zoa').checked ? 0.22 * sstep(40, 150, s) * (1 - sstep(2500, 6000, s)) : 0; zoaMesh.visible = zoaMesh.material.opacity > 0.003; }
    if (isoGroup) { ISO_FADE.value = sstep(60, 250, s) * (1 - sstep(3000, 8000, s)); isoGroup.visible = $('iso').checked && ISO_FADE.value > 0.01; }
    if (filLines) filLines.visible = $('fil').checked;
    if (cmbMesh) { var o = $('cmbCb').checked ? 0.9 * sstep(2500, 12000, s) : 0; cmbMesh.material.opacity = o; cmbMesh.visible = o > 0.003; }
    discs.forEach(function (d) { var o = d.o * (1 - sstep(4, 30, s)); d.m.material.opacity = o; d.m.visible = o > 0.003; });
    ringGroup.visible = $('rings').checked;
    rings.forEach(function (r) { var k = r.R / s, o = sstep(0.08, 0.25, k) * (1 - sstep(1.6, 4, k)); r.line.material.opacity = 0.45 * o; r.line.visible = o > 0.01 && ringGroup.visible; r.op = o; });
  }
  // scale bar and position read-out
  var NICE = [1, 2, 5];
  function scaleHud(s) {
    var wpp = 2 * s * Math.tan(camera.fov * D2R / 2) / innerHeight;    // Mpc per pixel at the target
    var target = 120 * wpp * MPC_LY, e = Math.pow(10, Math.floor(Math.log10(target))), best = e;
    NICE.forEach(function (n) { if (n * e <= target * 1.4) best = n * e; });
    var px = best / MPC_LY / wpp;
    $('scaleBar').firstChild.style.width = px.toFixed(0) + 'px'; $('scaleTxt').textContent = fmtLy(best);
    var p = nav.mode === 'fly' ? camera.position : controls.target, d = p.length();
    var t = d < 0.05 ? '中心：银河系' : (nav.mode === 'fly' ? '距银河系 ' : '中心距银河系 ') + fmtLy(d * MPC_LY);
    if (d > 30) { var z = zOfD(d); t += ' · 红移 ' + (z < 0.1 ? z.toFixed(3) : z < 2 ? z.toFixed(2) : z.toFixed(1)) + ' · 光行 ' + fmtGyr(tOfD(d)); }
    $('whereTxt').textContent = t;
  }
  var LMAX = isMobile ? 9 : 15;
  function hideLabel(l) { if (l.vis !== false) { l.el.style.opacity = 0; l.el.style.pointerEvents = 'none'; l.vis = false; } }
  function placeLabels(s) {
    if (labelsEl.style.display === 'none') return;
    var w = innerWidth, h = innerHeight, fly = nav.mode === 'fly', cp = camera.position, cand = [];
    for (var i = 0; i < labels.length; i++) {
      var l = labels[i];
      if (l.frame === 'view') l.wp.copy(l.p).applyQuaternion(ringGroup.quaternion); else l.wp.copy(l.p).applyQuaternion(world.quaternion);
      var ok;
      if (l.ring) ok = l.ring.op > 0.3 && ringGroup.visible;
      else if (l.test) ok = l.test(s);
      else { var dl = cp.distanceTo(l.wp); ok = fly ? dl > l.near * 0.3 && dl <= l.far : s >= l.near && s <= l.far; }
      if (ok && SLAB.w.value > 0 && l.frame !== 'view' && !l.test && l.kind !== 'mw') ok = Math.abs(l.p.dot(SLAB.n.value) - SLAB.d.value) < SLAB.w.value * 1.5;
      if (ok) { tmp.copy(l.wp).project(camera); ok = tmp.z < 1 && tmp.z > -1 && Math.abs(tmp.x) < 1.02 && Math.abs(tmp.y) < 1.02; }
      if (!ok) { hideLabel(l); continue; }
      l.sx = (tmp.x + 1) / 2 * w; l.sy = (1 - tmp.y) / 2 * h; l.sc = l.pr + (l.vis ? 1.5 : 0);
      cand.push(l);
    }
    cand.sort(function (a, b) { return b.sc - a.sc; });
    var boxes = [];
    for (var k = 0; k < cand.length; k++) {
      var c = cand[k];
      if (!c.wpx) c.wpx = c.el.offsetWidth || 70;
      var x0 = c.sx - 6, x1 = c.sx + c.wpx + 6, y0 = c.sy - 11, y1 = c.sy + 11, hit = boxes.length >= LMAX;
      for (var j = 0; !hit && j < boxes.length; j++) { var q = boxes[j]; hit = x0 < q[2] && x1 > q[0] && y0 < q[3] && y1 > q[1]; }
      if (hit) { hideLabel(c); continue; }
      boxes.push([x0, y0, x1, y1]);
      c.el.style.transform = 'translate(' + c.sx.toFixed(1) + 'px,' + c.sy.toFixed(1) + 'px) translateY(-50%)';
      if (!c.vis) { c.el.style.opacity = 1; c.el.style.pointerEvents = c.go ? 'auto' : 'none'; c.vis = true; }
    }
  }
  // ---- slice: a plane through the Milky Way (the apex of every survey cone), of fixed thickness, fixed in space.
  // Its orientation is one of a few reference planes (or the plane through the Milky Way and the centre of the view),
  // turned by a chosen angle about an axis that lies in the plane and passes through the Milky Way.
  var lastT = 0, hudT = 0, slabCb = $('slab');
  var slice = { n0: new THREE.Vector3(0, 1, 0), ax: new THREE.Vector3(1, 0, 0), n: new THREE.Vector3(0, 1, 0) };
  function thick() { return 3 * Math.pow(100, +$('slabW').value); }                       // full thickness, Mpc: 3 .. 300
  function setThick(T) { $('slabW').value = Math.log(T / 3) / Math.log(100); }
  function setPlane(kind, T, D) {
    // T: a point the plane should contain (centre of the view), D: line of sight, both in the Galactic frame
    var n0 = new THREE.Vector3(), ax = new THREE.Vector3(), sg = MAN.sg;
    if (kind === 'eq') { n0.copy(eqVec(0, 90, 1)).sub(SUN); ax.copy(eqVec(185, 0, 1)).sub(SUN); }      // SDSS / DESI north cap centre line
    else if (kind === 'sg') { n0.fromArray(sg.z); ax.fromArray(sg.x); }
    else if (kind === 'gal') { n0.set(0, 1, 0); ax.set(1, 0, 0); }
    else {
      kind = 'view'; D = (D || camera.getWorldDirection(new THREE.Vector3()).applyQuaternion(world.quaternion.clone().invert())).clone().normalize();
      T = T || controls.target.clone().applyQuaternion(world.quaternion.clone().invert());
      if (T.length() > 0.5) { ax.copy(T).normalize(); n0.copy(D).addScaledVector(ax, -D.dot(ax)); }
      if (n0.lengthSq() < 1e-6) { n0.copy(D); ax.crossVectors(n0, Math.abs(n0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)); }
    }
    n0.normalize(); ax.addScaledVector(n0, -ax.dot(n0)).normalize();
    slice.n0.copy(n0); slice.ax.copy(ax); $('slabPlane').value = kind; $('slabTilt').value = 0; orientSlice();
  }
  function orientSlice() { slice.n.copy(slice.n0).applyAxisAngle(slice.ax, +$('slabTilt').value * D2R); dirty(); }
  function slabUI() {
    document.body.classList.toggle('slab', slabCb.checked);
    $('slabVal').textContent = fmtLy(thick() * MPC_LY);
    var t = +$('slabTilt').value; $('tiltVal').textContent = (t > 0 ? '+' : '') + t + '°';
  }
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - (lastT || now)) / 1000); lastT = now;
    var moving = stepTween(now), ch;
    moving = stepFrame(now) || moving;
    if (nav.mode === 'fly') ch = flyUpdate(dt, now);
    else { moving = keyMove(dt) || moving; ch = controls.update() || controls.autoRotate; }
    var f = FOV[nav.mode];
    if (Math.abs(camera.fov - f) > 0.02) { camera.fov += (f - camera.fov) * (1 - Math.exp(-dt * 5)); camera.updateProjectionMatrix(); setPx(); moving = true; }
    if (!(needs || moving || ch)) return;
    needs = false;
    var s = nav.mode === 'fly' ? Math.max(camera.position.length(), 0.01) : camera.position.distanceTo(controls.target);
    // near and far planes follow the scale (points are not depth-tested; this only keeps the projection well conditioned)
    var nr = Math.max(1e-6, s * 1e-4), fr = Math.max(2e5, s * 10);
    if (Math.abs(camera.near / nr - 1) > 0.5 || camera.far < fr * 0.5) { camera.near = nr; camera.far = fr; camera.updateProjectionMatrix(); }
    scaleFades(s);
    if (slabCb.checked) {
      SLAB.n.value.copy(slice.n); SLAB.d.value = SUN.dot(slice.n); SLAB.w.value = thick() / 2;
      // distance rings lie in the slice, around the Milky Way: the classic wedge diagram
      ringGroup.quaternion.setFromUnitVectors(UP, tmp.copy(slice.n).applyQuaternion(world.quaternion));
    } else { SLAB.w.value = 0; ringGroup.quaternion.identity(); }
    SLAB.f.value = slabCb.checked ? 1e9 : nav.mode === 'fly' ? Math.max(focusR(), 0.01) : s;
    var ak = autoExposure(s); if (Math.abs(ak / autoK - 1) > 0.02) { autoK = ak; applyGains(); }
    SLAB.far.value = Math.min(1, (0.25 + 2.5 * st.comp) / autoK);
    var mk = 1 + 0.7 * (1 - sstep(30, 400, s)); if (Math.abs(mk - minK) > 0.02) { minK = mk; setPx(); }
    if (rt) { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, camera); renderer.setRenderTarget(null); renderer.render(post, postCam); }
    else renderer.render(scene, camera);
    placeLabels(s);
    if (now - hudT > 120) { hudT = now; scaleHud(s); if (nav.mode === 'fly') hud(); }
  }

  // ---------------- boot ----------------
  if (!renderer.getContext()) { $('capTitle').textContent = '此浏览器不支持 WebGL'; return; }
  fetch(DATA + 'manifest.json?v=' + VER).then(function (r) { return r.json(); }).then(function (M) {
    MAN = M; ZT = M.ztab;
    LAYERS.forEach(function (L) {
      var m = M.layers[L.id]; if (!m) return;
      var wsum = 0, nsum = 0;
      m.parts.forEach(function (p) {
        var P = { L: L, w: p.w, count: p.count, files: p.files, lo: p.lo, hi: p.hi, sel: p.sel, rmax: p.rmax, chunks: [], req: [], target: 0, drawn: 0, alt: p.alt };
        P.mat = makeMat(P); L.parts.push(P); if (P.alt !== 'raw') { L.count += P.count; wsum += P.w * P.count; nsum += P.count; } PARTS.push(P);
      });
      L.wAll = nsum ? wsum / nsum : 1;
    });
    // frames
    var sg = M.sg, sx = new THREE.Vector3().fromArray(sg.x), sy = new THREE.Vector3().fromArray(sg.y), sz = new THREE.Vector3().fromArray(sg.z);
    Q_SG.setFromRotationMatrix(new THREE.Matrix4().makeBasis(sx, sz, sy.clone().negate()).invert());
    defineViews(); buildUI(); syncUI();
    makeMilkyWay(); makeZoA();
    (M.galaxies || []).forEach(function (g) { addDisc(g[0], new THREE.Vector3(g[1], g[2], g[3]), g[4], g[5], [g[6], g[7], g[8]], [g[9], g[10], g[11]], 0.7); });
    // labels
    addLabel('银河系', [0, 0, 0], 'mw', 0, 1e9, 0.12);
    (M.labels || []).forEach(function (l) { addLabel(l[0], [l[1], l[2], l[3]], l[7], l[5], l[6], l[4]); });
    addLabel('宇宙微波背景（最后散射面）', galVec(300, 35, M.cmb_r * 0.999), 'cmb', 0, 0, 0, { test: function (s) { return $('cmbCb').checked && s > 9000; } });
    addLabel('银道遮挡带', galVec(250, 0, 160), 'zoa', 0, 0, 0, { test: function (s) { return $('zoa').checked && s > 60 && s < 1200; } });
    // distance rings: light years (powers of ten), then redshift shells
    [[1e6, '100 万光年'], [1e7, '1000 万光年'], [1e8, '1 亿光年'], [1e9, '10 亿光年']].forEach(function (r) { addRing(r[0] / MPC_LY, r[1]); });
    [0.5, 1, 2, 4].forEach(function (z) { addRing(dOfZ(z), 'z = ' + z + ' · 光行 ' + fmtGyr(tOfD(dOfZ(z))), 0x4a3d5e); });
    LANDMARKS = labels.filter(function (l) { return /big|cl|sc|gal|grp|mw/.test(l.kind); });
    setMode('orbit', true); resize(); setFrame('gal', true); overlays();
    var start = (location.hash || '').slice(1);
    if (V[start]) {
      goView(start, true); setCaptionForView(start);
    } else {
      var v0 = V.web; setFrame('gal', true); var t0 = viewCam(v0);
      controls.target.copy(t0.t); camera.position.copy(t0.t).add(new THREE.Vector3().fromArray(sph(9000, 40, 200)));
      goView('web'); markView('web');
      $('capKicker').textContent = '三维宇宙地图'; $('capTitle').textContent = '银河系周围的宇宙';
      $('capText').textContent = '每个光点都是人类巡天测到红移的一个真实星系：2M++ 覆盖全天的近邻宇宙，SDSS 与 DESI 的数百万个星系勾出更远处的宇宙网，再远是亮红星系、发射线星系与类星体。银河系在画面中央。拖动旋转、滚轮或双指缩放，右侧尺度栏一键跳到 10⁶–10¹⁰ 光年；点“开始导览”从银河系出发，走一遍十二站。';
    }
    allocate();
    requestAnimationFrame(frame);
  }).catch(function (e) { console.error(e); $('capTitle').textContent = '数据载入失败'; $('capText').textContent = String(e); });
})();
