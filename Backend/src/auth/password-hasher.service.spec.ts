import * as argon2 from 'argon2';
import { PasswordHasher } from './password-hasher.service';

describe('PasswordHasher', () => {
  it('stores passwords as Argon2id hashes that verify without retaining plaintext', async () => {
    const password = 'correct horse battery staple';
    const hash = await new PasswordHasher().hash(password);

    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain(password);
    await expect(argon2.verify(hash, password)).resolves.toBe(true);
    await expect(argon2.verify(hash, 'wrong password')).resolves.toBe(false);
    await expect(new PasswordHasher().verify(hash, password)).resolves.toBe(
      true,
    );

    const argon2iHash = await argon2.hash(password, {
      type: argon2.argon2i,
    });
    await expect(
      new PasswordHasher().verify(argon2iHash, password),
    ).resolves.toBe(false);
  });
});
