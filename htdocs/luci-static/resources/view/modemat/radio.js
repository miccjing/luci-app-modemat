'use strict';
'require view';
'require ui';
'require modemat.util as U';

var S = { st: null, ref: {} };

function bandText(b) {
	if (!b) return '--';
	var m = /BAND\s*([0-9]+)/i.exec(b);
	if (m) return (/NR/i.test(b) ? 'n' : 'B') + m[1];
	return b;
}

/* RM520N-GL 支持的全部频段（Quectel 数据手册）。
 * 不要在运行时"问"模组：AT+QNWPREFCFG=? 只回 B1:...:BN 这种范围写法，
 * 拿不到真实列表。所以按型号写死，点选只是 UI，最终下发仍是数字串
 * （n78 -> 78）。 */
var NR_BANDS = [ 1, 2, 3, 5, 7, 8, 12, 13, 14, 18, 20, 25, 26, 28, 29, 30,
                 38, 40, 41, 48, 66, 70, 71, 75, 76, 77, 78, 79 ];
var LTE_BANDS = [ 1, 2, 3, 4, 5, 7, 8, 12, 13, 14, 17, 18, 19, 20, 25, 26, 28,
                  29, 30, 32, 34, 38, 39, 40, 41, 42, 43, 46, 48, 66, 71 ];
var MODES = [
	{ v: 'NR5G', t: '仅 5G' },
	{ v: 'NR5G:LTE', t: '5G + 4G' },
	{ v: 'LTE', t: '仅 4G' },
	{ v: 'AUTO', t: '自动' }
];

/* 「不限制」要用的完整列表。
 * 千万不能用 0：在 RM520N 这版固件上 AT+QNWPREFCFG="nr5g_band",0 /
 * "lte_band",0 不是"全部频段"，而是**禁用该制式**。实测两个都写成 0
 * 之后模组直接掉到 WCDMA，4G/5G 全没。 */
var ALL_NR  = '1:2:3:5:7:8:12:13:14:18:20:25:26:28:29:30:38:40:41:48:66:70:71:75:76:77:78:79';
var ALL_LTE = '1:2:3:4:5:7:8:12:13:14:17:18:19:20:25:26:28:29:30:32:34:38:39:40:41:42:43:46:48:66:71';

function buildCell(st) {
	var net = st.net || {}, sig = st.sig || {}, sim = st.sim || {};

	S.ref.cellArfcn = E('b', {}, net.arfcn || '--');
	S.ref.cellPlmn = E('b', {}, net.plmn || '--');
	S.ref.cellOper = E('b', {}, net.oper || '--');
	S.ref.cellSim = E('b', {}, sim.state || '--');
	S.ref.cellRsrp = E('b', {}, sig.rsrp || '--');
	S.ref.cellRaw = E('pre', {
		'class': 'mm-atbox',
		style: 'min-height:auto;max-height:140px;font-size:10.5px;margin-top:8px'
	}, (sig.raw || '暂无服务小区数据'));

	return U.card('服务小区', 'AT+QNWINFO / QENG', [
		U.kv('网络制式', E('b', {}, net.mode || '--'), 'mm-strong'),
		U.kv('频段 / PCI', E('b', {}, bandText(net.band) + ' / ' + (net.pci || '--'))),
		U.kv('ARFCN', S.ref.cellArfcn),
		U.kv('PLMN', S.ref.cellPlmn),
		U.kv('运营商', S.ref.cellOper),
		U.kv('SIM 状态', S.ref.cellSim),
		U.kv('RSRP', S.ref.cellRsrp),
		E('div', { 'class': 'mm-label' }, '原始输出'),
		S.ref.cellRaw
	]);
}

