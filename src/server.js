const app = require('./app');
const { initialize, close } = require('./config/db');
const { closePool: closeMariaPool } = require('./config/mariadb');
const logger = require('./utils/logger');

const PORT = Number(process.env.PORT) || 3002;
const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10) || 5000;
let server = null;
let startupPromise = null;
let isShuttingDown = false;

async function gracefulShutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.warn(`Received ${signal}. Starting graceful shutdown (pid=${process.pid})...`);

  try {
    if (server) {
      await new Promise((resolve) => {
        const forceTimer = setTimeout(() => {
          logger.warn('Graceful HTTP server close timed out; continuing pool shutdown');
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
          resolve();
        }, SHUTDOWN_TIMEOUT_MS);
        if (typeof forceTimer.unref === 'function') forceTimer.unref();

        server.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
      server = null;
    }

    await Promise.allSettled([close(), closeMariaPool()]);
    logger.info('Graceful shutdown completed');
    process.exit(exitCode);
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
  gracefulShutdown('UNCAUGHT_EXCEPTION', 1);
});

process.on('SIGINT', () => gracefulShutdown('SIGINT', 0));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));

function listenOnPort(port) {
  return new Promise((resolve, reject) => {
    const httpServer = app.listen(port);
    let settled = false;

    const onListening = () => {
      settled = true;
      httpServer.removeListener('error', onStartupError);
      httpServer.on('error', (err) => {
        logger.error(`HTTP server runtime error [code=${err?.code || 'N/A'}]: ${err.message}`);
      });
      resolve(httpServer);
    };

    const onStartupError = (err) => {
      if (settled) return;
      settled = true;
      httpServer.removeListener('listening', onListening);
      reject(err);
    };

    httpServer.once('listening', onListening);
    httpServer.once('error', onStartupError);
  });
}

async function startup(port = PORT) {
  if (server && server.listening) {
    logger.warn(`Startup skipped: server is already listening on port ${port} (pid=${process.pid})`);
    return server;
  }
  if (startupPromise) {
    return startupPromise;
  }

  startupPromise = (async () => {
    try {
      logger.info(`Starting application (pid=${process.pid}, port=${port})...`);
      await initialize();

      server = await listenOnPort(port);

      // Guard against hung requests/sockets behind IIS ARR reverse proxy
      server.requestTimeout = parseInt(process.env.HTTP_REQUEST_TIMEOUT_MS, 10) || 120000;
      server.keepAliveTimeout = parseInt(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS, 10) || 65000;
      server.headersTimeout = parseInt(process.env.HTTP_HEADERS_TIMEOUT_MS, 10) || 66000;

      logger.info(`Server is running on port ${server.address()?.port || port} (pid=${process.pid})`);
      return server;
    } catch (err) {
      const code = err?.code || err?.errorNum || 'STARTUP_ERROR';
      if (err?.code === 'EADDRINUSE') {
        logger.error(`Startup failed [code=EADDRINUSE]: Port ${port} is already in use. Ensure no other instance is running on port ${port}.`);
      } else {
        logger.error(`Startup error [code=${code}]: ${err.message}`);
      }
      await Promise.allSettled([close(), closeMariaPool()]);
      if (require.main === module) {
        process.exit(1);
      }
      throw err;
    } finally {
      startupPromise = null;
    }
  })();

  return startupPromise;
}

if (require.main === module) {
  startup();
}

module.exports = {
  startup,
  gracefulShutdown
};
