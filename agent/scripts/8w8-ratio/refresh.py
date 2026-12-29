import json
import math
import os
import re
import tempfile
from pathlib import Path
from urllib.request import urlopen

CONFIG = Path('/root/.pi/agent/models.json')
GROUPS = {
    '8w8': 'Gpt稳定分组（推荐）备用线路！',
    '8w8-welfare': 'Gpt6.3as福利分组',
}


def update(path, ratios):
    raw = path.read_bytes()
    config = json.loads(raw)
    labels = {}
    for provider, group in GROUPS.items():
        value = ratios[group]
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError('invalid ratio')
        labels[provider] = f'[{value}×]'
        for model in config['providers'][provider]['models']:
            base = re.sub(r'(?: \[[0-9.eE+-]+×\])+$', '', model.get('name', model['id']))
            model['name'] = f'{base} {labels[provider]}'

    # Preserve formatting by replacing only changed JSON string tokens.
    if config != json.loads(raw):
        text = raw.decode()
        token = re.compile(r'"(?:[^"\\]|\\.)*"')
        strings = iter(token.findall(json.dumps(config, ensure_ascii=False)))
        def replace(match):
            new = next(strings)
            return match[0] if json.loads(match[0]) == json.loads(new) else new
        result = token.sub(replace, text)
        if json.loads(result) != config:
            raise ValueError('unexpected config structure')
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            target = Path(tmp.name)
        try:
            target.write_text(result, encoding='utf-8')
            if path.is_symlink() or path.read_bytes() != raw:
                raise RuntimeError('configuration changed')
            os.replace(target, path)
        finally:
            target.unlink(missing_ok=True)
    print(labels)


if __name__ == '__main__':
    with urlopen('https://new.8w8.shop/api/pricing', timeout=15) as response:
        data = json.load(response)
    if data.get('success') is not True:
        raise RuntimeError('pricing unavailable')
    update(CONFIG, data['group_ratio'])
