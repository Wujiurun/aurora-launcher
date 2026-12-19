# Windows 虚拟机（Kali 上用 KVM 跑）

产物：一台能进桌面的 Windows 11（用 `_vmlab/vms/Aurora-A/disk0.vhdx` 这份现成系统盘，
叠一层 qcow2 覆盖盘，原盘一个字节不动）。

![Windows 11 桌面](screenshots/vm-windows11-desktop.png)

## 怎么起的

```bash
# 1) 覆盖盘：backing file 指向原来的 VHDX，读写都落在 qcow2 上
qemu-img create -f qcow2 -F vhdx \
  -b /TASK/12/_vmlab/vms/Aurora-A/disk0.vhdx \
  /TASK/12/_vmlab/vms/aurora-a-qemu.qcow2

# 2) UEFI 变量盘（OVMF 的 CODE 只读，VARS 要可写副本）
cp /usr/share/OVMF/OVMF_VARS_4M.fd /tmp/ovmf-vars.fd

# 3) 开机（SATA/AHCI 接盘，Windows 自带驱动就能认）
qemu-system-x86_64 -enable-kvm -m 6144 -smp 4 -machine q35 -cpu host \
  -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
  -drive if=pflash,format=raw,file=/tmp/ovmf-vars.fd \
  -drive file=/TASK/12/_vmlab/vms/aurora-a-qemu.qcow2,if=none,id=d0,format=qcow2 \
  -device ahci,id=ahci -device ide-hd,drive=d0,bus=ahci.0 \
  -display none -vnc 127.0.0.1:1 \
  -monitor unix:/tmp/qemu-mon.sock,server,nowait
```

看屏幕：`vncviewer 127.0.0.1:5901`，或者无头抓图：

```bash
printf 'screendump /tmp/vm.ppm\n' | socat - UNIX-CONNECT:/tmp/qemu-mon.sock
convert /tmp/vm.ppm /tmp/vm.png
```

## 实测记录

- 首次从 Hyper-V 的 Gen2 盘换到 QEMU/OVMF + AHCI，Windows 会重认硬件：
  先 `Getting devices ready`，再 `Customizing features for you`（约 5~7 分钟），然后进锁屏；
- 账号 `Aurora`（口令是那台测试机的旧口令，`Aurora!2026`，只在本机离线 VM 里）；
- 进桌面后 1280×800，Edge/回收站可用，网络未接（本轮 `-net none`，要联网加 `-netdev user,id=n0 -device e1000e,netdev=n0`）。

## 边界

- 这台 VM 里**还没装启动器**：`release/` 里的 Windows 安装包是 DECK 之前的版本，DECK 的 Windows 包要在 Windows 上打包（或 Kali 上装 wine 交叉打包，未验证）；
- 覆盖盘 `/TASK/12/_vmlab/vms/aurora-a-qemu.qcow2` 是可丢弃的：删掉它，原 VHDX 不受影响；
- 没有 TPM / Secure Boot（这台 Win11 是装好的系统，不检查这两项；全新安装会检查）。
