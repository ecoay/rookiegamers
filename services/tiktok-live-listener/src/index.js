import { loadConfig } from './config.js';
import { createConnection } from './connector.js';
import { logger } from './log.js';
import { Manager } from './manager.js';
import { createControlServer } from './server.js';

let config;
try { config = loadConfig(); } catch (err) { logger.error('bad configuration', { error: err.message }); process.exit(1); }

const manager = new Manager({ config, createConnection, logger });
const server = createControlServer({ manager, adminToken: config.adminToken });
server.listen(config.port, config.host, () => logger.info('control API listening', { host: config.host, port: config.port, portal: config.portal }));

for (const id of config.streamers) {
  try { manager.start(id); } catch (err) { logger.error('cannot autostart', { streamer: id, error: err.message }); }
}

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info('shutting down', { signal });
  server.close();
  await manager.stopAll().catch(err => logger.error('shutdown error', { error: err.message }));
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', err => logger.error('unhandled rejection', { error: err?.message ?? String(err) }));
