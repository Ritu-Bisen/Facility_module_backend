const oracledb = require('oracledb');
const path = require('path');
const logger = require('../utils/logger');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config(); // Fallback to current working directory .env if any

let pool = null;
let poolPromise = null;
let poolMonitorInterval = null;

function readIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const DB_POOL_MIN = readIntEnv('DB_POOL_MIN', 20);
const DB_POOL_MAX = readIntEnv('DB_POOL_MAX', 30);
const DB_POOL_INCREMENT = readIntEnv('DB_POOL_INCREMENT', 5);
const DB_POOL_TIMEOUT = readIntEnv('DB_POOL_TIMEOUT_SECONDS', 300);
const DB_QUEUE_TIMEOUT_MS = readIntEnv('DB_QUEUE_TIMEOUT_MS', 30000);
const DB_POOL_PING_INTERVAL = readIntEnv('DB_POOL_PING_INTERVAL', 60);
const DB_CONNECT_TIMEOUT = readIntEnv('DB_CONNECT_TIMEOUT_SECONDS', 15);
const DB_TRANSPORT_CONNECT_TIMEOUT = readIntEnv('DB_TRANSPORT_CONNECT_TIMEOUT_SECONDS', 10);
const DB_EXPIRE_TIME = readIntEnv('DB_EXPIRE_TIME_MINUTES', 2);
const DB_CALL_TIMEOUT_MS = readIntEnv('DB_CALL_TIMEOUT_MS', 60000);
const DB_POOL_MONITOR_INTERVAL_MS = readIntEnv('DB_POOL_MONITOR_INTERVAL_MS', 60000);
const DB_HIGH_LOAD_LOG_THROTTLE_MS = readIntEnv('DB_HIGH_LOAD_LOG_THROTTLE_MS', 5000);
let lastHighLoadWarnAt = 0;

// Fetch larger batches per Oracle round-trip for dropdowns and large tables
oracledb.fetchArraySize = readIntEnv('DB_FETCH_ARRAY_SIZE', 1000);
oracledb.prefetchRows = readIntEnv('DB_PREFETCH_ROWS', 1000);

function getWalletPath() {
  return process.env.WALLET_DIR
    ? path.resolve(__dirname, '../../', process.env.WALLET_DIR)
    : path.resolve(__dirname, '../../Wallet_cgmsclm');
}

function getPoolStats() {
  if (!pool) {
    return {
      status: 'closed',
      connectionsOpen: 0,
      connectionsInUse: 0,
      poolMin: 0,
      poolMax: 0,
      poolIncrement: 0,
      poolTimeout: 0,
      queueTimeout: 0,
      poolPingInterval: 0,
      utilizationPct: 0,
      requestsQueued: 0
    };
  }

  let requestsQueued = 0;
  let requestTimeouts = 0;
  if (typeof pool.getStatistics === 'function') {
    try {
      const s = pool.getStatistics();
      if (s) {
        if (typeof s.currentQueueLength === 'number') {
          requestsQueued = s.currentQueueLength;
        } else if (typeof s.requestsEnqueued === 'number' && typeof s.requestsDequeued === 'number') {
          requestsQueued = Math.max(0, s.requestsEnqueued - s.requestsDequeued - (s.requestTimeouts || 0));
        }
        if (typeof s.requestTimeouts === 'number') {
          requestTimeouts = s.requestTimeouts;
        }
      }
    } catch (_) {
      // Ignore if statistics are disabled
    }
  }

  const utilizationPct = pool.poolMax > 0
    ? Math.round((pool.connectionsInUse / pool.poolMax) * 100)
    : 0;

  return {
    status: 'open',
    connectionsOpen: pool.connectionsOpen,
    connectionsInUse: pool.connectionsInUse,
    poolMin: pool.poolMin,
    poolMax: pool.poolMax,
    poolIncrement: pool.poolIncrement,
    poolTimeout: pool.poolTimeout,
    queueTimeout: pool.queueTimeout,
    poolPingInterval: pool.poolPingInterval,
    utilizationPct,
    requestsQueued,
    requestTimeouts
  };
}

function logPoolStats(context = 'monitor', level = 'info') {
  const stats = getPoolStats();
  const msg = `Oracle Pool [${context}] status=${stats.status} connectionsOpen=${stats.connectionsOpen} connectionsInUse=${stats.connectionsInUse} utilization=${stats.utilizationPct}% requestsQueued=${stats.requestsQueued} requestTimeouts=${stats.requestTimeouts ?? 0} poolMin=${stats.poolMin} poolMax=${stats.poolMax} poolIncrement=${stats.poolIncrement} poolTimeout=${stats.poolTimeout}s queueTimeout=${stats.queueTimeout}ms pingInterval=${stats.poolPingInterval}s`;
  if (level === 'error') {
    logger.error(msg);
  } else if (level === 'warn') {
    logger.warn(msg);
  } else {
    logger.info(msg);
  }
  return stats;
}

