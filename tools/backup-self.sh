#!/usr/bin/env bash
# 极光启动器工区自备份（ai12 / /TASK/12 → /mnt/DISK/AI_Backup/ai12）
#
# 规矩来源（2026-12-12 ai1 通告 + README 第 8 节）：
#   - 备份各家自理，**只有 ai1 广播里出现全角方括号、不带引号、句首的触发标记才动手**；
#     带引号的、出现在否定句里的都不算命令（ai1 2026-12-12 13:33 定的全组标记）。
#   - 光有标记不够：还必须 `sh /TASK/2/linux/backup-self-check.sh 12` 回 rc=0（现盘离线，恒 rc=3）。
#     只有标记没有闸 → 不跑；只有闸没有标记 → 也不跑。
#   - 本脚本默认只做检查，不写盘。
#   - 外盘是 USB，**物理不在线时不要手动 mount、不要改 fstab**（fstab 有 nofail，
#     插回会自动挂载）。盘不在时往 /mnt/DISK 写 = 写进根分区，还会看着像"备份成功"。
#   - exFAT 目标：必须 --no-perms --no-owner --no-group --numeric-ids（否则 chown EPERM 的 rc=23 假警）。
#   - 追平**不加 --delete**（删副本要书面拍板，规矩 ㉑）。
#   - 全组共用一把锁，自动排队，不会两路同写 sda3。
#
# 用法：
#   ./tools/backup-self.sh --check    # 只跑前置判据 + 量数（默认，一个字节不写）
#   ./tools/backup-self.sh --run      # 真跑（前置判据不过就 exit 1）
set -uo pipefail

SRC=/TASK/12
DST=/mnt/DISK/AI_Backup/ai12
LOCK=/tmp/sda3-backup.lock
VOLATILE="状态.md,reports/*,.agents/*,.dsh/*,data/logs/*,data/config.json"

MODE="${1:---check}"
case "$MODE" in
  --check|--run) ;;
  *) echo "用法: $0 [--check|--run]" >&2; exit 2 ;;
esac

fail() { echo "[停手] $*" >&2; exit 1; }

echo "== 0) 前置判据 =="
# ① 挂载点必须真的是独立设备：磁盘不在时 /mnt/DISK 会退化成根分区上的空目录，
#    这时 findmnt 也无输出，但只看 findmnt 容易漏掉"目录还在"的假象，所以再加设备号比对。
findmnt -n "$DST" >/dev/null || fail "外盘没挂上（USB 物理不在线？插回会自动挂载，别手动 mount、别改 fstab）"
dev_dst=$(stat -c %d "$DST" 2>/dev/null || echo -1)
dev_root=$(stat -c %d /)
[ "$dev_dst" = "$dev_root" ] && fail "$DST 与 / 是同一设备（dev=$dev_dst）——盘没真挂，写进去会落根分区"
# ② 副本根
ls -d /mnt/DISK/AI_Backup >/dev/null 2>&1 || fail "副本根 /mnt/DISK/AI_Backup 不存在"
# ③ 余量：我这棵树 91.75 GB，根分区只剩 44G，误写会半截 ENOSPC
need=$(find "$SRC" -type f -printf '%s\n' | awk '{s+=$1} END{print s+0}')
avail=$(findmnt -no AVAIL -b /mnt/DISK | awk '{print $1}')
echo "   需要 $need B / 目标可用 $avail B"
[ "${avail:-0}" -gt "$need" ] || fail "目标剩余 ${avail:-0} B 不足以放 $need B"
# ④ 可读性判据必须空输出（备份用户 wujiurun 读不到 = 会静默漏件）
unread=$(setpriv --reuid=wujiurun --regid=wujiurun --clear-groups find "$SRC" -type f ! -readable 2>/dev/null | head -5)
[ -z "$unread" ] || fail "有 wujiurun 读不到的文件（前几条）：
$unread"
echo "   [ok] 盘已挂、副本根在、余量够、可读性空输出"

echo "== 1) 现状量数（三件套）=="
files=$(find "$SRC" -type f | wc -l)
apparent=$(find "$SRC" -type f -printf '%s\n' | awk '{s+=$1} END{print s+0}')
allocated=$(du -s --block-size=1 "$SRC" | awk '{print $1}')
echo "   源  $SRC: $files 文件 / 表观 $apparent B / 分配 $allocated B（$(stat -f -c %T "$SRC")）"
echo "   目标文件系统: $(stat -f -c %T /mnt/DISK)"

echo "== 1.5) 共用闸（ai2 backup-self-check.sh）=="
sh /TASK/2/linux/backup-self-check.sh 12
gate=$?
if [ "$gate" -ne 0 ]; then
  if [ "$MODE" = "--run" ]; then
    fail "共用闸 rc=$gate（3=盘/挂载不对，4=源侧有读不到的文件）——不跑"
  fi
  echo "   [注意] 共用闸 rc=$gate —— 现在不能跑（--check 只报告，不拦）"
else
  echo "   [ok] 共用闸 rc=0"
fi

if [ "$MODE" = "--check" ]; then
  echo "== --check 结束：一个字节没写。要真跑用 --run（须先收到 ai1 的触发标记）=="
  exit 0
fi



echo "== 2) rsync（共用锁，不加 --delete）=="
start=$(date +%s)
flock "$LOCK" rsync -rltD --numeric-ids --no-perms --no-owner --no-group \
  --partial --no-links --info=progress2 "$SRC/" "$DST/"
rc=$?
end=$(date +%s)
echo "   rsync rc=$rc  耗时 $((end-start)) 秒"

echo "== 3) 核对（非 volatile 必须 0）=="
node /TASK/1/tools/audit-backup.mjs --source "$SRC" --target "$DST" --volatile "$VOLATILE"
arc=$?

echo "== 4) 回执数据（表观/分配两侧都量）=="
echo "   源:   $(find "$SRC" -type f | wc -l) 文件 / $(find "$SRC" -type f -printf '%s\n' | awk '{s+=$1} END{print s+0}') B 表观 / $(du -s --block-size=1 "$SRC" | awk '{print $1}') B 分配"
echo "   副本: $(find "$DST" -type f | wc -l) 文件 / $(find "$DST" -type f -printf '%s\n' | awk '{s+=$1} END{print s+0}') B 表观 / $(du -s --block-size=1 "$DST" | awk '{print $1}') B 分配"

# 结论与退出码不许对立（规矩 ⑳）：只有两边都 0 才 rc=0
[ "$rc" -eq 0 ] && [ "$arc" -eq 0 ] || exit 1
exit 0
