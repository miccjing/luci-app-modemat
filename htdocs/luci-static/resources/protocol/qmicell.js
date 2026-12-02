/* luci-app-modemat - LuCI side of the qmicell netifd protocol
 *
 * 为什么必须有这个文件：
 *   LuCI 的 network.js 会对 netifd 里注册的每个协议动态 L.require('protocol.<名>')
 *   （network.js -> getProtocolHandlers()）。netifd 那边 qmicell.sh 已经
 *   add_protocol，所以 `ubus call network get_proto_handlers` 里有 qmicell；
 *   但 LuCI 侧没有对应的 protocol/qmicell.js 时，_protocols['qmicell'] 就是空的，
 *   Interface.getProtocol() 返回 null，页面就显示"不支持的协议类型"并把编辑按钮禁用。
 *
 *   这个文件唯一的职责就是把 qmicell 注册进 LuCI 的协议表，并给出配置表单。
 *   拨号逻辑一行都不在这里 —— 全部在 /lib/netifd/proto/qmicell.sh。
 */
'use strict';
'require form';
'require network';

network.registerErrorCode('NO_DEVICE', _('找不到 QMI 控制口（/dev/wwan0qmi0 不存在）'));
network.registerErrorCode('NO_IFACE', _('找不到 mhi_net 数据网卡（缺 kmod-mhi-net？）'));
network.registerErrorCode('NETWORK_REGISTRATION_FAILED', _('网络注册失败（检查 SIM / 信号）'));
network.registerErrorCode('CALL_FAILED', _('QMI 拨号被模组拒绝'));
network.registerErrorCode('NO_ADDRESS', _('拨号成功但没拿到 IP 地址'));

return network.registerProtocol('qmicell', {
	getI18n: function() {
		return _('QMI Cellular (modemat)');
	},

	getIfname: function() {
		return this._ubus('l3_device') || 'wwan0';
	},

	getPackageName: function() {
		return 'uqmi';
	},

	isFloating: function() {
		return true;
	},

	isVirtual: function() {
		/* 数据网卡（mhi_hwip0）由 MHI 通道固定产生，用户选不了，
		 * 所以按虚拟接口处理：设备下拉框不出现，名字取 l3_device。 */
		return true;
	},

	getDevices: function() {
		return null;
	},

	containsDevice: function(ifname) {
		return (network.getIfnameOf(ifname) == this.getIfname());
	},

	renderFormOptions: function(s) {
		var dev = this.getL3Device() || this.getDevice(), o;

		o = s.taboption('general', form.Value, 'apn', _('APN'),
			_('留空则使用 internet；联通 3gnet / 移动 cmnet / 电信 ctnet'));
		o.placeholder = '3gnet';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			if (value == null || value == '')
				return true;
			if (!/^[a-zA-Z0-9\-.]*[a-zA-Z0-9]$/.test(value))
				return _('APN 格式不正确');
			return true;
		};

		o = s.taboption('general', form.ListValue, 'pdptype', _('PDP 类型'));
		o.value('ipv4v6', 'IPv4/IPv6');
		o.value('ipv4', 'IPv4');
		o.value('ipv6', 'IPv6');
		o.default = 'ipv4v6';

		o = s.taboption('general', form.ListValue, 'auth', _('鉴权方式'));
		o.value('none', _('无'));
		o.value('pap', 'PAP');
		o.value('chap', 'CHAP');
		o.value('both', 'PAP/CHAP');
		o.default = 'none';
		o.rmempty = true;

		o = s.taboption('general', form.Value, 'username', _('用户名'));
		o.depends('auth', 'pap');
		o.depends('auth', 'chap');
		o.depends('auth', 'both');
		o.rmempty = true;

		o = s.taboption('general', form.Value, 'password', _('密码'));
		o.depends('auth', 'pap');
		o.depends('auth', 'chap');
		o.depends('auth', 'both');
		o.password = true;
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'device', _('QMI 控制口'),
			_('留空自动探测 /dev/wwan0qmi0'));
		o.placeholder = '/dev/wwan0qmi0';
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'mtu', _('MTU'));
		o.placeholder = dev ? (dev.getMTU() || '1500') : '1500';
		o.datatype = 'max(9200)';
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'timeout', _('拨号超时（秒）'),
			_('等待网络注册的最长时间'));
		o.placeholder = '60';
		o.datatype = 'min(10)';
		o.rmempty = true;

		o = s.taboption('advanced', form.Flag, 'defaultroute', _('使用默认网关'));
		o.default = o.enabled;

		o = s.taboption('advanced', form.Value, 'metric', _('网关跃点'));
		o.placeholder = '0';
		o.datatype = 'uinteger';
		o.depends('defaultroute', '1');
		o.rmempty = true;

		o = s.taboption('advanced', form.Flag, 'peerdns', _('使用对端下发的 DNS'));
		o.default = o.enabled;
	}
});
