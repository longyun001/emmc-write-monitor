![Linux eMMC Write Monitor](cover.svg)

# NAS eMMC 写入监控

当系统盘写入量突然上升，先确认整盘多写了多少，再看各分区在同一时间段的变化。这个 Python 工具从 Linux sysfs 读取块设备计数器，按设备输出 CSV。无需第三方 Python 库，无需打开原始块设备。

**[查看采样代码](monitor.py) · [测试用例](tests/test_monitor.py) · [Dockerfile](Dockerfile) · [作者主页](https://github.com/longyun001)**

## 无硬件演示

在 Python 3.12 环境中运行，可在 Windows 上验证计算过程。

```sh
python monitor.py --demo
python -m unittest discover -s tests
```

程序在 data 目录生成带有 demo 前缀的 CSV。默认模拟连续 26 个整点，每小时写入 1 MiB。下表取自演示序列，空值表示还没有覆盖完整窗口。

| 已过时间 | 本段累计 | 滚动窗口写入 |
| ---: | ---: | ---: |
| 0 小时 | 0 MiB | — |
| 23 小时 | 23 MiB | — |
| 24 小时 | 24 MiB | 24 MiB |
| 25 小时 | 25 MiB | 24 MiB |

## Linux 实机采样

先用 lsblk 确认设备与挂载点。下方设备名仅为示例，按实际分区选择。将输出放在另一块盘上以减少对采样结果的影响。

```sh
lsblk -o NAME,TYPE,SIZE,MOUNTPOINTS
python3 monitor.py --device mmcblk0 --interval 10 --count 3 --output ./data
python3 monitor.py --device mmcblk0 --device mmcblk0p2 --device mmcblk0p3 --interval 600 --output ./data
```

默认采集 mmcblk0，每 600 秒记录一次。首条用于建立基线，计入 count。省略 count 时持续运行，按 Ctrl+C 结束。每次启动建立新文件，独立计算窗口。设备类型须为 MMC，请结合机器规格确认它是目标 eMMC。

## Docker

宿主机须能在容器内只读访问 /sys/class/block 及其链接指向的 /sys/devices。镜像使用非 root 用户，输出目录须允许 UID 65532 写入。示例为 Linux 上的新目录。

```sh
docker build -t emmc-write-monitor .
sudo install -d -o 65532 -g 65532 -m 0750 ./emmc-output
docker run --rm --read-only --network none --cap-drop ALL \
  -v "$PWD/emmc-output:/data" emmc-write-monitor --device mmcblk0 --interval 60 --count 3
```

若容器无法访问所需统计文件，请改在宿主机运行。无需特权模式。自行安排 CSV 的保留与清理。

## 如何读数

- 时间戳使用 UTC。间隔取单调时钟，Linux 块统计的第 3 和第 7 列分别按每扇区 512 字节换算为读写量。
- read_bytes 和 write_bytes 是相邻样本之差，total_write_bytes 是当前内核累计值，session_write_bytes 是本段基线以来的写入量。
- baseline、counter_reset 和 gap 会重建基线。任一计数器回退或间隔超过两倍采样周期时，中断前后的数据分开计算。读取失败时程序退出，保留已刷新的记录。
- window_write_bytes 从 24 小时边界之前最近的样本开始计算。窗口可能略长于 24 小时，实际时长见 window_seconds。自然日统计需要另按时区和日期处理。
- 整盘已包含分区写入，不要将两者相加。主机写入无法直接代表 NAND 实际磨损，也不能据此推算剩余寿命或定位具体进程。

当前公开版使用模拟计数器和临时目录完成自动化测试。真实硬件、挂载权限与容器运行情况需要在目标环境单独验证。
