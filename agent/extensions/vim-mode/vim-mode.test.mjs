import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const extensionDir = dirname(fileURLToPath(import.meta.url));
const piDir =
	process.env.PI_PACKAGE_DIR ||
	join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
const { loadExtensions } = await import(pathToFileURL(join(piDir, "dist/core/extensions/loader.js")).href);
const { VIRTUAL_MODULES } = await import(pathToFileURL(join(piDir, "dist/core/extensions/virtual-modules.js")).href);
const { visibleWidth } = VIRTUAL_MODULES["@earendil-works/pi-tui"];
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

let stateSeq = 0;
function freshStateFile() {
	stateSeq += 1;
	return join(tmpdir(), `pi-vim-mode-test-${process.pid}-${Date.now()}-${stateSeq}.json`);
}

class FakeEditor {
	constructor() {
		this.state = { lines: [""], cursorLine: 0, cursorCol: 0 };
		this.renderedVisibleLineCount = 1;
		this.inputs = [];
		this.changeCount = 0;
		this.autocomplete = false;
		this.onChange = undefined;
	}
	handleInput(data) {
		this.inputs.push(data);
	}
	render(width) {
		const lines = this.state.lines.length > 0 ? this.state.lines : [""];
		this.renderedVisibleLineCount = lines.length;
		const out = ["─".repeat(width)];
		for (const line of lines) {
			out.push(line + " ".repeat(Math.max(0, width - visibleWidth(line))));
		}
		out.push("─".repeat(width));
		return out;
	}
	getText() {
		return this.state.lines.join("\n");
	}
	isShowingAutocomplete() {
		return this.autocomplete;
	}
	setState(lines, cursorLine = 0, cursorCol = 0) {
		this.state = { lines, cursorLine, cursorCol };
	}
	get text() {
		return this.state.lines.join("\n");
	}
	get cursor() {
		return { line: this.state.cursorLine, col: this.state.cursorCol };
	}
}

async function setup(stateFile = freshStateFile()) {
	process.env.PI_VIM_MODE_STATE_FILE = stateFile;
	const loaded = await loadExtensions([join(extensionDir, "index.ts")], extensionDir);
	assert.deepEqual(loaded.errors, []);
	assert.equal(loaded.extensions.length, 1);
	const extension = loaded.extensions[0];
	const notices = [];
	let editor;
	const previousFactory = () => {
		editor = new FakeEditor();
		return editor;
	};
	let installedFactory;
	const ctx = {
		hasUI: true,
		mode: "tui",
		ui: {
			getEditorComponent: () => previousFactory,
			setEditorComponent: (factory) => {
				installedFactory = factory;
			},
			notify: (...args) => notices.push(args),
		},
	};
	const emit = async (name, event = {}) => {
		for (const handler of extension.handlers.get(name) ?? []) await handler({ type: name, ...event }, ctx);
	};
	await emit("session_start");
	assert.ok(installedFactory, "extension 应安装编辑器包装");
	let renders = 0;
	const tui = {
		terminal: { rows: 24 },
		requestRender: () => {
			renders += 1;
		},
	};
	// previousFactory 返回假编辑器；第三个参数 keybindings 不会被用到（假编辑器无需按键绑定）。
	const component = installedFactory(tui, {}, {});
	const ed = editor;
	assert.equal(component, ed);
	const command = extension.commands.get("vim");
	assert.ok(command, "应注册 /vim 命令");
	return {
		ed,
		ctx,
		notices,
		emit,
		renders: () => renders,
		command: (args = "") => command.handler(args, ctx),
		stateFile,
		render: (width = 40) => {
			const lines = ed.render(width);
			return { lines, content: lines[1] ?? "", last: lines[lines.length - 1] ?? "" };
		},
	};
}

async function setupVim(lines = [""], line = 0, col = 0) {
	const h = await setup();
	await h.command("on");
	// 从 INSERT 进入 NORMAL；测试直接按键 Esc。
	h.ed.setState(lines, line, col);
	h.ed.inputs.length = 0;
	h.ed.handleInput("\x1b"); // INSERT -> NORMAL
	assert.equal(h.ed.inputs.length, 0, "Esc 进入 NORMAL 时不应透传");
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
	return h;
}

