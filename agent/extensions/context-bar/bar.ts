/**
 * dsh-tui 风格的上下文进度条纯函数实现。
 *
 * 整行宽度按「已用 / 上下文窗口」切分：左侧是按内容类型分段的蓝色填充，
 * 右侧剩余部分使用深色底并在最右端右对齐显示 `106k/500k 21.3%`。
 * 占用率达到 80% / 95% 时读数变为琥珀色 / 红色（与 dsh-tui 的阈值一致）。
 */
export type TerminalColorMode = "256color" | "truecolor";

export interface ContextWeights {
	system: number;
	prompt: number;
	assistant: number;
	thinking: number;
	tools: number;
}

export interface RenderContextBarOptions {
	/** 进度条总列数（终端宽度） */
	width: number;
	/** 当前上下文 token 数；未知（例如刚压缩完）时为 null */
	usedTokens: number | null;
	/** 模型上下文窗口大小 */
	contextWindow: number;
	/** 各内容类型的相对权重（通常由字符数估算） */
	weights: ContextWeights;
	/** 终端颜色模式，来自 pi theme.getColorMode() */
	mode: TerminalColorMode;
	freeFill?: string;
	freeText?: string;
}

export interface SegmentSpec {
	key: keyof ContextWeights;
	color: string;
}

/** 与 dsh-tui 默认（深色）一致的进度条分段色，从深到浅。 */
export const SEGMENTS: readonly SegmentSpec[] = Object.freeze([
	{ key: "system", color: "#22305F" },
	{ key: "prompt", color: "#2B3D78" },
	{ key: "assistant", color: "#344A92" },
	{ key: "thinking", color: "#4D6BFE" },
	{ key: "tools", color: "#5A7CFF" },
]);

/** 截图中的未占用区域底色与读数文字颜色。 */
export const FREE_FILL = "#2E3440";
export const FREE_TEXT = "#8D95A6";
/** 与 dsh-tui 一致的占用率预警色。 */
export const WARNING_TEXT = "#CA8A04";
export const ERROR_TEXT = "#FF6B80";

export const PRESSURE_WARN = 80;
export const PRESSURE_DANGER = 95;

const RESET = "\x1b[0m";
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** 去掉 ANSI 控制序列后统计可见列数（本模块内容均为 ASCII / 全角以外字符）。 */
export function plainWidth(text: string): number {
	return Array.from(text.replace(ANSI_RE, "")).length;
}

function rgbFromHex(hex: string): [number, number, number] {
	const value = hex.replace("#", "");
	const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
	const parsed = Number.parseInt(full, 16);
	return [(parsed >> 16) & 0xff, (parsed >> 8) & 0xff, parsed & 0xff];
}

/** 简化版 xterm 256 色近似；truecolor 终端始终走 24-bit 输出。 */
function rgbTo256(r: number, g: number, b: number): number {
	if (r === g && g === b) {
		if (r < 8) return 16;
		if (r > 248) return 231;
		return Math.round(((r - 8) / 247) * 24) + 232;
	}
	const [qr, qg, qb] = [r, g, b].map((value) => Math.round((value / 255) * 5));
	return 16 + 36 * qr + 6 * qg + qb;
}

function backgroundAnsi(hex: string, mode: TerminalColorMode): string {
	const [r, g, b] = rgbFromHex(hex);
	if (mode === "truecolor") return `\x1b[48;2;${r};${g};${b}m`;
	return `\x1b[48;5;${rgbTo256(r, g, b)}m`;
}

function foregroundAnsi(hex: string, mode: TerminalColorMode): string {
	const [r, g, b] = rgbFromHex(hex);
	if (mode === "truecolor") return `\x1b[38;2;${r};${g};${b}m`;
	return `\x1b[38;5;${rgbTo256(r, g, b)}m`;
}

/** 与 dsh-tui formatTokens / pi footer 相同的紧凑 token 格式。 */
export function formatTokens(count: number): string {
	const value = Math.max(0, Math.round(count));
	if (value < 1e3) return String(value);
	if (value < 1e4) return `${(value / 1e3).toFixed(1)}k`;
	if (value < 1e6) return `${Math.round(value / 1e3)}k`;
	if (value < 1e7) return `${(value / 1e6).toFixed(1)}M`;
	return `${Math.round(value / 1e6)}M`;
}

