import { resolve } from "node:path";

const SENSITIVE_KEYWORDS = ["password", "secret", "token", "apikey", "api_key", "privatekey", "private_key"];

export function redactPersonalPath(value: string): string {
  const home = process.env.HOME;
  if (!home) {
    return value;
  }
  return value.split(home).join("~");
}

export function validatePathInput(value: string, label: string): string {
  const home = process.env.HOME ?? "";
  let normalized = value;

  if (value === "~") {
    normalized = home || value;
  } else if (value.startsWith("~/") && home) {
    normalized = `${home}/${value.slice(2)}`;
  }

  const resolved = resolve(normalized);

  // Basic hardening against control chars and shell-injection style payloads.
  if (/\0|\r|\n/.test(value)) {
    throw new Error(`Invalid ${label}: contains control characters`);
  }

  return resolved;
}

export function assertNoSensitiveKeys(obj: Record<string, unknown>, context: string): void {
  for (const key of Object.keys(obj)) {
    const normalized = key.toLowerCase();
    if (SENSITIVE_KEYWORDS.some((k) => normalized.includes(k))) {
      throw new Error(`Sensitive key detected in ${context}: ${key}`);
    }
  }
}

export function sanitizeFilename(input: string): string {
  const normalized = input
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  return normalized.length > 0 ? normalized.slice(0, 120) : "playlist";
}
