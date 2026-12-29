/**
 * Vim 输入模式扩展（仿照 dsh-tui 的 /vim）
 *
 * - `/vim` 在当前会话开关 vim 编辑模式（默认关闭，不持久化）
 * - 开启后输入框底部边框显示 ` INSERT ` / ` NORMAL ` 徽标
 * - INSERT 模式：正常输入，Esc 进入 NORMAL
 * - NORMAL 模式：支持 dsh-tui 的 vim 键位（移动、删除、撤销、进出 INSERT 等）
 *
 * 通过包装当前已安装的编辑器组件实现，可与 prompt-snippets 这类
 * 同样使用 setEditorComponent 的扩展共存。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	matchesKey,
	type EditorComponent,
	type EditorFactory,
	type EditorTheme,
	type KeybindingsManager,
	type TUI,
} from "@earendil-works/pi-tui";

const MAX_UNDO = 100;
const BRACKET_PASTE_START = "\x1b[200~";
const BRACKET_PASTE_END = "\x1b[201~";
// 输入文字左侧的固定宽度模式栏：蓝色底模式框（5 列）+ 1 列间隔。
const GUTTER_WIDTH = 6;
const CHIP_BLUE = "\x1b[44m\x1b[97m\x1b[1m";
const CHIP_RESET = "\x1b[0m";
const INSERT_CHIP = " INS ";
const NORMAL_CHIP = " NOR ";
const PENDING_CHIP = " NOR·";

// vim 开关状态持久化：默认保存在扩展目录下，测试可通过环境变量覆盖路径。
const EXTENSION_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_FILE = join(EXTENSION_DIR, "state.json");

function vimStateFile(): string {
	return process.env.PI_VIM_MODE_STATE_FILE || DEFAULT_STATE_FILE;
}

function loadVimEnabled(): boolean {
	try {
		const parsed = JSON.parse(readFileSync(vimStateFile(), "utf8")) as { enabled?: unknown };
		return parsed.enabled === true;
	} catch {
		return false;
	}
}

function saveVimEnabled(enabled: boolean): boolean {
	try {
		const file = vimStateFile();
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify({ enabled }, null, 2)}\n`, "utf8");
		return true;
	} catch {
		return false;
	}
}

type VimMode = "insert" | "normal";

interface VimState {
	enabled: boolean;
	mode: VimMode;
	pending: "d" | null;
}

interface RawState {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

interface Snapshot {
	lines: string[];
	line: number;
	col: number;
}

interface VimEditorLike {
	handleInput(data: string): void;
	render(width: number): string[];
	getText(): string;
	handleMouse?(event: Record<string, unknown>): unknown;
	borderColor?: (str: string) => string;
	onChange?: (text: string) => void;
	isShowingAutocomplete?(): boolean;
	state?: RawState;
	renderedVisibleLineCount?: number;
	preferredVisualCol?: unknown;
	snappedFromCursorCol?: unknown;
	lastAction?: unknown;
	__vimModeAttached?: boolean;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemeBoundaries(text: string): number[] {
	const bounds = [0];
	for (const part of segmenter.segment(text)) {
		const end = part.index + part.segment.length;
		if (end > bounds[bounds.length - 1]!) bounds.push(end);
	}
	return bounds;
}

function prevBoundary(text: string, col: number): number {
	let result = 0;
	for (const bound of graphemeBoundaries(text)) {
		if (bound < col) result = bound;
		else break;
	}
	return result;
}

function nextBoundary(text: string, col: number): number {
	for (const bound of graphemeBoundaries(text)) {
		if (bound > col) return bound;
	}
	return text.length;
}

function normalizeCol(text: string, col: number): number {
	const clamped = Math.max(0, Math.min(col, text.length));
	let result = 0;
	for (const bound of graphemeBoundaries(text)) {
		if (bound <= clamped) result = bound;
		else break;
	}
	return result;
}

function lineStartOffset(lines: string[], line: number): number {
	let offset = 0;
	for (let i = 0; i < line; i++) offset += (lines[i]?.length ?? 0) + 1;
	return offset;
}

function offsetToPosition(fullText: string, offset: number): { line: number; col: number } {
	const clamped = Math.max(0, Math.min(offset, fullText.length));
	const before = fullText.slice(0, clamped);
	const parts = before.split("\n");
	return { line: parts.length - 1, col: parts[parts.length - 1]!.length };
}

function isWhitespace(ch: string | undefined): boolean {
	return ch !== undefined && /\s/.test(ch);
}

function wordForwardOffset(text: string, offset: number): number {
	let i = offset;
	if (i < text.length && !isWhitespace(text[i])) {
		while (i < text.length && !isWhitespace(text[i])) i++;
	}
	while (i < text.length && isWhitespace(text[i])) i++;
	return i;
}

function wordBackwardOffset(text: string, offset: number): number {
	let i = offset;
	while (i > 0 && isWhitespace(text[i - 1])) i--;
	while (i > 0 && !isWhitespace(text[i - 1])) i--;
	return i;
}

function wordEndInLine(text: string, col: number): number {
	let i = col;
	while (i < text.length && !isWhitespace(text[i])) i++;
	return i;
}

function firstNonBlank(text: string): number {
	let i = 0;
	while (i < text.length && isWhitespace(text[i])) i++;
	return i;
}

function attachVim(component: EditorComponent, vimState: VimState): EditorComponent {
	const editor = component as unknown as VimEditorLike;
	if (
		!editor.state ||
		!Array.isArray(editor.state.lines) ||
		typeof editor.handleInput !== "function" ||
		typeof editor.render !== "function"
	) {
		return component;
	}
	if (editor.__vimModeAttached) return component;
	editor.__vimModeAttached = true;

	const originalHandleInput = editor.handleInput.bind(editor);
	const originalRender = editor.render.bind(editor);
	const originalHandleMouse =
		typeof editor.handleMouse === "function" ? editor.handleMouse.bind(editor) : undefined;
	const undoStack: Snapshot[] = [];
	let pasteOpen = false;

	const rawState = (): RawState => editor.state as RawState;

	const resetCursorInternals = (): void => {
		editor.preferredVisualCol = null;
		editor.snappedFromCursorCol = null;
		editor.lastAction = null;
	};

	const setCursor = (line: number, col: number): void => {
		const state = rawState();
		const targetLine = Math.max(0, Math.min(line, state.lines.length - 1));
		const text = state.lines[targetLine] ?? "";
		state.cursorLine = targetLine;
		state.cursorCol = normalizeCol(text, col);
		resetCursorInternals();
	};

	const setContent = (lines: string[], line: number, col: number): void => {
		const state = rawState();
		state.lines = lines.length > 0 ? lines : [""];
		const targetLine = Math.max(0, Math.min(line, state.lines.length - 1));
		const text = state.lines[targetLine] ?? "";
		state.cursorLine = targetLine;
		state.cursorCol = normalizeCol(text, col);
		resetCursorInternals();
		editor.onChange?.(editor.getText());
	};

	const pushUndo = (): void => {
		const state = rawState();
		if (undoStack.length >= MAX_UNDO) undoStack.shift();
		undoStack.push({ lines: [...state.lines], line: state.cursorLine, col: state.cursorCol });
	};

	const setCursorFromTextOffset = (fullText: string, offset: number): void => {
		const pos = offsetToPosition(fullText, offset);
		setCursor(pos.line, pos.col);
	};

	const handleNormalChar = (ch: string): void => {
		const state = rawState();
		const lines = state.lines;
		const line = state.cursorLine;
		const col = state.cursorCol;
		const text = lines[line] ?? "";
		const pending = vimState.pending;
		vimState.pending = null;

		if (pending === "d") {
			switch (ch) {
				case "d": {
					if (line < lines.length - 1) {
						pushUndo();
						setContent([...lines.slice(0, line), ...lines.slice(line + 1)], line, 0);
					} else if (text.length > 0) {
						pushUndo();
						const next = [...lines];
						next[line] = "";
						setContent(next, line, 0);
					}
					return;
				}
				case "$": {
					if (col < text.length) {
						pushUndo();
						const next = [...lines];
						next[line] = text.slice(0, col);
						setContent(next, line, col);
					}
					return;
				}
				case "0": {
					if (col > 0) {
						pushUndo();
						const next = [...lines];
						next[line] = text.slice(col);
						setContent(next, line, 0);
					}
					return;
				}
				case "^": {
					const start = firstNonBlank(text);
					if (col > start) {
						pushUndo();
						const next = [...lines];
						next[line] = text.slice(0, start) + text.slice(col);
						setContent(next, line, start);
					}
					return;
				}
				case "w": {
					const end = wordEndInLine(text, col);
					if (end > col) {
						pushUndo();
						const next = [...lines];
						next[line] = text.slice(0, col) + text.slice(end);
						setContent(next, line, col);
					}
					return;
				}
				default:
					return;
			}
		}

		switch (ch) {
			case "h": {
				const target = prevBoundary(text, col);
				if (target < col) setCursor(line, target);
				return;
			}
			case "l": {
				const target = nextBoundary(text, col);
				if (target > col) setCursor(line, target);
				return;
			}
			case "j": {
				if (line < lines.length - 1) {
					const nextText = lines[line + 1] ?? "";
					setCursor(line + 1, Math.min(col, nextText.length));
				}
				return;
			}
			case "k": {
				if (line > 0) {
					const prevText = lines[line - 1] ?? "";
					setCursor(line - 1, Math.min(col, prevText.length));
				}
				return;
			}
			case "0":
				setCursor(line, 0);
				return;
			case "^":
				setCursor(line, firstNonBlank(text));
				return;
			case "$":
				setCursor(line, text.length);
				return;
			case "w": {
				const fullText = lines.join("\n");
				const offset = lineStartOffset(lines, line) + col;
				setCursorFromTextOffset(fullText, wordForwardOffset(fullText, offset));
				return;
			}
			case "b": {
				const fullText = lines.join("\n");
				const offset = lineStartOffset(lines, line) + col;
				setCursorFromTextOffset(fullText, wordBackwardOffset(fullText, offset));
				return;
			}
			case "x": {
				if (col >= text.length) {
					if (col > 0) {
						const prev = prevBoundary(text, col);
						pushUndo();
						const next = [...lines];
						next[line] = text.slice(0, prev);
						setContent(next, line, prev);
					}
					return;
				}
				const nextCol = nextBoundary(text, col);
				if (nextCol <= col) return;
				pushUndo();
				const next = [...lines];
				next[line] = text.slice(0, col) + text.slice(nextCol);
				setContent(next, line, col);
				return;
			}
			case "X": {
				if (col > 0) {
					const prev = prevBoundary(text, col);
					pushUndo();
					const next = [...lines];
					next[line] = text.slice(0, prev) + text.slice(col);
					setContent(next, line, prev);
					return;
				}
				if (line > 0) {
					pushUndo();
					const prevText = lines[line - 1] ?? "";
					const next = [...lines.slice(0, line - 1), prevText + text, ...lines.slice(line + 1)];
					setContent(next, line - 1, prevText.length);
				}
				return;
			}
			case "d":
				vimState.pending = "d";
				return;
			case "u": {
				const snapshot = undoStack.pop();
				if (snapshot) setContent([...snapshot.lines], snapshot.line, snapshot.col);
				return;
			}
			case "i":
				vimState.mode = "insert";
				return;
			case "I":
				setCursor(line, firstNonBlank(text));
				vimState.mode = "insert";
				return;
			case "a": {
				if (col < text.length) setCursor(line, nextBoundary(text, col));
				vimState.mode = "insert";
				return;
			}
			case "A":
				setCursor(line, text.length);
				vimState.mode = "insert";
				return;
			case "o": {
				pushUndo();
				const next = [...lines];
				next.splice(line + 1, 0, "");
				setContent(next, line + 1, 0);
				vimState.mode = "insert";
				return;
			}
			case "O": {
				pushUndo();
				const next = [...lines];
				next.splice(line, 0, "");
				setContent(next, line, 0);
				vimState.mode = "insert";
				return;
			}
			case "/": {
				pushUndo();
				vimState.mode = "insert";
				originalHandleInput("/");
				return;
			}
			default:
				return;
		}
	};

	const gutterLabel = (): string => {
		const chip = vimState.mode === "normal" ? (vimState.pending ? PENDING_CHIP : NORMAL_CHIP) : INSERT_CHIP;
		return `${CHIP_BLUE}${chip}${CHIP_RESET} `;
	};

	const wrappedRender = (width: number): string[] => {
		const gutterWidth = GUTTER_WIDTH;
		if (!vimState.enabled || width <= gutterWidth + 8) return originalRender(width);
		// 预留左侧模式栏：按 width - gutterWidth 布局编辑器内容，再把模式栏放到文字左侧。
		const rendered = originalRender(width - gutterWidth);
		if (rendered.length === 0) return rendered;
		const visibleRows =
			typeof editor.renderedVisibleLineCount === "number" ? Math.max(0, editor.renderedVisibleLineCount) : 1;
		const bottomIndex = Math.min(1 + visibleRows, rendered.length - 1);
		const blankGutter = " ".repeat(gutterWidth);
		const borderSegment = editor.borderColor
			? editor.borderColor("─".repeat(gutterWidth))
			: "─".repeat(gutterWidth);
		return rendered.map((line, index) => {
			if (index === 0 || index === bottomIndex) return line + borderSegment;
			if (index > 0 && index < bottomIndex) {
				return (index === 1 ? gutterLabel() : blankGutter) + line;
			}
			// 自动补全列表位于底边框之后，也统一右移对齐。
			return blankGutter + line;
		});
	};

	const wrappedHandleInput = (data: string): void => {
		// 括起粘贴（bracketed paste）原样交给底层编辑器，避免被当成 vim 按键。
		if (pasteOpen) {
			if (data.includes(BRACKET_PASTE_END)) pasteOpen = false;
			originalHandleInput(data);
			return;
		}
		if (data.includes(BRACKET_PASTE_START)) {
			if (!data.includes(BRACKET_PASTE_END)) pasteOpen = true;
			originalHandleInput(data);
			return;
		}

		if (!vimState.enabled) {
			originalHandleInput(data);
			return;
		}

		if (vimState.mode === "insert") {
			if (matchesKey(data, "escape")) {
				if (editor.isShowingAutocomplete?.()) {
					// 先让 Pi 关掉自动补全菜单（例如 / 命令或 @ 文件菜单）。
					originalHandleInput(data);
				}
				vimState.mode = "normal";
				vimState.pending = null;
				return;
			}
			originalHandleInput(data);
			return;
		}

		// NORMAL 模式
		if (matchesKey(data, "escape")) {
			if (vimState.pending) {
				vimState.pending = null;
				return;
			}
			// 没有待决操作符时交还 Pi 默认处理（运行中可中断，空闲时可触发双击 Esc 动作）。
			originalHandleInput(data);
			return;
		}

		const firstCode = data.length > 0 ? (data.codePointAt(0) ?? 0) : 0;
		const printable = data.length > 0 && firstCode >= 32 && firstCode !== 0x7f && firstCode !== 0x1b;
		if (!printable) {
			originalHandleInput(data);
			return;
		}

		const chars = Array.from(data);
		for (let i = 0; i < chars.length; i++) {
			if (vimState.mode === "insert") {
				originalHandleInput(chars.slice(i).join(""));
				break;
			}
			handleNormalChar(chars[i]!);
		}
	};

	editor.handleInput = wrappedHandleInput;
	editor.render = wrappedRender;
	if (originalHandleMouse) {
		editor.handleMouse = (event: Record<string, unknown>) => {
			if (!vimState.enabled) return originalHandleMouse(event);
			const rawX = typeof event.x === "number" ? event.x : 0;
			const rawWidth = typeof event.width === "number" ? event.width : 0;
			return originalHandleMouse({
				...event,
				x: Math.max(0, rawX - GUTTER_WIDTH),
				width: Math.max(1, rawWidth - GUTTER_WIDTH),
			});
		};
	}
	return component;
}

export default function vimMode(pi: ExtensionAPI) {
	const vimState: VimState = { enabled: false, mode: "insert", pending: null };
	let activeTui: TUI | undefined;
	let editorInstalled = false;

	const repaint = (): void => {
		activeTui?.requestRender();
	};

	pi.registerCommand("vim", {
		description: "切换 vim 输入模式（持久化；/vim [on|off|status]）",
		handler: async (args, ctx) => {
			const action = (args ?? "").trim().toLowerCase();
			let changed = false;
			if (action === "" || action === "toggle") {
				vimState.enabled = !vimState.enabled;
				vimState.mode = "insert";
				vimState.pending = null;
				changed = true;
			} else if (action === "on") {
				if (!vimState.enabled) {
					vimState.enabled = true;
					vimState.mode = "insert";
					vimState.pending = null;
					changed = true;
				}
			} else if (action === "off") {
				vimState.enabled = false;
				vimState.mode = "insert";
				vimState.pending = null;
				changed = true;
			} else if (action !== "status") {
				ctx.ui.notify("用法：/vim [on|off|status]", "warning");
				return;
			}
			if (changed && !saveVimEnabled(vimState.enabled)) {
				ctx.ui.notify("vim 输入模式状态保存失败", "warning");
			}
			if (!vimState.enabled) {
				ctx.ui.notify("vim 输入模式：关闭", "info");
			} else {
				const modeLabel = vimState.mode === "normal" ? "NORMAL" : "INSERT";
				ctx.ui.notify(`vim 输入模式：开启（当前 ${modeLabel}，Esc 进入 NORMAL）`, "info");
			}
			repaint();
		},
	});

	pi.on("session_start", (_event, ctx) => {
		// 从持久化状态恢复开关（新会话从 INSERT 开始，方便直接输入）。
		vimState.enabled = loadVimEnabled();
		vimState.mode = "insert";
		vimState.pending = null;
		if (editorInstalled) return;
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		editorInstalled = true;
		const previousFactory: EditorFactory | undefined = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager) => {
			const component = previousFactory
				? previousFactory(tui, theme, keybindings)
				: new CustomEditor(tui, theme, keybindings);
			activeTui = tui;
			return attachVim(component, vimState);
		});
	});
}
