#!/bin/sh
# modemat - collection and parsing layer
#
# 分两组采集：
#   fast (每次轮询)  : QNWINFO / QRSRP / QCAINFO / QENG-servingcell   约 1.5-2.5s
#   slow (60s 缓存)  : ATI / CGMR / GSN / CPIN / COPS / CIMI / QCCID /
#                      QTEMP / QUIMSLOT / QSIMSTAT / CGDCONT           约 3-4s
# 解析全部是"取不到就留空"，前端统一显示 --，不伪造数据。

. /usr/share/modemat/at.sh

mm_file_age() {
	local now mt
	now=$(date +%s)
	mt=$(date -r "$1" +%s 2>/dev/null)
	[ -z "$mt" ] && mt=$(stat -c %Y "$1" 2>/dev/null)
	[ -z "$mt" ] && { echo 999999; return 0; }
	echo $((now - mt))
}

# ---------------------------------------------------------------- 采集

mm_load_fast() {
	mm_at_lock || return 1
	MM_RAW_FAST=$(mm_at_batch "$MM_PORT" \
		'AT+QNWINFO' \
		'AT+QRSRP' \
		'AT+QCAINFO' \
		'AT+QENG="servingcell"')
	mm_at_unlock
}

mm_load_slow() {
	local f="$MM_RUNDIR/slow.out" age
	age=$(mm_file_age "$f")
	if [ -s "$f" ] && [ "${age:-999999}" -lt 60 ]; then
		MM_RAW_SLOW=$(cat "$f")
		return 0
	fi
	mm_at_lock || return 1
	MM_RAW_SLOW=$(mm_at_batch "$MM_PORT" \
		'ATI' \
		'AT+CGMR' \
		'AT+GSN' \
		'AT+CPIN?' \
		'AT+COPS?' \
		'AT+CIMI' \
		'AT+QCCID' \
		'AT+QTEMP' \
		'AT+QUIMSLOT?' \
		'AT+QSIMSTAT?' \
		'AT+CGDCONT?')
	mm_at_unlock
	# 全空的采集结果不缓存，否则 AT 短暂失联会污染 60 秒
	[ -n "$MM_RAW_SLOW" ] && printf '%s' "$MM_RAW_SLOW" | grep -qE '^(OK|ERROR)' && \
		printf '%s' "$MM_RAW_SLOW" >"$f"
	return 0
}

# ---------------------------------------------------------------- 解析

mm_pick() { # $1=raw $2=regex  -> 第一行匹配
	printf '%s\n' "$1" | grep -m1 -E "$2" 2>/dev/null
}

mm_num_ok() { # $1=value $2=min $3=max
	[ -n "$1" ] || return 1
	awk -v v="$1" -v lo="$2" -v hi="$3" 'BEGIN{exit !(v+0>=lo+0 && v+0<=hi+0)}'
}