test("session_start 包装已有编辑器；/vim 开关切换文字左侧模式栏", async () => {
	const h = await setup();
	// 默认关闭：直接透传，不占左侧模式栏
	h.ed.inputs.length = 0;
	h.ed.handleInput("h");
	assert.deepEqual(h.ed.inputs, ["h"]);
	assert.equal(stripAnsi(h.render().content).startsWith(" INS "), false);
	assert.equal(h.render().content.trim(), "");

	// 打开 vim（默认 INSERT）
	await h.command("off");
	await h.command(""); // toggle -> on
	assert.ok(h.notices.at(-1)[0].includes("开启"));
	let out = h.render(40);
	assert.ok(stripAnsi(out.content).startsWith(" INS "));
	assert.equal(visibleWidth(out.content), 40);
	for (const line of out.lines) assert.equal(visibleWidth(line), 40);

	// INSERT 模式正常输入透传
	h.ed.inputs.length = 0;
	h.ed.handleInput("abc");
	assert.deepEqual(h.ed.inputs, ["abc"]);

	// Esc 进入 NORMAL，不透传
	h.ed.inputs.length = 0;
	h.ed.handleInput("\x1b");
	assert.equal(h.ed.inputs.length, 0);
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
	for (const line of h.render(40).lines) assert.equal(visibleWidth(line), 40);

	// 关闭后恢复正常透传且无模式栏
	await h.command("off");
	assert.ok(h.notices.at(-1)[0].includes("关闭"));
	out = h.render(40);
	assert.equal(stripAnsi(out.content).startsWith(" NOR "), false);
	h.ed.handleInput("\x1b");
	assert.deepEqual(h.ed.inputs, ["\x1b"]);
});

test("NORMAL 模式移动：h/l/j/k/0/^/$/w/b 与跨行 w", async () => {
	const h = await setupVim(["hello world", "second line"], 0, 0);
	h.ed.handleInput("l");
	assert.equal(h.ed.cursor.col, 1);
	h.ed.handleInput("h");
	assert.equal(h.ed.cursor.col, 0);
	h.ed.handleInput("$");
	assert.equal(h.ed.cursor.col, 11);
	h.ed.handleInput("0");
	assert.equal(h.ed.cursor.col, 0);
	h.ed.handleInput("w");
	assert.equal(h.ed.cursor.col, 6); // world 的 w
	h.ed.handleInput("b");
	assert.equal(h.ed.cursor.col, 0);
	// 行尾再 w 会跨到下一行首
	h.ed.handleInput("$");
	h.ed.handleInput("w");
	assert.deepEqual(h.ed.cursor, { line: 1, col: 0 });

	// j/k 保留列并夹紧到目标行长度
	h.ed.setState(["abc", "abcdef"], 0, 2);
	h.ed.inputs.length = 0;
	h.ed.handleInput("j");
	assert.deepEqual(h.ed.cursor, { line: 1, col: 2 });
	h.ed.handleInput("k");
	assert.deepEqual(h.ed.cursor, { line: 0, col: 2 });
	h.ed.setState(["abcdef", "x"], 0, 5);
	h.ed.handleInput("j");
	assert.deepEqual(h.ed.cursor, { line: 1, col: 1 });

	// ^ 首个非空白
	h.ed.setState(["   abc"], 0, 6);
	h.ed.handleInput("^");
	assert.equal(h.ed.cursor.col, 3);
});

test("NORMAL 模式编辑：x/X、dd、d$/d0/d^/dw", async () => {
	const h = await setupVim(["hello"], 0, 0);
	h.ed.handleInput("x");
	assert.equal(h.ed.text, "ello");
	assert.equal(h.ed.cursor.col, 0);
	// 行尾 x 删除最后一个字符
	h.ed.setState(["abc"], 0, 3);
	h.ed.handleInput("x");
	assert.equal(h.ed.text, "ab");
	assert.equal(h.ed.cursor.col, 2);
	// 空行 x 无变化
	h.ed.setState([""], 0, 0);
	h.ed.handleInput("x");
	assert.equal(h.ed.text, "");

	// X 删除光标前字符；行首 X 与前一行合并
	h.ed.setState(["abc"], 0, 2);
	h.ed.handleInput("X");
	assert.equal(h.ed.text, "ac");
	assert.equal(h.ed.cursor.col, 1);
	h.ed.setState(["ab", "cd"], 1, 0);
	h.ed.handleInput("X");
	assert.deepEqual(h.ed.state.lines, ["abcd"]);
	assert.deepEqual(h.ed.cursor, { line: 0, col: 2 });

	// dd 删除整行（含换行）
	h.ed.setState(["a", "b", "c"], 1, 5);
	h.ed.handleInput("d");
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR·"));
	h.ed.handleInput("d");
	assert.deepEqual(h.ed.state.lines, ["a", "c"]);
	assert.deepEqual(h.ed.cursor, { line: 1, col: 0 });
	// 最后一行 dd 只清空内容，保留空行
	h.ed.setState(["a", "b"], 1, 0);
	h.ed.handleInput("dd");
	assert.deepEqual(h.ed.state.lines, ["a", ""]);
	assert.deepEqual(h.ed.cursor, { line: 1, col: 0 });

	// d$ / d0 / d^ / dw
	h.ed.setState(["abcdef"], 0, 2);
	h.ed.handleInput("d$");
	assert.equal(h.ed.text, "ab");
	assert.equal(h.ed.cursor.col, 2);
	h.ed.setState(["abcdef"], 0, 2);
	h.ed.handleInput("d0");
	assert.equal(h.ed.text, "cdef");
	assert.equal(h.ed.cursor.col, 0);
	h.ed.setState(["  abcdef"], 0, 5);
	h.ed.handleInput("d^");
	assert.equal(h.ed.text, "  def");
	assert.equal(h.ed.cursor.col, 2);
	h.ed.setState(["foo bar"], 0, 0);
	h.ed.handleInput("dw");
	assert.equal(h.ed.text, " bar");
	assert.equal(h.ed.cursor.col, 0);
	h.ed.setState(["foo bar"], 0, 3); // 空白处 dw 不删除
	h.ed.handleInput("dw");
	assert.equal(h.ed.text, "foo bar");

	// d 后的非法第二键取消待决状态
	h.ed.setState(["abc"], 0, 0);
	h.ed.handleInput("d");
	h.ed.handleInput("z");
	assert.equal(h.ed.text, "abc");
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));

	// Esc 取消待决 d，且不透传
	h.ed.inputs.length = 0;
	h.ed.handleInput("d");
	h.ed.handleInput("\x1b");
	assert.equal(h.ed.inputs.length, 0);
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
});

