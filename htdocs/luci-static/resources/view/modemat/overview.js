'use strict';
'require view';
'require ui';
'require modemat.util as U';

var SVGNS = 'http://www.w3.org/2000/svg';
var ARC_LEN = 385.4;      /* 240 deg arc, r = 92 */
var CIRC = 578.1;
var ANT_HINT = '各接收通道的 NR RSRP。模组未上报有效读数时显示「未上报」。';

var S = {
	st: null,
	lastRx: null,
	lastTx: null,
	dnTarget: 0,
	upTarget: 0,
	dnShow: 0,
	upShow: 0,
	dq: [],
	uq: [],
	wanOnline: false,
	upBase: 0,
	upTick: 0,
	ref: {},
	timer: null
};

function svgEl(tag, attrs) {
	var e = document.createElementNS(SVGNS, tag);
	for (var k in attrs)
		e.setAttribute(k, attrs[k]);
	return e;
}

function bandText(b) {
	if (!b) return '--';
	var m = /BAND\s*([0-9]+)/i.exec(b);
	if (m) return (/NR/i.test(b) ? 'n' : 'B') + m[1];
	return b;
}

function isSA(mode) {
	if (!mode) return false;
	if (/NR5G-SA|NR5G SA/i.test(mode)) return true;
	if (/NSA/i.test(mode)) return false;
	return /NR5G|5G/i.test(mode);
}

function drawSpark(svg, data, color) {
	while (svg.firstChild)
		svg.removeChild(svg.firstChild);

	if (!data || data.length < 2)
		return;

	var max = Math.max.apply(null, data) * 1.25 || 1;
	var pts = data.map(function(v, i) {
		return (i / (data.length - 1) * 200).toFixed(1) + ',' + (30 - (v / max) * 26).toFixed(1);
	}).join(' ');

	svg.appendChild(svgEl('polygon', {
		points: '0,32 ' + pts + ' 200,32',
		fill: color,
		opacity: '.13'
	}));
	svg.appendChild(svgEl('polyline', {
		points: pts,
		fill: 'none',
		stroke: color,
		'stroke-width': '1.6',
		'stroke-linejoin': 'round',
		'stroke-linecap': 'round'
	}));
	svg.setAttribute('viewBox', '0 0 200 32');
	svg.setAttribute('preserveAspectRatio', 'none');
}

function buildGauge() {
	var g = E('div', { 'class': 'mm-gwrap' });

	var svg = svgEl('svg', { viewBox: '0 0 220 220', width: '196', height: '196' });
	var defs = svgEl('defs', {});
	var grad = svgEl('linearGradient', { id: 'mm-ag', x1: '0', y1: '1', x2: '1', y2: '0' });
	grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#38bdf8' }));
	grad.appendChild(svgEl('stop', { offset: '55%', 'stop-color': '#34d399' }));
	grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#a78bfa' }));
	defs.appendChild(grad);
	svg.appendChild(defs);

	svg.appendChild(svgEl('circle', {
		cx: '110', cy: '110', r: '92', fill: 'none',
		stroke: 'var(--mm-bd2)', 'stroke-width': '11',
		'stroke-linecap': 'round',
		'stroke-dasharray': ARC_LEN.toFixed(1) + ' ' + CIRC,
		transform: 'rotate(150 110 110)'
	}));

	var arc = svgEl('circle', {
		cx: '110', cy: '110', r: '92', fill: 'none',
		stroke: 'url(#mm-ag)', 'stroke-width': '11',
		'stroke-linecap': 'round',
		'stroke-dasharray': '0 ' + CIRC,
		transform: 'rotate(150 110 110)'
	});
	svg.appendChild(arc);

	for (var i = 0; i < 5; i++) {
		svg.appendChild(svgEl('line', {
			x1: '110', y1: '8', x2: '110', y2: '19',
			stroke: 'var(--mm-bd)', 'stroke-width': '1.5',
			transform: 'rotate(' + (-120 + i * 60) + ' 110 110)'
		}));
	}

	g.appendChild(svg);

	var val = E('div', { 'class': 'mm-gval' }, [
		E('div', { 'class': 'mm-n' }, [ E('span', {}, '--'), E('u', {}, 'dBm') ]),
		E('div', { 'class': 'mm-u' }, 'RSRP'),
		E('div', { 'class': 'mm-q unknown' }, '未知')
	]);
	g.appendChild(val);

	S.ref.arc = arc;
	S.ref.gval = val.querySelector('.mm-n span');
	S.ref.gq = val.querySelector('.mm-q');

	return g;
}

