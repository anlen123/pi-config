import {
	FooterComponent,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { localizeFooterLine, localizeStatusLine } from "./localize.ts";

const REPAINT_KEY = "footer-zh-refresh";

/** 把统计行拆成「左侧统计」和「右侧空白+模型」；首个连续 2+ 空格就是对齐留白。 */
function splitStats(line: string): { stats: string; rest: string } {
	const match = / {2,}/.exec(line);
	if (!match || match.index === undefined) return { stats: line, rest: "" };
	return { stats: line.slice(0, match.index), rest: line.slice(match.index) };
}

/**
 * 中文化一行统计文本，并在变长后压缩对齐空白，尽量保持右侧模型名贴边。
 * 空间不够时再按终端宽度截断，避免折行。
 */
function localizeStatsLine(line: string, width: number): string {
	const { stats, rest } = splitStats(line);
	if (!rest) {
		const localized = localizeFooterLine(line);
		return visibleWidth(localized) > width ? truncateToWidth(localized, width, "…") : localized;
	}

	const localizedStats = localizeFooterLine(stats);
	const delta = visibleWidth(localizedStats) - visibleWidth(stats);
	let nextRest = rest;
	if (delta > 0) {
		const padding = /^( {2,})/.exec(nextRest);
		if (padding) {
			const keep = Math.max(1, padding[1].length - delta);
			nextRest = " ".repeat(keep) + nextRest.slice(padding[1].length);
		}
	}
	const result = localizedStats + nextRest;
	return visibleWidth(result) > width ? truncateToWidth(result, width, "…") : result;
}

function localizeRenderedLine(line: string, index: number, width: number): string {
	if (index === 1) return localizeStatsLine(line, width);
	if (index >= 2) {
		const localized = localizeStatusLine(line);
		return visibleWidth(localized) > width ? truncateToWidth(localized, width, "…") : localized;
	}
	return line;
}

export default function footerZh(pi: ExtensionAPI) {
	let context: ExtensionContext | undefined;
	let restoreFooter: (() => void) | undefined;

	function repaint() {
		try {
			context?.ui.setStatus(REPAINT_KEY, undefined);
		} catch {
			// 忽略 UI 已关闭等场景
		}
	}

	function decorateFooter() {
		if (restoreFooter) return;
		const original = FooterComponent.prototype.render;
		const decorated = function (this: FooterComponent, width: number): string[] {
			const lines = original.call(this, width);
			if (!context || width < 1) return lines;
			return lines.map((line, index) => localizeRenderedLine(line, index, width));
		};
		FooterComponent.prototype.render = decorated;
		restoreFooter = () => {
			// 不覆盖其他扩展随后安装的装饰器。
			if (FooterComponent.prototype.render === decorated) {
				FooterComponent.prototype.render = original;
			}
			restoreFooter = undefined;
		};
	}

	function activate(ctx: ExtensionContext) {
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		context = ctx;
		decorateFooter();
	}

	function deactivate() {
		restoreFooter?.();
		restoreFooter = undefined;
		context = undefined;
	}

	pi.on("session_start", (_event, ctx) => {
		activate(ctx);
		repaint();
	});
	pi.on("model_select", (_event, ctx) => {
		activate(ctx);
		repaint();
	});
	pi.on("message_end", (_event, ctx) => activate(ctx));
	pi.on("agent_settled", (_event, ctx) => {
		activate(ctx);
		repaint();
	});
	pi.on("session_shutdown", () => deactivate());
}
