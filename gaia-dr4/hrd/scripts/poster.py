"""Gaia DR4 Hertzsprung–Russell diagram — commemorative poster.
Usage: python poster.py sel.pkl out_prefix
Colour of each pixel = approximate true colour of a star of that BP-RP;
brightness = log of the number of stars in the pixel.
"""
import sys, numpy as np, pandas as pd, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm, colors as mcolors
from matplotlib.patches import FancyBboxPatch
from scipy.ndimage import gaussian_filter

SANS = "Noto Sans CJK SC"; SERIF = "Noto Serif CJK SC"
plt.rcParams.update({"font.family": SANS, "axes.unicode_minus": False,
                     "mathtext.fontset": "custom", "mathtext.rm": SANS, "mathtext.it": SANS + ":italic"})
BG = "#070b14"; INK = "#e8ecf2"; MUTED = "#8d98a8"; FAINT = "#4a5566"; ACC = "#f2c46d"

s = pd.read_pickle(sys.argv[1]); prefix = sys.argv[2]
N = len(s)
x = s.bp_rp.values; y = s.MG.values

# ---------------- density image ----------------
XR = (-0.75, 5.0); YR = (-4.6, 17.2)
bx, by = 0.0060, 0.0120
xe = np.arange(XR[0], XR[1] + bx, bx); ye = np.arange(YR[0], YR[1] + by, by)
H, _, _ = np.histogram2d(x, y, bins=[xe, ye]); H = H.T  # rows = MG
Hs = gaussian_filter(H, 0.7)
v = np.log10(1 + Hs * 6) / np.log10(1 + Hs.max() * 6)
v = np.clip(v, 0, 1) ** 0.85
alpha = np.clip(v * 1.6, 0, 1)

# BP-RP -> approximate stellar colour (blackbody-like, saturation boosted for a dark ground)
anch = [(-0.6, "#8fb0ff"), (-0.2, "#a4beff"), (0.0, "#c3d4ff"), (0.35, "#eef0ff"), (0.65, "#fffaf2"),
        (0.85, "#fff1dc"), (1.05, "#ffe0b5"), (1.45, "#ffc98a"), (1.85, "#ffb466"), (2.5, "#ff9a4a"),
        (3.2, "#ff7f38"), (4.0, "#ff662c"), (5.0, "#f2502a")]
ax_, cols = zip(*anch); rgb = np.array([mcolors.to_rgb(c) for c in cols])
xc = 0.5 * (xe[1:] + xe[:-1])
col = np.stack([np.interp(xc, ax_, rgb[:, k]) for k in range(3)], -1)  # per column
img = np.zeros(H.shape + (4,))
img[..., :3] = col[None, :, :] * (0.55 + 0.45 * v[..., None]) + (1 - (0.55 + 0.45 * v[..., None])) * 0.0
# hottest cores whiten slightly, like an over-exposed photo
core = np.clip((v - 0.82) / 0.18, 0, 1)[..., None] * 0.45
img[..., :3] = img[..., :3] * (1 - core) + core
img[..., 3] = alpha

# ---------------- figure ----------------
W, Hh = 13.0, 17.6
fig = plt.figure(figsize=(W, Hh), facecolor=BG)
L, R, B, T = 0.095, 0.915, 0.108, 0.845
ax = fig.add_axes([L, B, R - L, T - B], facecolor=BG)
ax.imshow(img, extent=[xe[0], xe[-1], ye[0], ye[-1]], origin="lower", aspect="auto", interpolation="bilinear", zorder=2)
ax.set_xlim(*XR); ax.set_ylim(YR[1], YR[0])

for sp in ax.spines.values(): sp.set_color(FAINT); sp.set_linewidth(0.8)
ax.tick_params(colors=MUTED, labelsize=12, length=5, width=0.8, direction="out")
ax.set_xticks(np.arange(-0.5, 5.01, 0.5)); ax.set_xticks(np.arange(-0.7, 5.0, 0.1), minor=True)
ax.set_yticks(np.arange(-4, 17.1, 2)); ax.set_yticks(np.arange(-4, 17.2, 0.5), minor=True)
ax.tick_params(which="minor", length=2.5, color=FAINT)
for t in ax.get_xticklabels() + ax.get_yticklabels(): t.set_color(MUTED)
ax.grid(color="#ffffff", alpha=0.045, lw=0.6, zorder=0)
ax.set_xlabel("颜色  $G_{\\rm BP}-G_{\\rm RP}$  (星等)      ← 更热、更蓝      更冷、更红 →", color=INK, fontsize=14, labelpad=10)
ax.set_ylabel("绝对星等  $M_G$  (星等)      ← 更暗      更亮 →", color=INK, fontsize=14, labelpad=8)

