'use strict';
'require view';
'require ui';
'require modemat.util as U';

/* 常用命令库，按语义分组。d=1 表示写入类，发送前二次确认。
 *
 * 这份清单是拿 RM520N-GL（RM520NGLAAR03A03M4G）逐条实测过的，只留
 * 返回 OK/正常数据的命令。已被剔除的（实测不支持或语义危险）：
 *   AT+CPINR                 -> ERROR
 *   AT+QCFG="band"           -> ERROR（改用 QNWPREFCFG="lte_band"/"nr5g_band"）
 *   AT+QCFG="nwscanmode"     -> ERROR（改用 QNWPREFCFG="mode_pref"）
 *   AT+QCFG="nwscanseq"      -> ERROR（改用 QNWPREFCFG="rat_acq_order"）
 *   AT+QCFG="servicedomain"  -> ERROR（改用 QNWPREFCFG="srv_domain"）
 *   AT+QCFG="roamservice"    -> ERROR（改用 QNWPREFCFG="roam_pref"）
 *   AT+QCFG="qmap"           -> ERROR
 *   AT+QCFG="imei"           -> ERROR（改 IMEI 走 AT+EGMR）
 *   AT+QENG="neighbourcell"  -> 只回 OK，无任何数据行
 *   AT+QLTS                  -> 回空字符串，网络时间不可用
 *   AT+QNWPREFCFG="...",0    -> OK 但语义是「禁用该制式」，会把 4G/5G 一起关掉
 *   AT+QNWLOCK="common/5g",0 -> +CME ERROR: 904
 */
var CMDS = [
	{
		g: '基础信息',
		items: [
			{ n: '模组信息', c: 'ATI' },
			{ n: '厂商', c: 'AT+CGMI' },
			{ n: '型号', c: 'AT+CGMM' },
			{ n: '固件版本', c: 'AT+CGMR' },
			{ n: 'IMEI', c: 'AT+GSN' },
			{ n: '温度', c: 'AT+QTEMP' },
			{ n: '功能模式', c: 'AT+CFUN?' },
			{ n: 'CE 模式', c: 'AT+CEMODE?' },
			{ n: '模组时间', c: 'AT+CCLK?' }
		]
	},
	{
		g: '网络注册',
		items: [
			{ n: '当前运营商', c: 'AT+COPS?' },
			{ n: '扫描所有网络(慢)', c: 'AT+COPS=?', d: 1 },
			{ n: '注册状态 2G/3G', c: 'AT+CREG?' },
			{ n: 'GPRS 注册', c: 'AT+CGREG?' },
			{ n: 'LTE/5G 注册', c: 'AT+CEREG?' },
			{ n: '网络信息', c: 'AT+QNWINFO' },
			{ n: '运营商名', c: 'AT+QSPN' },
			{ n: 'PS 附着状态', c: 'AT+CGATT?' },
			{ n: 'EN-DC 状态', c: 'AT+QENDC?' },
			{ n: '优选网络列表', c: 'AT+CPOL?' }
		]
	},
	{
		g: '射频与信号',
		items: [
			{ n: '服务小区', c: 'AT+QENG="servingcell"' },
			{ n: '载波聚合', c: 'AT+QCAINFO' },
			{ n: '各天线 RSRP', c: 'AT+QRSRP' },
			{ n: '各天线 RSRQ', c: 'AT+QRSRQ' },
			{ n: 'SINR', c: 'AT+QSINR' },
			{ n: '信号质量 QCSQ', c: 'AT+QCSQ' },
			{ n: '信号强度 CSQ', c: 'AT+CSQ' }
		]
	},
	{
		g: 'SIM / USIM',
		items: [
			{ n: 'SIM 状态', c: 'AT+CPIN?' },
			{ n: 'IMSI', c: 'AT+CIMI' },
			{ n: 'ICCID', c: 'AT+QCCID' },
			{ n: '本机号码', c: 'AT+CNUM' },
			{ n: 'SIM 插入检测', c: 'AT+QSIMSTAT?' },
			{ n: 'SIM 初始化状态', c: 'AT+QINISTAT' },
			{ n: '当前卡槽', c: 'AT+QUIMSLOT?' },
			{ n: '切到卡槽 1', c: 'AT+QUIMSLOT=1', d: 1 },
			{ n: '切到卡槽 2', c: 'AT+QUIMSLOT=2', d: 1 }
		]
	},
	{
		g: '数据连接',
		items: [
			{ n: 'PDP 上下文', c: 'AT+CGDCONT?' },
			{ n: '动态承载参数', c: 'AT+CGCONTRDP' },
			{ n: 'PDP 激活状态', c: 'AT+CGACT?' },
			{ n: '网络设备状态', c: 'AT+QNETDEVSTATUS?' },
			{ n: '支持的承载', c: 'AT+CGDATA=?' }
		]
	},
	{
		g: '频段与偏好',
		items: [
			{ n: '模式偏好', c: 'AT+QNWPREFCFG="mode_pref"' },
			{ n: 'NR 频段', c: 'AT+QNWPREFCFG="nr5g_band"' },
			{ n: 'NSA NR 频段', c: 'AT+QNWPREFCFG="nsa_nr5g_band"' },
			{ n: 'NRDC NR 频段', c: 'AT+QNWPREFCFG="nrdc_nr5g_band"' },
			{ n: 'LTE 频段', c: 'AT+QNWPREFCFG="lte_band"' },
			{ n: '2G/3G 频段', c: 'AT+QNWPREFCFG="gw_band"' },
			{ n: '5G 禁用模式', c: 'AT+QNWPREFCFG="nr5g_disable_mode"' },
			{ n: '服务域', c: 'AT+QNWPREFCFG="srv_domain"' },
			{ n: '漫游偏好', c: 'AT+QNWPREFCFG="roam_pref"' },
			{ n: '制式获取顺序', c: 'AT+QNWPREFCFG="rat_acq_order"' },
			{ n: '语音域', c: 'AT+QNWPREFCFG="voice_domain"' }
		]
	},
	{
		g: '小区锁定',
		items: [
			{ n: '5G 小区锁', c: 'AT+QNWLOCK="common/5g"' },
			{ n: '4G 小区锁', c: 'AT+QNWLOCK="common/4g"' },
			{ n: '锁定命令格式', c: 'AT+QNWLOCK=?' }
		]
	},
	{
		g: '设备配置（只读）',
		items: [
			{ n: 'IMS 状态', c: 'AT+QCFG="ims"' },
			{ n: 'HSDPA 类别', c: 'AT+QCFG="hsdpacat"' }
		]
	},
	{
		g: '诊断',
		items: [
			{ n: '最近错误原因', c: 'AT+CEER' }
		]
	},
	{
		g: '写操作',
		items: [
			{ n: '重启模组', c: 'AT+CFUN=1,1', d: 1 },
			{ n: '关闭射频', c: 'AT+CFUN=0', d: 1 },
			{ n: '开启射频', c: 'AT+CFUN=1', d: 1 },
			{ n: '恢复出厂频段', c: 'AT+QNWPREFCFG="restore_band"', d: 1 },
			{ n: '网络自动选网', c: 'AT+COPS=0', d: 1 }
		]
	}
];

