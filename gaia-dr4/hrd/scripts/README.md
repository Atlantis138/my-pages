# 复现步骤

1. `python chunks.py query.sql 12 data/`：按 source_id 把 `query.sql` 拆成 12 块，向 ESA Gaia 档案库提交异步 TAP 查询，结果存为 `data/partNN.csv`（共约 151 万行，约 180 MB）。发布期匿名队列常满，需要登录（`tap.py` 走同一会话的认证）。
2. `python prepare.py data/ sel.pkl`：合并数据，计算 M_G 与 BP+RP 流量超额，做质量筛选，得到 1,238,892 颗星。
3. `python poster.py sel.pkl gaia_dr4_hrd`：生成 200 dpi 与 300 dpi 的海报 PNG。需要 matplotlib、scipy、pandas，以及 Noto Sans/Serif CJK SC 字体。
