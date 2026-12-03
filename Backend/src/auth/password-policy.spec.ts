import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto, ResetPasswordDto } from './dto/password.dto';
import { RegisterDto } from './dto/register.dto';
import { isAcceptableNewPassword } from './password-policy';

const FORMS: Array<[string, (password: string) => object, string]> = [
  ['register', (p) => plainToInstance(RegisterDto, { email: 'a@example.com', password: p }), 'password'],
  ['reset', (p) => plainToInstance(ResetPasswordDto, { token: 'a'.repeat(43), newPassword: p }), 'newPassword'],
  ['change', (p) => plainToInstance(ChangePasswordDto, { currentPassword: 'x', newPassword: p }), 'newPassword'],
];

const rulesFor = (dto: object, field: string) =>
  Object.keys(validateSync(dto).find((e) => e.property === field)?.constraints ?? {}).sort();

describe.each(FORMS)('new password policy: %s', (_name, make, field) => {
  it.each([
    ['8 characters', 'abcde1!x'],
    ['128 characters', `1!${'a'.repeat(126)}`],
    ['accented letters and a space', 'mật khẩu 1!'],
    ['underscore is special', 'abcdef1_'],
  ])('accepts %s', (_case, password) => {
    expect(rulesFor(make(password), field)).toEqual([]);
    expect(isAcceptableNewPassword(password)).toBe(true);
  });

  it.each([
    ['7 characters', 'abcd1!x', ['isLength']],
    ['129 characters', `1!${'a'.repeat(127)}`, ['isLength']],
    ['no digit', 'abcdefg!', ['matches']],
    ['no special character', 'abcdefg1', ['matches']],
    ['a space is not special', 'abcd efg1', ['matches']],
    ['an accented letter is not special', 'mậtkhẩu12', ['matches']],
    ['a decomposed accent is not special', 'mậtkhẩu12'.normalize('NFD'), ['matches']],
    ['only spaces', ' '.repeat(12), ['matches']],
    ['too short and no digit', 'ab!', ['isLength', 'matches']],
  ])('rejects %s', (_case, password, rules) => {
    expect(rulesFor(make(password), field)).toEqual(rules);
    expect(isAcceptableNewPassword(password)).toBe(false);
  });
});

describe('login', () => {
  const login = (password: string) =>
    rulesFor(plainToInstance(LoginDto, { email: 'a@example.com', password }), 'password');

  it('accepts passwords from the earlier policy and new 8-character ones', () => {
    expect(login('a sufficiently long password')).toEqual([]);
    expect(login('abcde1!x')).toEqual([]);
  });

  it('still rejects an empty or oversized password before hashing', () => {
    expect(login('')).toEqual(['isNotEmpty']);
    expect(login('a'.repeat(129))).toEqual(['maxLength']);
  });
});