function buildHero(caCard) {
	/* ---- 左：信号 + 天线 */
	var gmeta = E('div', { 'class': 'mm-gmeta' });
	S.ref.rsrq = E('b', {}, '--');
	S.ref.sinr = E('b', {}, '--');
	S.ref.rssi = E('b', {}, '--');
	S.ref.mode = E('b', {}, '--');
	S.ref.cell = E('b', {}, '--');

	gmeta.appendChild(U.kv('RSRQ', S.ref.rsrq));
	gmeta.appendChild(U.kv('SINR', S.ref.sinr));
	gmeta.appendChild(U.kv('RSSI', S.ref.rssi));
	gmeta.appendChild(U.kv('网络制式', S.ref.mode));
	gmeta.appendChild(U.kv('频段 / PCI', S.ref.cell));

	var sigCard = U.card('信号质量', 'AT+QENG', [
		E('div', { 'class': 'mm-gauge' }, [ buildGauge(), gmeta ])
	]);

	var antBox = E('div', { 'class': 'mm-ant' });
	S.ref.ant = [];
	[ 'ANT0', 'ANT1', 'ANT2', 'ANT3' ].forEach(function(name, idx) {
		var vEl = E('div', { 'class': 'mm-v' }, [ E('span', {}, '未上报'), E('em', {}, '') ]);
		var bar = E('i', { style: 'height:0%' });
		var cell = E('div', { 'class': 'mm-antc off' }, [
			E('div', { 'class': 'mm-h' }, name),
			vEl,
			E('div', { 'class': 'mm-bar' }, [ bar ])
		]);
		antBox.appendChild(cell);
		S.ref.ant.push({ box: cell, val: vEl.querySelector('span'), unit: vEl.querySelector('em'), bar: bar });
	});

	S.ref.antHint = E('div', { 'class': 'mm-hint' }, ANT_HINT);
	var antCard = U.card('4 通道射频', 'AT+QRSRP', [
		antBox,
		S.ref.antHint
	]);

	/* ---- 右：吞吐 */
	function thrBox(dir, cls, color) {
		var numEl = E('span', {}, '0');
		var subEl = E('div', { 'class': 'mm-sub' }, '累计 --');
		var spk = svgEl('svg', { 'class': 'mm-spark', viewBox: '0 0 200 32', preserveAspectRatio: 'none' });
		var box = E('div', { 'class': 'mm-thrc ' + cls }, [
			E('div', { 'class': 'mm-lb' }, [ E('b', {}, dir === 'dn' ? '\u2193' : '\u2191'), dir === 'dn' ? '下行' : '上行' ]),
			E('div', { 'class': 'mm-num' }, [ numEl, E('u', {}, 'Mbps') ]),
			subEl,
			spk
		]);
		S.ref['thr' + dir] = { num: numEl, sub: subEl, spk: spk, color: color };
		return box;
	}

	var thrCard = U.card('实时吞吐', 'sysfs 1s', [
		E('div', { 'class': 'mm-thr' }, [
			thrBox('dn', 'dn', 'var(--mm-accent)'),
			thrBox('up', 'up', 'var(--mm-accent2)')
		])
	]);

	/* ---- 右：双栈 */
	S.ref.ipv4 = E('b', {}, '--');
	S.ref.ipv6 = E('b', { 'class': 'mm-wrap' }, '--');
	S.ref.pfx = E('b', { 'class': 'mm-wrap' }, '--');
	S.ref.gw = E('b', {}, '--');
	S.ref.dns = E('b', {}, '--');
	S.ref.mtu = E('b', {}, '--');

	var wanCard = U.card('双栈会话', 'ifstatus modem', [
		U.kv('IPv4', S.ref.ipv4, 'mm-strong'),
		U.kv('IPv6 地址', S.ref.ipv6, 'mm-strong'),
		U.kv('IPv6 前缀', S.ref.pfx),
		U.kv('网关', S.ref.gw),
		U.kv('DNS', S.ref.dns),
		U.kv('MTU / 设备', S.ref.mtu)
	]);

	/* ---- 右：工况 */
	S.ref.model = E('b', {}, '--');
	S.ref.fw = E('b', {}, '--');
	S.ref.temp = E('b', {}, '--');
	S.ref.proto = E('b', {}, '--');

	var modCard = U.card('模组工况', 'ATI', [
		U.kv('型号', S.ref.model),
		U.kv('固件', S.ref.fw),
		U.kv('温度', S.ref.temp),
		U.kv('驱动 / 协议', S.ref.proto)
	]);

	/* CA 放左列：原来它独占整行，左列（信号+天线）比右列矮一截，
	 * 中间就空出一大块。现在左右各 3 张卡，高度自然对齐。 */
	return E('div', { 'class': 'mm-hero mm-fill' }, [
		E('div', { 'class': 'mm-col' }, [ sigCard, antCard, caCard ]),
		E('div', { 'class': 'mm-col' }, [ thrCard, wanCard, modCard ])
	]);
}

