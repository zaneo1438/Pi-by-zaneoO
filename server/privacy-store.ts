import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

interface PrivacyEntry {
  salt: string;
  hash: string;
}

/**
 * Password-protected "private session" registry.
 *
 * Maps a session JSONL file path to a scrypt password hash. Private sessions
 * are excluded from long-term memory injection and require a password to open.
 * Passwords are never stored in plaintext.
 */
export class PrivacyStore {
  private data: Record<string, PrivacyEntry> = {};

  constructor(private readonly file: string) {
    this.load();
  }

  private load(): void {
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, "utf-8")) as unknown;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          this.data = raw as Record<string, PrivacyEntry>;
        }
      }
    } catch {
      this.data = {};
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.data, null, 2), "utf-8");
    } catch {
      /* best-effort persistence */
    }
  }

  private key(file: string): string {
    return resolve(file);
  }

  isPrivate(file: string): boolean {
    return Boolean(this.data[this.key(file)]);
  }

  setPrivate(file: string, password: string): void {
    const salt = randomBytes(16).toString("hex");
    const hash = scryptSync(password, salt, 32).toString("hex");
    this.data[this.key(file)] = { salt, hash };
    this.persist();
  }

  verify(file: string, password: string): boolean {
    const entry = this.data[this.key(file)];
    if (!entry) return false;
    try {
      const hash = scryptSync(password, entry.salt, 32);
      const expected = Buffer.from(entry.hash, "hex");
      return hash.length === expected.length && timingSafeEqual(hash, expected);
    } catch {
      return false;
    }
  }

  removePrivate(file: string): void {
    delete this.data[this.key(file)];
    this.persist();
  }
}