/* 一组频段 chips + 全选/清空/只留当前 */
function bandGroup(bands, selected, prefix) {
	var chips = E('div', { 'class': 'mm-chips' });

	bands.forEach(function(n) {
		var id = String(n);
		var chip = E('div', {
			'class': 'mm-chip sm' + (selected[id] ? ' on' : '')
		}, prefix + id);
		chip.addEventListener('click', function() {
			selected[id] = !selected[id];
			chip.classList.toggle('on', !!selected[id]);
		});
		chips.appendChild(chip);
	});

	function paint(fn) {
		Array.prototype.forEach.call(chips.children, function(c) {
			var n = c.textContent.replace(/^[nB]/i, '');
			c.classList.toggle('on', fn(n));
		});
	}

	var tools = E('div', { 'class': 'mm-tools' }, [
		U.btn('全选', '', function() {
			bands.forEach(function(n) { selected[String(n)] = true; });
			paint(function() { return true; });
		}),
		U.btn('清空', '', function() {
			Object.keys(selected).forEach(function(k) { delete selected[k]; });
			paint(function() { return false; });
		}),
		U.btn('只留当前', '', function() {
			var cur = bandText((S.st && S.st.net && S.st.net.band) || '');
			var want = cur.replace(/^[nB]/i, '');
			if (!want) { U.toast('当前没有驻留频段', 'warning'); return; }
			Object.keys(selected).forEach(function(k) { delete selected[k]; });
			selected[want] = true;
			paint(function(n) { return n === want; });
		})
	]);

	return { chips: chips, tools: tools, sel: selected };
}