/** 按最大余数法精确分配整数列数，保证总和等于 columns。 */
export function allocateProportionally(values: readonly number[], columns: number): number[] {
	if (columns <= 0) return values.map(() => 0);
	const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
	if (total <= 0) return values.map(() => 0);
	const rawColumns = values.map((value) => (Math.max(0, value) / total) * columns);
	const allocated = rawColumns.map((value) => Math.floor(value));
	let remaining = columns - allocated.reduce((sum, value) => sum + value, 0);
	const remainders = rawColumns
		.map((value, index) => ({ index, remainder: value - Math.floor(value) }))
		.sort((left, right) => right.remainder - left.remainder);
	for (const slot of remainders) {
		if (remaining <= 0) break;
		allocated[slot.index] = (allocated[slot.index] ?? 0) + 1;
		remaining--;
	}
	return allocated;
}

function allocateUsedColumns(weights: ContextWeights, usedWidth: number): Array<{ color: string; width: number }> {
	if (usedWidth <= 0) return [];
	const values = SEGMENTS.map((segment) => Math.max(0, weights[segment.key] ?? 0));
	const total = values.reduce((sum, value) => sum + value, 0);
	if (total <= 0) {
		// 无法拆分内容类型时退回单一填充色（dsh-tui 使用 assistant 色）。
		return [{ color: SEGMENTS[2].color, width: usedWidth }];
	}
	const visibleIndexes = values.map((value, index) => (value > 0 ? index : -1)).filter((index) => index >= 0);
	let columns: number[];
	if (visibleIndexes.length >= usedWidth) {
		columns = allocateProportionally(values, usedWidth);
	} else {
		// 每个出现过的分段至少占用 1 列，其余按权重分配。
		const remaining = allocateProportionally(values, usedWidth - visibleIndexes.length);
		columns = remaining;
		for (const index of visibleIndexes) columns[index] = (columns[index] ?? 0) + 1;
	}
	return SEGMENTS.map((segment, index) => ({ color: segment.color, width: columns[index] ?? 0 })).filter(
		(segment) => segment.width > 0,
	);
}

/** 根据占用率与内容权重计算进度条分段列数。 */
export function contextBarColumns(
	width: number,
	usedTokens: number | null,
	contextWindow: number,
	weights: ContextWeights,
): { usedWidth: number; freeWidth: number; segments: Array<{ color: string; width: number }> } {
	const columns = Math.max(0, Math.floor(width));
	const ratio =
		contextWindow > 0 && usedTokens !== null ? Math.min(1, Math.max(0, usedTokens / contextWindow)) : 0;
	const usedWidth = Math.round(columns * ratio);
	return {
		usedWidth,
		freeWidth: columns - usedWidth,
		segments: allocateUsedColumns(weights, usedWidth),
	};
}

function pressureColor(usedTokens: number | null, contextWindow: number, freeText: string): string {
	if (usedTokens === null || contextWindow <= 0) return freeText;
	const percent = (usedTokens / contextWindow) * 100;
	if (percent >= PRESSURE_DANGER) return ERROR_TEXT;
	if (percent >= PRESSURE_WARN) return WARNING_TEXT;
	return freeText;
}

function readoutCandidates(usedTokens: number | null, contextWindow: number): string[] {
	if (contextWindow <= 0) return [];
	if (usedTokens === null) {
		return [`?/${formatTokens(contextWindow)} ?`, "?"];
	}
	const percent = `${((usedTokens / contextWindow) * 100).toFixed(1)}%`;
	return [`${formatTokens(usedTokens)}/${formatTokens(contextWindow)} ${percent}`, percent];
}

