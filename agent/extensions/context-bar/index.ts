import {
	FooterComponent,
	type ExtensionAPI,
	type ExtensionContext,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import { estimateWeights, renderContextBar, type ContextWeights } from "./bar.ts";

const REPAINT_KEY = "context-bar-refresh";

/**
 * 在 Pi 内置 footer 末尾追加一行 dsh-tui 风格的上下文进度条。
 *
 * 通过包装 FooterComponent.prototype.render 实现，不替换内置 footer，
 * 因此原有目录、git 分支、token 统计、上下文百分比、其他插件状态以及
 * codex-status 等对 footer 的装饰都会保留。
 */
export default function contextBar(pi: ExtensionAPI) {
	let enabled = true;
	let context: ExtensionContext | undefined;
	let restoreFooter: (() => void) | undefined;
	let cachedWeights:
		| { key: string; weights: ContextWeights }
		| undefined;

	function repaint() {
		context?.ui.setStatus(REPAINT_KEY, undefined);
	}

	function contextWeights(ctx: ExtensionContext): ContextWeights {
		const manager = ctx.sessionManager;
		let systemPrompt = "";
		try {
			systemPrompt = ctx.getSystemPrompt() ?? "";
		} catch {
			systemPrompt = "";
		}
		const sessionId = manager.getSessionId();
		const leafId = manager.getLeafId();
		const key = `${sessionId}:${leafId}:${systemPrompt.length}`;
		if (cachedWeights?.key === key) return cachedWeights.weights;

		let entries: readonly unknown[] = [];
		try {
			entries = manager.buildContextEntries();
		} catch {
			entries = [];
		}
		const weights = estimateWeights(systemPrompt, entries);
		cachedWeights = { key, weights };
		return weights;
	}

	function decorateFooter() {
		if (restoreFooter) return;
		const original = FooterComponent.prototype.render;
		const decorated = function (this: FooterComponent, width: number): string[] {
			const lines = original.call(this, width);
			const ctx = context;
			if (!enabled || !ctx || width < 1) return lines;
			const usage = ctx.getContextUsage();
			const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
			if (contextWindow <= 0) return lines;
			const theme: Theme = ctx.ui.theme;
			const line = renderContextBar({
				width,
				usedTokens: usage ? usage.tokens : null,
				contextWindow,
				weights: contextWeights(ctx),
				mode: theme.getColorMode(),
			});
			if (line) lines.push(line);
			return lines;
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
		if (enabled) decorateFooter();
	}

	function deactivate() {
		restoreFooter?.();
		restoreFooter = undefined;
		context = undefined;
		cachedWeights = undefined;
	}

	pi.on("session_start", (_event, ctx) => activate(ctx));
	pi.on("model_select", (_event, ctx) => {
		cachedWeights = undefined;
		activate(ctx);
		repaint();
	});
	pi.on("thinking_level_select", (_event, ctx) => {
		activate(ctx);
		repaint();
	});
	pi.on("message_end", (_event, ctx) => {
		activate(ctx);
	});
	pi.on("agent_start", (_event, ctx) => {
		activate(ctx);
	});
	pi.on("agent_settled", (_event, ctx) => {
		activate(ctx);
		repaint();
	});
	pi.on("session_compact", (_event, ctx) => {
		cachedWeights = undefined;
		activate(ctx);
		repaint();
	});
	pi.on("session_tree", (_event, ctx) => {
		cachedWeights = undefined;
		activate(ctx);
		repaint();
	});
	pi.on("session_shutdown", () => deactivate());

	pi.registerCommand("context-bar", {
		description: "开启/关闭 dsh-tui 风格上下文进度条（/context-bar [on|off]）",
		handler: async (args, ctx) => {
			if (!ctx.hasUI) return;
			const arg = args.trim().toLowerCase();
			if (arg === "on") enabled = true;
			else if (arg === "off") enabled = false;
			else enabled = !enabled;

			if (!context) activate(ctx);
			if (enabled) {
				decorateFooter();
			} else {
				restoreFooter?.();
				restoreFooter = undefined;
			}
			context = ctx;
			repaint();
			ctx.ui.notify(`上下文进度条：${enabled ? "已开启" : "已关闭"}`, "info");
		},
	});
}
