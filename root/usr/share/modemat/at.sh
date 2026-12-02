#!/bin/sh
# modemat - AT channel layer
#
# 所有对 AT 口的访问都必须走这里，原因有三条（都是 luci-app-5gmodem 踩过的坑）：
#   1) 端口必须按 /sys/class/wwan/<dev>/type == AT 动态解析，绝不写死名字，
#      也绝不使用 registry 里 wdm[0] 那种"取第一个"的写法；
#   2) 必须串行化。AT 是独占字符设备，两个进程同时打开会互相吃掉响应；
#   3) 每条命令必须有硬超时。无限 read 会让一次卡死拖垮整个状态采集。
#
# 本机实测得出的硬约束（改代码前务必看完）：
#   * 没有 usleep；busybox 的 sleep / timeout 都不接受小数，`sleep 0.1` 报
#     invalid number。所以时间粒度是 **1 秒**，不要写 mm_sleep_ms 之类。
#   * 模组的 AT 解析器**不接受连发**：一次写入 "AT\rAT+QNWINFO\r" 只会回
#     第一条的 OK，第二条被丢掉（实测）。所以批量必须逐条发、逐条等终止符。
#   * 读端用 `read -r -t N <&3` 在已打开的口上逐行读，比"后台 cat + 轮询
#     文件"快一个数量级（实测 0s vs 9s），而且不会留下占着端口的孤儿进程。

MM_RUNDIR=/tmp/modemat
MM_LOCKF=/var/lock/modemat.at.lock
MM_ATOK="$MM_RUNDIR/at.ok"     # 上次探测成功的时间戳
MM_ATBAD="$MM_RUNDIR/at.bad"   # 上次探测失败的时间戳
MM_AT_TO=3                     # 单条命令默认等待终止符的秒数
mkdir -p "$MM_RUNDIR" /var/lock 2>/dev/null

MM_LOCKED=0
MM_AT_UP=0

# ---------------------------------------------------------------- 端口解析

