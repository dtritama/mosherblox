// Add a delivery agent (one phone with its own Roblox sender account) and print its access token ONCE.
//   npm run agent:create -- --name "Redfinger 1"
// Running it again with the same name gives that agent a new token (the old one stops working).
// The token goes into the agent's settings on the phone; only its SHA-256 is stored here.
import nextEnv from "@next/env";
import postgres from "postgres";
import { createHash, randomBytes } from "node:crypto";

nextEnv.loadEnvConfig(process.cwd());

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const name = arg("name")?.trim().slice(0, 40);
if (!name) {
  console.error('Usage: npm run agent:create -- --name "Redfinger 1"');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set — copy .env.example to .env.local.");
  process.exit(1);
}

const token = `mba_${randomBytes(32).toString("base64url")}`;
const tokenHash = createHash("sha256").update(token).digest("hex");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const [existing] = await sql`SELECT id FROM delivery_agents WHERE name = ${name} LIMIT 1`;
  if (existing) {
    await sql`UPDATE delivery_agents SET token_hash = ${tokenHash}, enabled = true, updated_at = now() WHERE id = ${existing.id}`;
    console.log(`New token for agent "${name}" (the old token no longer works).`);
  } else {
    await sql`INSERT INTO delivery_agents (name, token_hash) VALUES (${name}, ${tokenHash})`;
    console.log(`Created agent "${name}".`);
  }
  console.log("\nAccess token (shown only now; put it in the agent's settings, never in chat or code):\n");
  console.log(`  ${token}\n`);
} finally {
  await sql.end();
}
