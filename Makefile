#
# luci-app-modemat - native LuCI console for Quectel RM5xx on mainline MHI
#
# Ships its own netifd proto (qmicell) so it can replace luci-app-5gmodem /
# qmodem entirely. No ModemManager, no USB serial, no qmodem feed required.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-modemat
PKG_VERSION:=2026.11.19
PKG_RELEASE:=15

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=micc

LUCI_TITLE:=Quectel RM520NGL-AP Modem Manager
LUCI_DESCRIPTION:=Native LuCI UI for the Quectel RM520NGL-AP running on the mainline MHI \
	stack (mhi_net data port + QMI raw-ip). Provides an overview dashboard with \
	per-antenna RSRP, carrier aggregation, neighbour cells, band and PCI lock, SIM slot \
	control and a full AT console. All status is collected through the AT channel, which \
	is physically independent from the QMI dial channel, so live polling can never stall \
	the data connection. Ships its own netifd protocol (qmicell).
# 依赖分两类：
#   1) 功能性：缺了插件跑不起来（luci / rpcd / uqmi / MHI 内核模块）
#   2) 诊断性：插件本身读 sysfs 就能工作，但排障时几乎一定会用到
#      - usbutils   -> lsusb / lsusb -t（USB 侧端口树、vid:pid）
#      - pciutils   -> lspci -nnk（PCIe 侧链路、驱动绑定，MHI 必查）
#      - ethtool    -> 看 mhi_net 的 offload / 链路 / 统计，raw-ip 排障常用
#      - picocom    -> 交互式 AT 长会话（Web 控制台不适合持续刷 log）
# 这几个都不大（连同 libusb-1.0 / libpci 合计约 250KB），且不拖 openssl。
# socat / tcpdump 故意不放依赖：socat 会拉 libopenssl，tcpdump 要 libpcap，
# 体积代价远大于收益，需要时在 .config 里单独勾。
LUCI_DEPENDS:=+luci-base +rpcd +jsonfilter +uqmi \
	+usbutils +pciutils +ethtool +picocom \
	+kmod-mhi-bus +kmod-mhi-pci-generic +kmod-mhi-net +kmod-mhi-wwan-ctrl
LUCI_PKGARCH:=all

# Fix payload permissions before the SDK installs files into the firmware image.
define Build/Prepare/luci-app-modemat
	chmod 0755 $(PKG_BUILD_DIR)/root/lib/netifd/proto/qmicell.sh \
		$(PKG_BUILD_DIR)/root/usr/libexec/rpcd/modemat \
		$(PKG_BUILD_DIR)/root/etc/uci-defaults/95-modemat
endef

define Package/luci-app-modemat/conffiles
/etc/config/modemat
endef

# luci.mk 的 install 用 `cp -pR` 复制 root/，会原样继承源文件权限。构建机上
# 这几个脚本是 644（通过 9p 访问 WSL 目录时权限位不可靠），装到设备后：
#   * /usr/libexec/rpcd/modemat 不可执行 -> rpcd 完全不加载，ubus 里没有 modemat，
#     前端所有调用都报 "Object not found"；
#   * /lib/netifd/proto/qmicell.sh 不可执行 -> ifup 时直接失败。
# 所以安装后强制补执行位，并重启 rpcd 让它重新扫描插件、注册方法表。
#
# 另外清理 r5 及更早版本遗留的流量采样服务（/usr/sbin/modemat-stats）。
# 新包不再包含它，但 apk 删掉文件后 /etc/rc.d 下的符号链接会留下来成为
# 断链，procd 照样去启动、然后反复 respawn 报错。这里一并停用并清掉。
define Package/luci-app-modemat/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	for f in /usr/libexec/rpcd/modemat \
	         /lib/netifd/proto/qmicell.sh; do
		[ -f "$$f" ] && chmod 755 "$$f"
	done

	if [ -f /etc/init.d/modemat-stats ] || [ -L /etc/rc.d/S95modemat-stats ]; then
		/etc/init.d/modemat-stats stop >/dev/null 2>&1
		/etc/init.d/modemat-stats disable >/dev/null 2>&1
		rm -f /etc/init.d/modemat-stats /usr/sbin/modemat-stats
		rm -f /etc/rc.d/S95modemat-stats /etc/rc.d/K10modemat-stats
	fi

	/etc/init.d/rpcd restart >/dev/null 2>&1
}
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
