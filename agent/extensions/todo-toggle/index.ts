import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const REPAINT_KEY = "todo-toggle-refresh";
const SHOW_LINES = 100;
const HIDE_LINES = 0;

export function todoConfigPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
	const xdg = env.XDG_CONFIG_HOME?.trim();
	const configDir = xdg && isAbsolute(xdg) ? xdg : join(home, ".config");
	return join(configDir, "rpiv-todo", "config.json");
}

type TodoConfig = Record<string, unknown> & { maxWidgetLines?: unknown };

export function readTodoConfig(path: string): TodoConfig {
	if (!existsSync(path)) return {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as TodoConfig) : {};
	} catch {
		return {};
	}
}

/** 当前为 0 则展开为 100；否则隐藏为 0（其他配置字段保持不变）。 */
export function toggleTodoVisibility(config: TodoConfig): { config: TodoConfig; visible: boolean } {
	const visible = Number(config.maxWidgetLines) === HIDE_LINES;
	return {
		config: { ...config, maxWidgetLines: visible ? SHOW_LINES : HIDE_LINES },
		visible,
	};
}

export default function todoToggle(pi: ExtensionAPI) {
	pi.registerCommand("todo-toggle", {
		description: "切换待办悬浮面板：展开（maxWidgetLines=100）/ 隐藏（maxWidgetLines=0）",
		handler: async (_args, ctx) => {
			const path = todoConfigPath();
			const { config, visible } = toggleTodoVisibility(readTodoConfig(path));
			try {
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
			} catch (err) {
				ctx.ui.notify(`待办面板切换失败：${err instanceof Error ? err.message : String(err)}`, "error");
				return;
			}
			try {
				ctx.ui.setStatus(REPAINT_KEY, undefined);
			} catch {
				// 忽略 UI 已关闭等场景
			}
			ctx.ui.notify(
				visible
					? `待办面板：已展开（maxWidgetLines=${SHOW_LINES}）`
					: `待办面板：已隐藏（maxWidgetLines=${HIDE_LINES}）`,
				"info",
			);
		},
	});
}