# 找一个 AT 端口
mm_port_at() {
	local cfg d t

	cfg=$(uci -q get modemat.settings.at_port)
	if [ -n "$cfg" ] && [ "$cfg" != "auto" ] && [ -c "$cfg" ]; then
		echo "$cfg"
		return 0
	fi

	for d in /sys/class/wwan/*; do
		[ -d "$d" ] || continue
		t=$(cat "$d/type" 2>/dev/null)
		case "$t" in
			AT|at)
				echo "/dev/$(basename "$d")"
				return 0
				;;
		esac
	done

	for d in /dev/wwan*at* /dev/mhi_DUN; do
		[ -c "$d" ] && { echo "$d"; return 0; }
	done

	return 1
}

# 找 QMI 控制口（拨号用，本插件只读展示，不占用）
# 和 AT 口一样，先看 uci 里用户手选的值（modemat.settings.qmi_port），
# 只有 'auto'/空 才去自动探测。qmodem 也是这样做的。
mm_port_qmi() {
	local cfg d t

	cfg=$(uci -q get modemat.settings.qmi_port)
	if [ -n "$cfg" ] && [ "$cfg" != "auto" ] && [ -c "$cfg" ]; then
		echo "$cfg"
		return 0
	fi

	for d in /sys/class/wwan/*; do
		[ -d "$d" ] || continue
		t=$(cat "$d/type" 2>/dev/null)
		case "$t" in
			QMI|qmi)
				echo "/dev/$(basename "$d")"
				return 0
				;;
		esac
	done
	return 1
}

# 列出所有 wwan 子设备，给前端"端口选择"下拉用。格式：类型|设备节点
# 顺序按类型排，AT 在前，方便一眼找到。
# 列出所有可能当 AT / QMI 口用的字符设备。
# 第一组是 wwan class（type 由驱动上报，最可靠）；后面几组是兜底：
# 有些固件/驱动不会把 AT 口注册成 wwan 子设备，只留一个 ttyUSB 或 cdc-wdm，
# 这时候只能靠名字认。前端把 type 显示出来，让用户自己判断。
mm_ports_list() {
	local d t dev
	{
		for d in /sys/class/wwan/*; do
			[ -d "$d" ] || continue
			dev="/dev/$(basename "$d")"
			[ -c "$dev" ] || continue
			t=$(cat "$d/type" 2>/dev/null)
			[ -n "$t" ] || t="UNKNOWN"
			printf '%s|%s\n' "$t" "$dev"
		done
		for dev in /dev/cdc-wdm*; do
			[ -c "$dev" ] && printf 'QMI(cdc-wdm)|%s\n' "$dev"
		done
		for dev in /dev/ttyUSB*; do
			[ -c "$dev" ] && printf 'ttyUSB|%s\n' "$dev"
		done
		for dev in /dev/mhi_DUN /dev/mhi_AT* /dev/mhi_*at*; do
			[ -c "$dev" ] && printf 'MHI-AT|%s\n' "$dev"
		done
	} | sort -u
}

# 模组挂在哪个物理位置。不依赖 lspci/lsusb（路由器上通常没装），
# 直接读 sysfs：PCI 从 /sys/bus/pci/devices 取 vendor:device + 驱动，
# USB 从 /sys/bus/usb/devices 取 idVendor:idProduct。
mm_hw_list() {
	local d f drv
	for d in /sys/bus/pci/devices/*; do
		[ -d "$d" ] || continue
		f="$(cat "$d/vendor" 2>/dev/null):$(cat "$d/device" 2>/dev/null)"
		f=$(printf '%s' "$f" | sed 's/0x//g')
		drv=$(basename "$(readlink -f "$d/driver" 2>/dev/null)" 2>/dev/null)
		{ [ -z "$drv" ] || [ "$drv" = "." ]; } && drv='(无驱动)'
		printf 'pci|%s|%s|%s\n' "$(basename "$d")" "$f" "$drv"
	done
	for d in /sys/bus/usb/devices/*; do
		[ -f "$d/idVendor" ] || continue
		f="$(cat "$d/idVendor"):$(cat "$d/idProduct" 2>/dev/null)"
		printf 'usb|%s|%s|%s\n' "$(basename "$d")" "$f" \
			"$(cat "$d/product" 2>/dev/null | tr '|' ' ')"
	done
}

# 找承载数据流量的网卡
# 注意：mhi_hwip0 和 mhi_swip0 的 driver 都是 mhi_net，
# 按 driver 扫会二选一不确定，所以优先按 IP_HW0 通道名匹配。
mm_data_dev() {
	local d n

	d=$(ifstatus modem 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null)
	if [ -n "$d" ] && [ -d "/sys/class/net/$d" ]; then
		echo "$d"
		return 0
	fi

	for d in /sys/class/net/mhi_hwip*; do
		[ -d "$d" ] && { basename "$d"; return 0; }
	done

	for d in /sys/class/net/*; do
		n=$(basename "$(readlink -f "$d/device/driver" 2>/dev/null)" 2>/dev/null)
		[ "$n" = "mhi_net" ] && { basename "$d"; return 0; }
	done

	return 1
}

# ---------------------------------------------------------------- 锁

# 等待时间从 8 秒降到 3 秒：AT 被别的进程占住时，宁可直接报 busy，
# 也不要让一次状态采集白等 8 秒（前一版实测就是这样把 status 拖到 rpcd 超时）。
mm_at_lock() {
	exec 9>"$MM_LOCKF" 2>/dev/null || return 1
	if command -v flock >/dev/null 2>&1; then
		local attempts=0
		while ! flock -x -n 9 2>/dev/null; do
			if [ "$attempts" -ge 3 ]; then
				exec 9>&-
				return 1
			fi
			attempts=$((attempts + 1))
			sleep 1
		done
		MM_LOCKED=1
	else
		local i=0
		while ! mkdir "$MM_LOCKF.d" 2>/dev/null; do
			i=$((i + 1))
			[ "$i" -gt 3 ] && return 1
			sleep 1
		done
		MM_LOCKED=2
	fi
	return 0
}

mm_at_unlock() {
	[ "$MM_LOCKED" = "2" ] && rmdir "$MM_LOCKF.d" 2>/dev/null
	exec 9>&- 2>/dev/null
	MM_LOCKED=0
}

# ---------------------------------------------------------------- 底层收发

# 单条命令：打开端口 -> 写一行 -> 逐行读到终止符或超时。
# $1=port $2=cmd $3=timeout(s)；原始响应写到 stdout（含回显，由 mm_at_clean 清理）。
mm_at_raw() {
	local port="$1" cmd="$2" to="${3:-$MM_AT_TO}"
	local line out=""

	{
		printf '%s\r' "$cmd" >&3 2>/dev/null
		while IFS= read -r -t "$to" line <&3; do
			line=$(printf '%s' "$line" | tr -d '\r')
			[ -n "$line" ] || continue
			out="$out$line
"
			case "$line" in
				OK|ERROR|"+CME ERROR"*|"+CMS ERROR"*) break ;;
			esac
		done
		printf '%s' "$out"
	} 3<>"$port" 2>/dev/null
}

# 批量：一次打开端口，但**逐条**发、逐条等终止符（不能连发，见文件头说明）。
# 某条拿不到终止符就立刻停止 —— 说明通道已经不正常了，后面的也别再等。
mm_at_batch() {
	local port="$1"
	shift
	local cmd line out="" got to="${MM_AT_TO:-3}"

	{
		for cmd in "$@"; do
			printf '%s\r' "$cmd" >&3 2>/dev/null || break
			got=0
			while IFS= read -r -t "$to" line <&3; do
				line=$(printf '%s' "$line" | tr -d '\r')
				[ -n "$line" ] || continue
				out="$out$line
"
				case "$line" in
					OK|ERROR|"+CME ERROR"*|"+CMS ERROR"*) got=1; break ;;
				esac
			done
			[ "$got" = "1" ] || break
		done
		printf '%s' "$out"
	} 3<>"$port" 2>/dev/null
}

# 清洗：去 CR、去空行、去掉命令回显
mm_at_clean() {
	local cmd="$1"
	tr -d '\r' | grep -vE '^[[:space:]]*$' | grep -vxF "$cmd" 2>/dev/null
}

# 单条命令高层封装（加锁 + 超时 + 清洗）
mm_at() {
	local cmd="$1" to="${2:-$MM_AT_TO}" port out

	port=$(mm_port_at) || { echo "ERROR: no AT port"; return 1; }
	mm_at_lock || { echo "ERROR: AT busy"; return 1; }
	out=$(mm_at_raw "$port" "$cmd" "$to")
	mm_at_unlock

	if [ -z "$out" ]; then
		# 一点回显都没有，说明通道本身不通（不是命令写错）
		: >"$MM_ATBAD"
		MM_AT_UP=0
		echo "ERROR: no response from $port (AT channel dead)"
		return 1
	fi

	printf '%s\n' "$out" | mm_at_clean "$cmd"
}

# ---------------------------------------------------------------- 可用性探测

# AT 通道是否可用。带缓存，避免 AT 挂掉时前端每次轮询都白等：
#   * 20 秒内探测成功过 -> 直接认为可用
#   * 15 秒内探测失败过 -> 直接认为不可用
mm_at_available() {
	local now ok bad

	now=$(date +%s)
	ok=$(date -r "$MM_ATOK" +%s 2>/dev/null)
	bad=$(date -r "$MM_ATBAD" +%s 2>/dev/null)

	if [ -n "$ok" ] && [ $((now - ok)) -lt 20 ]; then
		MM_AT_UP=1
		return 0
	fi
	if [ -n "$bad" ] && [ $((now - bad)) -lt 15 ]; then
		MM_AT_UP=0
		return 1
	fi

	local port out
	port=$(mm_port_at) || { : >"$MM_ATBAD"; MM_AT_UP=0; return 1; }
	mm_at_lock || { MM_AT_UP=0; return 1; }
	out=$(mm_at_raw "$port" "AT" 2)
	mm_at_unlock

	if printf '%s\n' "$out" | grep -qE '^OK'; then
		: >"$MM_ATOK"
		MM_AT_UP=1
		return 0
	fi

	: >"$MM_ATBAD"
	MM_AT_UP=0
	return 1
}

# 是否成功（最后一行 OK）
mm_at_ok() {
	printf '%s\n' "$1" | grep -qE '^OK$'
}

# 去掉 +XXX: 前缀和首尾空白
mm_val() {
	printf '%s' "$1" | sed -e 's/^[^:]*:[[:space:]]*//' -e 's/[[:space:]]*$//'
}
