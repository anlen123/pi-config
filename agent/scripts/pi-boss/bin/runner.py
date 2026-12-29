"""Run the selected CLI in a minimal filesystem, never fall back to the host."""
import json
import os
from pathlib import Path
import subprocess
import sys

HOME = Path('/root')
AGY_SETTINGS = '.gemini/antigravity-cli/magpie-settings.json'


def magpie_agy(env):
    # Resolve the same route as 'magpie agy run' without sharing the gateway's vault.
    output = subprocess.check_output([HOME / '.local/bin/magpie', 'agy', 'env'],
                                     cwd=HOME, text=True, env=env)
    route = dict(line.split('=', 1) for line in output.splitlines() if '=' in line)
    settings = HOME / AGY_SETTINGS
    base = route.get('GOOGLE_GEMINI_BASE_URL', '')
    if (route.get('settings') != str(settings) or settings.is_symlink()
            or not base.startswith('http://127.0.0.1:') or not base.split(':')[-1].isdigit()
            or not route.get('GEMINI_API_KEY')):
        raise ValueError('请先配置本机 Magpie 的 AGY 接入')
    model = os.getenv('AGY_MODEL') or route.get('model', '')
    models = json.loads(settings.read_text())['customModelsConfig']['customModels']
    if not model.startswith('magpie/') or model not in models:
        raise ValueError('AGY 只允许选择 Magpie 列表中的模型')
    env.update(GEMINI_API_KEY=route['GEMINI_API_KEY'], GOOGLE_GEMINI_BASE_URL=base)
    return model


def build_request(kind, prompt):
    if not prompt.strip():
        raise ValueError('任务不能为空')
    if kind == 'qoder':
        return prompt.encode()
    msg = {'type': 'user', 'message': {'role': 'user', 'content': prompt}}
    return (json.dumps(msg, ensure_ascii=False) + '\n').encode()


def require_worktree(project):
    # Only a linked checkout, not the main worktree or an arbitrary subdirectory.
    def git(*args):
        return subprocess.check_output(['/usr/bin/git', '-C', project, *args],
                                       env={'PATH': '/usr/bin', 'HOME': '/root'}, text=True).strip()
    root = Path(git('rev-parse', '--show-toplevel'))
    first = git('worktree', 'list', '--porcelain').splitlines()[0]
    if root != project or first == 'worktree ' + str(project) or not (project / '.git').is_file():
        raise ValueError('写入代理必须在独立 Git worktree 根目录运行')
    if git('status', '--porcelain', '--untracked-files=all'):
        raise ValueError('写入前请提供干净的独立 worktree')


def environment(kind):
    env = {'HOME': '/root', 'PATH': '/usr/bin', 'LANG': 'C.UTF-8', 'TMPDIR': '/tmp'}
    for key in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'):
        for name in (key, key.lower()):
            if name in os.environ:
                env[name] = os.environ[name]
    if kind == 'agy':
        proxy = os.getenv('AGY_PROXY')
        if proxy is None and not any(k.upper() in ('HTTPS_PROXY','HTTP_PROXY','ALL_PROXY') for k in env):
            proxy = 'http://127.0.0.1:7890'
        if proxy is not None:
            for key in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'):
                env.pop(key.lower(), None)
                if proxy:
                    env[key] = proxy
                else:
                    env.pop(key, None)
    return env


def sandbox(project, writer, binary, credentials):
    if project in (Path('/'), HOME, Path('/tmp'), Path('/home'), Path('/mnt'), Path('/usr'), Path('/etc')):
        raise ValueError('请指定具体项目目录，不允许使用系统目录或整个 HOME')
    if writer:
        require_worktree(project)
    cmd = ['/usr/bin/bwrap', '--die-with-parent', '--new-session', '--unshare-pid',
           '--unshare-ipc', '--cap-drop', 'ALL', '--ro-bind', '/usr', '/usr',
           '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/root']
    for link in ('bin', 'sbin', 'lib', 'lib64'):
        cmd.extend(['--symlink', 'usr/' + ('lib' if link == 'lib64' else link), '/' + link])
    for name in ('resolv.conf', 'hosts', 'nsswitch.conf', 'ssl', 'ca-certificates', 'passwd', 'group', 'localtime'):
        src = Path('/etc') / name
        if src.exists():
            cmd.extend(['--ro-bind', str(src.resolve()), str(src)])
    for rel in credentials:
        src = HOME / rel
        if src.is_file() and not src.is_symlink():
            cmd.extend(['--ro-bind', str(src), str(src)])
    cmd.extend(['--ro-bind', str(binary.resolve(strict=True)), '/cli',
                '--bind' if writer else '--ro-bind', str(project), '/work', '--chdir', '/work'])
    # Do not expose host Git metadata or the usual local secrets.
    for name in ('.git', '.env', '.npmrc', '.pypirc', '.netrc', 'auth.json', 'models.json'):
        src = project / name
        if src.is_symlink():
            raise ValueError('受保护路径不能是符号链接：' + name)
        if src.is_file():
            cmd.extend(['--ro-bind', '/dev/null', '/work/' + name])
        elif src.is_dir():
            cmd.extend(['--tmpfs', '/work/' + name, '--remount-ro', '/work/' + name])
    return cmd + ['--', '/cli']


def agy_response(output):
    for line in reversed(output.splitlines()):
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if isinstance(obj, dict) and obj.get('event') == 'result':
            result = obj['result']
            if result.get('error') or result.get('status') in ('ERROR', 'CANCELLED', 'FAILED'):
                break
            if isinstance(result.get('response'), str) and result['response'].strip():
                return result['response']
    raise ValueError('AGY 未返回有效的最终结果，请检查登录、权限或版本')


def main(kind, role):
    if kind not in ('agy', 'qoder') or role not in ('read', 'write'):
        raise ValueError('不支持的代理或模式')
    writer = role == 'write'
    data = build_request(kind, sys.stdin.read())
    env = environment(kind)
    if kind == 'agy':
        binary = HOME / '.local/bin/agy'
        model = magpie_agy(env)
        auth = ['.gemini/antigravity-cli/installation_id', AGY_SETTINGS]
        args = ['--settings', str(HOME / AGY_SETTINGS),
                '--mode', 'accept-edits' if writer else 'plan', '--disable-slash-commands',
                '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--print=']
    else:
        model = os.getenv('QODER_MODEL') or 'GLM-5.3-Flash'
        binary = HOME / '.local/bin/qodercli'
        auth = ['.qoder/.auth/user', '.qoder/.auth/machine_id', '.qoder/installation_id']
        args = ['-p', '--output-format', 'text', '--permission-mode', 'auto' if writer else 'default',
                '--no-session-persistence', '-m', model]
    cmd = sandbox(Path.cwd(), writer, binary, auth)
    proc = subprocess.run(cmd + args, input=data, env=env, stdout=subprocess.PIPE)
    if proc.returncode:
        raise SystemExit(proc.returncode)
    if not proc.stdout.strip():
        raise ValueError('CLI 未返回内容')
    print(agy_response(proc.stdout) if kind == 'agy' else proc.stdout.decode())


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError, subprocess.CalledProcessError) as err:
        sys.exit(f'执行失败：{err}')
