import { createApp } from './app';
import { config } from './config';

// Entry point: build the app, start listening, and wire graceful shutdown that
// stops background sweepers and closes the HTTP server so the process exits
// cleanly on SIGINT/SIGTERM.

const { app, stop } = createApp();

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console -- startup banner
  console.log(`user-data-api listening on http://localhost:${config.port}`);
});

function shutdown(signal: string): void {
  // eslint-disable-next-line no-console -- shutdown log
  console.log(`\n${signal} received, shutting down...`);
  stop(); // clear cache sweeper + rate-limiter sweeper
  server.close(() => {
    // eslint-disable-next-line no-console -- shutdown log
    console.log('HTTP server closed. Bye.');
    process.exit(0);
  });
  // Failsafe: force exit if connections do not drain promptly.
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