function buildCa() {
	var table = U.table([ '类型', '频段', '带宽', 'ARFCN', 'PCI' ], []);
	S.ref.caBody = table.querySelector('tbody');
	return U.card('载波聚合 CA', 'AT+QCAINFO', [ table ]);
}

function buildQuad() {
	/* SIM */
	S.ref.iccid = E('b', {}, '--');
	S.ref.imsi = E('b', {}, '--');
	S.ref.slot = E('b', {}, '--');
	S.ref.simst = E('b', {}, '--');
	var simCard = U.card('SIM 身份', null, [
		U.kv('ICCID', S.ref.iccid),
		U.kv('IMSI', S.ref.imsi),
		U.kv('槽位', S.ref.slot),
		U.kv('SIM 状态', S.ref.simst)
	]);

	/* 链路。累计收发是内核网卡计数器（本次开机以来），不落盘、不累计历史，
	 * 只用来配合上面的「实时吞吐」交叉验证有没有丢包或计数器回绕。 */
	S.ref.rx = E('b', {}, '--');
	S.ref.tx = E('b', {}, '--');
	S.ref.uptime = E('b', {}, '--');
	S.ref.oper = E('b', {}, '--');
	var linkCard = U.card('链路', null, [
		U.kv('运营商', S.ref.oper),
		U.kv('本次在线', S.ref.uptime),
		U.kv('累计下行', S.ref.rx),
		U.kv('累计上行', S.ref.tx)
	]);

	return E('div', { 'class': 'mm-quad' }, [ simCard, linkCard ]);
}

function buildAtWarn() {
	S.ref.atWarn = E('div', { 'class': 'mm-warn', 'style': 'display:none' }, [
		E('b', {}, '\u26a0'),
		E('div', {}, [
			E('b', {}, 'AT 通道无响应。'),
			'状态与信号数据暂时无法采集 —— 通常是 MHI 通道被其它拨号程序占用后事件环损坏，' +
			'重启路由器（或重载 mhi_pci_generic）即可恢复。拨号本身不受影响。'
		])
	]);
	return S.ref.atWarn;
}

function antennaSample(raw, previous, port, now) {
	var values = String(raw || '').split(',').map(function(value) { return value.trim(); });
	if (values.some(function(value) { return value !== ''; }))
		return { values: values, time: now, port: port, stale: false };
	if (port && previous && previous.values.length && previous.port === port && now - previous.time <= 15000)
		return { values: previous.values, time: previous.time, port: port, stale: true };
	return { values: [], time: now, port: port, stale: false };
}

