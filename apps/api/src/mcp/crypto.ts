import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { McpError } from './errors.ts';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const AAD = Buffer.from('bob.mcp.credential.v1', 'utf8');
const MAX_CREDENTIAL_CHARS = 4096;

export interface CredentialCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

function parseKey(encodedKey: string): Buffer {
  if (encodedKey.trim() === '') throw new McpError('mcp_credentials_unavailable');
  let key: Buffer;
  try {
    key = Buffer.from(encodedKey.trim(), 'base64');
  } catch {
    throw new McpError('mcp_credentials_unavailable');
  }
  if (key.length !== 32) throw new McpError('mcp_credentials_unavailable');
  return key;
}

/** AES-256-GCM at rest: random 96-bit IV, authenticated tag, versioned compact string. */
export function createCredentialCipher(encodedKey: string): CredentialCipher {
  const key = parseKey(encodedKey);
  return {
    encrypt(plaintext: string): string {
      if (plaintext.length === 0 || plaintext.length > MAX_CREDENTIAL_CHARS) throw new McpError('mcp_invalid_request');
      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      cipher.setAAD(AAD);
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
    },
    decrypt(ciphertext: string): string {
      const parts = ciphertext.split('.');
      if (parts.length !== 4 || parts[0] !== VERSION) throw new McpError('mcp_credentials_unavailable');
      const iv = Buffer.from(parts[1] ?? '', 'base64url');
      const tag = Buffer.from(parts[2] ?? '', 'base64url');
      const data = Buffer.from(parts[3] ?? '', 'base64url');
      if (iv.length !== 12 || tag.length !== 16) throw new McpError('mcp_credentials_unavailable');
      try {
        const decipher = createDecipheriv(ALGORITHM, key, iv);
        decipher.setAAD(AAD);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      } catch {
        throw new McpError('mcp_credentials_unavailable');
      }
    },
  };
}
