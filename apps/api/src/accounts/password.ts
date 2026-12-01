// argon2id via @node-rs/argon2 (prebuilt binaries, no node-gyp). The library's defaults ARE argon2id at
// OWASP's recommended cost (m=19 MiB, t=2, p=1), so we pass nothing; a test asserts the "$argon2id$" prefix.
// (Algorithm is a const enum in its typings, which esbuild/vitest can't inline, another reason to lean on the default.)
import { hash, verify } from "@node-rs/argon2";

export const MIN_PASSWORD_LENGTH = 10;

export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false; // malformed hash in the row: treat as a wrong password, never a 500
  }
}

// Verified against when the email is unknown, so "no such user" costs the same time as "wrong password".
let dummyHash: Promise<string> | undefined;
export async function burnVerify(password: string): Promise<false> {
  dummyHash ??= hash("commons-dummy-password-for-timing");
  await verifyPassword(await dummyHash, password);
  return false;
}
