'use strict';
'require view';
'require ui';
'require modemat.util as U';

function buildIdentity(st) {
	var m = st.modem || {}, net = st.net || {}, wan = st.wan || {}, at = st.at || {};

	return U.card('模组身份', 'ATI / AT+CGMR', [
		U.kv('型号', E('b', {}, m.model || '--'), 'mm-strong'),
		U.kv('固件版本', E('b', {}, m.firmware || '--')),
		U.kv('IMEI', E('b', {}, m.imei || '--')),
		U.kv('运营商', E('b', {}, net.oper || '--')),
		U.kv('PLMN', E('b', {}, net.plmn || '--')),
		U.kv('温度', E('b', {}, m.temp ? m.temp + ' °C' : '--')),
		E('div', { 'class': 'mm-label' }, '接口'),
		U.kv('AT 口', E('b', {}, at.port || '不可用')),
		U.kv('QMI 口', E('b', {}, at.qmi || '--')),
		U.kv('数据口', E('b', {}, (wan.data_dev || '--') + '  MTU ' + (wan.mtu || '--'))),
		U.kv('拨号协议', E('b', {}, wan.proto || '--')),
		U.kv('内核驱动', E('b', {}, 'mhi-pci-generic'))
	]);
}

/* ---------------------------------------------------------------- 端口选择 */

var MANUAL = '__manual__';

