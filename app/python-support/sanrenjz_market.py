"""三人聚智可选付费插件的本机永久授权核验。"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def _bytes(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))


def _machine():
    if sys.platform == 'win32':
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\Cryptography', 0,
                            winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            identifier = winreg.QueryValueEx(key, 'MachineGuid')[0]
    elif sys.platform == 'darwin':
        output = subprocess.check_output(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], timeout=5)
        identifier = re.search(rb'"IOPlatformUUID"\s*=\s*"([a-fA-F0-9-]+)"', output).group(1).decode()
    else:
        identifier = Path('/etc/machine-id').read_text().strip()
    return hashlib.sha256((sys.platform + '\0' + identifier.lower()).encode()).hexdigest()


def is_licensed(entry_id):
    """离线验签。未激活、凭据来自其他设备或验签组件缺失时仅禁用付费动作。"""
    try:
        from cryptography.hazmat.primitives.serialization import load_der_public_key, load_pem_public_key
        if not isinstance(entry_id, str) or not entry_id.startswith('python:'):
            return False
        settings = os.environ.get('SANRENJZ_SETTINGS_FILE')
        if not settings:
            return False
        root = Path(settings).resolve().parent / 'market-device'
        ident = json.loads((root / 'device.json').read_text(encoding='utf-8'))
        binding = _machine()
        if ident['format'] != 1 or ident['machine'] != binding:
            return False
        public_der = base64.b64decode(ident['publicKey'], validate=True)
        load_der_public_key(public_der).verify(_bytes(ident['proof']), ('sanrenjz-market-device-v1:' + binding).encode())
        name = hashlib.sha256(entry_id.encode()).hexdigest() + '.json'
        receipt = json.loads((root / 'licenses' / name).read_text(encoding='utf-8'))
        public_file = Path(__file__).resolve().with_name('market-license-public.pub')
        issuer = public_file.read_bytes()
        load_pem_public_key(issuer).verify(_bytes(receipt['signature']), receipt['payload'].encode('ascii'))
        grant = json.loads(_bytes(receipt['payload']))
        return (grant['v'] == 1 and grant['entryId'] == entry_id and bool(grant['productId']) and
                grant['grant'] in ('purchase', 'member') and
                grant['deviceKeyHash'] == hashlib.sha256(public_der).hexdigest())
    except (ImportError, KeyError, ValueError, OSError, AttributeError, TypeError, subprocess.SubprocessError):
        return False
    except Exception as error:
        # cryptography 的 InvalidSignature 在缺库时也不能作为模块级依赖导入。
        from cryptography.exceptions import InvalidSignature
        if isinstance(error, InvalidSignature):
            return False
        raise
