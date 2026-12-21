import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { EmailLanguage, emailLanguage } from './email-templates';

/**
 * Envelope encryption for e-mail outbox payloads (recipient + raw token).
 *
 *  - every row gets a fresh 256-bit data key; the payload is sealed with
 *    AES-256-GCM under that key (nonce 12 B, tag appended to the ciphertext);
 *  - the data key is wrapped with the master key (EMAIL_OUTBOX_KEY), also
 *    AES-256-GCM, stored as nonce || ciphertext || tag;
 *  - the outbox id and message type are bound as additional authenticated
 *    data, so a ciphertext copied to another row fails to decrypt.
 *
 * The database therefore never holds a usable token: only its SHA-256 digest
 * (token tables) and this ciphertext, which is purged once the row finishes.
 */
export interface OutboxPayload {
  recipient: string;
  rawToken: string;
  /** Ch.95; rows sealed before it have none and are sent in English. */
  language?: EmailLanguage;
  /** Ch.132 support_reply only (rawToken is empty): the question's subject and the answer. */
  subject?: string;
  reply?: string;
  /** Ch.151 plan_reminder only: the plan's first day (YYYY-MM-DD). */
  planStart?: string;
}

export interface SealedPayload {
  payloadCiphertext: Buffer;
  payloadNonce: Buffer;
  wrappedDataKey: Buffer;
  encryptionKeyId: string;
  encryptionKeyVersion: string;
}

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const OUTBOX_KEY_VERSION = '1';

export class OutboxDecryptError extends Error {
  constructor() {
    super('Outbox payload could not be decrypted.');
  }
}

/** Parse EMAIL_OUTBOX_KEY: 32 bytes encoded as base64 / base64url (or 64 hex chars). */
export function parseOutboxKey(value: string): Buffer {
  const trimmed = value.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error('EMAIL_OUTBOX_KEY must encode exactly 32 bytes (base64 or 64 hex characters).');
  }
  return key;
}

function seal(key: Buffer, plaintext: Buffer, aad: Buffer): { nonce: Buffer; sealed: Buffer } {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, sealed: Buffer.concat([body, cipher.getAuthTag()]) };
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (nonce.length !== NONCE_BYTES || sealed.length < TAG_BYTES) {
    throw new OutboxDecryptError();
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new OutboxDecryptError();
  }
}

export class OutboxCrypto {
  constructor(
    private readonly masterKey: Buffer,
    readonly keyId: string,
  ) {
    if (masterKey.length !== KEY_BYTES) {
      throw new Error('Outbox master key must be 32 bytes.');
    }
  }

  private aad(outboxId: string, messageType: string): Buffer {
    return Buffer.from(`email_outbox:${outboxId}:${messageType}`, 'utf8');
  }

  encrypt(outboxId: string, messageType: string, payload: OutboxPayload): SealedPayload {
    const aad = this.aad(outboxId, messageType);
    const dataKey = randomBytes(KEY_BYTES);
    try {
      const body = seal(dataKey, Buffer.from(JSON.stringify(payload), 'utf8'), aad);
      const wrapped = seal(this.masterKey, dataKey, aad);
      return {
        payloadCiphertext: body.sealed,
        payloadNonce: body.nonce,
        wrappedDataKey: Buffer.concat([wrapped.nonce, wrapped.sealed]),
        encryptionKeyId: this.keyId,
        encryptionKeyVersion: OUTBOX_KEY_VERSION,
      };
    } finally {
      dataKey.fill(0);
    }
  }

  decrypt(
    outboxId: string,
    messageType: string,
    row: {
      payloadCiphertext: Uint8Array;
      payloadNonce: Uint8Array;
      wrappedDataKey: Uint8Array;
      encryptionKeyId: string | null;
    },
  ): OutboxPayload {
    if (row.encryptionKeyId !== this.keyId) {
      throw new OutboxDecryptError();
    }
    const aad = this.aad(outboxId, messageType);
    const wrapped = Buffer.from(row.wrappedDataKey);
    const dataKey = open(this.masterKey, wrapped.subarray(0, NONCE_BYTES), wrapped.subarray(NONCE_BYTES), aad);
    try {
      const plaintext = open(dataKey, Buffer.from(row.payloadNonce), Buffer.from(row.payloadCiphertext), aad);
      const parsed = JSON.parse(plaintext.toString('utf8')) as Partial<OutboxPayload>;
      if (typeof parsed.recipient !== 'string' || typeof parsed.rawToken !== 'string') {
        throw new OutboxDecryptError();
      }
      const payload: OutboxPayload = {
        recipient: parsed.recipient, rawToken: parsed.rawToken, language: emailLanguage(parsed.language),
      };
      if (typeof parsed.subject === 'string') payload.subject = parsed.subject;
      if (typeof parsed.reply === 'string') payload.reply = parsed.reply;
      if (typeof parsed.planStart === 'string') payload.planStart = parsed.planStart;
      return payload;
    } catch (error) {
      if (error instanceof OutboxDecryptError) throw error;
      throw new OutboxDecryptError();
    } finally {
      dataKey.fill(0);
    }
  }
}