function maybeLogHighLoad(p, context) {
  if (p.connectionsInUse < Math.ceil(p.poolMax * 0.8)) return;
  const now = Date.now();
  if (now - lastHighLoadWarnAt < DB_HIGH_LOAD_LOG_THROTTLE_MS) return;
  lastHighLoadWarnAt = now;
  logPoolStats(context, 'warn');
}

function startPoolMonitor() {
  if (poolMonitorInterval || DB_POOL_MONITOR_INTERVAL_MS <= 0) return;

  poolMonitorInterval = setInterval(() => {
    if (!pool) return;
    const stats = getPoolStats();
    const highThreshold = Math.max(1, Math.floor(stats.poolMax * 0.8));
    if (stats.connectionsInUse >= highThreshold) {
      logPoolStats('high-utilization', 'warn');
    } else {
      logPoolStats('periodic', 'info');
    }
  }, DB_POOL_MONITOR_INTERVAL_MS);

  // Do not prevent process exit in CLI/tests
  if (typeof poolMonitorInterval.unref === 'function') {
    poolMonitorInterval.unref();
  }
}

function stopPoolMonitor() {
  if (poolMonitorInterval) {
    clearInterval(poolMonitorInterval);
    poolMonitorInterval = null;
  }
}

async function getPool() {
  if (pool && pool.status === oracledb.POOL_STATUS_OPEN) {
    return pool;
  }

  if (poolPromise) {
    return poolPromise;
  }

  poolPromise = (async () => {
    // Reuse existing default pool from node-oracledb cache only if its config matches current settings
    try {
      const existing = oracledb.getPool();
      if (existing && existing.status === oracledb.POOL_STATUS_OPEN) {
        const hasConfigProps =
          existing.poolIncrement !== undefined &&
          existing.poolTimeout !== undefined &&
          existing.queueTimeout !== undefined &&
          existing.poolPingInterval !== undefined;
        const configMatches =
          !hasConfigProps ||
          (existing.poolMin === DB_POOL_MIN &&
            existing.poolMax === DB_POOL_MAX &&
            existing.poolIncrement === DB_POOL_INCREMENT &&
            existing.poolTimeout === DB_POOL_TIMEOUT &&
            existing.queueTimeout === DB_QUEUE_TIMEOUT_MS &&
            existing.poolPingInterval === DB_POOL_PING_INTERVAL);

        if (configMatches) {
          pool = existing;
          startPoolMonitor();
          return pool;
        }

        logger.warn(
          `Existing Oracle pool configuration mismatch (min=${existing.poolMin}/${DB_POOL_MIN}, max=${existing.poolMax}/${DB_POOL_MAX}); closing outdated pool before reinitializing.`
        );
        if (typeof existing.close === 'function') {
          await existing.close(10);
        }
      }
    } catch (_) {
      // No default pool exists yet; create one below
    }

    const walletPath = getWalletPath();
    process.env.TNS_ADMIN = walletPath;

    pool = await oracledb.createPool({
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      connectString: process.env.DB_CONNECT_STRING,
      walletLocation: walletPath,
      walletPassword: process.env.WALLET_PASSWORD,
      poolMin: DB_POOL_MIN,
      poolMax: DB_POOL_MAX,
      poolIncrement: DB_POOL_INCREMENT,
      poolTimeout: DB_POOL_TIMEOUT,
      queueTimeout: DB_QUEUE_TIMEOUT_MS,
      poolPingInterval: DB_POOL_PING_INTERVAL,
      connectTimeout: DB_CONNECT_TIMEOUT,
      transportConnectTimeout: DB_TRANSPORT_CONNECT_TIMEOUT,
      expireTime: DB_EXPIRE_TIME,
      enableStatistics: true
    });

    logger.info(
      `Oracle Database connection pool initialized successfully (fetchArraySize=${oracledb.fetchArraySize}, prefetchRows=${oracledb.prefetchRows}, callTimeout=${DB_CALL_TIMEOUT_MS}ms, connectTimeout=${DB_CONNECT_TIMEOUT}s, transportConnectTimeout=${DB_TRANSPORT_CONNECT_TIMEOUT}s, expireTime=${DB_EXPIRE_TIME}m)`
    );
    logPoolStats('init', 'info');
    startPoolMonitor();
    return pool;
  })();

  try {
    return await poolPromise;
  } finally {
    poolPromise = null;
  }
}

async function initialize() {
  try {
    const walletPath = getWalletPath();
    process.env.TNS_ADMIN = walletPath;
    logger.info(`Oracle Client configured with wallet directory: ${walletPath}`);
    await getPool();
  } catch (err) {
    logger.error(`Error initializing Oracle DB Pool [code=${err.code || err.errorNum || 'N/A'}]: ${err.message}`);
  }
}

async function close() {
  stopPoolMonitor();
  try {
    if (poolPromise) {
      try {
        await poolPromise;
      } catch (_) {
        // Ignore initialization error during shutdown
      }
    }
    if (pool) {
      logPoolStats('shutdown', 'info');
      await pool.close(10);
      pool = null;
      logger.info('Oracle Database connection pool closed gracefully');
    }
  } catch (err) {
    logger.error(`Error closing Oracle DB Pool [code=${err.code || err.errorNum || 'N/A'}]: ${err.message}`);
  }
}

