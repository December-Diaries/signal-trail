import { applyD1Migrations, env } from "cloudflare:test";

// Runs once per test file, before any test. The Workers Vitest integration
// gives every test its own isolated storage, seeded from this baseline.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

for (const statement of env.TEST_SEED ?? []) {
  await env.DB.prepare(statement).run();
}
