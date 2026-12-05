"""Restore public snapshot models/WASM from durable URLs, verifying bytes and SHA-256."""
from pathlib import Path
import hashlib
import json
import urllib.request

project = Path(__file__).resolve().parent.parent
root = project / 'legacy' / 'site'
manifest = json.loads((project / 'legacy' / 'large-assets.json').read_text())
for asset in manifest:
    target = (root / asset['path']).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError('Asset outside snapshot root')
    if target.is_file() and target.stat().st_size == asset['bytes'] and hashlib.sha256(target.read_bytes()).hexdigest() == asset['sha256']:
        print('Verified existing:', asset['path'], flush=True)
        continue
    if target.exists():
        raise FileExistsError('Existing asset differs; preserve it and inspect: ' + str(target))
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + '.restoring')
    if temporary.exists():
        raise FileExistsError('Prior restoration file exists: ' + str(temporary))
    try:
        digest = hashlib.sha256()
        size = 0
        with urllib.request.urlopen(asset['url'], timeout=120) as response, temporary.open('xb') as output:
            while block := response.read(1024 * 1024):
                output.write(block)
                digest.update(block)
                size += len(block)
                if size > asset['bytes']:
                    raise ValueError('Asset exceeds expected size')
        if size != asset['bytes'] or digest.hexdigest() != asset['sha256']:
            raise ValueError('Asset integrity verification failed')
        temporary.rename(target)
        print('Restored:', asset['path'], flush=True)
    finally:
        temporary.unlink(missing_ok=True)
