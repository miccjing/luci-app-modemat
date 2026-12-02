/* luci-app-modemat - shared helpers
 *
 * 只做四件事：注入样式、格式化数值、构件工厂、ubus 方法声明。
 * 所有页面都从这里取，避免四份重复代码。
 */
'use strict';
'require baseclass';
'require rpc';
'require ui';

var CSS_VER = '2026.11.19-r7';

function loadCss() {
	if (document.getElementById('modemat-css'))
		return;

	var link = document.createElement('link');
	link.id = 'modemat-css';
	link.rel = 'stylesheet';
	link.type = 'text/css';
	link.href = L.resource('modemat/style.css') + '?v=' + CSS_VER;
	document.head.appendChild(link);
}

/* ---------------------------------------------------------------- 格式化 */

function num(v) {
	var n = parseFloat(v);
	return isNaN(n) ? null : n;
}

function fmtBytes(b) {
	var n = num(b);
	if (n === null || n < 0) return '--';
	var u = [ 'B', 'KB', 'MB', 'GB', 'TB' ], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return (i === 0 ? n.toFixed(0) : n.toFixed(n < 10 ? 2 : 1)) + ' ' + u[i];
}

function fmtSpeed(bytesPerSec) {
	var n = num(bytesPerSec);
	if (n === null || n <= 0) return '0';
	var bits = n * 8;
	if (bits >= 1000000) return (bits / 1000000).toFixed(1);
	if (bits >= 1000) return (bits / 1000).toFixed(0);
	return bits.toFixed(0);
}

function speedUnit(bytesPerSec) {
	var n = num(bytesPerSec);
	if (n === null || n <= 0) return 'bps';
	return (n * 8 >= 1000000) ? 'Mbps' : (n * 8 >= 1000 ? 'Kbps' : 'bps');
}

function fmtUptime(sec) {
	var n = parseInt(sec, 10);
	if (isNaN(n) || n <= 0) return '--';
	var d = Math.floor(n / 86400), h = Math.floor(n % 86400 / 3600),
	    m = Math.floor(n % 3600 / 60), s = n % 60;
	function p(x) { return (x < 10 ? '0' : '') + x; }
	if (d > 0) return d + 'd ' + p(h) + ':' + p(m);
	return p(h) + ':' + p(m) + ':' + p(s);
}

function fmtDur(sec) {
	var n = parseInt(sec, 10);
	if (isNaN(n) || n <= 0) return '--';
	var h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60);
	if (h > 0) return h + ' 小时 ' + m + ' 分';
	return m + ' 分';
}

function v(obj, key, dflt) {
	var x = obj && obj[key];
	if (x === undefined || x === null || x === '') return (dflt !== undefined ? dflt : '--');
	return x;
}

/* ---------------------------------------------------------------- 信号 */

function sigInfo(rsrp) {
	var n = num(rsrp);
	if (n === null) return { text: '未知', cls: 'unknown', ratio: 0 };
	var ratio = (n + 140) / 96;
	ratio = Math.max(0, Math.min(1, ratio));
	if (n >= -80) return { text: '信号优', cls: 'good', ratio: ratio };
	if (n >= -95) return { text: '信号良', cls: 'ok', ratio: ratio };
	if (n >= -105) return { text: '信号中', cls: 'warn', ratio: ratio };
	return { text: '信号弱', cls: 'bad', ratio: ratio };
}

function antCls(v) {
	var n = num(v);
	if (n === null || n <= -200) return 'off';
	if (n >= -85) return 'good';
	if (n >= -100) return 'mid';
	return 'bad';
}

/* ---------------------------------------------------------------- 构件 */

function card(title, subtitle, children, cls) {
	return E('div', { 'class': 'cbi-section-node mm-card' + (cls ? ' ' + cls : '') }, [
		E('h3', { 'class': 'mm-ctitle' }, [
			E('i', {}),
			E('span', {}, title),
			subtitle ? E('span', { 'class': 'mm-ct-sub' }, subtitle) : ''
		]),
		E('div', { 'class': 'mm-cbody' }, children)
	]);
}

function kv(label, value, cls) {
	var v = (value && value.nodeType) ? value : E('b', {}, value);
	return E('div', { 'class': 'mm-kv' + (cls ? ' ' + cls : '') }, [
		E('span', {}, label),
		v
	]);
}

function tag(text, cls) {
	return E('span', { 'class': 'mm-tag' + (cls ? ' ' + cls : '') }, text);
}

function table(headers, rows, cls) {
	var thead = E('thead', {}, [ E('tr', { 'class': 'tr table-titles' }, headers.map(function(h) {
		return E('th', { 'class': 'th', scope: 'col' }, h);
	})) ]);
	var tbody = E('tbody', {}, rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, r.map(function(c, i) {
			return E('td', { 'class': i === 0 ? 'td' : 'td mm-m', 'data-title': headers[i] }, c);
		}));
	}));
	if (!rows.length)
		tbody = E('tbody', {}, [ E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td mm-empty', colspan: headers.length }, '暂无数据')
		]) ]);

	return E('div', { 'class': 'mm-tablewrap' + (cls ? ' ' + cls : '') }, [
		E('table', { 'class': 'table' }, [ thead, tbody ])
	]);
}

function btn(text, cls, onclick) {
	return E('button', {
		'class': 'mm-btn cbi-button cbi-button-' + (cls === 'pri' ? 'apply' : cls === 'danger' ? 'negative' : 'neutral'),
		'click': onclick,
		'type': 'button'
	}, text);
}

