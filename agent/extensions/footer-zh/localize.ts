/**
 * footer-zh：把 Pi 底部状态栏的英文缩写/状态文本转成中文。
 *
 * 只做字符串替换，不改变原有 ANSI 颜色和数值格式；
 * 宽度调整由 index.ts 在包装 render 时处理。
 */

const KEY_ZH: Record<string, string> = {
	memory: "记忆",
	history: "历史",
	user: "用户",
	failure: "失败",
	project: "项目",
	"manual import": "手动导入",
};

const PHASE_ZH: Record<string, string> = {
	discovering: "发现",
	indexing: "索引",
	consolidating: "整理",
	paused: "暂停",
	failed: "失败",
	complete: "完成",
	recovering: "恢复",
	idle: "空闲",
};

const REASON_ZH: Record<string, string> = {
	deadline: "超时",
	provider: "供应商",
	storage: "存储",
	cancelled: "已取消",
	invalid: "无效",
	unknown: "未知",
	"no progress": "无进展",
};

/** 翻译 footer 统计行：↑输入 ↓输出 R缓存读 W缓存写 CH缓存命中 $费用 上下文/窗口 (auto)。 */
export function localizeFooterLine(line: string): string {
	let out = line;
	out = out.replace(/↑(\d+(?:\.\d+)?[kKmM]?)/g, (_, n: string) => `输入${n}`);
	out = out.replace(/↓(\d+(?:\.\d+)?[kKmM]?)/g, (_, n: string) => `输出${n}`);
	out = out.replace(/(?<![A-Za-z])R(\d+(?:\.\d+)?[kKmM]?)/g, (_, n: string) => `缓存读${n}`);
	out = out.replace(/(?<![A-Za-z])W(\d+(?:\.\d+)?[kKmM]?)/g, (_, n: string) => `缓存写${n}`);
	out = out.replace(/CH(\d+(?:\.\d+)?%)/g, (_, n: string) => `缓存命中${n}`);
	out = out.replace(/\$(\d+(?:\.\d+)?)/g, (_, n: string) => `费用$${n}`);
	out = out.replace(/\(sub\)/g, "（订阅）");
	out = out.replace(/\(payg\)/g, "（按量）");
	out = out.replace(
		/(\d+(?:\.\d+)?%|\?)\/(\d+(?:\.\d+)?[kKmM]?)( \(auto\))?/g,
		(_, pct: string, win: string, auto?: string) => `上下文${pct}/${win}${auto ? "（自动）" : ""}`,
	);
	return out;
}

/** 翻译扩展状态行：记忆维护、pi-lens 的 LSP 状态。 */
export function localizeStatusLine(line: string): string {
	let out = line;
	out = out.replace(/Maintenance: /g, "维护：");
	out = out.replace(
		/\b(memory|history|user|failure|project|manual import) (discovering|indexing|consolidating|paused|failed|complete|recovering|idle)\b/g,
		(_, key: string, phase: string) => `${KEY_ZH[key] ?? key}${PHASE_ZH[phase] ?? phase}`,
	);
	out = out.replace(/partial coverage/g, "部分覆盖");
	out = out.replace(
		/reason: (deadline|provider|storage|cancelled|invalid|unknown|no progress)/g,
		(_, reason: string) => `原因：${REASON_ZH[reason] ?? reason}`,
	);
	out = out.replace(/LSP Inactive\b/g, "LSP 未激活");
	out = out.replace(/LSP Active: /g, "LSP 已激活：");
	out = out.replace(/LSP Failed: /g, "LSP 启动失败：");
	return out;
}