test("u 撤销最后一次 vim 编辑，快照上限 100", async () => {
	const h = await setupVim(["hello"], 0, 0);
	h.ed.handleInput("x");
	assert.equal(h.ed.text, "ello");
	h.ed.handleInput("u");
	assert.equal(h.ed.text, "hello");
	assert.deepEqual(h.ed.cursor, { line: 0, col: 0 });

	// 连续 105 次 x，u 最多恢复 100 次
	h.ed.setState(["a".repeat(110)], 0, 0);
	for (let i = 0; i < 105; i++) h.ed.handleInput("x");
	assert.equal(h.ed.text.length, 5);
	for (let i = 0; i < 100; i++) h.ed.handleInput("u");
	assert.equal(h.ed.text.length, 105);
	h.ed.handleInput("u");
	assert.equal(h.ed.text.length, 105);
});

test("INSERT 进入键：i/I/a/A/o/O 与 / 命令入口", async () => {
	const h = await setupVim(["  abc", "line2"], 0, 2);
	h.ed.handleInput("a");
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));
	assert.equal(h.ed.cursor.col, 3);

	h.ed.handleInput("\x1b"); // back to normal
	h.ed.setState(["  abc"], 0, 1);
	h.ed.handleInput("I");
	assert.equal(h.ed.cursor.col, 2);
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));

	h.ed.handleInput("\x1b");
	h.ed.setState(["abc"], 0, 1);
	h.ed.handleInput("A");
	assert.equal(h.ed.cursor.col, 3);
	h.ed.inputs.length = 0;
	h.ed.handleInput("Z");
	assert.deepEqual(h.ed.inputs, ["Z"]);

	// o 在下方新起一行并进入 INSERT；O 在上方
	h.ed.handleInput("\x1b");
	h.ed.setState(["abc", "def"], 0, 1);
	h.ed.handleInput("o");
	assert.deepEqual(h.ed.state.lines, ["abc", "", "def"]);
	assert.deepEqual(h.ed.cursor, { line: 1, col: 0 });
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));
	h.ed.handleInput("\x1b");
	h.ed.setState(["abc", "def"], 1, 1);
	h.ed.handleInput("O");
	assert.deepEqual(h.ed.state.lines, ["abc", "", "def"]);
	assert.deepEqual(h.ed.cursor, { line: 1, col: 0 });
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));

	// i 原地进入 INSERT；/ 插入 / 并进入 INSERT
	h.ed.handleInput("\x1b");
	h.ed.setState(["abc"], 0, 1);
	h.ed.handleInput("i");
	assert.equal(h.ed.cursor.col, 1);
	h.ed.inputs.length = 0;
	h.ed.handleInput("\x1b");
	h.ed.setState(["abc"], 0, 1);
	h.ed.handleInput("/");
	assert.deepEqual(h.ed.inputs, ["/"]);
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));
});