/* ---------------------------------------------------------------- 主题 */

function detectTheme() {
	var root = document.documentElement;
	var theme = root.getAttribute('data-darkmode');
	if (theme === 'true' || theme === 'false') {
		root.classList.remove('mm-theme-dark');
		return theme === 'true';
	}

	var bg = '';
	try { bg = getComputedStyle(document.body).backgroundColor || ''; } catch (e) {}
	var m = bg.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
	var opaque = m && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(bg);
	var lum = 255;
	if (opaque)
		lum = 0.2126 * parseInt(m[1], 10) + 0.7152 * parseInt(m[2], 10) + 0.0722 * parseInt(m[3], 10);

	var dark = document.body.classList.contains('dark') || root.classList.contains('dark')
		|| (opaque ? lum < 140 : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches));

	root.classList.toggle('mm-theme-dark', dark);
	return dark;
}

/* ---------------------------------------------------------------- RPC */

/* 后端输出的就是 ubus reply 的根对象，不需要任何拆包。
 * 这里保留一层兜底：万一装了旧版后端（多包了一层 {"result":...}），
 * 页面也只是少拆一层，而不是整屏 "--"。 */
function unwrap(r) {
	if (r && typeof(r) === 'object' && r.result && typeof(r.result) === 'object')
		return r.result;
	return r;
}

function decl(method, params) {
	var invoke = rpc.declare({object: 'modemat', method: method, params: params, reject: true});
	return function() {
		return invoke.apply(null, arguments).then(unwrap);
	};
}

/* status 是四个页面 load() 的返回值。视图切换时 LuCI 会等这个 Promise，
 * 一旦它 reject（切页打断 / AT 口忙超时），LuCI 就把未捕获异常弹成红色横幅。
 * 这里直接兜住：失败时给一个结构完整的空状态，页面正常渲染成一屏 "--"，
 * 下一个轮询周期会自然填上。用户不会看到任何错误提示。 */
var EMPTY_STATUS = {
	at: {}, modem: {}, sim: {}, net: {}, sig: {}, ca: [], wan: {}, ts: 0
};

function statusSafe() {
	return quiet(decl('status')()).then(function(st) {
		return st || EMPTY_STATUS;
	});
}

/* 自动刷新（轮询、页面加载后的补拉）用的失败兜底。
 *
 * 为什么必须要：快速在两个页面间切换时，旧视图在途的 RPC 会被 LuCI 取消，
 * 或者两个视图同时抢 AT 口导致其中一个超时。这些请求 reject 后如果没人接，
 * LuCI 会把未捕获异常弹成红色横幅 —— 用户其实什么都没做错。
 * 自动刷新的失败本就该是静默的：页面显示 --，等下个周期自然恢复。
 * 只有用户主动点按钮的操作才需要把错误冒泡成 toast。 */
function quiet(p) {
	return p.then(function(v) { return v; }, function() { return null; });
}

/* AT 口在同一时刻只能有一个请求。flock 虽然在服务端已经串行化了，但那是
 * "抢锁等 3 秒，抢不到就失败"；前端排队能让请求有序通过，彻底避免快速切页
 * 时 radio/overview/console 三处同时打 AT 口造成的超时和 RPC 报错。 */
var atChain = Promise.resolve();

function atSerial(cmd) {
	var p = atChain.then(function() {
		return decl('at', [ 'cmd' ])(cmd);
	});
	atChain = p.then(function() {}, function() {});
	return p;
}

var call = {
	status: statusSafe,
	signal: decl('signal'),
	at: atSerial,
	redial: decl('redial'),
	hangup: decl('hangup'),
	dialState: decl('dial_state'),
	autoDial: decl('auto_dial', [ 'enabled' ]),
	sim: decl('sim', [ 'slot' ]),
	lock: function(o) {
		return decl('lock', [ 'band', 'pci', 'arfcn', 'mode' ])(
			o.band || '', o.pci || '', o.arfcn || '', o.mode || '');
	},
	unlock: decl('unlock'),
	ports: decl('ports'),
	portset: function(o) {
		return decl('portset', [ 'what', 'value' ])(o.what || '', o.value || '');
	},
	bands: function(o) {
		return decl('bands', [ 'nr', 'lte' ])(o.nr || '', o.lte || '');
	},
	imei: decl('imei', [ 'imei' ]),
	cfg: function(o) {
		return decl('cfg', [ 'apn', 'pdptype', 'metric' ])(
			o.apn || '', o.pdptype || '', o.metric || '');
	},
	diag: decl('diag')
};

/* ---------------------------------------------------------------- 事件 */

function toast(msg, kind) {
	ui.addNotification(null, E('p', {}, msg), kind === 'error' ? 'danger' : kind);
}

return baseclass.extend({
	loadCss: loadCss,
	num: num,
	fmtBytes: fmtBytes,
	fmtSpeed: fmtSpeed,
	speedUnit: speedUnit,
	fmtUptime: fmtUptime,
	fmtDur: fmtDur,
	v: v,
	sigInfo: sigInfo,
	antCls: antCls,
	card: card,
	kv: kv,
	tag: tag,
	table: table,
	btn: btn,
	detectTheme: detectTheme,
	call: call,
	quiet: quiet,
	toast: toast
});