mm_parse_slow() {
	local l

	# 型号：ATI 输出里短的那行（RM520N-GL）。固件：Revision 行，其次才是长串 RMxxxx
	MM_MODEL=$(mm_pick "$MM_RAW_SLOW" '^RM[0-9][A-Z0-9]*-[A-Z0-9]+[[:space:]]*$')
	[ -z "$MM_MODEL" ] && MM_MODEL=$(mm_pick "$MM_RAW_SLOW" '^\+CGMM:' | sed 's/^[^:]*:[[:space:]]*//')
	MM_FW=$(printf '%s\n' "$MM_RAW_SLOW" | grep -m1 -E '^[[:space:]]*Revision:' | sed 's/^[^:]*:[[:space:]]*//')
	[ -z "$MM_FW" ] && MM_FW=$(printf '%s\n' "$MM_RAW_SLOW" | grep -m1 -E '^(RM|EC)[0-9][A-Z0-9]{6,}$')
	[ -z "$MM_FW" ] && MM_FW=$(mm_pick "$MM_RAW_SLOW" '^\+CGMR:' | sed 's/^[^:]*:[[:space:]]*//')

	l=$(mm_pick "$MM_RAW_SLOW" '^\+GSN:')
	[ -n "$l" ] && MM_IMEI=$(mm_val "$l")
	[ -z "$MM_IMEI" ] && MM_IMEI=$(mm_pick "$MM_RAW_SLOW" '^[0-9]{15}$')

	# IMSI 是 AT+CIMI 的裸数字行，紧随 IMEI 之后
	l=$(mm_pick "$MM_RAW_SLOW" '^\+CIMI:')
	[ -n "$l" ] && MM_IMSI=$(mm_val "$l")
	[ -z "$MM_IMSI" ] && MM_IMSI=$(printf '%s\n' "$MM_RAW_SLOW" | grep -E '^[0-9]{14,16}$' | sed -n '2p')

	l=$(mm_pick "$MM_RAW_SLOW" '^\+CPIN:')
	MM_SIMSTATE=$(mm_val "$l")

	l=$(mm_pick "$MM_RAW_SLOW" '^\+COPS:')
	MM_OPER=$(printf '%s' "$l" | cut -d'"' -f2)
	MM_COPS_RAW="$l"

	l=$(mm_pick "$MM_RAW_SLOW" '^\+QCCID:')
	MM_ICCID=$(mm_val "$l")

	# QTEMP 一次返回多个传感器，格式 +QTEMP:"modem-lte-sub6-pa1","33"
	# 取最高温作为模组温度；值为 0 的传感器表示未启用，忽略。
	MM_TEMP=$(printf '%s\n' "$MM_RAW_SLOW" | grep -E '^\+QTEMP:' | awk -F'"' '
		{ v = $4 + 0; if (v > m) m = v }
		END { if (m > 0) printf "%d", m }')

	l=$(mm_pick "$MM_RAW_SLOW" '^\+QUIMSLOT:')
	MM_SLOT=$(mm_val "$l" | tr -cd '0-9')

	l=$(mm_pick "$MM_RAW_SLOW" '^\+QSIMSTAT:')
	MM_SIMSTAT=$(mm_val "$l")

	l=$(mm_pick "$MM_RAW_SLOW" '^\+CGDCONT: *1,')
	MM_PDP=$(printf '%s' "$l" | cut -d'"' -f2,4 | tr '"' '/')
	[ -z "$MM_PDP" ] && MM_PDP=""
}

mm_parse_fast() {
	local l v1 v2 v3 v4

	# --- 网络模式 / PLMN / 频段 / ARFCN
	# 真实格式（实测）：
	#   +QNWINFO: "TDD NR5G","46001","NR5G BAND 78",627264
	# 按 " 切分：f2=mode f4=PLMN f6=band f7=",627264"
	l=$(mm_pick "$MM_RAW_FAST" '^\+QNWINFO:')
	MM_NETMODE=$(printf '%s' "$l" | cut -d'"' -f2)
	MM_PLMN=$(printf '%s' "$l" | cut -d'"' -f4 | tr -d ', ')
	MM_BAND=$(printf '%s' "$l" | cut -d'"' -f6)
	MM_ARFCN=$(printf '%s' "$l" | cut -d'"' -f7 | tr -d ', ')

	# --- 各天线 RSRP
	# 真实格式：+QRSRP: -65,-65,-32768,-32768,NR5G
	# -32768 表示该通道未接/无数据，交给前端显示 N/A
	l=$(mm_pick "$MM_RAW_FAST" '^\+QRSRP:')
	if [ -n "$l" ]; then
		v1=$(mm_val "$l" | tr -d '"')
		# 去掉尾部的制式标记（NR5G / LTE / WCDMA，大小写都可能）
		v1=$(printf '%s' "$v1" | sed 's/,[Nn][Rr]5[Gg]$//; s/,[Ll][Tt][Ee]$//; s/,[Ww][Cc][Dd][Mm][Aa]$//')
		MM_ANT1=$(printf '%s' "$v1" | cut -d, -f1)
		MM_ANT2=$(printf '%s' "$v1" | cut -d, -f2)
		MM_ANT3=$(printf '%s' "$v1" | cut -d, -f3)
		MM_ANT4=$(printf '%s' "$v1" | cut -d, -f4)
	fi

	# --- 服务小区 RSRP/RSRQ/SINR
	# 真实格式（NR5G-SA，实测）：
	#   +QENG: "servingcell","NOCONN","NR5G-SA","TDD",460,01,5C9349033,249,
	#          5C9700,627264,78,12,-65,-10,27,1,62
	# 去掉 +QENG: 前缀和引号、逗号换成空格后，字段固定为：
	#   $1=servingcell $2=state $3=rat $4=duplex $5=mcc $6=mnc $7=cellid
	#   $8=pci $9=tac $10=arfcn $11=band $12=bw $13=rsrp $14=rsrq $15=sinr ...
	# 注意：绝不能"取行内最后 4 个数值"，那样会取到 sinr 后面的 scs / rssi 而整体错位。
	l=$(mm_pick "$MM_RAW_FAST" '^\+QENG: *"servingcell"')
	MM_SERVING_RAW=$(printf '%s' "$l" | tr -d '\r')
	if [ -n "$l" ]; then
		# 用 awk 按逗号直接取字段。绝不能先 `set --` 再用 $13/$14/$15：
		# 这版 busybox ash 在参数不足 15 个时会把 $15 当成 ${1}5，
		# 实测拿到过 "servingcell5" 这种值。
		# 两种制式的字段位置**不一样**，必须分开取（都实测过）：
		#   NR5G-SA: $8=PCI $13=RSRP $14=RSRQ $15=SINR
		#   LTE    : $8=PCI $14=RSRP $15=RSRQ $16=RSSI $17=SINR
		# 之前 LTE 也按 NR 的偏移取，$13 拿到的是 TAC（如 E859），
		# 过不了数值校验就全被丢空 —— 表现就是"驻留 4G 时信号一整排 --"。
		v1=$(printf '%s' "$l" | awk -F, '{
			gsub(/"/, "")
			if ($3 ~ /NR5G/) printf "NR %s %s %s %s", $8, $13, $14, $15
			else if ($3 ~ /LTE/) printf "LTE %s %s %s %s %s", $8, $14, $15, $16, $17
			else printf "NA"
		}')
		set -- $v1
		MM_PCI_QENG=$2
		case "$1" in
			NR)
				MM_RSRP=$3
				MM_RSRQ=$4
				MM_SINR=$5
				MM_RSSI=""
				;;
			LTE)
				MM_RSRP=$3
				MM_RSRQ=$4
				MM_RSSI=$5
				MM_SINR=$6
				;;
			*)
				MM_RSRP=""
				MM_RSRQ=""
				MM_RSSI=""
				MM_SINR=""
				;;
		esac
		mm_num_ok "$MM_RSRP" -140 -44 || MM_RSRP=""
		mm_num_ok "$MM_RSRQ" -25 -1 || MM_RSRQ=""
		mm_num_ok "$MM_RSSI" -120 -20 || MM_RSSI=""
		mm_num_ok "$MM_SINR" -10 40 || MM_SINR=""
	fi

	# --- CA 载波
	# 两种制式的字段布局不同（都实测过）：
	#   LTE: +QCAINFO: "PCC",3745,50,"LTE BAND 8",1,197,-73,-9,-46,22
	#                  类型      arfcn bw  频段       序号 PCI  ← PCI 在 $6
	#   NR : +QCAINFO: "PCC",627264,12,"NR5G BAND 78",249         ← PCI 在 $5（无序号）
	#        +QCAINFO: "SCC",426030,3,"NR5G BAND 1",1,45,0,-,-     ← 有序号时 PCI 回到 $6
	# 所以 NR 要按字段数判断：只有 5 个字段时 $5 直接是 PCI。
	MM_CA=$(printf '%s\n' "$MM_RAW_FAST" | grep -E '^\+QCAINFO:' | awk -F, '{
		gsub(/"/, "")
		sub(/^\+QCAINFO: +/, "", $1)
		if ($1 == "") next
		if ($4 ~ /NR/) pci = (NF >= 6) ? $6 : $5
		else pci = $6
		printf "%s|%s|%s|%s|%s\n", $1, $4, $3, $2, pci
	}')

	# --- PCI：QENG 的 servingcell 最准；拿不到时用 QCAINFO 的 PCC 兜底
	MM_PCI="$MM_PCI_QENG"
	[ -n "$MM_PCI" ] || MM_PCI=$(printf '%s\n' "$MM_CA" | awk -F'|' '$1=="PCC"{print $5; exit}')
}

