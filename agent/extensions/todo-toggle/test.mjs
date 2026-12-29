import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readTodoConfig, todoConfigPath, toggleTodoVisibility } from "./index.ts";

test("todoConfigPath 遵循 XDG_CONFIG_HOME 与默认 ~/.config", () => {
	assert.equal(todoConfigPath({}, "/home/a"), "/home/a/.config/rpiv-todo/config.json");
	assert.equal(todoConfigPath({ XDG_CONFIG_HOME: "/tmp/xdg" }, "/home/a"), "/tmp/xdg/rpiv-todo/config.json");
	assert.equal(todoConfigPath({ XDG_CONFIG_HOME: "relative" }, "/home/a"), "/home/a/.config/rpiv-todo/config.json");
});

test("toggleTodoVisibility 在 100 与 0 之间切换并保留其他字段", () => {
	const hidden = toggleTodoVisibility({ maxWidgetLines: 100, collapseKey: "off" });
	assert.equal(hidden.visible, false);
	assert.deepEqual(hidden.config, { maxWidgetLines: 0, collapseKey: "off" });

	const shown = toggleTodoVisibility({ maxWidgetLines: 0, collapseKey: "off" });
	assert.equal(shown.visible, true);
	assert.deepEqual(shown.config, { maxWidgetLines: 100, collapseKey: "off" });

	// 默认/其他值时视为当前可见，切换为隐藏。
	const fromDefault = toggleTodoVisibility({});
	assert.equal(fromDefault.visible, false);
	assert.deepEqual(fromDefault.config, { maxWidgetLines: 0 });
});

test("readTodoConfig 容忍缺失或损坏的配置文件", () => {
	const dir = mkdtempSync(join(tmpdir(), "todo-toggle-"));
	const missing = join(dir, "missing.json");
	assert.deepEqual(readTodoConfig(missing), {});

	const broken = join(dir, "broken.json");
	writeFileSync(broken, "{bad json");
	assert.deepEqual(readTodoConfig(broken), {});

	const valid = join(dir, "config.json");
	writeFileSync(valid, JSON.stringify({ maxWidgetLines: 3 }));
	assert.equal(readTodoConfig(valid).maxWidgetLines, 3);
});
