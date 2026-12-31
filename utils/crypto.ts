import crypto from 'node:crypto';

let seedCounter = 0;

export function generateRandomTokenHex(byteCount = 32): string {
  return crypto.randomBytes(byteCount).toString('hex');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateRandomSaltHex(byteCount = 16): string {
  return crypto.randomBytes(byteCount).toString('hex');
}

export function hashSecretWithSalt(secret: string, salt: string): string {
  return crypto
    .scryptSync(secret, salt, 32)
    .toString('hex');
}

export function verifySecretWithSalt(
  secret: string,
  salt: string,
  expectedHashHex: string,
): boolean {
  const actualHex = hashSecretWithSalt(secret, salt);
  return timingSafeEqualHex(actualHex, expectedHashHex);
}

export function timingSafeEqualHex(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) {
    return false;
  }
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function generate16DigitRecoveryCode(): string {
  let digits = '';
  for (let i = 0; i < 16; i += 1) {
    digits += String(crypto.randomInt(0, 10));
  }
  return digits;
}

export function generateCryptoSeed(): number {
  seedCounter = (seedCounter + 1) >>> 0;
  const randomInt = crypto.randomInt(1, 0xffffffff);
  return ((randomInt ^ seedCounter) >>> 0) || 1;
}

export function generateOpaqueIdToken(byteCount = 24): string {
  return crypto.randomBytes(byteCount).toString('base64url');
}

export function hmacSha256Hex(secret: string, message: string): string {
  return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

export function computeQrWindowStep(
  rotationSeconds = 30,
  nowMs: number = Date.now(),
): number {
  const safeRotation = Math.max(10, rotationSeconds);
  return Math.floor(nowMs / (safeRotation * 1000));
}

export function deriveRotatingQrToken(params: {
  readonly secret: string;
  readonly sessionId: string;
  readonly windowStep: number;
}): string {
  return hmacSha256Hex(
    params.secret,
    `qr-v1:${params.sessionId}:${params.windowStep}`,
  ).slice(0, 32);
}
