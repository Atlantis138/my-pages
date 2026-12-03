# 三维银河：数据管线

所有数据都来自 ESA Gaia 档案库（`gaiadr4`），查询要通过 TAP 异步服务提交。发布期间匿名队列常常排满，最好登录后再查。

在一个工作目录（下称 `work/`）里依次执行：

```bash
export REQUESTS_CA_BUNDLE=...            # 如有代理
# 1. 按 source_id 分块下载（模板里的 {lo}/{hi} 由 chunks2.py 填入）
python chunks2.py cep.tpl 4  cep          # 经典、II 型、反常造父变星（约 1.9 万）
python chunks2.py rr.tpl  8  rr           # RR 天琴变星（约 24.6 万）
python chunks2.py nb.tpl  24 nb           # 太阳邻域：random_index < 3000 万（1.5%），视差信噪比 > 10
python chunks2.py hot.tpl 24 hot          # Teff > 10 000 K，视差信噪比 > 5（构建时再收紧到 > 15 000 K、> 10）
python tap.py mc_sample.sql mc_s.csv      # 麦哲伦云成员表与主表联查，random_index < 4000 万（2%）
# 2. 球状星团成员（星表来自 Baumgardt & Vasiliev）
mkdir -p ext && curl -o ext/gc_orbits.txt https://people.smp.uq.edu.au/HolgerBaumgardt/globular/orbits_table.txt
python gc_members.py ext/gc_orbits.txt gc
# 3. 生成浏览器用的二进制分块与 manifest.json
python build_galaxy.py . ../data
```

## 关键处理

- **视差零点**：DR4 类星体的平均视差约为 −0.05 mas，所有视差都先减去逐星给出的 `tentative_parallax_bias`（缺失时取 −0.05）。
- **周光关系**：使用 Wesenheit 星等 W = G − 1.90 (BP − RP)，按类型拟合 W 与 log P 的线性关系。
  - 斜率由大麦云成员确定，大麦云距离模数取 18.477。
  - 零点再用银河系内视差信噪比大于 10 的同类变星重新定标（视差先做零点改正）。
  - 麦哲伦云内的变星保留大麦云标定。
  - 拟合结果写在 `manifest.json` 的 `fits` 字段里。
- **麦哲伦云**：
  - 大麦云按倾斜圆盘放置：i = 34.7°，节线方位角 Θ = 122.5°，D₀ = 49.59 kpc。
  - 小麦云全部放在平均距离 62.44 kpc。
- **坐标**：astropy `Galactocentric` 默认参数（R₀ = 8.122 kpc，z☉ = 20.8 pc）。输出轴为 (X, Z, −Y)，所以 three.js 的 y 轴指向银河北极。
- **数据格式**：每颗星 8 字节，依次是 int16 ×3（在本层包围盒内量化的位置）、uint8 颜色码、uint8 亮度码。每层整体随机打乱后切成 20 万条一块，所以任意前缀都是均匀子样本。
