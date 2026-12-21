import crypto from 'node:crypto';
export class SecretCipher {
    key;
    constructor(secretKey) {
        this.key = crypto.createHash('sha256').update(secretKey).digest();
    }
    encrypt(plainText) {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
        const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
    }
    decrypt(payload) {
        const parts = payload.split('.');
        if (parts.length !== 3) {
            throw new Error('Formato de secreto cifrado invalido.');
        }
        const [ivB64, tagB64, dataB64] = parts;
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB64, 'base64'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(dataB64, 'base64')),
            decipher.final(),
        ]);
        return decrypted.toString('utf8');
    }
}
