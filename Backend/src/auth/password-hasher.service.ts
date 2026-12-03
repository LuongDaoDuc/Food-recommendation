import { Injectable, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

@Injectable()
export class PasswordHasher implements OnModuleInit {
  private dummyHash: string | undefined;

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hash(randomBytes(32).toString('base64url'));
  }

  hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  async verify(hash: string | null, password: string): Promise<boolean> {
    const hashToVerify =
      hash ??
      this.dummyHash ??
      (await this.hash(randomBytes(32).toString('base64url')));
    if (!hashToVerify.startsWith('$argon2id$')) {
      return false;
    }

    return argon2.verify(hashToVerify, password);
  }
}