function update(st) {
	if (!st) return;

	var m = st.modem || {}, sim = st.sim || {}, net = st.net || {},
	    sig = st.sig || {}, wan = st.wan || {},
	    at = st.at || {};

	if (S.ref.atWarn)
		S.ref.atWarn.style.display = at.ready ? 'none' : 'flex';

	/* ---- 顶栏 */
	/* 优先用 PLMN 映射的中文名（CHN-UNICOM 这种代码太长且不直观），
	 * 映射不到再退回模组报的运营商名，最后才用 PLMN 号。 */
	var operName = net.oper || '';
	var plmn = String(net.plmn || '');
	var operMap = { '46000': '中国移动', '46002': '中国移动', '46004': '中国移动',
	                '46007': '中国移动', '46008': '中国移动',
	                '46001': '中国联通', '46006': '中国联通', '46009': '中国联通',
	                '46003': '中国电信', '46005': '中国电信', '46011': '中国电信',
	                '46015': '中国广电', '46020': '中国铁通' };
	if (/^[0-9]+$/.test(operName) || !operName)
		operName = operMap[plmn] || operMap[plmn.slice(0, 5)] || operName || plmn || '未知运营商';
	else if (operMap[plmn] || operMap[plmn.slice(0, 5)])
		operName = operMap[plmn] || operMap[plmn.slice(0, 5)];
	if (S.ref.operName) S.ref.operName.textContent = operName;

	if (S.ref.saBadge) {
		var sa = isSA(net.mode);
		S.ref.saBadge.textContent = sa ? '5G SA' : (/NR/i.test(net.mode || '') ? '5G NSA' : (net.mode || '--'));
	}
	if (S.ref.bandPill) {
		S.ref.bandPill.textContent = [
			bandText(net.band) !== '--' ? bandText(net.band) : null,
			net.arfcn && net.arfcn !== '0' ? 'ARFCN ' + net.arfcn : null,
			net.pci ? 'PCI ' + net.pci : null
		].filter(Boolean).join(' · ') || '未驻留';
	}
	S.wanOnline = wan.up === true && wan.hung_up !== true;
	if (S.ref.onlineDot)
		S.ref.onlineDot.className = 'mm-dot' + (S.wanOnline ? '' : ' off');
	if (S.ref.uptimeTop) {
		S.upBase = S.wanOnline ? (parseInt(wan.uptime || 0, 10) || 0) : 0;
		S.upTick = Date.now();
		S.ref.linkLabel.textContent = S.wanOnline ? '在线 ' : wan.hung_up ? '已挂断' : '未连接';
		S.ref.uptimeTop.textContent = S.wanOnline ? U.fmtUptime(S.upBase) : '';
		if (S.ref.uptime) S.ref.uptime.textContent = S.wanOnline ? U.fmtUptime(S.upBase) : '—';
	}

	/* ---- 信号 */
	var si = U.sigInfo(sig.rsrp);
	if (S.ref.gval) S.ref.gval.textContent = (sig.rsrp || '--');
	if (S.ref.arc) S.ref.arc.setAttribute('stroke-dasharray',
		(si.ratio * ARC_LEN).toFixed(1) + ' ' + CIRC);
	if (S.ref.gq) {
		S.ref.gq.textContent = si.text;
		S.ref.gq.className = 'mm-q ' + si.cls;
	}
	if (S.ref.rsrq) S.ref.rsrq.textContent = sig.rsrq ? sig.rsrq + ' dB' : '--';
	if (S.ref.sinr) S.ref.sinr.textContent = sig.sinr ? sig.sinr + ' dB' : '--';
	if (S.ref.rssi) {
		/* NR5G-SA 的 +QENG 里 RSSI 字段固定是 "-"：NR 没有这个指标，
		 * 显示空白会让人以为采集坏了，这里明确写出来。 */
		if (sig.rssi) {
			S.ref.rssi.textContent = sig.rssi + ' dBm';
			S.ref.rssi.className = '';
		} else if (/NR/i.test(net.mode || '')) {
			S.ref.rssi.textContent = 'NR 无此指标';
			S.ref.rssi.className = 'mm-muted';
		} else {
			S.ref.rssi.textContent = '--';
			S.ref.rssi.className = '';
		}
	}
	if (S.ref.mode) S.ref.mode.textContent = net.mode || '--';
	if (S.ref.cell) S.ref.cell.textContent = (bandText(net.band) || '--') + ' / ' + (net.pci || '--');

	/* ---- 天线 */
	S.antSample = antennaSample(sig.ant, S.antSample, at.port, Date.now());
	var ants = S.antSample.values;
	if (S.ref.antHint)
		S.ref.antHint.textContent = S.antSample.stale ? '本次未收到天线读数，暂显示上一次采样。' : ANT_HINT;
	for (var i = 0; i < 4; i++) {
		var a = S.ref.ant[i];
		if (!a) continue;
		var raw = (ants[i] || '').trim();
		var n = U.num(raw);
		var valid = (n !== null && n > -200);
		a.box.className = 'mm-antc ' + U.antCls(raw);
		a.val.textContent = valid ? raw : '未上报';
		a.unit.textContent = valid ? ' dBm' : '';
		a.bar.style.height = valid
			? (Math.max(0, Math.min(1, (n + 140) / 96)) * 100).toFixed(0) + '%'
			: '0%';
	}

	/* ---- 吞吐（以 poll 间隔的差值算平均速率，本地插值到 1s） */
	var rx = parseFloat(wan.rx), tx = parseFloat(wan.tx);
	var now = Date.now();
	if (S.lastRx !== null && rx >= S.lastRx) {
		var dt = (now - S.lastTs) / 1000;
		if (dt > 0.5) {
			S.dnTarget = (rx - S.lastRx) / dt;
			S.upTarget = (tx - S.lastTx) / dt;
		}
	}
	S.lastRx = rx;
	S.lastTx = tx;
	S.lastTs = now;

	/* ---- 双栈 */
	if (S.ref.ipv4) {
		S.ref.ipv4.textContent = wan.ipv4
			? wan.ipv4 + '/' + (wan.mask || '--')
			: (wan.up ? '未获取' : '未连接');
	}
	if (S.ref.ipv6) {
		/* ipv6_addr 是 WAN 上真正的 /128；老后端没有这个字段时退回前缀 */
		var v6a = wan.ipv6_addr || wan.ipv6;
		S.ref.ipv6.textContent = v6a ? v6a : (wan.up ? '未获取' : '未连接');
	}
	if (S.ref.pfx) {
		S.ref.pfx.textContent = wan.ipv6
			? wan.ipv6 + '/' + (wan.pdlen || '64') + ' → lan'
			: '未下发';
		S.ref.pfx.parentNode.className = 'mm-kv' + (wan.ipv6 ? ' mm-ok' : '');
	}
	if (S.ref.gw) S.ref.gw.textContent = wan.gw || '--';
	if (S.ref.dns) S.ref.dns.textContent = [ wan.dns1, wan.dns2 ].filter(Boolean).join(' / ') || '--';
	if (S.ref.mtu) S.ref.mtu.textContent = (wan.mtu || '--') + ' · ' + (wan.data_dev || '--');

	/* ---- 工况 */
	if (S.ref.model) S.ref.model.textContent = m.model || '--';
	if (S.ref.fw) S.ref.fw.textContent = m.firmware || '--';
	if (S.ref.temp) S.ref.temp.textContent = m.temp ? m.temp + ' °C' : '--';
	if (S.ref.proto) S.ref.proto.textContent = (wan.proto || '--') + ' · ' + (wan.device || '--');

	/* ---- CA */
	if (S.ref.caBody) {
		while (S.ref.caBody.firstChild)
			S.ref.caBody.removeChild(S.ref.caBody.firstChild);

		var cas = (st.ca || []).filter(function(c) { return c && c.band; });
		if (!cas.length) {
			S.ref.caBody.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td mm-empty', colspan: 5 }, '当前无载波聚合')
			]));
		} else {
			cas.forEach(function(c) {
				var isPcc = /PCC/i.test(c.type || '');
				S.ref.caBody.appendChild(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'data-title': '类型' }, [ U.tag(isPcc ? 'PCell' : 'SCell', isPcc ? 'p' : 's') ]),
					E('td', { 'class': 'td mm-m', 'data-title': '频段' }, bandText(c.band)),
					E('td', { 'class': 'td mm-m', 'data-title': '带宽' }, c.bw ? c.bw + ' MHz' : '--'),
					E('td', { 'class': 'td mm-m', 'data-title': 'ARFCN' }, c.arfcn || '--'),
					E('td', { 'class': 'td mm-m', 'data-title': 'PCI' }, c.pci || '--')
				]));
			});
		}
	}

	/* ---- SIM */
	if (S.ref.iccid) S.ref.iccid.textContent = sim.iccid || '--';
	if (S.ref.imsi) S.ref.imsi.textContent = sim.imsi || '--';
	if (S.ref.slot) S.ref.slot.textContent = sim.slot ? '槽位 ' + sim.slot : '--';
	if (S.ref.simst) {
		S.ref.simst.textContent = sim.state || '--';
		S.ref.simst.parentNode.className = 'mm-kv' + (/ready/i.test(sim.state || '') ? ' mm-ok' : '');
	}

	/* ---- 链路 */
	if (S.ref.oper) S.ref.oper.textContent = operName;
	if (S.ref.rx) S.ref.rx.textContent = U.fmtBytes(rx);
	if (S.ref.tx) S.ref.tx.textContent = U.fmtBytes(tx);
}

