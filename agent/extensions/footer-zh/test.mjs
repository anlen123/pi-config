import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { localizeFooterLine, localizeStatusLine } from "./localize.ts";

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

test("localizeFooterLine 翻译统计缩写", () => {
	assert.equal(
		localizeFooterLine("↑48k ↓5.7k R719k CH97.6% $0.013 17.7%/256k (auto)"),
		"输入48k 输出5.7k 缓存读719k 缓存命中97.6% 费用$0.013 上下文17.7%/256k（自动）",
	);
	assert.equal(
		localizeFooterLine("↑1.2M ↓900 W12k $1.234 ?/256k"),
		"输入1.2M 输出900 缓存写12k 费用$1.234 上下文?/256k",
	);
});

test("localizeStatusLine 翻译维护与 LSP 状态", () => {
	assert.equal(
		localizeStatusLine("Maintenance: memory consolidating 0/29 LSP Inactive"),
		"维护：记忆整理 0/29 LSP 未激活",
	);
	assert.equal(localizeStatusLine("LSP Active: go"), "LSP 已激活：go");
	assert.equal(localizeStatusLine("LSP Failed: typescript"), "LSP 启动失败：typescript");
	assert.equal(
		localizeStatusLine("Maintenance: history paused 3/10 · reason: deadline"),
		"维护：历史暂停 3/10 · 原因：超时",
	);
});

test("扩展包装内置 footer，把统计行和状态行改为中文且不超宽", async (t) => {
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

	const usage = {
		input: 48000,
		output: 5700,
		cacheRead: 719000,
		cacheWrite: 0,
		cost: { total: 0.013 },
	};
	const entries = [{ type: "message", message: { role: "assistant", usage } }];
	const model = { id: "test-model", provider: "test", contextWindow: 256000 };
	const contextUsage = { tokens: 45312, percent: 17.7, contextWindow: 256000 };
	const ctx = {
		hasUI: true,
		mode: "tui",
		model,
		thinkingLevel: "off",
		sessionManager: {
			getSessionId: () => "s1",
			getLeafId: () => "leaf-1",
			getEntryCount: () => entries.length,
			getEntries: () => entries,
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

	const statuses = new Map([
		["pi-lens-lsp", theme.fg("dim", "LSP Inactive")],
		["pi-hermes-memory", "Maintenance: memory consolidating 0/29"],
	]);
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
		getContextUsage: () => contextUsage,
	};
	const lines = new FooterComponent(session, footerData).render(120);
	const plain = lines.map(stripAnsi);
	assert.ok(plain[1].includes("输入48k"));
	assert.ok(plain[1].includes("输出5.7k"));
	assert.ok(plain[1].includes("缓存读719k"));
	assert.ok(plain[1].includes("缓存命中93.7%"));
	assert.ok(plain[1].includes("费用$0.013"));
	assert.ok(plain[1].includes("上下文17.7%/256k（自动）"));
	assert.ok(plain[1].includes("test-model"));
	assert.ok(plain[2].includes("维护：记忆整理 0/29"));
	assert.ok(plain[2].includes("LSP 未激活"));
	for (const line of lines) assert.ok(visibleWidth(line) <= 120);

	// 窄终端下仍不超宽。
	const narrow = new FooterComponent(session, footerData).render(50);
	for (const line of narrow) assert.ok(visibleWidth(line) <= 50);

	await emit("session_shutdown", { reason: "quit" });
	assert.equal(FooterComponent.prototype.render, originalRender);
});