test("NORMAL 透传控制键/方向键/Enter/Tab，忽略未知可打印键", async () => {
	const h = await setupVim(["abc"], 0, 0);
	h.ed.inputs.length = 0;
	for (const data of ["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\t", "\r", "\x03", "\x0b"]) {
		h.ed.handleInput(data);
	}
	assert.deepEqual(h.ed.inputs, ["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D", "\t", "\r", "\x03", "\x0b"]);
	h.ed.inputs.length = 0;
	for (const ch of ["z", "q", " ", "?", "1"]) h.ed.handleInput(ch);
	assert.deepEqual(h.ed.inputs, []);
	assert.equal(h.ed.text, "abc");

	// 无待决操作时，NORMAL 的 Esc 交还 Pi 默认处理
	h.ed.handleInput("\x1b");
	assert.deepEqual(h.ed.inputs, ["\x1b"]);
});

test("括起粘贴在 NORMAL 模式原样透传（支持分片）", async () => {
	const h = await setupVim(["abc"], 0, 0);
	h.ed.inputs.length = 0;
	h.ed.handleInput("\x1b[200~hello\nworld\x1b[201~");
	assert.deepEqual(h.ed.inputs, ["\x1b[200~hello\nworld\x1b[201~"]);
	h.ed.inputs.length = 0;
	h.ed.handleInput("\x1b[200~part1");
	h.ed.handleInput("part2\x1b[201~");
	assert.deepEqual(h.ed.inputs, ["\x1b[200~part1", "part2\x1b[201~"]);
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
});

test("INSERT 模式 Esc 在有自动补全时先关闭菜单再进入 NORMAL", async () => {
	const h = await setup();
	await h.command("on");
	h.ed.inputs.length = 0;
	h.ed.autocomplete = true;
	h.ed.handleInput("\x1b");
	assert.deepEqual(h.ed.inputs, ["\x1b"]);
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
});

test("session_start 按持久化状态恢复并重置为 INSERT，包装依然有效", async () => {
	const h = await setup();
	await h.command("on");
	h.ed.setState(["abc"], 0, 0);
	h.ed.handleInput("\x1b");
	assert.ok(stripAnsi(h.render().content).startsWith(" NOR "));
	await h.emit("session_start");
	assert.ok(stripAnsi(h.render().content).startsWith(" INS "));
	h.ed.inputs.length = 0;
	h.ed.handleInput("x");
	assert.deepEqual(h.ed.inputs, ["x"]);
	assert.equal(h.ed.text, "abc");
});

test("vim 开关状态持久化：重开会话自动恢复 INSERT，/vim off 也会持久化", async () => {
	const stateFile = freshStateFile();
	const first = await setup(stateFile);
	// 首次默认关闭
	assert.equal(stripAnsi(first.render().content).startsWith(" INS "), false);
	await first.command("on");
	assert.ok(stripAnsi(first.render().content).startsWith(" INS "));

	// 模拟重新打开 Pi：新扩展实例读取同一状态文件，无需再执行 /vim
	const second = await setup(stateFile);
	assert.ok(stripAnsi(second.render().content).startsWith(" INS "));
	second.ed.inputs.length = 0;
	second.ed.handleInput("abc");
	assert.deepEqual(second.ed.inputs, ["abc"]);

	// /vim off 写回状态文件，重开后保持关闭
	await second.command("off");
	const third = await setup(stateFile);
	assert.equal(stripAnsi(third.render().content).startsWith(" INS "), false);
	assert.equal(stripAnsi(third.render().content).startsWith(" NOR "), false);
	third.ed.inputs.length = 0;
	third.ed.handleInput("x");
	assert.deepEqual(third.ed.inputs, ["x"]);
});

test("多行输入：模式栏只在首行左侧，其余行对齐留白，边框补足总宽", async () => {
	const h = await setupVim(["line one", "line two"], 0, 0);
	const out = h.render(40);
	assert.equal(out.lines.length, 4);
	assert.ok(out.lines[0].endsWith("─".repeat(6)));
	assert.ok(out.lines[1].includes("\x1b[44m"));
	assert.ok(stripAnsi(out.lines[1]).startsWith(" NOR "));
	assert.ok(stripAnsi(out.lines[1]).includes("line one"));
	assert.ok(stripAnsi(out.lines[2]).startsWith(" ".repeat(6) + "line two"));
	assert.ok(out.lines[3].endsWith("─".repeat(6)));
	for (const line of out.lines) assert.equal(visibleWidth(line), 40);
});

test("未知 /vim 参数给出用法提示且不改变状态", async () => {
	const h = await setup();
	await h.command("bogus");
	assert.ok(h.notices.at(-1)[0].includes("用法"));
	await h.command("status");
	assert.ok(h.notices.at(-1)[0].includes("关闭"));
});
