import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    include: ["integration/*.js"],
    testTimeout: 30000,
    poolOptions: { workers: { wrangler: { configPath: "./wrangler.jsonc" }, isolatedStorage: false } }
  }
});