function buildPorts(st) {
	var at = st.at || {};
	var curAt = at.port || '--';
	var curQmi = at.qmi || '--';

	var selAt = E('select', { 'class': 'cbi-input-select mm-sel' });
	var selQmi = E('select', { 'class': 'cbi-input-select mm-sel' });
	var manAt = E('input', { 'class': 'cbi-input-text mm-in', placeholder: '/dev/ttyUSB2' });
	var manQmi = E('input', { 'class': 'cbi-input-text mm-in', placeholder: '/dev/cdc-wdm0' });
	var manAtRow = E('div', { 'class': 'mm-inrow', style: 'display:none' }, [ manAt ]);
	var manQmiRow = E('div', { 'class': 'mm-inrow', style: 'display:none' }, [ manQmi ]);
	var hint = E('div', { 'class': 'mm-hint' }, '正在读取可用端口…');
	var hwBox = E('div', { 'class': 'mm-hwbox', style: 'display:none' });

	var loaded = null;

	function build(sel, cfg, cur, want) {
		while (sel.firstChild) sel.removeChild(sel.firstChild);
		sel.appendChild(E('option', { value: 'auto' }, '自动探测（推荐）'));
		((loaded && loaded.list) || []).forEach(function(p) {
			if (want && p.type.toUpperCase().indexOf(want) < 0) return;
			sel.appendChild(E('option', { value: p.dev },
				p.dev + '   [' + p.type + ']' + (p.dev === cur ? '  ← 当前' : '')));
		});
		/* 不在候选里也保留（用户手填过 / 设备被拔掉），选它就能看到并改掉 */
		if (cfg && cfg !== 'auto') {
			var has = false;
			Array.prototype.forEach.call(sel.options, function(o) {
				if (o.value === cfg) has = true;
			});
			if (!has)
				sel.appendChild(E('option', { value: cfg },
					cfg + '   [手填]' + (cfg === cur ? '  ← 当前' : '')));
		}
		sel.appendChild(E('option', { value: MANUAL }, '手动输入…'));
		sel.value = (cfg && cfg !== '') ? cfg : 'auto';
	}

	function syncManual() {
		var a = selAt.value === MANUAL, q = selQmi.value === MANUAL;
		manAtRow.style.display = a ? '' : 'none';
		manQmiRow.style.display = q ? '' : 'none';
		if (a && !manAt.value) manAt.value = curAt.indexOf('/') === 0 ? curAt : '';
		if (q && !manQmi.value) manQmi.value = curQmi.indexOf('/') === 0 ? curQmi : '';
	}

	function fill() {
		var cfg = (loaded && loaded.cfg) || {};
		build(selAt, cfg.at, curAt, 'AT');
		build(selQmi, cfg.qmi, curQmi, 'QMI');
		syncManual();

		var list = (loaded && loaded.list) || [];
		var nAt = list.filter(function(p) { return /AT/i.test(p.type); }).length;
		var nQmi = list.filter(function(p) { return /QMI/i.test(p.type); }).length;
		hint.textContent = '共发现 ' + list.length + ' 个候选口（AT: ' + nAt +
			' / QMI: ' + nQmi + '）。实际在用：' + curAt + ' · ' + curQmi;

		/* 过滤掉纯桥（pcieport）和 USB root hub，否则一排 1d6b:0002 反而找不到模组 */
		var hw = ((loaded && loaded.hw) || []).filter(function(h) {
			if (h.kind === 'pci') return !/pcieport/i.test(h.extra || '');
			if (h.kind === 'usb') return !/^1d6b:/.test(h.id || '');
			return true;
		});
		while (hwBox.firstChild) hwBox.removeChild(hwBox.firstChild);
		if (!hw.length) return;
		var tbl = E('table', { 'class': 'mm-hwtbl' }, [
			E('thead', {}, [ E('tr', {}, [
				E('th', {}, '总线'), E('th', {}, '槽位'), E('th', {}, 'ID'), E('th', {}, '驱动 / 型号')
			]) ])
		]);
		var tb = E('tbody', {});
		hw.forEach(function(h) {
			/* 只显示网络类与无线类的 PCI，不然一排显卡声卡看着更晕 */
			tb.appendChild(E('tr', {}, [
				E('td', {}, [ U.tag(h.kind.toUpperCase(), h.kind === 'pci' ? 'p' : 'g') ]),
				E('td', { 'class': 'mm-m' }, h.slot),
				E('td', { 'class': 'mm-m' }, h.id || '--'),
				E('td', { 'class': 'mm-m' }, h.extra || '--')
			]));
		});
		tbl.appendChild(tb);
		hwBox.appendChild(tbl);
	}

	selAt.addEventListener('change', syncManual);
	selQmi.addEventListener('change', syncManual);

	function reload() {
		hint.textContent = '正在重新探测…';
		return U.call.ports().then(function(r) {
			loaded = r || {};
			fill();
		}).catch(function(e) {
			hint.textContent = '读取端口失败：' + (e && e.message);
		});
	}

	reload();

	function pick(sel, man) {
		if (sel.value === MANUAL) return man.value.trim();
		return sel.value;
	}

	function save() {
		var a = pick(selAt, manAt), q = pick(selQmi, manQmi);
		var cfg = (loaded && loaded.cfg) || {};

		if (a === MANUAL || !a) { U.toast('AT 口不能为空', 'warning'); return; }
		if (a !== 'auto' && a.charAt(0) !== '/') {
			U.toast('端口要写成 /dev/xxx 的形式', 'warning');
			return;
		}
		if (q !== 'auto' && q !== '' && q.charAt(0) !== '/') {
			U.toast('端口要写成 /dev/xxx 的形式', 'warning');
			return;
		}

		var jobs = [];
		if (a !== (cfg.at || 'auto')) jobs.push([ 'at', a ]);
		if (q && q !== (cfg.qmi || 'auto')) jobs.push([ 'qmi', q ]);
		if (!jobs.length) { U.toast('没有改动', 'info'); return; }

		ui.showModal('确认切换端口', [
			E('p', {}, '将写入 /etc/config/modemat：'),
			E('pre', { 'class': 'mm-atbox', style: 'min-height:auto;margin:8px 0' },
				jobs.map(function(j) { return j[0].toUpperCase() + '_port = ' + j[1]; }).join('\n')),
			E('p', {}, '改 QMI 口会立刻重拨（约 20 秒断网）；AT 口改完立即生效。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
					ui.hideModal();
					var seq = Promise.resolve();
					jobs.forEach(function(j) {
						seq = seq.then(function() {
							return U.call.portset({ what: j[0], value: j[1] });
						});
					});
					seq.then(function() {
						U.toast('已保存端口设置', 'info');
						setTimeout(function() { location.reload(); }, 1200);
					}).catch(function(e) {
						U.toast('保存失败：' + (e && e.message), 'error');
					});
				} }, '确认保存')
			])
		]);
	}

	return U.card('端口选择', 'modemat.settings', [
		E('div', { 'class': 'mm-label' }, 'AT 控制口'),
		E('div', { 'class': 'mm-inrow' }, [ selAt ]),
		manAtRow,
		E('div', { 'class': 'mm-label' }, 'QMI 控制口'),
		E('div', { 'class': 'mm-inrow' }, [ selQmi ]),
		manQmiRow,
		E('div', { 'class': 'mm-inrow', style: 'margin-top:12px' }, [
			U.btn('保存端口', 'pri', save),
			U.btn('重新探测', '', reload),
			U.btn('硬件位置', '', function() {
				hwBox.style.display = hwBox.style.display === 'none' ? '' : 'none';
			})
		]),
		hint,
		hwBox,
		E('div', { 'class': 'mm-hint' },
			'候选来自 /sys/class/wwan/*/type 以及 /dev/cdc-wdm*、/dev/ttyUSB*、/dev/mhi_*。' +
			'列表里没有就直接「手动输入」填 /dev/... 。手选只影响本插件与 qmicell 拨号，不会改动内核。')
	]);
}

