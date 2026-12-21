import { describe, expect, it } from "vitest";
import { DB_ENV_VARS } from "@/lib/db/env";
import { serverSchema } from "@/lib/env";
import { clearHermeticEnv, HERMETIC_ENV_KEYS } from "./hermetic-env";

describe("hermetisk testmiljö", () => {
  it("setupfilen har redan tömt nycklarna när testfilen laddas", () => {
    const present = HERMETIC_ENV_KEYS.filter((key) => key in process.env);
    expect(present).toEqual([]);
  });

  it("tömmer Redis, databas, modellval och nycklar men behåller Node och testernas egna val", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      PATH: "/usr/bin",
      CI: "true",
      SAJTMASKIN_TEST_CHROMIUM_PATH: "/opt/chromium",
      SAJTMASKIN_LIVE_TESTS: "1",
      REDIS_URL: "redis://example",
      KV_URL: "redis://example",
      UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "token",
      KV_REST_API_URL: "https://example.upstash.io",
      KV_REST_API_TOKEN: "token",
      POSTGRES_URL: "postgres://example",
      DATABASE_URL: "postgres://example",
      SAJTMASKIN_MODEL_ANTHROPIC: "annan-modell",
      SAJTMASKIN_MODEL_PREMIUM: "annan-modell",
      SAJTMASKIN_ASSIST_MODEL: "annan-modell",
      OPENAI_API_KEY: "sk-example",
      NEXT_PUBLIC_AUTOFIX_MAX_PER_CHAT: "9",
    };

    clearHermeticEnv(env);

    expect(env).toEqual({
      NODE_ENV: "test",
      PATH: "/usr/bin",
      CI: "true",
      SAJTMASKIN_TEST_CHROMIUM_PATH: "/opt/chromium",
      SAJTMASKIN_LIVE_TESTS: "1",
    });
  });

  it("täcker varje nyckel i serverSchema och varje databasnamn", () => {
    const covered = new Set(HERMETIC_ENV_KEYS);
    const required = [...Object.keys(serverSchema.shape), ...DB_ENV_VARS].filter(
      (key) => key !== "NODE_ENV",
    );
    expect(required.filter((key) => !covered.has(key))).toEqual([]);
  });
});
