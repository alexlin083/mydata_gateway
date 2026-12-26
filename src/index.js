import { readConfig } from './config.js';
import { openAudit } from './audit.js';
import { createRuns } from './runs.js';
import { createApp } from './server.js';

const config = readConfig();
const audit = openAudit(config.databaseFile);
const runs = createRuns({ audit, approvalTimeoutMs: config.approvalTimeoutMs });
const server = createApp({ config, runs, audit }).listen(config.port, (error) => {
  if (error) throw error;
  console.log(JSON.stringify({ event: 'server.started', version: config.version, commit: config.commit, port: config.port, model: config.geminiKey ? config.geminiModel : null }));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { server.close(() => { audit.close(); process.exit(0); }); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); });
}