/* ---------------------------------------------------------------- IMEI */

function luhnOk(s) {
	var sum = 0, dbl = false;
	for (var i = s.length - 1; i >= 0; i--) {
		var d = parseInt(s.charAt(i), 10);
		if (dbl) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		dbl = !dbl;
	}
	return (sum % 10) === 0;
}

function buildImei(st) {
	var m = st.modem || {};
	var cur = m.imei || '';

	var inp = E('input', {
		'class': 'cbi-input-text mm-in mm-flex', value: cur, maxlength: '15',
		placeholder: '15 位数字，例如 865902060102796', inputmode: 'numeric'
	});
	var msg = E('div', { 'class': 'mm-hint' }, '当前 IMEI：' + (cur || '未知'));

	function check() {
		var v = inp.value.trim();
		if (!/^[0-9]{15}$/.test(v)) return '必须是 15 位数字';
		if (!luhnOk(v)) return '校验位不对（Luhn 不通过），请核对';
		if (v === cur) return '和当前 IMEI 相同';
		return '';
	}

	inp.addEventListener('input', function() {
		var e = check();
		msg.textContent = e || ('将改为 ' + inp.value.trim() + '（校验位正确）');
		msg.className = 'mm-hint' + (e ? '' : ' mm-ok');
	});

	function apply() {
		var v = inp.value.trim();
		var err = check();
		if (err) { U.toast(err, 'warning'); return; }

		ui.showModal('⚠ 确认修改 IMEI', [
			E('p', {}, '即将执行 AT+EGMR=1,7,"' + v + '"，把 IMEI 从 ' + cur + ' 改为 ' + v + '。'),
			E('div', { 'class': 'mm-warn' }, [
				E('span', {}, '\u26a0'),
				E('div', {}, '这是不可逆写操作：写错可能导致模组无法注册网络，' +
					'而且部分运营商/法规对改 IMEI 有限制。修改后需要复位模组（AT+CFUN=1,1）才生效。')
			]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-reset', 'click': function() {
					ui.hideModal();
					U.call.imei(v).then(function(r) {
						var ok = r && r.ok;
						ui.showModal(ok ? '已写入 IMEI' : '写入失败', [
							E('pre', { 'class': 'mm-atbox', style: 'min-height:auto;max-height:40vh' },
								(r && r.out) || '（无输出）'),
							E('p', {}, ok ? '需要复位模组后生效。' : '模组拒绝了这条命令（可能被固件锁定或需要先解锁）。'),
							E('div', { 'class': 'right' }, [
								E('button', { 'class': 'btn', 'click': ui.hideModal }, '关闭'),
								ok ? E('button', { 'class': 'cbi-button cbi-button-reset', 'click': function() {
									ui.hideModal();
									U.call.at('AT+CFUN=1,1').then(function() {
										U.toast('已复位模组，约 60 秒后恢复', 'info');
									});
								} }, '立即复位生效') : ''
							])
						]);
					});
				} }, '确认写入')
			])
		]);
	}

	return U.card('修改 IMEI', 'AT+EGMR=1,7', [
		E('div', { 'class': 'mm-label' }, '新 IMEI'),
		E('div', { 'class': 'mm-inrow' }, [ inp ]),
		E('div', { 'class': 'mm-inrow', style: 'margin-top:10px' }, [
			U.btn('写入 IMEI', 'danger', apply),
			U.btn('填回当前值', '', function() {
				inp.value = cur;
				msg.textContent = '当前 IMEI：' + (cur || '未知');
				msg.className = 'mm-hint';
			})
		]),
		msg,
		E('div', { 'class': 'mm-hint' },
			'命令：AT+EGMR=1,7,"新IMEI" → 复位模组生效。写入前会做 15 位 + Luhn 校验，' +
			'后端还会再校验一次。写错可能失联，请确认后再操作。')
	]);
}

/* ---------------------------------------------------------------- SIM */

