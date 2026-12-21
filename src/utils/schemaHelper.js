const db = require('../config/db');
const oracledb = require('oracledb');
const logger = require('./logger');

let cachedNocPermissionSource = null;

/**
 * Resolves which table (if any) in the connected Oracle schema owns NOCAPPLYPERMISSION.
 * Avoids inventing columns while preventing ORA-00904 if the column is on MASFACILITIES
 * or absent in the current database schema.
 */
async function resolveNocPermissionColumn() {
  if (cachedNocPermissionSource) {
    return cachedNocPermissionSource;
  }

  try {
    const res = await db.execute(
      `SELECT TABLE_NAME
       FROM USER_TAB_COLUMNS
       WHERE TABLE_NAME IN ('MASFACILITYTYPES', 'MASFACILITIES')
         AND COLUMN_NAME = 'NOCAPPLYPERMISSION'`,
      {},
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const tables = new Set((res.rows || []).map((r) => String(r.TABLE_NAME || r.table_name || '').toUpperCase()));

    if (tables.has('MASFACILITYTYPES')) {
      cachedNocPermissionSource = {
        selectExpr: `nvl(t.NOCApplyPermission,'N') as NOCPermission`,
        groupByExpr: `t.NOCApplyPermission, `
      };
    } else if (tables.has('MASFACILITIES')) {
      cachedNocPermissionSource = {
        selectExpr: `nvl(f.NOCApplyPermission,'N') as NOCPermission`,
        groupByExpr: `f.NOCApplyPermission, `
      };
    } else {
      logger.warn('Schema check: NOCAPPLYPERMISSION column not found on MASFACILITYTYPES or MASFACILITIES; defaulting NOCPermission to N. DBA verification required.');
      cachedNocPermissionSource = {
        selectExpr: `'N' as NOCPermission`,
        groupByExpr: ''
      };
    }
  } catch (err) {
    logger.warn(`Schema check failed for NOCAPPLYPERMISSION [code=${err?.code || err?.errorNum || 'N/A'}]: ${err.message}. Defaulting NOCPermission to N.`);
    cachedNocPermissionSource = {
      selectExpr: `'N' as NOCPermission`,
      groupByExpr: ''
    };
  }

  return cachedNocPermissionSource;
}

function resetNocPermissionCache() {
  cachedNocPermissionSource = null;
}

module.exports = {
  resolveNocPermissionColumn,
  resetNocPermissionCache
};
