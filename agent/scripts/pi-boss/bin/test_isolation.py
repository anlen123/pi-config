import subprocess
import tempfile
import unittest
from pathlib import Path
import runner


class IsolationTest(unittest.TestCase):
    def test_boundary(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, tree = Path(tmp)/'repo', Path(tmp)/'tree'
            def git(*args):
                subprocess.run(['git', '-C', tmp, *args], check=True, capture_output=True,
                               env={'PATH':'/usr/bin','HOME':tmp})
            git('init', 'repo')
            git('-C','repo','-c','user.name=test','-c','user.email=test@localhost','commit','--allow-empty','-m','test')
            git('-C','repo','worktree','add','--detach',str(tree))
            with self.assertRaises(ValueError):
                runner.require_worktree(repo)
            (repo/'.env').write_text('not-for-child')
            for project, writer in [(repo, False), (tree, True)]:
                cmd = runner.sandbox(project, writer, Path('/usr/bin/bash'), [])
                probe = 'set -eu; test ! -e /root/.pi; test ! -e /root/.ssh; test -z "$(head -c 8 .git 2>/dev/null || :)"; '
                probe += 'echo ok > result' if writer else 'test -z "$(head -c 8 .env)"; if touch result 2>/dev/null; then exit 1; fi'
                subprocess.run(cmd + ['-c',probe], check=True, env=runner.environment('qoder'))
            self.assertFalse((repo/'result').exists())
            self.assertEqual((tree/'result').read_text(), 'ok\n')
            with self.assertRaises(ValueError):
                runner.require_worktree(tree)

    def test_result(self):
        self.assertEqual(runner.agy_response(b'{"event":"result","result":{"response":"ok"}}'), 'ok')
        with self.assertRaises(ValueError):
            runner.agy_response(b'{"event":"result","result":{"status":"ERROR"}}')
