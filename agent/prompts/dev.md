---
description: 用 qoder-writer 实现任务并自测，内置 reviewer 复核
argument-hint: "<任务> [工作目录绝对路径] [测试命令]"
---
走 workflow 模板 /root/.pi/agent/scripts/pi-boss/dev-with-review.js 派活。参数按下面组装 args：task 用 $1；若给了第二个参数就作为 cwd（绝对路径），若给了第三个参数就作为 testCmd。

要求：qoder-writer 实现并实际跑一次主要路径（贴真实输出）；reviewer 静态复核；最后由我复跑关键命令验收，再向用户说明 who-did-what。