function tick() {
	/* 每秒：在线时长、吞吐插值、sparkline */
	if (S.wanOnline && S.ref.uptimeTop) {
		var now = Date.now();
		var sec = S.upBase + Math.floor((now - S.upTick) / 1000);
		S.ref.uptimeTop.textContent = U.fmtUptime(sec);
		if (S.ref.uptime) S.ref.uptime.textContent = U.fmtUptime(sec);
	}

	S.dnShow += (S.dnTarget - S.dnShow) * 0.35;
	S.upShow += (S.upTarget - S.upShow) * 0.35;
	if (Math.abs(S.dnShow) < 64) S.dnShow = 0;
	if (Math.abs(S.upShow) < 64) S.upShow = 0;

	if (S.ref.thrdn) {
		S.ref.thrdn.num.textContent = U.fmtSpeed(S.dnShow);
		S.ref.thrdn.num.nextSibling.textContent = U.speedUnit(S.dnShow);
		S.ref.thrup.num.textContent = U.fmtSpeed(S.upShow);
		S.ref.thrup.num.nextSibling.textContent = U.speedUnit(S.upShow);

		S.dq.push(S.dnShow);
		if (S.dq.length > 26) S.dq.shift();
		S.uq.push(S.upShow);
		if (S.uq.length > 26) S.uq.shift();

		drawSpark(S.ref.thrdn.spk, S.dq, 'var(--mm-accent)');
		drawSpark(S.ref.thrup.spk, S.uq, 'var(--mm-accent2)');

		S.ref.thrdn.sub.textContent = '累计 ' + U.fmtBytes(S.lastRx || 0);
		S.ref.thrup.sub.textContent = '累计 ' + U.fmtBytes(S.lastTx || 0);
	}
}

