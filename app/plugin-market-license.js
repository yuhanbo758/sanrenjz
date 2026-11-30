const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const keyDir = userData => path.join(userData, 'market-device');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const spki = value => crypto.createPublicKey({ key: Buffer.from(value, 'base64'), type: 'spki', format: 'der' });
const licenseFile = (userData, entryId) => path.join(keyDir(userData), 'licenses', digest(entryId) + '.json');
let machine;
function machineBinding() {
    if (machine) return machine;
    let id;
    const options = { encoding: 'utf8', windowsHide: true, timeout: 5000 };
    if (process.platform === 'win32') {
        id = execFileSync('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], options)
            .match(/MachineGuid\s+REG_SZ\s+([A-Fa-f0-9-]+)/i)?.[1];
    } else if (process.platform === 'darwin') {
        id = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], options)
            .match(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]+)"/)?.[1];
    } else { id = fs.readFileSync('/etc/machine-id', 'utf8').trim(); }
    if (!id) throw new Error('无法读取本机系统标识');
    machine = digest(process.platform + '\0' + id.toLowerCase());
    return machine;
}
function publicIssuer() {
    const filename = path.join(__dirname, 'python-support', 'market-license-public.pub');
    if (fs.existsSync(filename)) return fs.readFileSync(filename);
    throw new Error('宿主尚未配置插件授权验签公钥');
}
function currentIdentity(data, binding) {
    return data?.format === 1 && data.machine === binding &&
        crypto.verify(null, Buffer.from('sanrenjz-market-device-v1:' + binding), spki(data.publicKey), Buffer.from(data.proof, 'base64url'));
}
function verifiedLicense(license, entryId, deviceKeyHash, key, productId) {
    if (!license || typeof license.payload !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(license.payload) ||
        !/^[A-Za-z0-9_-]{86}$/.test(license.signature || '') ||
        !crypto.verify(null, Buffer.from(license.payload, 'ascii'), key, Buffer.from(license.signature, 'base64url'))) return false;
    const fields = JSON.parse(Buffer.from(license.payload, 'base64url'));
    return fields.v === 1 && fields.entryId === entryId && fields.deviceKeyHash === deviceKeyHash &&
        typeof fields.productId === 'string' && !!fields.productId && (!productId || fields.productId === productId) &&
        ['member', 'purchase'].includes(fields.grant) && Number.isFinite(Date.parse(fields.issuedAt));
}
function readIdentity(userData) { return JSON.parse(fs.readFileSync(path.join(keyDir(userData), 'device.json'), 'utf8')); }
function isLicensed(userData, entryId, options = {}) {
    try {
        const data = readIdentity(userData);
        if (!currentIdentity(data, (options.binding || machineBinding)())) return false;
        const license = JSON.parse(fs.readFileSync(licenseFile(userData, entryId), 'utf8'));
        return verifiedLicense(license, entryId, digest(Buffer.from(data.publicKey, 'base64')), (options.issuer || publicIssuer)(), options.productId);
    } catch { return false; }
}
function atomicWrite(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + '.' + crypto.randomUUID();
    try {
        fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
        fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
}
class DeviceLicenses {
    constructor(userData, safeStorage, options = {}) {
        Object.assign(this, { userData, safeStorage, binding: options.binding || machineBinding, issuer: options.issuer || publicIssuer });
    }
    identity() {
        const safe = this.safeStorage;
        if (!safe?.isEncryptionAvailable() || (process.platform === 'linux' && safe.getSelectedStorageBackend?.() === 'basic_text')) {
            throw new Error('请先开启系统凭据存储，再绑定插件授权');
        }
        const local = this.binding();
        let prior;
        try { prior = readIdentity(this.userData); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (prior && currentIdentity(prior, local)) {
            const pem = safe.decryptString(Buffer.from(prior.secret, 'base64'));
            return { privateKey: crypto.createPrivateKey(pem), publicKey: prior.publicKey, hash: digest(Buffer.from(prior.publicKey, 'base64')) };
        }
        const keys = crypto.generateKeyPairSync('ed25519');
        const pub = keys.publicKey.export({ type: 'spki', format: 'der' });
        atomicWrite(path.join(keyDir(this.userData), 'device.json'), { format: 1, machine: local, publicKey: pub.toString('base64'),
            proof: crypto.sign(null, Buffer.from('sanrenjz-market-device-v1:' + local), keys.privateKey).toString('base64url'),
            secret: safe.encryptString(keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()).toString('base64') });
        return { privateKey: keys.privateKey, publicKey: pub.toString('base64'), hash: digest(pub) };
    }
    active(entryId, productId) { return isLicensed(this.userData, entryId, { binding: this.binding, issuer: this.issuer, productId }); }
    canVerify() {
        try { return crypto.createPublicKey(this.issuer()).asymmetricKeyType === 'ed25519'; }
        catch { return false; }
    }
    store(item, license, device) {
        if (!verifiedLicense(license, item.entryId, device.hash, this.issuer(), item.productId)) throw new Error('插件授权签名或设备信息不符');
        atomicWrite(licenseFile(this.userData, item.entryId), license);
    }
}
function licensedForProcess() {
    return Boolean(process.env.SANRENJZ_LICENSE_DATA && process.env.SANRENJZ_LICENSE_ENTRY &&
        isLicensed(process.env.SANRENJZ_LICENSE_DATA, process.env.SANRENJZ_LICENSE_ENTRY));
}
module.exports = { DeviceLicenses, isLicensed, licensedForProcess, verifiedLicense, machineBinding };