/**
 * Extracts bind placeholders from SQL query, ignoring strings and comments.
 */
function getPlaceholders(sql) {
  if (typeof sql !== 'string') return new Set();
  let cleaned = sql.replace(/--.*$/gm, '');
  cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, '');
  cleaned = cleaned.replace(/'(?:''|[^'])*'/g, '');
  const matches = cleaned.match(/:([a-zA-Z0-9_$]+)/g) || [];
  return new Set(matches.map((m) => m.slice(1).toLowerCase()));
}

/**
 * Sanitizes bind parameters to prevent Oracle NJS-098 errors:
 * - If SQL has 0 bind placeholders, ensures binds is empty ([] or {}).
 * - If binds is an object, strips keys that do not exist as placeholders in SQL.
 */
function sanitizeBinds(sql, binds) {
  if (!binds) return binds;
  if (Array.isArray(binds) && binds.length === 0) return binds;
  if (typeof binds === 'object' && !Array.isArray(binds) && Object.keys(binds).length === 0) return binds;

  const placeholders = getPlaceholders(sql);

  if (placeholders.size === 0) {
    if (Array.isArray(binds)) return [];
    if (typeof binds === 'object') return {};
    return binds;
  }

  if (typeof binds === 'object' && !Array.isArray(binds)) {
    const sanitized = {};
    for (const [key, val] of Object.entries(binds)) {
      if (placeholders.has(key.toLowerCase())) {
        sanitized[key] = val;
      }
    }
    return sanitized;
  }

  return binds;
}

function isBrokenConnectionError(err) {
  const msg = err?.message || '';
  return /NJS-(003|018|500|503|511|516)|ORA-12170|ORA-12541|ORA-03113|ORA-03114|ORA-12514|ORA-01012|ORA-02396|DPI-1080/i.test(msg);
}

function isPoolExhaustedError(err) {
  const msg = err?.message || '';
  return /NJS-040|NJS-047/i.test(msg);
}

async function execute(sql, binds = [], opts = {}) {
  const maxRetries = 2;
  let attempt = 0;

  while (attempt <= maxRetries) {
    let connection = null;
    let shouldDrop = false;
    try {
      const p = await getPool();
      maybeLogHighLoad(p, 'before-execute-high-load');
      connection = await p.getConnection();
      connection.callTimeout = Number.isInteger(opts.callTimeout) && opts.callTimeout >= 0
        ? opts.callTimeout
        : DB_CALL_TIMEOUT_MS;

      const options = { autoCommit: true, ...opts };
      const safeBinds = sanitizeBinds(sql, binds);
      const result = await connection.execute(sql, safeBinds, options);
      return result;
    } catch (err) {
      attempt++;
      const errCode = err?.code || err?.errorNum || 'N/A';

      if (isPoolExhaustedError(err)) {
        logPoolStats('pool-queue-error', 'error');
        logger.error(`Database pool acquisition error [code=${errCode}]: ${err.message}`);
        throw err;
      }

      if (isBrokenConnectionError(err)) {
        shouldDrop = true;
        if (attempt <= maxRetries) {
          logger.warn(`Database connection error [code=${errCode}], dropping broken connection and retrying (${attempt}/${maxRetries}): ${err.message}`);
          await new Promise((r) => setTimeout(r, 500 * attempt));
          continue;
        }
      }

      logger.error(`Database execution error [code=${errCode}]: ${err.message}`);
      throw err;
    } finally {
      if (connection) {
        try {
          if (shouldDrop) {
            await connection.close({ drop: true });
          } else {
            await connection.close();
          }
        } catch (closeErr) {
          logger.warn(`Error closing pooled DB connection [drop=${shouldDrop}]: ${closeErr.message}`);
        }
        connection = null;
      }
    }
  }
}

async function getConnection() {
  const p = await getPool();
  maybeLogHighLoad(p, 'getConnection-high-load');
  const conn = await p.getConnection();
  conn.callTimeout = DB_CALL_TIMEOUT_MS;

  const originalExecute = conn.execute.bind(conn);
  const originalClose = conn.close.bind(conn);

  conn.execute = async function (sql, ...args) {
    try {
      if (args.length === 0) {
        return await originalExecute(sql);
      }
      const [binds, options, ...rest] = args;
      const safeBinds = sanitizeBinds(sql, binds);
      if (args.length === 1) {
        return await originalExecute(sql, safeBinds);
      }
      return await originalExecute(sql, safeBinds, options, ...rest);
    } catch (err) {
      logger.error(`Database connection.execute error [code=${err?.code || err?.errorNum || 'N/A'}]: ${err.message}`);
      throw err;
    }
  };

  conn.close = async function (options) {
    try {
      if (options !== undefined) {
        return await originalClose(options);
      }
      return await originalClose();
    } catch (err) {
      logger.warn(`Error closing DB connection [code=${err?.code || err?.errorNum || 'N/A'}]: ${err.message}`);
      throw err;
    }
  };

  return conn;
}

module.exports = {
  initialize,
  close,
  execute,
  getConnection,
  getPoolStats,
  logPoolStats,
  oracledb
};
