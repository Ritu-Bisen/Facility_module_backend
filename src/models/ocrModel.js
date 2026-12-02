const db = require('../config/db');
const oracledb = require('oracledb');

/**
 * Fetch OCR users from USRUSERS where ISOCR = 'Y'
 */
async function getOcrUsers() {
  const sql = `
    SELECT USERID, EMAILID, FIRSTNAME, LASTNAME, USERTYPE, DISPLAYNAME, DEPMOBILE
    FROM usrusers
    WHERE ISOCR = 'Y'
    ORDER BY 1 DESC
  `;
  const result = await db.execute(sql, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows || [];
}

module.exports = {
  getOcrUsers
};
