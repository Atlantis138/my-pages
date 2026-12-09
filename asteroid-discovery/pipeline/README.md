# 小行星发现复现流程

`asteroid-discovery/index.html` 背后的处理脚本。数据（约 1 GB 的 ZTF 图像与中间结果）不入库，放在 `ZTF_WORK` 指定的目录（默认 `pipeline/work/`）。

依赖：Python 3.11+，`astropy photutils scipy matplotlib pillow`。

1. `python 00_fetch.py`：检索并下载 14 张 ZTF 曝光（视场 520、读出区 3，2020-02-19/20/24/25）与掩膜，以及该天区的 Gaia DR3 星表。
2. `python 01_extract.py`：源检测、Gaia 天体测量与测光标定 → `work/cat/`
3. `python 02_tracklets.py`：剔除静止源，夜内 tracklet → `work/tracklets.json`
4. `python 03_link.py`：跨夜关联 → `work/links.json`
5. `python 04_ranging.py`：系统测距 → `work/ranging.json`
6. `python 05_followup.py [对象编号…] [--days N]`：预报、检索 IRSA、下载图块、找回、定轨 → `work/followup/objNN.json`
7. `python 06_identify.py`：SkyBoT / JPL 证认（刻意放在最后）→ `work/identify.json`
8. `python 07_images.py && python 08_export.py`：生成网页用的图像与 `../data/discovery.json`

`orbit.py` 是自写的二体定轨工具：测站日心位置、普适变量开普勒传播、光行时修正、轨道根数换算。