mm_parse_wan() {
	local st d

	st=$(ifstatus modem 2>/dev/null)
	MM_WAN_UP=$(printf '%s' "$st" | jsonfilter -e '@.up' 2>/dev/null)
	MM_WAN_PROTO=$(printf '%s' "$st" | jsonfilter -e '@.proto' 2>/dev/null)
	MM_WAN_DEV=$(printf '%s' "$st" | jsonfilter -e '@.l3_device' 2>/dev/null)
	MM_WAN_IPV4=$(printf '%s' "$st" | jsonfilter -e '@["ipv4-address"][0].address' 2>/dev/null)
	MM_WAN_MASK=$(printf '%s' "$st" | jsonfilter -e '@["ipv4-address"][0].mask' 2>/dev/null)
	# ifstatus 的 route 数组里 IPv6 默认路由排在前面，nexthop 是 "::"，
	# 直接取 [0] 会把网关显示成 "::"。改成按 l3_device 从内核 v4 路由表取。
	MM_WAN_GW=$(ip -4 route show default dev "$MM_WAN_DEV" 2>/dev/null |
		awk '{ for (i = 1; i <= NF; i++) if ($i == "via") { print $(i+1); exit } }')
	[ -n "$MM_WAN_GW" ] || MM_WAN_GW=$(printf '%s' "$st" | jsonfilter -e '@["route"][*].nexthop' 2>/dev/null |
		grep -v '^::' | head -1)
	MM_WAN_IPV6=$(printf '%s' "$st" | jsonfilter -e '@["ipv6-prefix"][0].address' 2>/dev/null)
	MM_WAN_PDLEN=$(printf '%s' "$st" | jsonfilter -e '@["ipv6-prefix"][0].mask' 2>/dev/null)
	# 前缀（ipv6-prefix）和 WAN 上真正的 /128 地址不是一回事：
	# 前缀是运营商下发、netifd 再分给 lan 的网段，页面要分开显示。
	MM_WAN_IPV6ADDR=$(printf '%s' "$st" | jsonfilter -e '@["ipv6-address"][0].address' 2>/dev/null)
	MM_WAN_DNS1=$(printf '%s' "$st" | jsonfilter -e '@["dns-server"][0]' 2>/dev/null)
	MM_WAN_DNS2=$(printf '%s' "$st" | jsonfilter -e '@["dns-server"][1]' 2>/dev/null)
	MM_WAN_UPMS=$(printf '%s' "$st" | jsonfilter -e '@.uptime' 2>/dev/null)

	d=$(mm_data_dev 2>/dev/null)
	MM_DATA_DEV="$d"
	MM_RX=0
	MM_TX=0
	if [ -n "$d" ] && [ -r "/sys/class/net/$d/statistics/rx_bytes" ]; then
		MM_RX=$(cat "/sys/class/net/$d/statistics/rx_bytes" 2>/dev/null)
		MM_TX=$(cat "/sys/class/net/$d/statistics/tx_bytes" 2>/dev/null)
	fi
	MM_MTU=$(cat "/sys/class/net/$d/mtu" 2>/dev/null)
}

