import fs from "node:fs/promises";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SECRET_KEY_NAMES, type SecretKeyName } from "../shared/rpc.js";

export type SecretValues = Record<SecretKeyName, string>;

const EMPTY_SECRETS: SecretValues = {
  geminiApiKey: "",
  openaiApiKey: "",
  elevenlabsApiKey: "",
  yandexApiKey: "",
  googleApiKey: "",
};

/**
 * Stores optional cloud API keys in 0600 files inside `<dataDir>/plugins/<id>/secrets/`
 * (the exact plugin directory owned by BB) without registering flat `bb.settings.define`
 * host fields above the Guided Setup & Voice Studio UI.
 * Falls back to in-memory storage when running under `:memory:` test hosts.
 */
export class PluginSecretStore {
  private readonly secretsDir: string | null;
  private readonly memory = new Map<SecretKeyName, string>();

  constructor(bb: BbPluginApi) {
    let resolvedDir: string | null = null;
    try {
      const db = bb.storage.database();
      const dbPath = typeof db?.name === "string" ? db.name : "";
      if (dbPath && dbPath !== ":memory:" && path.isAbsolute(dbPath)) {
        resolvedDir = path.join(path.dirname(dbPath), "secrets");
      }
    } catch {
      resolvedDir = null;
    }
    this.secretsDir = resolvedDir;
  }

  async getAll(): Promise<SecretValues> {
    if (!this.secretsDir) {
      return {
        geminiApiKey: this.memory.get("geminiApiKey") ?? "",
        openaiApiKey: this.memory.get("openaiApiKey") ?? "",
        elevenlabsApiKey: this.memory.get("elevenlabsApiKey") ?? "",
        yandexApiKey: this.memory.get("yandexApiKey") ?? "",
        googleApiKey: this.memory.get("googleApiKey") ?? "",
      };
    }

    const result: SecretValues = { ...EMPTY_SECRETS };
    await Promise.all(
      SECRET_KEY_NAMES.map(async (key) => {
        try {
          const raw = await fs.readFile(path.join(this.secretsDir!, key), "utf8");
          result[key] = raw.trim();
        } catch {
          result[key] = "";
        }
      }),
    );
    return result;
  }

  async set(key: SecretKeyName, value: string | null): Promise<SecretValues> {
    const trimmed = typeof value === "string" ? value.trim() : "";

    if (!this.secretsDir) {
      if (trimmed) {
        this.memory.set(key, trimmed);
      } else {
        this.memory.delete(key);
      }
      return this.getAll();
    }

    const targetPath = path.join(this.secretsDir, key);
    if (!trimmed) {
      await fs.rm(targetPath, { force: true });
      return this.getAll();
    }

    await fs.mkdir(this.secretsDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(targetPath, trimmed, { encoding: "utf8", mode: 0o600 });
    await fs.chmod(targetPath, 0o600).catch(() => {});
    return this.getAll();
  }
}