function buildLock(st) {
	var net = st.net || {};

	var nrSel = {}, lteSel = {};
	var nrG = bandGroup(NR_BANDS, nrSel, 'n');
	var lteG = bandGroup(LTE_BANDS, lteSel, 'B');

	var curLock = E('div', { 'class': 'mm-locknow' }, '查询中…');

	function listOf(sel) {
		return Object.keys(sel).filter(function(k) { return sel[k]; })
			.sort(function(a, b) { return parseInt(a, 10) - parseInt(b, 10); })
			.join(':');
	}

	/* 把模组当前的锁定值画到 chips 上。值为 0 表示未锁定（= 全部频段），
	 * 这时不点亮任何 chip —— 点亮全部会让人以为"锁了所有频段"。 */
	function paintCurrent(group, val) {
		Object.keys(group.sel).forEach(function(k) { delete group.sel[k]; });
		var on = {};
		if (val && val !== '0')
			val.split(/[:,]/).forEach(function(x) {
				var n = String(parseInt(x, 10));
				if (n && n !== 'NaN') { group.sel[n] = true; on[n] = true; }
			});
		Array.prototype.forEach.call(group.chips.children, function(c) {
			var n = c.textContent.replace(/^[nB]/i, '');
			c.classList.toggle('on', !!on[n]);
		});
	}

	function refreshLock() {
		U.quiet(Promise.all([
			U.call.at('AT+QNWPREFCFG="nr5g_band"'),
			U.call.at('AT+QNWPREFCFG="lte_band"')
		])).then(function(rs) {
			if (!rs || !document.body.contains(curLock)) return;
			/* 模组读取回来是**冒号**分隔（1:3:78），写入两种都接受。
			 * 之前正则只写了 [0-9,]，冒号列表一律匹配不上，
			 * "当前锁定值"就永远是空的。 */
			var nr = /"nr5g_band"\s*,\s*([0-9,:]+)/.exec((rs[0] && rs[0].out) || '');
			var lte = /"lte_band"\s*,\s*([0-9,:]+)/.exec((rs[1] && rs[1].out) || '');
			var nrVal = nr ? nr[1] : '';
			var lteVal = lte ? lte[1] : '';

			function txt(v, p, total) {
				if (v === '0') return '已禁用（0 = 关闭该制式，不是「全部」）';
				if (!v) return '读取失败';
				var list = v.split(/[:,]/).filter(Boolean);
				if (list.length >= total) return '全部频段（' + list.length + ' 个）';
				return list.map(function(x) { return p + x; }).join(' ');
			}

			curLock.innerHTML = '';
			curLock.appendChild(E('div', {}, [ E('span', {}, 'NR  '), E('code', {}, txt(nrVal, 'n', NR_BANDS.length)) ]));
			curLock.appendChild(E('div', {}, [ E('span', {}, 'LTE '), E('code', {}, txt(lteVal, 'B', LTE_BANDS.length)) ]));

			paintCurrent(nrG, nrVal);
			paintCurrent(lteG, lteVal);
		});
	}

	function doApply(kind, list) {
		var o = {};
		o[kind] = list;
		U.call.bands(o).then(function(r) {
			U.toast(r && r.ok ? '已下发频段锁定' : ('失败：' + ((r && r.out) || '')), r && r.ok ? 'info' : 'error');
			setTimeout(refreshLock, 800);
		});
	}

	function confirmApply(kind) {
		var sel = (kind === 'nr') ? nrSel : lteSel;
		var list = listOf(sel);
		var label = (kind === 'nr') ? 'NR' : 'LTE';
		var key = (kind === 'nr') ? 'nr5g_band' : 'lte_band';

		if (!list) {
			/* 空勾选绝不能再发 0 —— 0 在这版固件表示"禁用该制式"，
			 * 之前就是这么把 4G/5G 一起搞没、掉到 WCDMA 的。
			 * 这里改成「恢复该制式的全部频段」。 */
			ui.showModal('没有勾选 ' + label + ' 频段', [
				E('p', {}, '当前没有选中任何 ' + label + ' 频段。要恢复为「全部频段」吗？'),
				E('p', { 'class': 'mm-hint' }, '说明：本模组上 ' +
					'AT+QNWPREFCFG="' + key + '",0 表示「禁用 ' + label +
					'」而不是「不限制」。发 0 会让 4G/5G 一起消失，所以这里下发的是完整频段列表。'),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
					E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
						ui.hideModal();
						doApply(kind, kind === 'nr' ? ALL_NR : ALL_LTE);
					} }, '恢复全部频段')
				])
			]);
			return;
		}

		ui.showModal('确认锁定 ' + label + ' 频段', [
			E('p', {}, '即将执行 AT+QNWPREFCFG="' + key + '",' + list),
			E('p', {}, '锁定后模组只能驻留所选频段。选错会直接失联，需要再解锁或复位模组。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
					ui.hideModal();
					doApply(kind, list);
				} }, '确认执行')
			])
		]);
	}

	var modeChips = E('div', { 'class': 'mm-chips' });
	var modeNow = E('span', { 'class': 'mm-ct-sub' }, '读取中…');
	var modeSel = '';
	MODES.forEach(function(m) {
		var chip = E('div', { 'class': 'mm-chip' }, m.t);
		chip.addEventListener('click', function() {
			if (modeSel === m.v) {
				modeSel = '';
				chip.classList.remove('on');
				return;
			}
			modeSel = m.v;
			Array.prototype.forEach.call(modeChips.children, function(c) {
				c.classList.remove('on');
			});
			chip.classList.add('on');
		});
		modeChips.appendChild(chip);
	});

	/* 模组报回来的顺序不一定是 "NR5G:LTE"，也可能是 "LTE:NR5G"，
	 * 按集合比较才不会"明明是 5G+4G 却一个都没点亮"。 */
	function sameMode(a, b) {
		return String(a).split(/[:_,]/).filter(Boolean).sort().join(':') ===
		       String(b).split(/[:_,]/).filter(Boolean).sort().join(':');
	}

	function refreshMode() {
		U.quiet(U.call.at('AT+QNWPREFCFG="mode_pref"')).then(function(r) {
			if (!r || !document.body.contains(modeNow)) return;
			var m = /"mode_pref"\s*,\s*([A-Za-z0-9:_]+)/.exec((r && r.out) || '');
			var v = m ? m[1] : '';
			modeSel = '';
			Array.prototype.forEach.call(modeChips.children, function(c, i) {
				var on = v && sameMode(v, MODES[i].v);
				c.classList.toggle('on', !!on);
				if (on) modeSel = MODES[i].v;
			});
			if (!v) modeNow.textContent = '读取失败';
			else modeNow.textContent = '当前：' + v + (modeSel ? '' : '（不在预设里）');
		});
	}

	var cellNow = E('div', { 'class': 'mm-locknow' }, '查询中…');

	function refreshCell() {
		U.quiet(Promise.all([
			U.call.at('AT+QNWLOCK="common/5g"'),
			U.call.at('AT+QNWLOCK="common/4g"')
		])).then(function(rs) {
			if (!rs || !document.body.contains(cellNow)) return;
			/* 未锁时回 +QNWLOCK: "common/5g",0
			 * 已锁时回 +QNWLOCK: "common/5g",<pci>,<freq>,<scs>,<band>
			 *         或 +QNWLOCK: "common/4g",<freq>,<pci> */
			function parse(out, tag) {
				var re = new RegExp('"common/' + tag + '"\\s*,\\s*([^\\r\\n]*)');
				var m = re.exec(out || '');
				if (!m) return { locked: false, txt: '未知（命令无响应）' };
				var v = m[1].trim().replace(/\s*OK\s*$/, '');
				if (!v || /^0(\s*,\s*0)*$/.test(v)) return { locked: false, txt: '未锁定' };
				return { locked: true, txt: v };
			}
			var a = parse(rs[0] && rs[0].out, '5g');
			var b = parse(rs[1] && rs[1].out, '4g');

			cellNow.innerHTML = '';
			cellNow.appendChild(E('div', {}, [
				E('span', {}, '5G  '),
				E('code', { 'class': a.locked ? 'mm-bad' : 'mm-ok' }, a.txt)
			]));
			cellNow.appendChild(E('div', {}, [
				E('span', {}, '4G  '),
				E('code', { 'class': b.locked ? 'mm-bad' : 'mm-ok' }, b.txt)
			]));
			if (a.locked || b.locked) {
				cellNow.appendChild(E('div', { 'class': 'mm-hint', style: 'margin-top:4px' },
					'注意：本固件不支持用 ...",0 解除小区锁（+CME ERROR: 904）。' +
					'误锁后需要复位模组，或在 AT 终端执行 AT+QNWLOCK="save_ctrl",0,0 关闭持久化。'));
			}
		});
	}

	var pciIn = E('input', { 'class': 'cbi-input-text mm-in', placeholder: 'PCI（如 342）', value: net.pci || '' });
	var arfcnIn = E('input', { 'class': 'cbi-input-text mm-in', placeholder: 'ARFCN', value: net.arfcn || '' });

	function applyMode() {
		if (!modeSel) { U.toast('请先选择一个模式', 'warning'); return; }
		U.call.lock({ mode: modeSel }).then(function(r) {
			U.toast(r && r.ok ? '已切换优先模式' : ('失败：' + ((r && r.out) || '')), r && r.ok ? 'info' : 'error');
			setTimeout(refreshMode, 800);
		});
	}

	function applyPci() {
		var pci = pciIn.value.trim(), arfcn = arfcnIn.value.trim();
		if (!/^[0-9]+$/.test(pci) || !/^[0-9]+$/.test(arfcn)) {
			U.toast('PCI 与 ARFCN 必须是数字，且都要填', 'warning');
			return;
		}
		ui.showModal('确认锁定小区', [
			E('p', {}, '即将执行 AT+QNWLOCK="common/5g",' + pci + ',' + arfcn +
				',<scs>,<band>（scs 与 band 自动取当前服务小区）。锁定错误小区会导致无法上网。'),
			E('p', { 'class': 'mm-hint' }, '该固件不支持 AT+QNWLOCK="common/5g",0 解锁' +
				'（会回 +CME ERROR: 904）。误锁后请复位模组，或用 AT+QNWLOCK="save_ctrl",0,0 关闭持久化。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
				E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
					ui.hideModal();
					U.call.lock({ pci: pci, arfcn: arfcn }).then(function(r) {
						U.toast(r && r.ok ? '已下发小区锁定' : ('失败：' + ((r && r.out) || '')), r && r.ok ? 'info' : 'error');
						setTimeout(refreshCell, 800);
					});
				} }, '确认执行')
			])
		]);
	}

	refreshMode();
	refreshCell();
	setTimeout(refreshLock, 300);

	return U.card('锁频段 / 锁小区', 'AT+QNWPREFCFG / QNWLOCK', [
		E('div', { 'class': 'mm-warn' }, [
			E('span', {}, '\u26a0'),
			E('div', {}, '锁定后模组只能驻留所选频段或小区，选错会直接失联。')
		]),

		E('div', { 'class': 'mm-label' }, '当前锁定值'),
		curLock,

		E('div', { 'class': 'mm-sec' }, [
			E('div', { 'class': 'mm-sech' }, [
				E('b', {}, '5G NR 频段'),
				E('span', { 'class': 'mm-ct-sub' }, '共 ' + NR_BANDS.length + ' 个')
			]),
			nrG.chips,
			E('div', { 'class': 'mm-inrow' }, [
				nrG.tools,
				U.btn('应用 NR', 'pri', function() { confirmApply('nr'); })
			])
		]),

		E('div', { 'class': 'mm-sec' }, [
			E('div', { 'class': 'mm-sech' }, [
				E('b', {}, '4G LTE 频段'),
				E('span', { 'class': 'mm-ct-sub' }, '共 ' + LTE_BANDS.length + ' 个')
			]),
			lteG.chips,
			E('div', { 'class': 'mm-inrow' }, [
				lteG.tools,
				U.btn('应用 LTE', 'pri', function() { confirmApply('lte'); })
			])
		]),

		E('div', { 'class': 'mm-sec' }, [
			E('div', { 'class': 'mm-sech' }, [ E('b', {}, '优先模式'), modeNow ]),
			modeChips,
			E('div', { 'class': 'mm-inrow' }, [ U.btn('应用模式', '', applyMode) ])
		]),

		E('div', { 'class': 'mm-sec' }, [
			E('div', { 'class': 'mm-sech' }, [
				E('b', {}, '锁定物理小区'),
				E('span', { 'class': 'mm-ct-sub' }, '留空 = 不锁定')
			]),
			cellNow,
			E('div', { 'class': 'mm-inrow' }, [
				pciIn, arfcnIn,
				U.btn('用当前小区', '', function() {
					if (!net.pci) { U.toast('当前没有驻留小区', 'warning'); return; }
					pciIn.value = net.pci;
					arfcnIn.value = net.arfcn || '';
				}),
				U.btn('锁定', '', applyPci)
			])
		]),

		E('div', { 'class': 'mm-inrow', style: 'margin-top:12px' }, [
			U.btn('刷新当前值', '', refreshLock),
			U.btn('恢复全部频段', 'danger', function() {
				ui.showModal('恢复全部频段', [
					E('p', {}, '将把 NR / LTE 都恢复成「全部频段」，并清除小区锁定，模组会重新搜网。'),
					E('p', { 'class': 'mm-hint' }, '注意：不要用 AT+QNWPREFCFG="...",0 来解锁 —— ' +
						'本模组上 0 表示禁用该制式，会把 4G/5G 一起关掉。'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', 'click': ui.hideModal }, '取消'),
						E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() {
							ui.hideModal();
							U.call.unlock().then(function() {
								U.toast('已恢复全部频段', 'info');
								setTimeout(refreshLock, 1200);
							});
						} }, '确认')
					])
				]);
			})
		]),

		E('div', { 'class': 'mm-hint' }, [
			E('span', {}, '当前值直接来自 AT+QNWPREFCFG 读取；「全部频段」= 显式列出全部支持的频段，'),
			E('span', {}, '不是 0。')
		])
	]);
}

return view.extend({
	load: function() {
		U.loadCss();
		return U.call.status();
	},

	render: function(st) {
		U.detectTheme();
		S.st = st || {};

		return E('div', { 'class': 'mm' }, [
			/* 锁频段卡改成整行：NR 28 个 + LTE 31 个 chip，放在半栏里会拉成一条
			 * 竖长条，而且左边只有一张卡、右边很高，中间会空出一大块。 */
			buildLock(S.st),
			/* 邻区列表已移除：RM520N-GL 这版固件对 AT+QENG="neighbourcell"
			 * 只回 OK，不带任何 +QENG 数据行，留着就是一张永远空白的表。 */
			E('div', { style: 'margin-top:12px' }, [ buildCell(S.st) ])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
