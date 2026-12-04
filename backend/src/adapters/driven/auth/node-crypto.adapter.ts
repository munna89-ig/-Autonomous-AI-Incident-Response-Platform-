import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AuthCryptoPort } from '../../../domain/ports/driven/auth-tokens.port.js';

export class NodeAuthCrypto implements AuthCryptoPort {
  generateId(): string {
    return randomUUID();
  }

  generateResetToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }
}
