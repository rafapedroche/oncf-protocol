import { once } from "node:events";
import { Application, Config, createHttpServer, WorkerLease } from "../implementations/typescript/dist/src/index.js";
import { loadSecret, publicBytes } from "../implementations/typescript/dist/src/crypto.js";

const host = process.env.ONCF_SANDBOX_HOST ?? "127.0.0.1";
const port = Number(process.env.ONCF_SANDBOX_PORT ?? process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error("ONCF_SANDBOX_PORT or PORT must be a valid port number.");
}

const config = Config.environment();
config.domain = process.env.ONCF_DOMAIN ?? process.env.RENDER_EXTERNAL_HOSTNAME ?? config.domain;
config.database = process.env.ONCF_DATABASE ?? ":memory:";
if (process.env.ONCF_SANDBOX_SEED !== undefined && !config.secretKey && !config.publicKey) {
  const encoded = process.env.ONCF_SANDBOX_SEED;
  const seed = Buffer.from(encoded, "base64");
  if (seed.length !== 32 || seed.toString("base64") !== encoded) {
    throw new Error("ONCF_SANDBOX_SEED must contain 32 bytes encoded as Base64.");
  }
  config.secretKey = seed.toString("base64url");
  config.publicKey = publicBytes(loadSecret(config.secretKey)).toString("base64url");
}
const app = new Application(config);
const server = createHttpServer(app);
const lease = new WorkerLease(app.store, app.clock);
try {
  lease.acquire();
} catch (error) {
  app.close();
  throw error;
}
try {
  server.listen(port, host);
  await once(server, "listening");
} catch (error) {
  lease.release();
  app.close();
  throw error;
}

let timer;
let delivery;
let stopping = false;
function tick() {
  delivery = app.outbox.tick(() => lease.assertOwned()).catch((error) => {
    console.error("ONCF delivery pass failed", error.message);
  }).finally(() => {
    if (!stopping) timer = setTimeout(tick, 5000);
  });
}

function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  server.close(async () => {
    await delivery;
    try {
      lease.release();
    } finally {
      app.close();
    }
  });
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
console.log(`ONCF sandbox for ${config.domain} listening on port ${server.address().port}`);
tick();
