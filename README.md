# luci-app-modemat

luci-app-modemat 是 OpenWrt / ImmortalWrt 的 **PCIe 蜂窝上网管理插件**。它面向使用 Linux MHI 驱动的移远 Quectel RM520N-GL AP，把模组接成可由 netifd 管理的 WAN，还提供 LuCI 界面查看信号、管理拨号和发送 AT 命令。

## 能做什么

- **蜂窝 WAN**：通过随包提供的 `qmicell` 协议拨号，支持配置 APN、IPv4/IPv6、路由优先级，以及重拨、挂断和自动拨号。
- **模组状态**：查看接口地址、实时流量、SIM 状态、信号质量、小区和载波聚合。射频数据以模组实际返回为准。
- **射频管理**：选择网络模式、频段和小区，支持切换 SIM 槽和在 AT 终端执行命令。

拨号使用 QMI 端口，射频和模组管理使用独立的 AT 端口。LuCI 菜单位于 **网络 → RM520NGL-AP**。

## 硬件和驱动

| 项目 | 已有适配 |
| --- | --- |
| 模组 | Quectel RM520N-GL AP，PCI ID `17cb:0308` |
| 内核驱动 | Linux MHI，使用 `mhi_pci_generic`、`mhi_net` 和 `mhi_wwan_ctrl` |
| 设备节点 | 常见为 `/dev/wwan0qmi0` 和 `/dev/wwan0at0`，编号由系统分配 |

如果 Linux 6.18 固件能看到 QMI 但缺少 AT 端口，可将随仓库提供的 [937 MHI 补丁](937-bus-mhi-host-pci_generic-add-Quectel-DUN-AT-channel-for-SDX65.patch) 放进固件源码的 `target/linux/generic/pending-6.18/`，然后重新编译内核或对应的驱动模块。补丁补齐 DUN 通道。若固件已提供可用 AT 端口，直接使用即可。LuCI 包的编译只安装用户态组件。

## 构建和配置

将仓库放到固件源码的 `package/luci-app-modemat/`。在 `make menuconfig` 选择 `luci-app-modemat` 后编译：

```sh
make package/luci-app-modemat/compile -j1 V=s
```

首次安装时，若检测到对应 PCIe 设备且系统没有已配置的蜂窝接口，安装脚本会创建 `network.modem`，使用 `qmicell` 和 IPv4/IPv6，并默认开启自动拨号。如果已有接口，在 LuCI 的「网络 → 接口」按需将 `modem` 配置为 `qmicell`，检查 APN 和 WAN 防火墙区域，再打开插件查看拨号状态。

## 排查

| 现象 | 检查位置 |
| --- | --- |
| 能上网，但信号或 AT 终端不可用 | 检查 AT 设备节点、LuCI 的端口选项和 MHI 补丁 |
| 模组已注册，WAN 没有地址 | 查 `ifstatus modem`、APN、PDP 类型和 QMI 端口 |
| 路由器能上网，LAN 客户端不通 | 检查 WAN 防火墙区域和 LAN 到 WAN 的转发 |

开发结构和回归检查见 [维护文档](HANDOVER.md)。
