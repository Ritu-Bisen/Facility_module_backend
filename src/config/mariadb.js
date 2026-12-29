const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config();

let pool = null;

function isConfigured() {
  return Boolean(
    process.env.MARIADB_HOST &&
    process.env.MARIADB_USER &&
    process.env.MARIADB_DATABASE
  );
}

function getPool() {
  if (!isConfigured()) {
    throw new Error('MariaDB configuration is missing (MARIADB_HOST, MARIADB_USER, MARIADB_DATABASE).');
  }
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.MARIADB_HOST,
      port: Number(process.env.MARIADB_PORT || 3306),
      user: process.env.MARIADB_USER,
      password: process.env.MARIADB_PASSWORD || '',
      database: process.env.MARIADB_DATABASE,
      waitForConnections: true,
      connectionLimit: Number(process.env.MARIADB_POOL_MAX || 10),
      queueLimit: 0,
      connectTimeout: Number(process.env.MARIADB_CONNECT_TIMEOUT_MS || 10000),
      dateStrings: true
    });
  }
  return pool;
}

async function getConnection() {
  return getPool().getConnection();
}

async function query(sql, params = []) {
  return getPool().query(sql, params);
}

async function closePool() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

module.exports = {
  isConfigured,
  getPool,
  getConnection,
  query,
  closePool
};