function buildSlots(st) {
	var sim = st.sim || {};
	var cur = String(sim.slot || '1');
	var iccid = sim.iccid || '--';
	var imsi = sim.imsi || '--';
	var state = sim.state || '--';

	function slotCard(n) {
		var isCur = (String(n) === cur);

		var rows = [
			E('div', { 'class': 'mm-sh' }, [
				E('span', { 'class': 'mm-simchip' }),
				'卡槽 ' + n,
				U.tag(isCur ? '当前' : '备用', isCur ? 'p' : 'g')
			]),
			U.kv('状态', E('b', {}, isCur ? state : '未知'), isCur ? 'mm-ok' : ''),
			U.kv('ICCID', E('b', {}, isCur ? iccid : '--')),
			U.kv('IMSI', E('b', {}, isCur ? imsi : '--'))
		];

		return E('div', { 'class': 'mm-slot' + (isCur ? ' on' : '') }, rows);
	}
	function switchTo(n) {
		ui.showModal('确认切换到卡槽 ' + n, [
			E('p', {}, '将下发 AT+QUIMSLOT=' + n + '，随后模组重新初始化，网络中断约 30 秒。'),
			E('p', {}, '如果目标卡槽没有插卡，切换后将无法上网，需要再切回来。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
					ui.hideModal();
					U.call.sim(n).then(function(r) {
						U.toast(r && r.ok ? ('已切换到卡槽 ' + n + '，正在重拨') : ('切换失败：' + ((r && r.out) || '')),
							r && r.ok ? 'info' : 'error');
					});
				} }, '确认切换')
			])
		]);
	}

	return U.card('SIM 卡槽', 'AT+QUIMSLOT', [
		E('div', { 'class': 'mm-slots' }, [ slotCard(1), slotCard(2) ]),
		E('div', { 'class': 'mm-warn', style: 'margin-top:12px' }, [
			E('span', {}, '\u26a0'),
			E('div', {}, '切换卡槽会触发模组重新初始化（约 30 秒）。单卡设备切到空槽会直接失联。')
		]),
		E('div', { 'class': 'mm-inrow' }, [
			U.btn('切换到卡槽 1', cur === '1' ? '' : 'pri', function() { switchTo(1); }),
			U.btn('切换到卡槽 2', cur === '2' ? '' : 'pri', function() { switchTo(2); })
		])
	]);
}

/* ---------------------------------------------------------------- 拨号 */

function buildData(st) {
	var m = st.modem || {}, wan = st.wan || {};

	var pdp = String(m.pdp || '');          /* 形如 IPV4V6/3gnet */
	var parts = pdp.split('/');
	var curPdp = parts[0] || 'IPV4V6';
	var curApn = parts[1] || '';

	var apnIn = E('input', { 'class': 'cbi-input-text mm-in mm-flex', value: curApn, placeholder: 'APN，例如 3gnet' });
	var pdpSel = E('select', { 'class': 'cbi-input-select mm-sel' }, [ 'IPV4V6', 'IPV4', 'IPV6' ].map(function(x) {
		return E('option', { value: x, selected: x === curPdp ? 'selected' : null }, x);
	}));
	var metricIn = E('input', { 'class': 'cbi-input-text mm-in', style: 'width:90px', placeholder: '10' });

	function apply() {
		U.call.cfg({
			apn: apnIn.value.trim(),
			pdptype: pdpSel.value,
			metric: metricIn.value.trim()
		}).then(function(r) {
			if (r && r.ok) {
				U.toast('已保存并触发重拨', 'info');
			} else {
				U.toast('保存失败', 'error');
			}
		});
	}

	return U.card('拨号设置', 'network.modem', [
		E('div', { 'class': 'mm-label' }, 'APN'),
		E('div', { 'class': 'mm-inrow' }, [ apnIn ]),
		E('div', { 'class': 'mm-label' }, 'PDN 类型'),
		E('div', { 'class': 'mm-inrow' }, [ pdpSel ]),
		E('div', { 'class': 'mm-label' }, '路由 metric（留空不改）'),
		E('div', { 'class': 'mm-inrow' }, [ metricIn ]),
		E('div', { 'class': 'mm-inrow', style: 'margin-top:12px' }, [
			U.btn('保存并重拨', 'pri', apply)
		]),
		E('div', { 'class': 'mm-hint' }, [
			E('span', {}, '当前会话：'),
			E('code', {}, (wan.ipv4 || '无 IPv4') + '  ' + (wan.ipv6_addr || wan.ipv6 || '无 IPv6'))
		])
	]);
}