function buildTop(refresh) {
	S.ref.operName = E('b', {}, '…');
	S.ref.saBadge = E('span', { 'class': 'mm-sa' }, '…');
	S.ref.onlineDot = E('i', { 'class': 'mm-dot' });
	S.ref.bandPill = E('span', {}, '…');
	S.ref.uptimeTop = E('b', {}, '');
	S.ref.linkLabel = E('span', {}, '…');

	return E('div', { 'class': 'mm-top' }, [
		E('div', { 'class': 'mm-pill' }, [ S.ref.onlineDot, S.ref.operName, S.ref.saBadge ]),
		E('div', { 'class': 'mm-pill' }, [ S.ref.bandPill ]),
		E('div', { 'class': 'mm-pill' }, [ S.ref.linkLabel, S.ref.uptimeTop ]),
		E('div', { 'class': 'mm-sp' }),
		U.btn('\u21bb', '', function() {
			var b = this;
			b.disabled = true;
			refresh().finally(function() { b.disabled = false; });
		})
	]);
}

return view.extend({
	load: function() {
		U.loadCss();
		return U.call.status();
	},

	render: function(st) {
		U.detectTheme();
		S.st = st;
		S.antSample = null;

		var root, pending, lastPull = Date.now();
		function refresh() {
			if (pending) return pending;
			lastPull = Date.now();
			pending = U.quiet(U.call.status()).then(function(sample) {
				if (sample && document.body.contains(root)) {
					S.st = sample;
					update(sample);
				}
			}).finally(function() { pending = null; });
			return pending;
		}

		root = E('div', { 'class': 'mm' }, [
			buildTop(refresh),
			buildAtWarn(),
			buildHero(buildCa()),
			buildQuad()
		]);

		update(st);

		if (S.timer) clearInterval(S.timer);
		S.timer = setInterval(function() {
			if (!document.body.contains(root)) {
				clearInterval(S.timer);
				S.timer = null;
				return;
			}
			if (document.hidden) return;
			tick();
			var pi = parseInt(S.st && S.st.at && S.st.at.cfg_poll, 10);
			if (!(pi >= 2 && pi <= 120)) pi = 3;
			if (Date.now() - lastPull >= pi * 1000) refresh();
		}, 1000);

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
