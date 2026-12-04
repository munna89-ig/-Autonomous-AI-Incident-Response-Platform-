import bcrypt from 'bcryptjs';
import type { PasswordHasher } from '../../../domain/ports/driven/auth-tokens.port.js';

export class BcryptPasswordHasher implements PasswordHasher {
  constructor(private readonly rounds = 10) {}

  async hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, this.rounds);
  }

  async verify(plain: string, passwordHash: string): Promise<boolean> {
    if (!plain || !passwordHash) return false;
    return bcrypt.compare(plain, passwordHash);
  }
}