function buildActions(st, dial) {
	var wan = st.wan || {};
	var link = E('b', {}, wan.up ? '已连接' : '未连接');
	var auto = E('input', {type:'checkbox', 'aria-label':'自动拨号'});
	auto.checked = dial?.auto_dial === true;
	auto.disabled = typeof dial?.auto_dial !== 'boolean';
	auto.addEventListener('change', async function() {
		var wanted = auto.checked;
		auto.disabled = true;
		try {
			var result = await U.call.autoDial(wanted ? '1' : '0');
			if (!result?.ok) throw new Error(result?.error || '保存失败');
			auto.checked = result.auto_dial;
			U.toast(result.warning || (result.auto_dial ? '已开启自动拨号' : '已关闭自动拨号'),
				result.warning ? 'warning' : 'info');
		} catch (error) {
			auto.checked = !wanted;
			U.toast(error.message, 'error');
		} finally {
			auto.disabled = false;
		}
	});

	function confirmHangup() {
		var feedback = E('p', {role:'status'});
		ui.showModal('确认挂断', [
			E('p', {}, '挂断会中断蜂窝网络。可用「重新拨号」恢复。'),
			feedback,
			E('div', {class:'right'}, [
				E('button', {type:'button', class:'btn', click:ui.hideModal}, '取消'),
				E('button', {type:'button', class:'cbi-button cbi-button-reset', click:ui.createHandlerFn(null, async function() {
					feedback.textContent = '正在挂断…';
					try {
						var result = await U.call.hangup();
						if (!result?.ok) throw new Error(result?.error || '挂断失败');
						ui.hideModal();
						link.textContent = '已挂断';
						U.toast('已挂断', 'info');
					} catch (error) {
						feedback.textContent = error.message;
					}
				})}, '挂断')
			])
		]);
	}

	function confirmReset() {
		ui.showModal('确认复位模组', [
			E('p', {}, '将下发 AT+CFUN=1,1，模组完全重启，网络中断约 30-60 秒。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-reset', 'click': function() {
					ui.hideModal();
					U.call.at('AT+CFUN=1,1').then(function(r) {
						U.toast('已下发重启指令，约 60 秒后恢复', 'info');
					});
				} }, '确认复位')
			])
		]);
	}

	return U.card('维护', '写操作', [
		U.kv('链路状态', link),
		U.kv('自动拨号', auto.disabled ? '状态读取失败' : auto),
		E('div', {class:'mm-hint'}, '控制开机拨号和断线重拨。关闭后仍可手动拨号。'),
		U.kv('本次在线', E('b', {}, U.fmtUptime(wan.uptime))),
		E('div', { 'class': 'mm-inrow', style: 'margin-top:12px' }, [
			U.btn('\u21bb 重新拨号', 'pri', ui.createHandlerFn(null, async function() {
				try {
					var result = await U.call.redial();
					if (!result?.ok) throw new Error(result?.error || '重新拨号失败');
					link.textContent = '正在重新拨号…';
					U.toast('已触发重拨', 'info');
				} catch (error) {
					U.toast(error.message, 'error');
				}
			})),
			U.btn('挂断', 'danger', confirmHangup),
			U.btn('复位模组', 'danger', confirmReset),
			U.btn('诊断报告', '', function() {
				U.call.diag().then(function(r) {
					ui.showModal('诊断报告', [
						E('pre', { 'class': 'mm-atbox', style: 'min-height:auto;max-height:60vh' },
							(r && r.text) || '无数据'),
						E('div', { 'class': 'right' }, [
							E('button', { 'class': 'btn', 'click': ui.hideModal }, '关闭')
						])
					]);
				});
			})
		])
	]);
}

return view.extend({
	load: function() {
		U.loadCss();
		return Promise.all([U.call.status(), U.call.dialState().catch(() => null)]);
	},

	render: function(data) {
		U.detectTheme();
		var st = data[0] || {};

		return E('div', { 'class': 'mm' }, [
			E('div', { 'class': 'mm-duo' }, [
				buildIdentity(st),
				buildSlots(st)
			]),
			E('div', { 'class': 'mm-duo', style: 'margin-top:12px' }, [
				buildPorts(st),
				buildImei(st)
			]),
			E('div', { 'class': 'mm-duo', style: 'margin-top:12px' }, [
				buildData(st),
				buildActions(st, data[1])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
