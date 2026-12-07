import { createTrafficRuntime } from './app.js';

const runtime = createTrafficRuntime();
const port = runtime.config.PORT;

const server = runtime.app.listen(port, () => {
  console.log(`Factory Traffic backend listening on http://localhost:${port}`);
  console.log(`SQLite DB: ${runtime.config.DB_PATH}`);
  if (runtime.recoveryResults.length > 0) {
    console.log(`Startup recovery processed ${runtime.recoveryResults.length} junction(s).`);
  }
});

function gracefulShutdown(signal) {
  console.log(`Received ${signal}, shutting down safely...`);
  server.close(() => {
    runtime.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
