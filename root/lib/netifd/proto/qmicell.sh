#!/bin/sh
# qmicell - netifd protocol for Quectel modules on mainline MHI
#
# 目标硬件/驱动组合（这是唯一支持的场景）：
#   PCIe 17cb:0308  ->  mhi_pci_generic (qcom-sdx65m)
#   控制面          ->  /dev/wwan0qmi0      (mhi_wwan_ctrl, type=QMI)
#   数据面          ->  mhi_hwip0           (mhi_net, raw-ip)
#
# 与 qmiraw 的差异：
#   1) 端口按 /sys/class/wwan/*/type == QMI 动态解析，uci 里不必写死 device；
#   2) 所有 uqmi 调用都带 -t 超时，任何一个环节卡住都不会挂死 netifd；
#   3) 去掉 USB/devpath/modes/plmn 等与 PCIe 无关的选项；
#   4) 增加一个轻量 watchdog：地址丢失或变更时回收接口（down -> up）。
#
# 注意：uqmi 的 -t 单位是 **毫秒**（不是秒），下面所有 T_* 都是毫秒。

[ -n "$INCLUDE_ONLY" ] || {
	. /lib/functions.sh
	. ../netifd-proto.sh
	init_proto "$@"
}

T_FAST=4000     # 普通读操作
T_CID=6000      # 申请/释放 client id
T_SET=10000     # get-current-settings
T_START=20000   # start-network
T_NETREG=25000  # network-register
T_SIM=6000      # uim 操作

proto_qmicell_init_config() {
	no_device=1
	available=1
	proto_config_add_string "device:device"
	proto_config_add_string apn
	proto_config_add_string auth
	proto_config_add_string username
	proto_config_add_string password
	proto_config_add_string pdptype
	proto_config_add_int mtu
	proto_config_add_int timeout
	proto_config_add_boolean delegate
	proto_config_add_defaults
}

# ---------------------------------------------------------------- helpers

