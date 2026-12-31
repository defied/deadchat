import './httpTimeouts';
import http from 'http';
import app from './app';
import { config } from './config';
import { runMigrations } from './db/migrate';
import { getCachedOllamaUrlOverride } from './services/appSettings';
import { listBackends, startBackendMonitor } from './services/ollamaBackends';
import { listOpenAiBackends, startOpenAiBackendHealth } from './services/openaiBackends';
import { startLmStudioPins } from './services/lmstudio';
import { createWebSocketServer } from './ws/index';
import { countMissingMediaFiles } from './services/mediaStore';
import { startWorker } from './services/worker';
import { setGpuBusyCheck } from './services/jobQueue';
import { gpuHeld } from './services/screenplay/gpuGate';
import { resumeAnalyses } from './services/cases/analysis';
import { resumeHunts } from './services/screenplay/sounds/gatherer';
import { resumeFinds } from './services/screenplay/finds/finder';
import { resumeReviews } from './services/screenplay/review';
import { resumeBreakdowns } from './services/screenplay/breakdown';
import { resumeAssistant } from './services/screenplay/assistant/assistant';
import { resumeExamples } from './services/screenplay/examples/examples';
import { startScheduler } from './services/scheduler';
import { startInfluencerAutomation } from './services/influencers/automation';

// Run database migrations
console.log('[startup] Running database migrations...');
runMigrations();
console.log('[startup] Migrations complete.');

// Create HTTP server
const server = http.createServer(app);

// Attach WebSocket server
createWebSocketServer(server);

// Start listening
server.listen(config.port, () => {
  console.log(`[startup] Deadchat backend running on port ${config.port}`);
  startBackendMonitor(getCachedOllamaUrlOverride);
  console.log(`[startup] Ollama backends: ${listBackends().map((b) => `${b.id}=${b.url}`).join(', ')}`);
  startOpenAiBackendHealth();
  startLmStudioPins();
  const oa = listOpenAiBackends();
  if (oa.length) console.log(`[startup] OpenAI-compatible backends (e.g. LM Studio): ${oa.map((b) => `${b.id}=${b.url}`).join(', ')}`);
  console.log(`[startup] Default model: ${config.ollamaModel}`);
  console.log(`[startup] ComfyUI endpoint: ${config.comfyuiUrl}`);
  console.log(`[startup] Media dir: ${config.mediaDir}`);
  const media = countMissingMediaFiles();
  if (media.missing > 0) {
    console.warn(
      `[startup] ${media.missing} of ${media.total} media files are missing from ${config.mediaDir}. ` +
        'If that number grows after restarts, MEDIA_DIR is not on persistent storage.',
    );
  }
  console.log(`[startup] Database: ${config.dbPath}`);
  console.log(`[startup] WebSocket available at ws://localhost:${config.port}/ws`);

  if (config.runWorker) {
    setGpuBusyCheck(gpuHeld);
    startWorker();
    resumeAnalyses();
    resumeHunts();
    resumeFinds();
    resumeReviews();
    resumeBreakdowns();
    resumeExamples();
    resumeAssistant();
    startScheduler();
    startInfluencerAutomation();
  } else {
    console.log('[startup] Worker/scheduler disabled (RUN_WORKER=false)');
  }
});