# top axis: approximate Teff / spectral class (main-sequence dwarf calibration)
top = ax.secondary_xaxis("top")
teff = [(10000, -0.02), (7500, 0.30), (6000, 0.69), (5000, 1.13), (4000, 1.73), (3500, 2.25), (3000, 3.25), (2700, 4.0)]
top.set_xticks([b for _, b in teff]); top.set_xticklabels([f"{t:,}" for t, _ in teff])
top.tick_params(colors=MUTED, labelsize=11, length=5, width=0.8)
for t in top.get_xticklabels(): t.set_color(MUTED)
top.spines["top"].set_color(FAINT)
top.set_xlabel("有效温度（开尔文，按主序矮星近似标定）", color=MUTED, fontsize=11.5, labelpad=8)
# spectral class strip just inside the top of the panel
spec = [("B", -0.35), ("A", 0.12), ("F", 0.52), ("G", 0.84), ("K", 1.35), ("M", 2.9)]
bounds = [-0.75, -0.03, 0.37, 0.71, 0.97, 1.84, 5.0]
for i, (lab, xm) in enumerate(spec):
    xa, xb = bounds[i], bounds[i + 1]
    xcen = 0.5 * (xa + xb)
    cc = np.array([np.interp(xcen, ax_, rgb[:, k]) for k in range(3)])
    ax.axvspan(xa + 0.006, xb - 0.006, ymin=0.985, ymax=1.0, color=cc, alpha=0.85, lw=0, zorder=3)
    ax.text(xcen, YR[0] + 0.62, lab, color=cc, fontsize=13, fontweight="bold", ha="center", va="center", zorder=4)

# ---------------- annotations ----------------
def note(xy, xytext, zh, en, ha="left", va="center", size=13.5, conn=None):
    ax.annotate("", xy=xy, xytext=xytext, zorder=6,
                arrowprops=dict(arrowstyle="-", color="#c9d1dc", lw=0.7, alpha=0.75,
                                shrinkA=0, shrinkB=3, connectionstyle=conn or "arc3"))
    dy = 0.0
    ax.text(xytext[0], xytext[1] - 0.06, zh, color=INK, fontsize=size, fontweight="bold", ha=ha, va="bottom", zorder=7)
    ax.text(xytext[0], xytext[1] + 0.12, en, color=MUTED, fontsize=size - 3.5, style="italic", ha=ha, va="top", zorder=7)
    ax.plot(*xy, "o", ms=3.0, mfc="none", mec="#c9d1dc", mew=0.7, alpha=0.8, zorder=6)

note((2.05, 7.6), (3.05, 6.0), "主序带", "Main sequence — 恒星一生中燃烧氢的漫长阶段")
note((1.36, -0.9), (1.95, -2.6), "红巨星支", "Red-giant branch")
note((1.20, 0.55), (1.80, 1.75), "红团簇", "Red clump — 核心燃烧氦的巨星")
note((1.0, 3.45), (1.75, 3.35), "亚巨星", "Subgiants — 刚离开主序")
note((0.06, 1.35), (-0.62, -1.4), "上主序 · A、B 型星", "Upper main sequence")
note((2.50, 10.05), (3.65, 10.75), "Jao 缺口", "Jao gap — 恒星内部转为全对流的界线")
note((2.80, 10.28), (3.55, 8.35), "双星序列", "未分辨双星：比主序亮约 0.75 等")
note((3.95, 13.9), (3.05, 16.15), "晚 M 型矮星", "Late-M / ultracool dwarfs", ha="left")
note((0.42, 12.75), (0.95, 11.25), "白矮星序列", "White dwarfs — 熄灭的恒星核心")
note((0.22, 13.45), (-0.62, 15.6), "白矮星的第二支（B 序列）", "WD bifurcation: H vs He atmospheres", ha="left", size=12)

# the Sun
sun = (0.82, 4.67)
ax.plot(*sun, "o", ms=11, mfc="none", mec=ACC, mew=1.3, zorder=8)
ax.plot(*sun, "o", ms=2.2, color=ACC, zorder=8)
ax.annotate("", xy=(sun[0] + 0.05, sun[1] + 0.08), xytext=(1.55, 5.75), zorder=7,
            arrowprops=dict(arrowstyle="-", color=ACC, lw=0.8, alpha=0.9, shrinkB=6))
ax.text(1.58, 5.68, "太阳", color=ACC, fontsize=14, fontweight="bold", va="bottom", zorder=8)
ax.text(1.58, 5.86, "the Sun  ·  $M_G$≈4.67,  BP−RP≈0.82", color=ACC, fontsize=10, alpha=0.85, va="top", zorder=8)

# ---------------- inset: sky distribution ----------------
ia = fig.add_axes([0.585, 0.665, 0.31, 0.155], projection="mollweide", facecolor=BG)
lon = np.radians(((s.l.values + 180) % 360) - 180) * -1; lat = np.radians(s.b.values)
hb, xb_, yb_ = np.histogram2d(lon, lat, bins=[90, 45], range=[[-np.pi, np.pi], [-np.pi / 2, np.pi / 2]])
area = np.cos(0.5 * (yb_[1:] + yb_[:-1]))[None, :]
dens = gaussian_filter(hb / np.maximum(area, 0.05), 0.6, mode=("wrap", "nearest"))
Xg, Yg = np.meshgrid(xb_, yb_)
ia.pcolormesh(Xg, Yg, dens.T, cmap=mcolors.LinearSegmentedColormap.from_list("m", ["#0d1424", "#26324a", "#6f83a8", "#dfe7f5"]),
              vmin=np.percentile(dens, 2), vmax=np.percentile(dens, 99.7), rasterized=True, shading="flat")