qmicell_port() {
	local cfg="$1" d t u

	# 优先级：proto 的 device 选项 > 全局手选（modemat.settings.qmi_port）> 自动探测。
	# 全局手选是为了让"系统"页面的 QMI 端口下拉能真正生效 ——
	# 那是 qmodem 的老需求（多口模组要能指定用哪个控制口）。
	[ -n "$cfg" ] && [ -c "$cfg" ] && {
		echo "$cfg"
		return 0
	}

	u=$(uci -q get modemat.settings.qmi_port 2>/dev/null)
	[ -n "$u" ] && [ "$u" != "auto" ] && [ -c "$u" ] && {
		echo "$u"
		return 0
	}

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

qmicell_netdev() {
	local d n

	# IP_HW0 通道生成的数据口。必须先按名字匹配：
	# mhi_hwip0 和 mhi_swip0 的 driver 都是 mhi_net，按 driver 扫会二选一不确定。
	for d in /sys/class/net/mhi_hwip*; do
		[ -d "$d" ] && {
			basename "$d"
			return 0
		}
	done

	for d in /sys/class/net/*; do
		n=$(basename "$(readlink -f "$d/device/driver" 2>/dev/null)" 2>/dev/null)
		[ "$n" = "mhi_net" ] && {
			basename "$d"
			return 0
		}
	done

	# 兜底：设备树上恰好只有一个 netdev 的情况
	for d in /sys/class/wwan/*/device/net/*; do
		[ -d "$d" ] && {
			basename "$d"
			return 0
		}
	done

	return 1
}

qmicell_wds_stop() {
	local device="$1" cid="$2" pdh="$3"

	[ -n "$cid" ] || return 0
	if [ -n "$pdh" ]; then
		uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid" --stop-network "$pdh" >/dev/null 2>&1
	fi
	uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid" --stop-network 0xffffffff --autoconnect >/dev/null 2>&1
	uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid" --release-client-id wds >/dev/null 2>&1
}

# cid/pdh 必须落盘。teardown 里 `ubus call network.interface.X status` 在
# 这版 netifd 上返回 Permission denied，拿不到 cid 就永远不释放 WDS client，
# 反复重连会把 QMI 的 client 槽位耗尽（实测涨到 19 后所有调用都 Request timed out）。
qmicell_save_state() {
	printf '%s|%s|%s|%s\n' "$2" "$3" "$4" "$5" >"/var/run/qmicell.$1.state"
}

qmicell_load_state() {
	local sf="/var/run/qmicell.$1.state"
	[ -f "$sf" ] || return 1
	IFS='|' read -r MM_ST_CID4 MM_ST_PDH4 MM_ST_CID6 MM_ST_PDH6 <"$sf"
	return 0
}

# 回收接口。注意：netifd 的 interface_set_up() 在 state != IFS_DOWN 时直接返回，
# 所以对已经 up 的接口再次 ifup 是空操作 —— 必须先 down 再 up。
qmicell_recycle() {
	local interface="$1" reason="$2"

	logger -t qmicell "$interface: $reason, recycling interface"

	ubus call network.interface."$interface" down >/dev/null 2>&1
	sleep 3
	[ ! -e "/var/run/qmicell.$interface.hangup" ] &&
		[ "$(uci -q get "network.$interface.auto")" != 0 ] || return 0
	ubus call network.interface."$interface" up >/dev/null 2>&1
}

qmicell_watchdog() {
	local interface="$1" device="$2" cid="$3" expect="$4"
	local generation="$5" marker="/var/run/qmicell.$1.watch"
	local miss=0 out cur

	while :; do
		sleep 25
		[ "$(cat "$marker" 2>/dev/null)" = "$generation" ] || return 0
		[ ! -e "/var/run/qmicell.$interface.hangup" ] || return 0

		out=$(uqmi -s -d "$device" -t "$T_SET" --set-client-id wds,"$cid" --get-current-settings 2>/dev/null)
		cur=$(printf '%s' "$out" | jsonfilter -e '@.ipv4.ip' 2>/dev/null)
		[ "$(cat "$marker" 2>/dev/null)" = "$generation" ] || return 0
		[ ! -e "/var/run/qmicell.$interface.hangup" ] || return 0

		if [ -z "$cur" ]; then
			miss=$((miss + 1))
			if [ "$miss" -ge 2 ] && [ "$(uci -q get "network.$interface.auto")" != 0 ]; then
				qmicell_recycle "$interface" "settings lost"
				exit 0
			fi
			continue
		fi

		if [ "$cur" != "$expect" ] && [ "$(uci -q get "network.$interface.auto")" != 0 ]; then
			qmicell_recycle "$interface" "address $expect -> $cur"
			exit 0
		fi

		miss=0
	done
}

# ---------------------------------------------------------------- setup

proto_qmicell_setup() {
	local interface="$1"

	local device apn auth username password pdptype mtu timeout delegate
	local ip4table ip6table metric peerdns defaultroute
	local $PROTO_DEFAULT_OPTIONS

	json_get_vars device apn auth username password pdptype mtu timeout delegate
	json_get_vars ip4table ip6table metric peerdns defaultroute
	json_get_vars $PROTO_DEFAULT_OPTIONS

	[ -n "$metric" ] || metric=0
	[ -n "$timeout" ] || timeout=60
	[ -n "$mtu" ] || mtu=1500

	pdptype=$(printf '%s' "${pdptype:-ipv4v6}" | tr 'A-Z' 'a-z')
	case "$pdptype" in
		ip|ipv4) pdptype="ip" ;;
		ipv6) pdptype="ipv6" ;;
		*) pdptype="ipv4v6" ;;
	esac

	[ -n "$apn" ] || apn="internet"

	# --- 控制口
	device=$(qmicell_port "$device") || {
		echo "qmicell: no QMI control port found"
		proto_notify_error "$interface" NO_DEVICE
		proto_set_available "$interface" 0
		return 1
	}

	# --- 数据口
	local ifname
	ifname=$(qmicell_netdev) || {
		echo "qmicell: no mhi_net data port found (missing kmod-mhi-net?)"
		proto_notify_error "$interface" NO_IFACE
		proto_set_available "$interface" 0
		return 1
	}

	echo "qmicell: control=$device data=$ifname pdptype=$pdptype apn=$apn"

	case "$mtu" in
		''|*[!0-9]*) mtu=1500 ;;
	esac
	[ "$mtu" -gt 0 ] && /sbin/ip link set dev "$ifname" mtu "$mtu" 2>/dev/null

	# --- 让模组进入 online
	local opmode
	opmode=$(uqmi -s -d "$device" -t "$T_FAST" --get-device-operating-mode 2>/dev/null | tr -d '"')
	if [ "$opmode" != "online" ]; then
		echo "qmicell: device mode '$opmode', going online"
		uqmi -s -d "$device" -t "$T_START" --set-device-operating-mode online >/dev/null 2>&1
		sleep 3
	fi

	# --- 清掉可能残留的会话（v4 / v6 各一次）
	uqmi -s -d "$device" -t "$T_FAST" --stop-network 0xffffffff --autoconnect >/dev/null 2>&1
	uqmi -s -d "$device" -t "$T_FAST" --set-ip-family ipv6 --stop-network 0xffffffff --autoconnect >/dev/null 2>&1

	# --- raw-ip（mhi_net 只支持 raw-ip）
	# 注意：本版 uqmi 只有 --wda-set-data-format，没有 --set-data-format
	uqmi -s -d "$device" -t "$T_FAST" --wda-set-data-format raw-ip >/dev/null 2>&1

	local llt
	llt=$(uqmi -s -d "$device" -t "$T_FAST" --wda-get-data-format 2>/dev/null | jsonfilter -e '@["link-layer-protocol"]' 2>/dev/null)
	case "$llt" in
		raw-ip) ;;
		'') echo "qmicell: WARN cannot read data format" ;;
		*) echo "qmicell: WARN data format is '$llt', expected raw-ip" ;;
	esac

	# --- SIM
	# 状态字符串来自 uqmi：unknown/detected/pin-required/puk-required/
	# check-personalization-state/pin1-blocked/illegal/ready
	local simstate deadline cycles=0 now
	now=$(date +%s)
	deadline=$((now + 25))
	while :; do
		simstate=$(uqmi -s -d "$device" -t "$T_SIM" --uim-get-sim-state 2>/dev/null | jsonfilter -e '@["card_application_state"]' 2>/dev/null)
		case "$simstate" in
			ready) break ;;
			pin-required|puk-required|pin1-blocked)
				echo "qmicell: SIM needs PIN/PUK (state=$simstate), cannot auto-unlock"
				break
				;;
			illegal)
				if [ "$cycles" -lt 2 ]; then
					cycles=$((cycles + 1))
					echo "qmicell: SIM illegal, power cycling slot 1 ($cycles/2)"
					uqmi -d "$device" -t "$T_SIM" --uim-power-off --uim-slot 1 >/dev/null 2>&1
					sleep 3
					uqmi -d "$device" -t "$T_SIM" --uim-power-on --uim-slot 1 >/dev/null 2>&1
					sleep 5
				fi
				;;
		esac
		now=$(date +%s)
		if [ "$now" -ge "$deadline" ]; then
			echo "qmicell: SIM not ready after 25s (state='$simstate'), continuing anyway"
			break
		fi
		sleep 1
	done
	[ "$simstate" = "ready" ] && echo "qmicell: SIM ready"

	# --- 等注册（按真实秒计时的 deadline，不受单次 uqmi 耗时影响）
	local reg n=0
	now=$(date +%s)
	deadline=$((now + timeout))
	echo "qmicell: waiting for network registration (timeout ${timeout}s)"
	while :; do
		reg=$(uqmi -s -d "$device" -t "$T_FAST" --get-serving-system 2>/dev/null | jsonfilter -e '@.registration' 2>/dev/null)
		[ "$reg" = "registered" ] && break

		n=$((n + 1))
		# 每 10 轮、或明确掉注册时主动发起一次注册
		case "$reg" in
			not_registered|registering_denied|unknown|'')
				if [ "$n" = 1 ] || [ $((n % 10)) -eq 0 ]; then
					uqmi -s -d "$device" -t "$T_NETREG" --network-register >/dev/null 2>&1
				fi
				;;
		esac

		now=$(date +%s)
		if [ "$now" -ge "$deadline" ]; then
			echo "qmicell: registration timeout (state='$reg')"
			proto_notify_error "$interface" NETWORK_REGISTRATION_FAILED
			proto_block_restart "$interface"
			return 1
		fi
		sleep 1
	done
	echo "qmicell: registered"

	# --- PDP profile
	local profile_pdptype="$pdptype"
	[ "$profile_pdptype" = "ip" ] && profile_pdptype="ipv4"
	uqmi -s -d "$device" -t "$T_FAST" --modify-profile "3gpp,1" --apn "$apn" --pdp-type "$profile_pdptype" >/dev/null 2>&1

	local cid_4="" pdh_4="" cid_6="" pdh_6=""
	# uqmi 打印 handle 可能是负数（bug），pdh 不能当作"有没有 call"的依据，
	# 用独立标志位记住 call 是否真起来了。
	local ok4=0 ok6=0

	# --- IPv4
	if [ "$pdptype" = "ip" ] || [ "$pdptype" = "ipv4v6" ]; then
		cid_4=$(uqmi -s -d "$device" -t "$T_CID" --get-client-id wds 2>/dev/null)
		case "$cid_4" in
			''|*[!0-9]*) echo "qmicell: no IPv4 client id"; proto_notify_error "$interface" NO_CID; return 1 ;;
		esac
		uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid_4" --set-ip-family ipv4 >/dev/null 2>&1
		pdh_4=$(uqmi -s -d "$device" -t "$T_START" --set-client-id wds,"$cid_4" \
			--start-network --apn "$apn" --autoconnect \
			${auth:+--auth-type $auth} \
			${username:+--username $username} \
			${password:+--password $password} 2>/dev/null)
		# uqmi 打印 packet handle 有负数 bug（实测输出 -491424352 但 rc=0，网络其实已起），
		# 所以只用退出码判成败，绝不能用输出内容判断。
		local rc4=$?
		if [ "$rc4" -ne 0 ]; then
			echo "qmicell: IPv4 call failed (rc=$rc4)"
			qmicell_wds_stop "$device" "$cid_4" ""
			proto_notify_error "$interface" CALL_FAILED
			# 退避：netifd 失败后会立刻重试，1 秒一次的频率会把 QMI client 槽位耗光
			sleep 5
			return 1
		fi
		case "$pdh_4" in ''|*[!0-9]*) pdh_4="" ;; esac
		ok4=1
		echo "qmicell: IPv4 call up (pdh=${pdh_4:-nohandle})"
		qmicell_save_state "$interface" "$cid_4" "$pdh_4" "$cid_6" "$pdh_6"
	fi

	# --- IPv6 uses its own WDS client. Keep IPv4 if IPv6 alone fails.
	if [ "$pdptype" = "ipv6" ] || [ "$pdptype" = "ipv4v6" ]; then
		local attempt rc6=1
		for attempt in 1 2; do
			cid_6=$(uqmi -s -d "$device" -t "$T_CID" --get-client-id wds 2>/dev/null)
			case "$cid_6" in
				''|*[!0-9]*)
					echo "qmicell: no IPv6 client id (attempt $attempt)"
					cid_6=""
					;;
				*)
					if uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid_6" --set-ip-family ipv6 >/dev/null 2>&1; then
						pdh_6=$(uqmi -s -d "$device" -t "$T_START" --set-client-id wds,"$cid_6" \
							--start-network --apn "$apn" \
							${auth:+--auth-type $auth} \
							${username:+--username $username} \
							${password:+--password $password} 2>/dev/null)
						rc6=$?
						if [ "$rc6" -eq 0 ]; then
							# uqmi may return a signed packet handle; existing teardown falls back to stop-all for this client.
							case "$pdh_6" in ''|*[!0-9]*) pdh_6="" ;; esac
							ok6=1
							echo "qmicell: IPv6 call up (pdh=${pdh_6:-nohandle})"
							qmicell_save_state "$interface" "$cid_4" "$pdh_4" "$cid_6" "$pdh_6"
							break
						fi
						echo "qmicell: IPv6 call failed (attempt $attempt, rc=$rc6)"
					else
						echo "qmicell: cannot select IPv6 family (attempt $attempt)"
					fi
					uqmi -s -d "$device" -t "$T_CID" --set-client-id wds,"$cid_6" --release-client-id wds >/dev/null 2>&1
					cid_6="" pdh_6=""
					;;
			esac
			[ "$attempt" = 2 ] || sleep 2
		done
		if [ "$ok6" = 0 ] && [ "$pdptype" = "ipv6" ]; then
			proto_notify_error "$interface" CALL_FAILED
			sleep 5
			return 1
		fi
	fi

	# --- 取地址
	# 关键：jshn 的全局 JSON 就是最终发给 netifd 的 notify_proto 报文。
	# uqmi 的 get-current-settings 会带回 pdp_type/ip_family/ipv4/ipv6/domain_names
	# 这些 netifd 不认识的字段；一旦残留在全局状态里，notify_proto 就返回
	# Invalid argument，表现为"拿到了 IP 但接口立刻被拆掉"。
	# 所以必须先取值 + json_cleanup，再用 proto_init_update（它内部会 json_init）重建报文。
	local have4=0 have6=0
	local v4_ip="" v4_mask="" v4_gw="" v4_dns1="" v4_dns2=""
	local v6_ip="" v6_plen="" v6_gw="" v6_dns1="" v6_dns2=""

	if [ "$ok4" = "1" ]; then
		json_load "$(uqmi -s -d "$device" -t "$T_SET" --set-client-id wds,"$cid_4" --get-current-settings 2>/dev/null)"
		if json_select ipv4 >/dev/null 2>&1; then
			json_get_var v4_ip ip
			json_get_var v4_mask subnet
			json_get_var v4_gw gateway
			json_get_var v4_dns1 dns1
			json_get_var v4_dns2 dns2
			json_select ..
		fi
		json_cleanup
	fi

	if [ "$ok6" = "1" ]; then
		local settings
		for attempt in 1 2 3; do
			settings=$(uqmi -s -d "$device" -t "$T_SET" --set-client-id wds,"$cid_6" --get-current-settings 2>/dev/null)
			if json_load "$settings" 2>/dev/null && json_select ipv6 >/dev/null 2>&1; then
				json_get_var v6_ip ip
				json_get_var v6_plen ip-prefix-length
				json_get_var v6_gw gateway
				json_get_var v6_dns1 dns1
				json_get_var v6_dns2 dns2
			fi
			json_cleanup
			[ -n "$v6_ip" ] && break
			[ "$attempt" = 3 ] || sleep 2
		done
		[ -n "$v6_ip" ] || echo "qmicell: IPv6 session has no address after $attempt attempts"
	fi

	# --- 下发地址
	proto_init_update "$ifname" 1
	proto_set_keep 1

	[ -n "$v4_ip" ] && {
		have4=1
		proto_add_ipv4_address "$v4_ip" "$v4_mask"
		[ -n "$v4_gw" ] && {
			proto_add_ipv4_route "$v4_gw" "32"
			[ "$defaultroute" = 0 ] || proto_add_ipv4_route "0.0.0.0" 0 "$v4_gw"
		}
		[ "$peerdns" = 0 ] || {
			[ -n "$v4_dns1" ] && proto_add_dns_server "$v4_dns1"
			[ -n "$v4_dns2" ] && proto_add_dns_server "$v4_dns2"
		}
	}

	[ -n "$v6_ip" ] && {
		have6=1
		[ -n "$v6_plen" ] || v6_plen=64
		proto_add_ipv6_address "$v6_ip" "128"
		proto_add_ipv6_prefix "${v6_ip}/${v6_plen}"
		[ -n "$v6_gw" ] && {
			proto_add_ipv6_route "$v6_gw" "128"
			[ "$defaultroute" = 0 ] || proto_add_ipv6_route "::0" 0 "$v6_gw" "" "" "${v6_ip}/${v6_plen}"
		}
		[ "$peerdns" = 0 ] || {
			[ -n "$v6_dns1" ] && proto_add_dns_server "$v6_dns1"
			[ -n "$v6_dns2" ] && proto_add_dns_server "$v6_dns2"
		}
	}

	proto_add_data
	[ "$ok4" = "1" ] && {
		json_add_string "cid_4" "$cid_4"
		json_add_string "pdh_4" "$pdh_4"
	}
	[ "$ok6" = "1" ] && {
		json_add_string "cid_6" "$cid_6"
		json_add_string "pdh_6" "$pdh_6"
	}
	json_add_string "device" "$device"
	json_add_string "ifname" "$ifname"
	proto_close_data

	proto_send_update "$interface"

	# ipv4v6 模式下 v6 失败是常态（运营商未下发 PD），不要据此判定失败
	if [ "$have4" = "0" ] && [ "$have6" = "0" ]; then
		echo "qmicell: connected but no address obtained"
		[ -n "$cid_4" ] && qmicell_wds_stop "$device" "$cid_4" "$pdh_4"
		[ -n "$cid_6" ] && qmicell_wds_stop "$device" "$cid_6" "$pdh_6"
		proto_notify_error "$interface" NO_ADDRESS
		return 1
	fi

	echo "qmicell: up v4=${v4_ip:-none}/${v4_mask:-} v6=${v6_ip:-none}/${v6_plen:-}"

	# --- 地址变更 watchdog（仅 IPv4 场景，避免 IPv6-only 时误判）
	if [ -n "$v4_ip" ]; then
		local generation marker="/var/run/qmicell.$interface.watch"
		rm -f "/var/run/qmicell.$interface.run"
		if generation=$(mktemp "$marker.XXXXXX"); then
			if printf '%s\n' "$generation" >"$generation" && mv -f "$generation" "$marker"; then
				qmicell_watchdog "$interface" "$device" "$cid_4" "$v4_ip" "$generation" >/dev/null 2>&1 &
			else
				rm -f "$generation"
			fi
		fi
	fi

	return 0
}

# ---------------------------------------------------------------- teardown

proto_qmicell_teardown() {
	local interface="$1"
	local device cid_4 pdh_4 cid_6 pdh_6

	json_get_vars device

	rm -f "/var/run/qmicell.$interface.watch" "/var/run/qmicell.$interface.run"

	echo "qmicell: tearing down $interface"

	# 从 state 文件拿 cid/pdh。原来靠 `ubus call ... status` 读，但这版 netifd 下
	# 该调用返回 Permission denied，导致 cid 为空、client 永不释放。
	qmicell_load_state "$interface" && {
		cid_4="$MM_ST_CID4"
		pdh_4="$MM_ST_PDH4"
		cid_6="$MM_ST_CID6"
		pdh_6="$MM_ST_PDH6"
	}
	rm -f "/var/run/qmicell.$interface.state"

	device=$(qmicell_port "$device" 2>/dev/null)
	[ -n "$device" ] && {
		qmicell_wds_stop "$device" "$cid_4" "$pdh_4"
		qmicell_wds_stop "$device" "$cid_6" "$pdh_6"
	}

	proto_init_update "*" 0
	proto_send_update "$interface"
}

[ -n "$INCLUDE_ONLY" ] || {
	add_protocol qmicell
}
