# my-pages

随手创建的可视化小网页合集，在线浏览：https://atlantis138.github.io/my-pages/

| 作品 | 文件夹 |
|---|---|
| 从 JWST 原始读数到系外行星 HIP 65426 b（日冕仪数据 → KLIP → 测光天体测量） | `hip65426-jwst/` |
| 复现一次海王星外天体的发现（预先登记的盲测普查 → 跨年定轨 → 揭晓与漏检分析） | `tno-discovery/` |
| Euclid 黄道巡天：海王星外天体搜索·阶段 0（10 个观测的彩排、23 条运动轨迹、可信度检验） | `euclid-ees/` |
| 复现一次小行星发现（ZTF 图像 → 轨道 → 证认） | `asteroid-discovery/` |
| 盖亚 DR4 专题（三维银河、赫罗图） | `gaia-dr4/` |
| 环乡（环世界小镇的后山） | `ring-hometown/` |
| 相机参数实验室 | `camera-lab/` |
| 设计风格图鉴 | `design-styles/` |
| 微观之旅 | `microcosm/` |
| 深空航迹（ISEE-3、卡西尼–惠更斯号） | `space-missions/` |
| 川藏铁路三维图志 | `sichuan-tibet-railway/` |
| 珠峰三维地形图 | `everest-terrain/` |
| 看得见的量子计算 | `quantum-computing/` |
| 标准模型粒子图谱 | `standard-model/` |

本地查看请在仓库根目录运行 `python -m http.server`，再打开 http://localhost:8000 （直接双击打开时，珠峰页的数据文件、设计风格图鉴和深空航迹的模块会载入失败）。设计风格图鉴的目录结构与扩展方法见 `design-styles/README.md`；深空航迹的结构与新增任务的规范见 `space-missions/README.md`、`space-missions/GUIDE.md`；HIP 65426 b 页面的处理脚本见 `hip65426-jwst/pipeline/README.md`。
