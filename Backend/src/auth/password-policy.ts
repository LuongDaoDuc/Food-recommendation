import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * At least one digit (0-9) and one special character: anything that is not a
 * letter (accented letters included), a number or whitespace.
 * Keep in step with `passwordProblem` in Frontend/src/passwordField.tsx.
 */
export const PASSWORD_PATTERN = /^(?=[\s\S]*[0-9])(?=[\s\S]*[^\p{L}\p{M}\p{N}\s])/u;

export const PASSWORD_RULE_TEXT =
  `${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters, with at least one digit and one special character`;

/** Same length count as @Length (a surrogate pair is one character). */
export function isAcceptableNewPassword(password: string): boolean {
  const length = [...password].length;
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH && PASSWORD_PATTERN.test(password);
}

/**
 * For passwords being SET (register, reset, change). Never use it for a
 * password being checked (login, current password): accounts made under the
 * earlier rule (12+ characters, any kind) must still be able to sign in.
 *
 * One @Matches only: two on the same field share the key `matches` in the
 * validation error.
 */
export function IsNewPassword() {
  return applyDecorators(
    ApiProperty({
      minLength: PASSWORD_MIN_LENGTH,
      maxLength: PASSWORD_MAX_LENGTH,
      writeOnly: true,
      description: `${PASSWORD_RULE_TEXT}.`,
    }),
    IsString(),
    Length(PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH),
    Matches(PASSWORD_PATTERN, {
      message: '$property must contain at least one digit and one special character',
    }),
  );
}