/** 渲染整行上下文进度条；宽度或窗口无效时返回空串。 */
export function renderContextBar(options: RenderContextBarOptions): string {
	const { width, usedTokens, contextWindow, weights, mode } = options;
	if (width <= 0) return "";
	const freeFill = options.freeFill ?? FREE_FILL;
	const freeText = options.freeText ?? FREE_TEXT;
	const { usedWidth, freeWidth, segments } = contextBarColumns(width, usedTokens, contextWindow, weights);

	let out = "";
	for (const segment of segments) {
		out += `${backgroundAnsi(segment.color, mode)}${" ".repeat(segment.width)}${RESET}`;
	}

	if (freeWidth > 0) {
		const bg = backgroundAnsi(freeFill, mode);
		const fg = foregroundAnsi(pressureColor(usedTokens, contextWindow, freeText), mode);
		let text = "";
		for (const candidate of readoutCandidates(usedTokens, contextWindow)) {
			if (plainWidth(candidate) <= freeWidth) {
				text = candidate;
				break;
			}
		}
		const pad = freeWidth - plainWidth(text);
		out += `${bg}${fg}${" ".repeat(pad)}${text}${RESET}`;
	}

	return out;
}

function contentLength(content: unknown): number {
	if (typeof content === "string") return content.length;
	if (!Array.isArray(content)) return 0;
	let length = 0;
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const item = block as Record<string, unknown>;
		if (item.type === "text" && typeof item.text === "string") length += item.text.length;
		else if (item.type === "thinking" && typeof item.thinking === "string") length += item.thinking.length;
		else if (item.type === "toolCall") {
			length += typeof item.name === "string" ? item.name.length : 0;
			try {
				length += JSON.stringify(item.arguments ?? {}).length;
			} catch {
				length += 0;
			}
		} else if (item.type === "image") {
			// 图片按约 1000 token 估算，与字符权重同一量级。
			length += 4000;
		}
	}
	return length;
}

function assistantWeights(content: unknown, weights: ContextWeights): void {
	if (typeof content === "string") {
		weights.assistant += content.length;
		return;
	}
	if (!Array.isArray(content)) return;
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const item = block as Record<string, unknown>;
		if (item.type === "thinking") {
			weights.thinking += typeof item.thinking === "string" ? item.thinking.length : 0;
		} else if (item.type === "toolCall") {
			weights.tools += typeof item.name === "string" ? item.name.length : 0;
			try {
				weights.tools += JSON.stringify(item.arguments ?? {}).length;
			} catch {
				weights.tools += 0;
			}
		} else if (item.type === "text") {
			weights.assistant += typeof item.text === "string" ? item.text.length : 0;
		} else if (item.type === "image") {
			weights.assistant += 4000;
		}
	}
}

/**
 * 用字符数估算上下文里各内容类型的相对权重。
 * 仅用于把总占用 token 按比例拆分成分段宽度，绝对精度要求不高。
 */
export function estimateWeights(systemPrompt: string, entries: readonly unknown[]): ContextWeights {
	const weights: ContextWeights = {
		system: Math.max(0, String(systemPrompt ?? "").length),
		prompt: 0,
		assistant: 0,
		thinking: 0,
		tools: 0,
	};

	for (const rawEntry of entries) {
		if (!rawEntry || typeof rawEntry !== "object") continue;
		const entry = rawEntry as Record<string, unknown>;
		if (entry.type === "message" && entry.message && typeof entry.message === "object") {
			const message = entry.message as Record<string, unknown>;
			switch (message.role) {
				case "user":
					weights.prompt += contentLength(message.content);
					break;
				case "assistant":
					assistantWeights(message.content, weights);
					break;
				case "toolResult":
					weights.tools += contentLength(message.content);
					break;
				case "system":
					weights.system += contentLength(message.content);
					break;
				case "bashExecution": {
					weights.tools +=
						(typeof message.command === "string" ? message.command.length : 0) +
						(typeof message.output === "string" ? message.output.length : 0);
					break;
				}
				default:
					weights.prompt += contentLength(message.content);
					break;
			}
		} else if ((entry.type === "compaction" || entry.type === "branch_summary") && typeof entry.summary === "string") {
			weights.prompt += entry.summary.length;
		}
	}

	return weights;
}
