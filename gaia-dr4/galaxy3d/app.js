/* Gaia DR4 · 三维银河
 * Layers of 8-byte records (int16 x3 position in the layer bbox, uint8 colour code, uint8 brightness code),
 * stored in random order: any prefix is a uniform random subsample, so chunks stream in progressively
 * and the point budget is simply a draw range.  Units: kpc, Galactocentric; three.js y = north Galactic pole.
 */
(function () {
  'use strict';
  // bump VER (here and in index.html) whenever app.js, style.css or data/ change: GitHub Pages lets browsers cache
  // files for 10 minutes, and an old app.js or old data chunks mixed with new files break the page
  var VER = '20261203c';
  var DATA = 'data/';
  var $ = function (id) { return document.getElementById(id); };
  var isMobile = matchMedia('(pointer:coarse)').matches || innerWidth < 760;

  // ---------------- layers ----------------
  // Layers are disjoint; each point stands for `weight` real Gaia stars (from the manifest).
  // colour = intrinsic BP-RP (same scale as the HR diagram); `color` is used only when colouring by distance method.
  var GRAD = 'linear-gradient(90deg,#a4beff,#eef0ff,#fff1dc,#ffc98a,#ff9a4a)';
  var LAYERS = [
    { id: 'nb', name: '太阳邻域恒星', method: '视差', desc: '全表 1.5% 的均匀随机样本中视差信噪比 &gt; 10 的星，<b>视差测距</b>。',
      size: 0.012, maxPx: 6, color: '#e6ebf5' },
    { id: 'disk', name: '银盘恒星', method: '光谱测光', desc: '全表 0.3% 的均匀随机样本中其余的星，<b>GSP-Phot 距离</b>（视差与 BP/RP 光谱联合推算，只取 4 kpc 以内），或视差信噪比 &gt; 5 的视差距离。',
      size: 0.03, maxPx: 6, color: '#7fd6a6' },
    { id: 'hot', name: '年轻大质量星', method: '视差', desc: '有效温度 &gt; 15 000 K、视差信噪比 &gt; 10 的 O、B 型星<b>全部</b>收录。它们只活几千万年，聚在出生的星协里，标出旋臂。',
      size: 0.02, maxPx: 6, color: '#8fb0ff' },
    { id: 'cep', name: '经典造父变星', method: '周光关系', tracer: true, desc: '年轻的脉动巨星，<b>周光关系测距</b>，精度约 3%。能看到几十千秒差距外的银盘与它的翘曲。',
      size: 0.06, maxPx: 6, minPx: 1.8, color: '#ffc24a' },
    { id: 'rr', name: 'RR 天琴变星等老年脉动星', method: '周光关系', tracer: true, desc: '一百多亿岁的老年星，<b>周光关系测距</b>，精度约 8%。描出核球、恒星晕、人马座矮星系与麦哲伦云。',
      size: 0.06, maxPx: 5, minPx: 1.6, color: '#7fd4ff' },
    { id: 'gc', name: '球状星团成员', method: '星团距离', desc: '149 个球状星团中按自行挑出的成员星，放在星团的已知距离上；消光按 Harris 星表改正。',
      size: 0.012, maxPx: 4, color: '#ff8fb8' },
    { id: 'mc', name: '大、小麦哲伦云成员', method: '几何模型', desc: 'DR4 成员星表中的 2% 均匀样本。50–62 kpc 外视差已不可用，按<b>倾斜圆盘模型</b>（大麦云）和平均距离（小麦云）放置。',
      size: 0.05, maxPx: 4.5, color: '#c8a2ff' }
  ];
  var byId = {}; LAYERS.forEach(function (L) { byId[L.id] = L; L.on = true; L.chunks = []; L.loaded = 0; L.drawn = 0; });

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
    'uniform float uColMode; uniform vec3 uColor; uniform sampler2D uRamp;',
    'varying vec3 vCol; varying float vA;',
    'void main(){',
    '  vec3 p = uLo + (position * 0.5 + 0.5) * uSpan;',
    '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float M = 16.0 - cm.y * 26.0;',
    '  float L = mix(1.0, pow(10.0, -0.4 * (M - 4.67)), uLum);',
    '  float px0 = uSize * uPx / max(-mv.z, 1e-4);',
    '  float px = clamp(px0, uMinPx, uMaxPx);',
    '  float a = uK * L * (px0 * px0) / (px * px) * (1e-4 / (uSize * uSize));',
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

  LAYERS.forEach(function (L) {
    L.mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: {
        uLo: { value: new THREE.Vector3() }, uSpan: { value: new THREE.Vector3() }, uSize: { value: L.size }, uK: { value: 0 }, uLum: { value: 1 },
        uPx: { value: 1 }, uMinPx: { value: 1.5 }, uMaxPx: { value: 6 }, uCap: { value: HDR ? 2000 : 1 }, uColMode: { value: 0 }, uColor: { value: new THREE.Color(L.color) },
        uRamp: { value: RAMP_BPRP }
      }
    });
    L.group = new THREE.Group(); scene.add(L.group);
  });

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
      overview: { name: '银河全景', t: [0, -12, 18], c: sph(88, 62, 200) },
      sun: { name: '太阳邻域', t: sun, c: sph(3.4, 38, 200), ex: -1.6 },
      face: { name: '俯视银盘', t: [-3, 0, 0], c: sph(46, 0.5, 180) },
      arms: { name: '旋臂近景', t: [sun[0] + 0.4, 0, 0], c: sph(10.5, 0.5, 180), ex: 0.7 },
      edge: { name: '侧看银盘', t: [0, 0, 0], c: sph(42, 88, 90) },
      bulge: { name: '银心与核球', t: [0, 0, 0], c: sph(16, 66, 170) },
      halo: { name: '球状星团与晕', t: [26, 6, 0], c: sph(100, 84, 90), ex: 1.6 },
      mc: { name: '麦哲伦云', t: mid, c: (function () { // look roughly from the Sun's direction, offset to reveal depth
        var d = new THREE.Vector3().fromArray(sun).sub(new THREE.Vector3().fromArray(mid)).normalize();
        var side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
        return d.multiplyScalar(36).add(side.multiplyScalar(14)).toArray(); })() }
    };
  }
  // b = tracer boost for the step (1 = true proportion)
  var TOUR = [
    { v: 'overview', k: '1 / 7 · 全景', t: '银河与它的邻居', b: 1, x: '每个光点都是 Gaia DR4 中的一颗真实恒星，亮度按真实的星数与光度、颜色按恒星本身的颜色显示。这片亮斑是太阳周围几千秒差距内能逐颗测出距离的恒星，只是银河系的一角；左下方远处两团是大、小麦哲伦云。', L: null },
    { v: 'sun', k: '2 / 7 · 视差', t: '视差能看多远', b: 1, x: 'Gaia 的核心本领是测视差：地球绕太阳公转时，近处恒星相对遥远背景来回摆动。DR4 能把视差测到百万分之一角秒量级，再结合 BP/RP 光谱推算的距离，能逐颗定位到约 4 千秒差距。星海中的暗带与空洞是星际尘埃挡住了视线。', L: ['nb', 'disk', 'hot'] },
    { v: 'arms', k: '3 / 7 · 旋臂', t: '年轻大质量星标出旋臂', b: 1, x: '从银河北极俯视太阳周围。蓝白色的亮星是表面温度超过一万五千度的 O、B 型星，比太阳亮数千到数十万倍，诞生不过几千万年，仍聚在一个个星协里，连成几段弧：太阳所在的猎户臂、靠银心一侧的人马臂（船底座方向）。指向太阳的放射状条纹来自距离误差。这一站只显示 O、B 型星：按光度看，太阳附近的光其实主要来自数量多得多的红巨星，旋臂反而不显眼。', L: ['hot'] },
    { v: 'edge', k: '4 / 7 · 翘曲', t: '银盘并不平', b: 100, x: '侧过来看，造父变星勾出的银盘在外侧向上、向下翘起，像一顶宽檐帽。这是 Gaia 时代被清楚测出的“银盘翘曲”。造父变星的周期告诉我们它的真实亮度，和看起来的亮度一比就得到距离，精度约 3%。它们极其稀少，这一站把它们放大了 100 倍。', L: ['cep', 'hot'] },
    { v: 'bulge', k: '5 / 7 · 核球', t: '银心周围的老年恒星', b: 100, x: 'RR 天琴变星都超过一百亿岁，是黄白色的脉动星。它们在银心周围聚成一团核球，在银盘方向被尘埃挡住了一条带。银心本身（十字处）离太阳约 8.1 千秒差距。这一站把变星放大了 100 倍。', L: ['rr'] },
    { v: 'halo', k: '6 / 7 · 晕', t: '球状星团与恒星晕', b: 300, x: '把视野拉远，老年恒星组成一个包裹银河的球状“晕”，球状星团散布其中。银盘右下方的一团是正被银河潮汐撕碎的人马座矮星系，M54 是它的核心；它被拉出的星流向右上方延伸，但十分稀疏，只隐约可见。那几道细长的“针”，是球状星团里 RR 天琴变星的距离误差。（变星放大 300 倍）', L: ['rr', 'gc'] },
    { v: 'mc', k: '7 / 7 · 麦哲伦云', t: '大、小麦哲伦云', b: 10, x: '五万秒差距外，单颗恒星的视差已与零无法区分；DR4 靠自行把上千万颗成员星挑出来，按倾斜圆盘（大麦云）与平均距离（小麦云）放置。混在其中的变星由周光关系各自定距（这一站放大 10 倍）：它们勾出大麦云的倾斜和小麦云沿视线方向的纵深。', L: ['mc', 'rr', 'cep'] }
  ];

  // ---------------- UI ----------------
  function fmt(n) { return n >= 1e4 ? (n / 1e4).toFixed(n >= 1e5 ? 0 : 1) + ' 万' : String(n); }
  function buildUI(M) {
    var ul = $('layers');
    LAYERS.forEach(function (L) {
      var li = document.createElement('li');
      li.innerHTML = '<input type="checkbox" checked aria-label="' + L.name + '"><span class="nm"><span class="sw"></span>' + L.name +
        '</span><span class="ct" id="ct_' + L.id + '"></span><span class="ds">' + L.desc + '</span>';
      var cb = li.querySelector('input');
      cb.addEventListener('change', function () { L.on = cb.checked; L.group.visible = L.on; allocate(); });
      li.addEventListener('click', function (e) { if (e.target !== cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); } });
      L.cb = cb; L.swEl = li.querySelector('.sw'); ul.appendChild(li);
    });
    var vw = $('views');
    Object.keys(V).forEach(function (k) {
      var b = document.createElement('button'); b.textContent = V[k].name; b.dataset.v = k;
      b.onclick = function () { endTour(); goView(k); setCaptionForView(k); history.replaceState(null, '', '#' + k); }; vw.appendChild(b);
    });
    // fits table
    var rows = [];
    ['cep', 'rr'].forEach(function (id) {
      var f = M[id] && M[id].fits; if (!f) return;
      Object.keys(f).forEach(function (c) { var v = f[c]; rows.push('<tr><td>' + c.replace('_FU', ' 基频').replace('_FI', ' 第一泛音').replace('_MU', ' 多模').replace('_NO', '') + '</td><td>' + v.slope.toFixed(3) + '</td><td>' + (v.zp_lmc + v.dzp_mw).toFixed(3) + '</td><td>' + v.zp_lmc.toFixed(3) + '</td><td>' + v.sigma.toFixed(3) + '</td><td>' + v.n_lmc + '</td><td>' + v.n_mw + '</td></tr>'); });
    });
    $('fits').innerHTML = '<table><tr><th>类型</th><th>斜率</th><th>零点（银河系）</th><th>零点（麦哲伦云）</th><th>弥散</th><th>LMC 标定星</th><th>银河系定标星</th></tr>' + rows.join('') +
      '</table><p class="hint">关系式：<i>W</i><sub>abs</sub> = 零点 + 斜率 × log<sub>10</sub>(<i>P</i> / 天)。弥散为大麦云内的残差（星等）。</p>';
  }
  function setCaptionForView(k) {
    var t = TOUR.filter(function (s) { return s.v === k; })[0];
    $('capKicker').textContent = '视角'; $('capTitle').textContent = V[k].name;
    $('capText').textContent = t ? t.x : '';
    if (t) { st.boost = t.b || 1; syncUI(); applyGains(); }   // presets carry the tracer boost their caption describes
    markView(k);
  }
  function markView(k) { Array.prototype.forEach.call($('views').children, function (b) { b.classList.toggle('on', b.dataset.v === k); }); }

  var tourIdx = -1;
  function showTour(i) {
    tourIdx = (i + TOUR.length) % TOUR.length; var s = TOUR[tourIdx];
    $('capNav').hidden = false; $('capKicker').textContent = '导览 ' + s.k; $('capTitle').textContent = s.t; $('capText').textContent = s.x;
    $('tourStep').textContent = (tourIdx + 1) + ' / ' + TOUR.length;
    LAYERS.forEach(function (L) { var on = !s.L || s.L.indexOf(L.id) >= 0; L.on = on; L.cb.checked = on; L.group.visible = on; });
    st.boost = s.b || 1; st.method = !!s.m; st.lum = s.lum !== false; syncUI(); allocate();
    goView(s.v); markView(s.v); closePanelMobile();
  }
  function endTour() {
    if (tourIdx < 0) return; tourIdx = -1; $('capNav').hidden = true;
    LAYERS.forEach(function (L) { L.on = true; L.cb.checked = true; L.group.visible = true; }); allocate();
  }
  $('tourStart').onclick = function () { showTour(0); };
  addEventListener('keydown', function (e) {
    if (tourIdx < 0 || e.target.closest('input,select,textarea,dialog')) return;
    if (e.key === 'ArrowRight') showTour(tourIdx + 1);
    else if (e.key === 'ArrowLeft') showTour(tourIdx - 1);
    else if (e.key === 'Escape') $('tourExit').onclick();
  });
  $('tourNext').onclick = function () { showTour(tourIdx + 1); };
  $('tourPrev').onclick = function () { showTour(tourIdx - 1); };
  $('tourExit').onclick = function () { endTour(); $('capKicker').textContent = '自由浏览'; $('capTitle').textContent = '拖动旋转，滚轮或双指缩放'; $('capText').textContent = '右侧面板可切换图层与视角；“数据与方法”说明每一层距离的来源。'; };

  function closePanelMobile() { $('panel').classList.remove('open'); $('panelToggle').setAttribute('aria-expanded', 'false'); }
  $('panelToggle').onclick = function () { var o = $('panel').classList.toggle('open'); this.setAttribute('aria-expanded', String(o)); };
  $('aboutBtn').onclick = function () { $('about').showModal(); };
  $('rings').onchange = function () { ringGroup.visible = this.checked; labels.forEach(function (l) { if (l.el.classList.contains('ring')) l.el.style.display = ringGroup.visible ? '' : 'none'; }); dirty(); };
  $('lbls').onchange = function () { labelsEl.style.display = this.checked ? '' : 'none'; dirty(); };
  $('spin').onchange = function () { controls.autoRotate = this.checked; controls.autoRotateSpeed = 0.35; dirty(); };
  $('exposure').oninput = function () { applyGains(); };
  // display state: weighting (light / star counts), tracer boost (x1 = true proportion), colouring (intrinsic colour / distance method)
  var st = { lum: true, boost: 1, method: false };
  function segInit(id, key, map) {
    var bs = document.querySelectorAll('#' + id + ' button');
    Array.prototype.forEach.call(bs, function (b) {
      b.onclick = function () { st[key] = map(b.dataset.v); syncUI(); applyGains(); };
    });
  }
  segInit('segW', 'lum', function (v) { return v === 'lum'; });
  segInit('segC', 'method', function (v) { return v === 'method'; });
  $('boost').oninput = function () { st.boost = Math.round(Math.pow(10, +this.value)); syncUI(); applyGains(); };
  function syncUI() {
    document.querySelectorAll('#segW button').forEach(function (b) { var on = (b.dataset.v === 'lum') === st.lum; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    document.querySelectorAll('#segC button').forEach(function (b) { var on = (b.dataset.v === 'method') === st.method; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('boost').value = Math.log10(st.boost); $('boostVal').textContent = '×' + st.boost;
    LAYERS.forEach(function (L) { if (L.swEl) { L.swEl.style.background = st.method ? L.color : GRAD; L.swEl.style.color = st.method ? L.color : '#ffd7a8'; } });
    var nb = byId.nb, w = Math.round(perPoint(nb)), wd = Math.round(perPoint(byId.disk));
    $('modeHint').innerHTML = (st.lum
      ? '每个点的亮度 = 它代表的星数 × 光度，相当于用眼睛（相机）看：光主要来自少数明亮的大质量星与巨星。'
      : '每个点的亮度只取决于它代表的星数，相当于恒星普查：数量最多的是暗弱的矮星。') +
      ' 邻域层一点约代表 ' + w + ' 颗星，银盘层约 ' + wd + ' 颗，变星层一点即一颗' + (st.boost > 1 ? '（现放大 ' + st.boost + ' 倍）' : '（真实比例）') + '。';
  }
  var budgetSel = $('budget');
  budgetSel.value = isMobile ? '800000' : '1600000';
  budgetSel.onchange = function () { allocate(); };

  // ---------------- budget & gains ----------------
  var MAN = null;
  function allocate() {
    // the budget goes to the visible layers only; the small Cepheid layer is always complete,
    // rarer tracer layers keep a larger share of the rest
    var B = +budgetSel.value, boost = { nb: 1, disk: 1, hot: 1, rr: 3, gc: 2, mc: 2 }, cep = byId.cep;
    LAYERS.forEach(function (L) { L.target = 0; });
    cep.target = cep.on ? cep.count : 0;
    var rest = Math.max(0, B - cep.target), ids = Object.keys(boost).filter(function (id) { return byId[id].on; });
    var sum = function (f) { return ids.reduce(function (s, id) { var L = byId[id]; return s + Math.min(L.count, Math.round(L.count * f * boost[id])); }, 0); };
    var lo = 0, hi = 1;
    if (sum(1) <= rest) lo = 1; else for (var k = 0; k < 40; k++) { var mid = (lo + hi) / 2; if (sum(mid) > rest) hi = mid; else lo = mid; }
    ids.forEach(function (id) { var L = byId[id]; L.target = Math.min(L.count, Math.round(L.count * lo * boost[id])); });
    if (MAN) { pump(); updateDraw(); }
  }
  var K0 = 9e-4, LREF = 1;
  function applyGains() {
    var ex = Math.pow(2, +$('exposure').value);
    LAYERS.forEach(function (L) {
      var u = L.mat.uniforms;
      u.uK.value = ex * K0 * perPoint(L) * (L.tracer ? st.boost : 1) * (st.lum ? 1 / LREF : 1) * (HDR ? 1 : 0.3);
      u.uLum.value = st.lum ? 1 : 0; u.uColMode.value = st.method ? 1 : 0;
    });
    dirty();
  }
  function perPoint(L) { return (L.weight || 1) * ((L.count || 1) / Math.max(1, L.drawn || L.count || 1)); }

  // ---------------- data loading ----------------
  var queue = [], inflight = 0, MAXF = 3, bytesTotal = 0, bytesDone = 0;
  function pump() {
    // queue chunks needed for each layer's target, round-robin by chunk index
    var need = [];
    LAYERS.forEach(function (L) {
      if (!L.files) return;
      var acc = 0;
      L.files.forEach(function (f, i) { if (acc < L.target && !L.req[i]) need.push({ L: L, i: i, k: i }); acc += f[1]; });
    });
    need.sort(function (a, b) { return a.k - b.k; });
    need.forEach(function (n) { n.L.req[n.i] = true; queue.push(n); bytesTotal += n.L.files[n.i][1] * 8; });
    while (inflight < MAXF && queue.length) load(queue.shift());
    progress();
  }
  function load(n) {
    inflight++;
    fetch(DATA + n.L.files[n.i][0] + '?v=' + VER).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(function (buf) {
      addChunk(n.L, n.i, buf); bytesDone += buf.byteLength;
    }).catch(function (e) { console.error('chunk', n.L.id, n.i, e); n.L.req[n.i] = false; })
      .then(function () { inflight--; if (queue.length) load(queue.shift()); progress(); });
  }
  function addChunk(L, i, buf) {
    var n = buf.byteLength / 8, src16 = new Int16Array(buf), src8 = new Uint8Array(buf);
    var qp = new Int16Array(n * 3), cm = new Uint8Array(n * 2);
    for (var k = 0, s = 0; k < n; k++, s += 4) { qp[k * 3] = src16[s]; qp[k * 3 + 1] = src16[s + 1]; qp[k * 3 + 2] = src16[s + 2]; cm[k * 2] = src8[s * 2 + 6]; cm[k * 2 + 1] = src8[s * 2 + 7]; }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(qp, 3, true));
    g.setAttribute('cm', new THREE.BufferAttribute(cm, 2, true));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    var pts = new THREE.Points(g, L.mat); pts.frustumCulled = false; pts.userData = { i: i, n: n };
    L.chunks[i] = pts; L.group.add(pts);
    updateDraw();
  }
  function updateDraw() {
    var shown = 0;
    LAYERS.forEach(function (L) {
      var acc = 0, drawn = 0;
      (L.files || []).forEach(function (f, i) {
        var c = L.chunks[i], want = Math.max(0, Math.min(f[1], L.target - acc));
        if (c) { c.geometry.setDrawRange(0, want); c.visible = want > 0; drawn += want; }
        acc += f[1];
      });
      L.drawn = drawn; shown += L.on ? drawn : 0;
      var ct = $('ct_' + L.id); if (ct) ct.textContent = fmt(drawn) + (drawn < L.count ? ' / ' + fmt(L.count) : '');
    });
    $('nshown').textContent = shown.toLocaleString('zh-CN');
    syncUI(); applyGains();
  }
  function progress() {
    var p = bytesTotal ? bytesDone / bytesTotal : 0, bar = $('progress').firstChild;
    bar.style.width = (p * 100).toFixed(1) + '%'; bar.style.opacity = p >= 0.999 && !inflight ? 0 : 1;
  }

  // ---------------- camera animation ----------------
  var tween = null;
  function goView(k) {
    var v = V[k]; if (!v) return;
    $('exposure').value = v.ex || 0; applyGains();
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
    LAYERS.forEach(function (L) { L.mat.uniforms.uPx.value = px; L.mat.uniforms.uMinPx.value = (L.minPx || 1.35) * DPR; L.mat.uniforms.uMaxPx.value = L.maxPx * DPR; });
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
    var moving = stepTween(now);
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
      var m = M[L.id]; if (!m) { L.count = 0; L.files = []; L.req = []; return; }
      L.count = m.count; L.files = m.files; L.req = []; L.weight = m.weight || 1; L.lmean = m.lmean || 1;
      var lo = m.lo, hi = m.hi;
      L.mat.uniforms.uLo.value.set(lo[0], lo[1], lo[2]); L.mat.uniforms.uSpan.value.set(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    });
    // reference luminosity: mean light per star of the two all-star samples, so both weightings start at a similar exposure
    var sw_ = 0, sl_ = 0; ['nb', 'disk'].forEach(function (id) { var L = byId[id]; if (L.count) { sw_ += L.weight * L.count; sl_ += L.weight * L.count * L.lmean; } });
    LREF = sw_ ? sl_ / sw_ : 1;
    defineViews(M); buildUI(M); syncUI();
    addLabel('太阳', M.sun, 'sun', 0, 400);
    addLabel('银心 · 人马座 A*', [0, 0, 0], 'big', 2, 400);
    addLabel('大麦哲伦云', M.places.lmc, 'big', 8, 1000);
    addLabel('小麦哲伦云', M.places.smc, 'big', 8, 1000);
    addLabel('猎户座星协', M.places.orion, '', 0, 9);
    addLabel('船底座星云', M.places.carina, '', 0, 14);
    addLabel('天鹅座 OB 星协', M.places.cygnus, '', 0, 14);
    addLabel('天蝎–半人马星协', M.places.scocen, '', 0, 4);
    (M.gc_catalogue || []).forEach(function (g) { if (GC_NAMES[g[0]]) addLabel(GC_NAMES[g[0]], [g[1], g[2], g[3]], '', 3, 75); });
    [8.122, 16, 30].forEach(function (R) { addLabel(R === 8.122 ? '太阳轨道 8.1 kpc' : R + ' kpc', [-R * Math.cos(0.5), 0, R * Math.sin(0.5)], 'ring', 5, 500); });
    resize(); allocate();
    var start = (location.hash || '').slice(1);
    if (V[start]) { var v = V[start]; controls.target.fromArray(v.t); camera.position.fromArray(v.t).add(new THREE.Vector3().fromArray(v.c).multiplyScalar(fitK())); $('exposure').value = v.ex || 0; applyGains(); setCaptionForView(start); }
    else {
      controls.target.fromArray(V.overview.t); camera.position.fromArray(V.overview.t).add(new THREE.Vector3().fromArray(sph(260, 70, 230)));
      goView('overview'); markView('overview');
      $('capKicker').textContent = 'Gaia DR4'; $('capTitle').textContent = '银河与它的邻居';
      $('capText').textContent = '每个光点都是 Gaia DR4 中的一颗真实恒星，按真实的星数、光度与颜色显示。拖动旋转、滚轮或双指缩放；面板里的“示踪星放大”能让稀少的变星勾出远处的结构。点“开始导览”看七个看点。';
    }
    requestAnimationFrame(frame);
  }).catch(function (e) { console.error(e); $('capTitle').textContent = '数据载入失败'; $('capText').textContent = String(e); });
})();
