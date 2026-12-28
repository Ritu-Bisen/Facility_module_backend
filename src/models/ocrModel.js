const db = require('../config/db');
const oracledb = require('oracledb');

const OCR_USER_COLUMNS = 'USERID, EMAILID, FIRSTNAME, LASTNAME, USERTYPE, DISPLAYNAME, DEPMOBILE, ISOCR, ISOCRDEV';

function normalizeFlag(val) {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim().toUpperCase();
  return trimmed || null;
}

async function executeOcrUsersQuery(whereCondition, binds = {}) {
  const sql = `
    SELECT ${OCR_USER_COLUMNS}
    FROM usrusers
    WHERE 1=1 AND ${whereCondition}
    ORDER BY 1 DESC
  `;
  const result = await db.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows || [];
}

/**
 * Fetch OCR users from USRUSERS with optional query flags.
 */
async function getOcrUsers(filters = {}) {
  const conditions = [];
  const binds = {};

  const isocr = normalizeFlag(filters.isocr);
  const isocrdev = normalizeFlag(filters.isocrdev);

  if (isocr) {
    conditions.push('ISOCR = :isocr');
    binds.isocr = isocr;
  }
  if (isocrdev) {
    if (!isocr) {
      conditions.push('ISOCR IS NULL');
    }
    conditions.push('ISOCRDEV = :isocrdev');
    binds.isocrdev = isocrdev;
  }
  if (conditions.length === 0) {
    conditions.push("(ISOCR = 'Y' OR ISOCRDEV = 'Y')");
  }

  return executeOcrUsersQuery(conditions.join(' AND '), binds);
}

/**
 * Fetch users where ISOCR = 'Y' only.
 */
async function getOcrOnlyUsers() {
  return executeOcrUsersQuery("ISOCR = 'Y'");
}

/**
 * Fetch dev-only OCR users where ISOCR IS NULL AND ISOCRDEV = 'Y'.
 */
async function getOcrDevOnlyUsers() {
  return executeOcrUsersQuery("ISOCR IS NULL AND ISOCRDEV = 'Y'");
}

module.exports = {
  getOcrUsers,
  getOcrOnlyUsers,
  getOcrDevOnlyUsers
};
