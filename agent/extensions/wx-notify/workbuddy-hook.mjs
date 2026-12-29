#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { runHook } from "./qoder-hook.mjs";

// WorkBuddy uses the same JSON-on-stdin Stop hook protocol as Qoder.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runHook("workbuddy").catch(() => {
    process.stderr.write("[wx-notify] 通知处理失败\n");
    process.exitCode = 0;
  });
}
