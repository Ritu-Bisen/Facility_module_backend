const app = require('./app');
const { initialize, close } = require('./config/db');
const logger = require('./utils/logger');

const PORT = process.env.PORT || 3001;
let server = null;
let isShuttingDown = false;

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.warn(`Received ${signal}. Starting graceful shutdown...`);

  try {
    if (server) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        setTimeout(resolve, 5000).unref();
      });
    }
    await close();
    logger.info('Graceful shutdown completed');
    process.exit(0);
  } catch (err) {
    logger.error(`Error during graceful shutdown [code=${err?.code || 'N/A'}]: ${err.message}`);
    process.exit(1);
  }
}

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  const code = reason?.code || reason?.errorNum || 'UNHANDLED_REJECTION';
  const stack = reason instanceof Error ? `\n${reason.stack}` : '';
  logger.error(`Unhandled Promise Rejection [code=${code}]: ${msg}${stack}`);
});

process.on('uncaughtException', (err) => {
  const code = err?.code || err?.errorNum || 'UNCAUGHT_EXCEPTION';
  logger.error(`Uncaught Exception [code=${code}]: ${err.message}\n${err.stack}`);
  gracefulShutdown('UNCAUGHT_EXCEPTION');
});

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

async function startup() {
  try {
    logger.info('Starting application...');
    await initialize();

    server = app.listen(PORT, () => {
      logger.info(`Server is running on port ${PORT}`);
    });

    // Guard against hung requests/sockets behind IIS ARR reverse proxy
    server.requestTimeout = parseInt(process.env.HTTP_REQUEST_TIMEOUT_MS, 10) || 120000;
    server.keepAliveTimeout = parseInt(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS, 10) || 65000;
    server.headersTimeout = parseInt(process.env.HTTP_HEADERS_TIMEOUT_MS, 10) || 66000;
  } catch (err) {
    logger.error(`Startup error [code=${err?.code || err?.errorNum || 'N/A'}]: ${err.message}`);
    process.exit(1);
  }
}

startup();
