import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import {
	allocateProportionally,
	contextBarColumns,
	ERROR_TEXT,
	estimateWeights,
	formatTokens,
	PRESSURE_DANGER,
	PRESSURE_WARN,
	renderContextBar,
	SEGMENTS,
	WARNING_TEXT,
} from "./bar.ts";

const extensionDir = dirname(fileURLToPath(import.meta.url));
const piDir =
	process.env.PI_PACKAGE_DIR ||
	join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
const host = await import(pathToFileURL(join(piDir, "dist/index.js")).href);
const { loadExtensions } = await import(pathToFileURL(join(piDir, "dist/core/extensions/loader.js")).href);
const { VIRTUAL_MODULES } = await import(pathToFileURL(join(piDir, "dist/core/extensions/virtual-modules.js")).href);
const { visibleWidth } = VIRTUAL_MODULES["@earendil-works/pi-tui"];
const { FooterComponent } = host;
const themeModule = await import(pathToFileURL(join(piDir, "dist/modes/interactive/theme/theme.js")).href);
themeModule.initTheme("dark", false);
const theme = themeModule.theme;
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

const weights = (partial = {}) => ({
	system: 0,
	prompt: 0,
	assistant: 0,
	thinking: 0,
	tools: 0,
	...partial,
});

test("formatTokens 与 dsh-tui / pi footer 格式一致", () => {
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1000), "1.0k");
	assert.equal(formatTokens(106300), "106k");
	assert.equal(formatTokens(500000), "500k");
	assert.equal(formatTokens(1500000), "1.5M");
	assert.equal(formatTokens(12000000), "12M");
});

test("allocateProportionally 精确分配总列数", () => {
	for (const values of [
		[1, 1, 5, 1, 24],
		[3, 0, 7],
		[1, 1, 1],
	]) {
		for (const columns of [0, 1, 7, 32, 151]) {
			const allocated = allocateProportionally(values, columns);
			assert.equal(
				allocated.reduce((sum, value) => sum + value, 0),
				columns,
			);
		}
	}
});

test("21.3% 占用率在 151 列下划分为截图同款分段", () => {
	const columns = contextBarColumns(151, 106300, 500000, weights({ system: 1, prompt: 1, assistant: 5, thinking: 1, tools: 24 }));
	assert.equal(columns.usedWidth, 32);
	assert.equal(columns.freeWidth, 119);
	// 每个可见分段至少 1 列，其余列按权重用最大余数法分配。
	const widths = columns.segments.map((segment) => segment.width);
	assert.equal(
		widths.reduce((sum, value) => sum + value, 0),
		32,
	);
	assert.ok(widths.every((value) => value >= 1));
	assert.deepEqual(widths, [2, 2, 5, 2, 21]);
	assert.deepEqual(
		columns.segments.map((segment) => segment.color),
		SEGMENTS.map((segment) => segment.color),
	);
});

test("整行渲染宽度等于终端宽度，并右对齐读数", () => {
	const line = renderContextBar({
		width: 120,
		usedTokens: 106300,
		contextWindow: 500000,
		weights: weights({ system: 1, prompt: 1, assistant: 5, thinking: 1, tools: 24 }),
		mode: "truecolor",
	});
	assert.equal(visibleWidth(line), 120);
	assert.equal(stripAnsi(line).length, 120);
	assert.ok(stripAnsi(line).endsWith("106k/500k 21.3%"));
	// 未占用区域底色与占用分段颜色都出现在输出中。
	assert.ok(line.includes("48;2;46;52;64m"));
	for (const segment of SEGMENTS) {
		const [r, g, b] = [1, 3, 5].map((offset) => parseInt(segment.color.slice(offset, offset + 2), 16));
		assert.ok(line.includes(`48;2;${r};${g};${b}m`), `缺少分段色 ${segment.color}`);
	}
	assert.ok(stripAnsi(line).startsWith(" ".repeat(120 - "106k/500k 21.3%".length)));
});

test("窄屏时读数从完整格式退化为百分比，再退化为不显示", () => {
	const narrow = renderContextBar({
		width: 16,
		usedTokens: 106300,
		contextWindow: 500000,
		weights: weights({ tools: 1 }),
		mode: "truecolor",
	});
	assert.equal(visibleWidth(narrow), 16);
	assert.ok(stripAnsi(narrow).endsWith("21.3%"));
	assert.ok(!stripAnsi(narrow).includes("106k/500k"));

	const tiny = renderContextBar({
		width: 5,
		usedTokens: 106300,
		contextWindow: 500000,
		weights: weights({ tools: 1 }),
		mode: "truecolor",
	});
	assert.equal(visibleWidth(tiny), 5);
	assert.equal(stripAnsi(tiny).includes("%"), false);
});

test("占用率达到 80% / 95% 时读数变色", () => {
	const renderAt = (percent) => {
		const usedTokens = 5000 * percent;
		return renderContextBar({
			width: 60,
			usedTokens,
			contextWindow: 500000,
			weights: weights({ tools: 1 }),
			mode: "truecolor",
		});
	};
	const hexToAnsi = (hex) => {
		const [r, g, b] = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
		return `38;2;${r};${g};${b}m`;
	};
	assert.ok(!renderAt(PRESSURE_WARN - 1).includes(hexToAnsi(WARNING_TEXT)));
	assert.ok(renderAt(PRESSURE_WARN).includes(hexToAnsi(WARNING_TEXT)));
	assert.ok(renderAt(PRESSURE_DANGER - 1).includes(hexToAnsi(WARNING_TEXT)));
	assert.ok(renderAt(PRESSURE_DANGER).includes(hexToAnsi(ERROR_TEXT)));
});