ia.set_xticklabels([]); ia.set_yticklabels([]); ia.grid(color="#ffffff", alpha=0.12, lw=0.5)
for sp in ia.spines.values(): sp.set_color(FAINT); sp.set_linewidth(0.7)
ia.set_title("样本的天空分布（银道坐标）", color=MUTED, fontsize=10.5, pad=5)
fig.text(0.74, 0.655, "200 秒差距内的恒星大致均匀地分布在全天，是太阳的“邻里”样本。\n银心方向的暗区源于尘埃与星场拥挤造成的筛选损失，\n零星亮斑多为毕星团、昴星团等近邻星团与星协", color=FAINT, fontsize=9.3, ha="center", va="top", linespacing=1.5)

# ---------------- brightness legend ----------------
la = fig.add_axes([0.63, 0.585, 0.22, 0.010], facecolor=BG)
grad = np.linspace(0, 1, 256)
counts_axis = (10 ** (grad * np.log10(1 + Hs.max() * 6)) - 1) / 6
gimg = np.zeros((1, 256, 4)); gimg[..., :3] = 0.55 + 0.45 * grad[None, :, None] ** 0.85; gimg[..., 3] = np.clip(grad ** 0.85 * 1.6, 0, 1)
la.imshow(gimg, aspect="auto", extent=[0, 1, 0, 1]); la.set_yticks([])
tick_n = [n for n in (1, 3, 10, 30, 100, 300, 1000) if n <= Hs.max()]; print("max per bin", Hs.max())
pos = [np.log10(1 + n * 6) / np.log10(1 + Hs.max() * 6) for n in tick_n]
la.set_xlim(0, 1); la.set_xticks(pos); la.set_xticklabels([f"{n:,}" for n in tick_n]); la.tick_params(colors=MUTED, labelsize=9.5, length=3)
for t in la.get_xticklabels(): t.set_color(MUTED)
for sp in la.spines.values(): sp.set_color(FAINT); sp.set_linewidth(0.6)
la.set_title("亮度 = 每格恒星数（对数）    色彩 = 恒星的近似真实颜色", color=MUTED, fontsize=9.5, pad=6)
fig.text(0.74, 0.567, f"每格 Δ(BP−RP)={bx:.3f} × Δ$M_G$={by:.3f} 星等，轻微平滑", color=FAINT, fontsize=8.6, ha="center", va="top")

# ---------------- title block ----------------
fig.text(L, 0.962, "盖亚 DR4 赫罗图", color=INK, fontsize=40, fontfamily=SERIF, fontweight="bold", va="center")
fig.text(L, 0.926, "The Hertzsprung–Russell Diagram from Gaia Data Release 4", color=MUTED, fontsize=15, va="center", style="italic")
fig.text(L, 0.899, f"太阳周围 200 秒差距内  {N:,}  颗恒星的颜色与亮度  ·  纪念 Gaia DR4 发布（2026 年 12 月 2 日）",
         color=INK, fontsize=13.2, va="center")
fig.text(R, 0.962, "Gaia DR4", color=ACC, fontsize=15, fontweight="bold", ha="right", va="center")
fig.text(R, 0.940, "2014.7–2020.1 · 66 个月观测", color=MUTED, fontsize=10.5, ha="right", va="center")

# ---------------- footer ----------------
foot = ("数据：ESA / Gaia / DPAC，Gaia DR4（gaiadr4.gaia_source），经 ESA Gaia 档案库 ADQL 查询获取，2026-12-03。"
        "绝对星等 $M_G = G + 5\\,\\log_{10}(\\varpi/100\\,\\mathrm{mas})$，未作消光改正（200 pc 内消光通常 ≲0.05 星等）。\n"
        f"样本筛选：$\\varpi$ > 5 mas，$\\varpi/\\sigma_\\varpi$ > 10，RUWE < 1.4，G 流量信噪比 > 50，BP/RP 流量信噪比 > 20，"
        "无不可靠天测/测光标记，且 BP+RP 流量超额与颜色主趋势偏离 < 3σ；共下载 1,510,866 颗，保留 "
        f"{N:,} 颗。\n"
        "温度与光谱型刻度为主序矮星的近似对应（Pecaut & Mamajek 2013），对巨星和白矮星不适用；像素色彩为按颜色指数估计的示意色，饱和度略有增强。")
fig.text(L, 0.058, foot, color="#727d8d", fontsize=8.6, va="top", linespacing=1.75)

for ext, dpi in (("png", 200), ("hires.png", 300)):
    fig.savefig(f"{prefix}.{ext}", dpi=dpi, facecolor=BG)
print("ok", N)