var HIST_KEY = 'modemat.at.history';

function esc(s) {
	return String(s === undefined || s === null ? '' : s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function renderOut(r) {
	if (!r) return '<span class="mm-er">无响应</span>';
	if (r.error) return '<span class="mm-er">' + esc(r.error) + '</span>';

	var body = esc(r.out || '');
	if (!body)
		return '<span class="mm-di">（空响应）</span>';

	body = body.replace(/^(OK)\s*$/gm, '<span class="mm-ok">$1</span>');
	body = body.replace(/^(ERROR|\+CME ERROR[^\n]*|\+CMS ERROR[^\n]*)\s*$/gm,
		'<span class="mm-er">$1</span>');
	return body;
}

return view.extend({
	load: function() {
		U.loadCss();
		return U.call.status();
	},

	render: function(st) {
		U.detectTheme();
		st = st || {};

		var at = st.at || {};
		var seq = 0;
		var busy = false;
		var history = [];
		var hpos = -1;

		try {
			history = JSON.parse(localStorage.getItem(HIST_KEY) || '[]') || [];
		} catch (e) {
			history = [];
		}

		var out = E('div', { 'class': 'mm-atbox' });
		var input = E('input', {
			'class': 'cbi-input-text mm-in mm-flex',
			placeholder: '输入 AT 命令后回车…',
			autocomplete: 'off',
			spellcheck: 'false'
		});
		var sendBtn = U.btn('发送', 'pri', function() { doSend(input.value); });

		var portInfo = E('span', { 'class': 'mm-ct-sub' },
			(at.available ? (at.port || '/dev/wwan0at0') : '无 AT 口') + ' · 独占 · 有超时');

		function pushHistory(cmd) {
			if (!cmd) return;
			history = history.filter(function(x) { return x !== cmd; });
			history.unshift(cmd);
			if (history.length > 60) history = history.slice(0, 60);
			try { localStorage.setItem(HIST_KEY, JSON.stringify(history)); } catch (e) {}
			hpos = -1;
		}

		function scroll() {
			out.scrollTop = out.scrollHeight;
		}

		function doSend(cmd) {
			cmd = String(cmd || '').trim();
			if (!cmd || busy) return;

			busy = true;
			sendBtn.disabled = true;
			input.value = '';
			pushHistory(cmd);

			var id = 'mm-at-' + (++seq);
			out.insertAdjacentHTML('beforeend',
				'<span class="mm-c">&gt; ' + esc(cmd) + '</span>\n' +
				'<span id="' + id + '" class="mm-di">执行中…</span>\n');
			scroll();

			U.call.at(cmd).then(function(r) {
				var el = document.getElementById(id);
				if (el) el.innerHTML = renderOut(r);
				scroll();
			}).catch(function(e) {
				var el = document.getElementById(id);
				if (el) el.innerHTML = '<span class="mm-er">请求失败：' + esc(e && e.message) + '</span>';
			}).finally(function() {
				busy = false;
				sendBtn.disabled = false;
				input.focus();
			});
		}

		function confirmSend(cmd, name) {
			ui.showModal('确认执行写操作', [
				E('p', {}, '即将发送「' + name + '」：'),
				E('pre', { 'class': 'mm-atbox', style: 'min-height:auto;margin:8px 0' }, cmd),
				E('p', {}, '这类命令会改变模组状态，错误的参数可能导致失联。'),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
					E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
						ui.hideModal();
						doSend(cmd);
					} }, '确认发送')
				])
			]);
		}

		/* 左侧命令列表 */
		var list = E('div', { 'class': 'mm-atlist' });
		CMDS.forEach(function(grp) {
			var box = E('div', { 'class': 'mm-atgrp' }, [ E('h4', {}, grp.g) ]);
			grp.items.forEach(function(it) {
				var row = E('div', { 'class': 'mm-atcmd' + (it.d ? ' dz' : '') }, [
					E('div', { 'class': 'mm-nl' }, it.n),
					E('div', { 'class': 'mm-cl' }, it.c)
				]);
				row.addEventListener('click', function() {
					if (it.d) confirmSend(it.c, it.n);
					else doSend(it.c);
				});
				box.appendChild(row);
			});
			list.appendChild(box);
		});

		input.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				doSend(input.value);
				return;
			}
			if (ev.key === 'ArrowUp') {
				ev.preventDefault();
				if (!history.length) return;
				hpos = Math.min(hpos + 1, history.length - 1);
				input.value = history[hpos] || '';
				return;
			}
			if (ev.key === 'ArrowDown') {
				ev.preventDefault();
				if (hpos <= 0) { hpos = -1; input.value = ''; return; }
				hpos--;
				input.value = history[hpos] || '';
				return;
			}
			if (ev.key === 'l' && (ev.ctrlKey || ev.metaKey)) {
				ev.preventDefault();
				out.innerHTML = '';
			}
		});

		/* 首屏欢迎 */
		out.innerHTML = '<span class="mm-di">modemat AT 控制台\n' +
			'· 通道与 QMI 拨号物理独立，查询不影响在线连接\n' +
			'· 命令串行执行，单条最长 3-60 秒（按命令类型）\n' +
			'· ↑↓ 翻历史，Ctrl+L 清屏</span>\n\n';

		var toolbar = E('div', { 'class': 'mm-inrow', style: 'margin-bottom:8px' }, [
			U.btn('清屏', '', function() { out.innerHTML = ''; }),
			U.btn('复制输出', '', function() {
				var txt = out.innerText || '';
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(txt).then(function() {
						U.toast('已复制', 'info');
					});
				} else {
					U.toast('浏览器不支持剪贴板接口', 'warning');
				}
			}),
			U.btn('常用诊断', '', function() {
				[ 'ATI', 'AT+CPIN?', 'AT+COPS?', 'AT+QNWINFO',
				  'AT+QENG="servingcell"', 'AT+QRSRP', 'AT+QCAINFO' ].forEach(function(c, i) {
					setTimeout(function() { doSend(c); }, i * 2600);
				});
			})
		]);

		return E('div', { 'class': 'mm' }, [
			E('div', { 'class': 'mm-atwrap' }, [
				E('div', { 'class': 'cbi-section-node mm-card', style: 'padding:12px' }, [ list ]),
				E('div', { 'class': 'cbi-section-node mm-card' }, [
					E('div', { 'class': 'mm-ctitle' }, [
						E('i', {}), E('span', {}, '输出'), portInfo
					]),
					toolbar,
					out,
					E('div', { 'class': 'mm-inrow', style: 'margin-top:10px' }, [ input, sendBtn ]),
					E('div', { 'class': 'mm-hint' },
						'写操作（红色）会先弹确认。命令通过 /dev/wwan0at0 发送，与拨号用的 QMI 通道互不干扰。')
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
