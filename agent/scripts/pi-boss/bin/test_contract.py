"""runner.build_request(kind, prompt) 契约测试。

契约:
- kind="agy": 返回以换行符结尾的单行 JSON bytes,
  形如 {"type":"user","message":{"role":"user","content":"原始提示"}}
- kind="qoder": 返回 prompt 的原始 UTF-8 编码 bytes
- prompt 为纯空白时, 两种 kind 均抛 ValueError
"""

import json
import unittest

from runner import build_request


class BuildRequestContractTest(unittest.TestCase):
    def test_agy_basic(self):
        prompt = "你好，请帮我分析这段日志"
        out = build_request("agy", prompt)
        self.assertIsInstance(out, bytes)
        self.assertTrue(out.endswith(b"\n"))
        self.assertEqual(out.count(b"\n"), 1)
        decoded = json.loads(out.decode("utf-8"))
        self.assertEqual(
            decoded,
            {"type": "user", "message": {"role": "user", "content": prompt}},
        )

    def test_agy_multiline_chinese(self):
        prompt = "第一行中文\n第二行：参数 alpha=1\n第三行 done"
        out = build_request("agy", prompt)
        # JSON 编码会把 content 中的换行转义，整体仍是单行、仅结尾一个换行
        self.assertEqual(out.count(b"\n"), 1)
        decoded = json.loads(out.decode("utf-8"))
        self.assertEqual(decoded["message"]["content"], prompt)

    def test_agy_long_input(self):
        prompt = "长输入：问题背景" + "abc0123中文" * 5000
        out = build_request("agy", prompt)
        decoded = json.loads(out.decode("utf-8"))
        self.assertEqual(decoded["message"]["content"], prompt)
        self.assertGreater(len(out), 10000)

    def test_qoder_basic(self):
        prompt = "生成一个冒烟测试脚本"
        out = build_request("qoder", prompt)
        self.assertIsInstance(out, bytes)
        self.assertEqual(out, prompt.encode("utf-8"))

    def test_qoder_multiline_chinese(self):
        prompt = "多行输入\n### 要求\n- 覆盖中文\n- 覆盖长文本"
        out = build_request("qoder", prompt)
        self.assertEqual(out.decode("utf-8"), prompt)

    def test_qoder_long_input(self):
        prompt = "长输入" + "xyz混合文本" * 5000
        out = build_request("qoder", prompt)
        self.assertEqual(out.decode("utf-8"), prompt)
        self.assertGreater(len(out), 10000)

    def test_agy_whitespace_rejected(self):
        for bad in ("", "   ", "\t\n\r ", "\u3000"):
            with self.assertRaises(ValueError):
                build_request("agy", bad)

    def test_qoder_whitespace_rejected(self):
        for bad in ("", "   ", "\t\n\r ", "\u3000"):
            with self.assertRaises(ValueError):
                build_request("qoder", bad)


if __name__ == "__main__":
    unittest.main()