test("token 未知或窗口无效时不崩溃", () => {
	const unknown = renderContextBar({
		width: 80,
		usedTokens: null,
		contextWindow: 200000,
		weights: weights(),
		mode: "256color",
	});
	assert.equal(visibleWidth(unknown), 80);
	assert.ok(stripAnsi(unknown).endsWith("?/200k ?"));
	assert.equal(stripAnsi(unknown).includes("#"), false);

	const noWindow = renderContextBar({
		width: 40,
		usedTokens: 100,
		contextWindow: 0,
		weights: weights(),
		mode: "truecolor",
	});
	assert.equal(visibleWidth(noWindow), 40);
	assert.equal(renderContextBar({ width: 0, usedTokens: 1, contextWindow: 10, weights: weights(), mode: "truecolor" }), "");
});

test("满占用时全部为填充且不超宽", () => {
	const line = renderContextBar({
		width: 50,
		usedTokens: 999999,
		contextWindow: 1000,
		weights: weights({ assistant: 2, tools: 3 }),
		mode: "truecolor",
	});
	assert.equal(visibleWidth(line), 50);
	assert.equal(stripAnsi(line).trim(), "");
});

test("estimateWeights 按内容类型统计字符权重", () => {
	const entries = [
		{
			type: "message",
			message: {
				role: "user",
				content: [{ type: "text", text: "hello" }],
			},
		},
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "hmm" },
					{ type: "text", text: "answer" },
					{ type: "toolCall", name: "read", arguments: { path: "a.txt" } },
				],
			},
		},
		{
			type: "message",
			message: {
				role: "toolResult",
				content: [{ type: "text", text: "tool output" }],
			},
		},
	];
	const result = estimateWeights("sys", entries);
	assert.equal(result.system, 3);
	assert.equal(result.prompt, 5);
	assert.equal(result.assistant, 6);
	assert.equal(result.thinking, 3);
	assert.ok(result.tools > 10);
});

test("扩展包装内置 footer 并在末尾追加进度条，不破坏原有行", async (t) => {
	const originalRender = FooterComponent.prototype.render;
	t.after(() => {
		FooterComponent.prototype.render = originalRender;
	});
	const loaded = await loadExtensions([join(extensionDir, "index.ts")], extensionDir);
	assert.deepEqual(loaded.errors, []);
	assert.equal(loaded.extensions.length, 1);
	const extension = loaded.extensions[0];
	async function emit(name, event = {}) {
		for (const handler of extension.handlers.get(name) || []) await handler({ type: name, ...event }, ctx);
	}

	const usage = { tokens: 106300, percent: 21.2, contextWindow: 500000 };
	const entries = [{ type: "message", message: { role: "user", content: "x".repeat(50) } }];
	const model = { id: "test-model", provider: "test", contextWindow: 500000 };
	const ctx = {
		hasUI: true,
		mode: "tui",
		model,
		thinkingLevel: "off",
		getContextUsage: () => usage,
		getSystemPrompt: () => "system prompt",
		sessionManager: {
			getSessionId: () => "s1",
			getLeafId: () => "leaf-1",
			getEntryCount: () => entries.length,
			getEntries: () => entries,
			buildContextEntries: () => entries,
			getCwd: () => "/tmp/project",
			getSessionName: () => undefined,
		},
		ui: {
			theme,
			setStatus: () => {},
			notify: () => {},
		},
	};
	await emit("session_start");

	const statuses = new Map([["other", "status"]]);
	const footerData = {
		getGitBranch: () => "main",
		getExtensionStatuses: () => statuses,
		getAvailableProviderCount: () => 1,
	};
	const session = {
		state: { model, thinkingLevel: "off" },
		model,
		sessionManager: ctx.sessionManager,
		modelRuntime: { isUsingSubscription: () => false },
		getContextUsage: () => usage,
	};
	const lines = new FooterComponent(session, footerData).render(151);
	assert.ok(lines.length >= 3);
	assert.ok(lines[1].includes("test-model"));
	const bar = lines[lines.length - 1];
	assert.equal(visibleWidth(bar), 151);
	assert.ok(stripAnsi(bar).endsWith("106k/500k 21.3%"));
	assert.ok(bar.includes("48;2;46;52;64m"));
	// 原有扩展状态行仍在进度条之前。
	assert.equal(stripAnsi(lines[lines.length - 2]), "status");

	// 命令可关闭并恢复原 footer 渲染。
	const command = extension.commands.get("context-bar");
	assert.ok(command);
	await command.handler("off", ctx);
	const restored = new FooterComponent(session, footerData).render(151);
	assert.equal(restored[restored.length - 1].includes("48;2;46;52;64m"), false);

	await command.handler("on", ctx);
	const enabledAgain = new FooterComponent(session, footerData).render(151);
	assert.ok(stripAnsi(enabledAgain[enabledAgain.length - 1]).endsWith("106k/500k 21.3%"));

	await emit("session_shutdown", { reason: "quit" });
	assert.equal(FooterComponent.prototype.render, originalRender);
});