mm_gather() {
	MM_PORT=$(mm_port_at 2>/dev/null)
	MM_QPORT=$(mm_port_qmi 2>/dev/null)
	MM_RAW_FAST=""
	MM_RAW_SLOW=""
	MM_AT_UP=0

	# 先探活再采。AT 通道被别的进程搞死时（MHI 事件环损坏的典型现场），
	# 这里直接跳过采集，避免前端每次轮询都白等二三十秒。
	if [ -n "$MM_PORT" ] && mm_at_available; then
		MM_AT_UP=1
		mm_load_fast
		mm_load_slow
	fi

	mm_parse_slow 2>/dev/null
	mm_parse_fast 2>/dev/null
	mm_parse_wan 2>/dev/null
}

# ---------------------------------------------------------------- JSON

mm_j_str() { json_add_string "$1" "${2:-}"; }

mm_json_all() {
	local d r t

	# 注意：**不要**再包一层 {"result":...}。ubus/rpcd 把插件 stdout 原样
	# 当作 reply payload 返回，LuCI 的 rpc.declare() 拿到的就是这里的根对象；
	# 多包一层会让前端所有字段变成 undefined（AT 控制台显示"空响应"）。
	json_init

	json_add_object "at"
	mm_j_str "port" "$MM_PORT"
	mm_j_str "qmi" "$MM_QPORT"
	mm_j_str "cfg_at" "$(uci -q get modemat.settings.at_port)"
	mm_j_str "cfg_qmi" "$(uci -q get modemat.settings.qmi_port)"
	mm_j_str "cfg_poll" "$(uci -q get modemat.settings.poll_interval)"
	json_add_boolean "available" "$([ -n "$MM_PORT" ] && echo 1 || echo 0)"
	json_add_boolean "ready" "${MM_AT_UP:-0}"
	json_close_object

	json_add_object "modem"
	mm_j_str "model" "$MM_MODEL"
	mm_j_str "firmware" "$MM_FW"
	mm_j_str "imei" "$MM_IMEI"
	mm_j_str "temp" "$MM_TEMP"
	mm_j_str "pdp" "$MM_PDP"
	json_close_object

	json_add_object "sim"
	mm_j_str "state" "$MM_SIMSTATE"
	mm_j_str "iccid" "$MM_ICCID"
	mm_j_str "imsi" "$MM_IMSI"
	mm_j_str "slot" "$MM_SLOT"
	mm_j_str "stats" "$MM_SIMSTAT"
	json_close_object

	json_add_object "net"
	mm_j_str "mode" "$MM_NETMODE"
	mm_j_str "plmn" "$MM_PLMN"
	mm_j_str "oper" "$MM_OPER"
	mm_j_str "band" "$MM_BAND"
	mm_j_str "arfcn" "$MM_ARFCN"
	mm_j_str "pci" "$MM_PCI"
	json_close_object

	json_add_object "sig"
	mm_j_str "rsrp" "$MM_RSRP"
	mm_j_str "rsrq" "$MM_RSRQ"
	mm_j_str "rssi" "$MM_RSSI"
	mm_j_str "sinr" "$MM_SINR"
	mm_j_str "ant" "${MM_ANT1:-},${MM_ANT2:-},${MM_ANT3:-},${MM_ANT4:-}"
	mm_j_str "raw" "$MM_SERVING_RAW"
	json_close_object

	json_add_array "ca"
	printf '%s\n' "$MM_CA" | while IFS='|' read -r a b c e f; do
		[ -n "$a" ] || continue
		printf '%s\t%s\t%s\t%s\t%s\n' "$a" "$b" "$c" "$e" "$f"
	done >"$MM_RUNDIR/ca.$$"
	while IFS='	' read -r a b c e f; do
		[ -n "$a" ] || continue
		json_add_object
		json_add_string "type" "$a"
		json_add_string "band" "$b"
		json_add_string "bw" "$c"
		json_add_string "arfcn" "$e"
		json_add_string "pci" "$f"
		json_close_object
	done <"$MM_RUNDIR/ca.$$"
	rm -f "$MM_RUNDIR/ca.$$"
	json_close_array

	json_add_object "wan"
	json_add_boolean "hung_up" "$([ -e /var/run/qmicell.modem.hangup ] && echo 1 || echo 0)"
	json_add_boolean "up" "$([ "$MM_WAN_UP" = "true" ] && echo 1 || echo 0)"
	mm_j_str "proto" "$MM_WAN_PROTO"
	mm_j_str "device" "$MM_WAN_DEV"
	mm_j_str "ipv4" "$MM_WAN_IPV4"
	mm_j_str "mask" "$MM_WAN_MASK"
	mm_j_str "gw" "$MM_WAN_GW"
	mm_j_str "ipv6" "$MM_WAN_IPV6"
	mm_j_str "ipv6_addr" "$MM_WAN_IPV6ADDR"
	mm_j_str "pdlen" "$MM_WAN_PDLEN"
	mm_j_str "dns1" "$MM_WAN_DNS1"
	mm_j_str "dns2" "$MM_WAN_DNS2"
	mm_j_str "uptime" "$MM_WAN_UPMS"
	mm_j_str "data_dev" "$MM_DATA_DEV"
	mm_j_str "mtu" "$MM_MTU"
	json_add_string "rx" "${MM_RX:-0}"
	json_add_string "tx" "${MM_TX:-0}"
	json_close_object

	json_add_string "ts" "$(date +%s)"
	json_dump
}
