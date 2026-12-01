const db = require('../config/db');
const oracledb = require('oracledb');

/**
 * Ensures an annual indent has at least one item with positive indent quantity
 * before allowing freeze/finalization.
 */
async function ensureIndentHasItems(indentId) {
  const indId = Number(indentId) || 0;
  if (!indId) {
    return {
      ok: false,
      message: 'Please generate Indent No first before freezing.'
    };
  }

  const countQuery = `
    SELECT COUNT(*) AS cnt
    FROM anualindent
    WHERE indentid = :indId
      AND NVL(facilityindentqty, 0) > 0
  `;
  const res = await db.execute(countQuery, { indId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const count = Number(res.rows?.[0]?.CNT || res.rows?.[0]?.cnt || 0);

  if (count <= 0) {
    return {
      ok: false,
      message: 'Cannot freeze an empty indent. Please upload or add at least one item in the items table before freezing.'
    };
  }

  return { ok: true, count };
}

module.exports = {
  ensureIndentHasItems
};
