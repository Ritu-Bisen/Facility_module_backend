const db = require('../config/db');
const oracledb = require('oracledb');
const cache = require('../utils/memoryCache');
const logger = require('../utils/logger');

const MASTER_TTL_MS = 5 * 60 * 1000;
const NOC_ITEMS_ENRICH_CONCURRENCY = 2;
const STOCK_DETAILS_SUBQUERY_CONCURRENCY = 2;

async function mapWithConcurrency(items, concurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency || 1, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function isFatalDbError(err) {
  if (!err) return false;
  if (typeof db.isPoolExhaustedError === 'function' && db.isPoolExhaustedError(err)) return true;
  if (typeof db.isBrokenConnectionError === 'function' && db.isBrokenConnectionError(err)) return true;
  if (typeof db.isQueryTimeoutError === 'function' && db.isQueryTimeoutError(err)) return true;
  const msg = `${err?.code || ''} ${err?.message || ''}`;
  return /NJS-(003|018|040|047|076|123|500|503|511|516|521)|DPI-(1067|1080)|ORA-(01012|01013|02396|03113|03114|03135|12170|12514|12541)/i.test(msg);
}

/**
 * Rethrows fatal pool/connection/timeout errors while keeping empty-row fallback for non-fatal SQL errors.
 */
function fallbackEmptyRowsOnNonFatal(err) {
  if (isFatalDbError(err)) {
    throw err;
  }
  return { rows: [] };
}

/**
 * Fetch the list of Monthly Indent / NOC requests for a facility.
 * Mirrors PopulateSO() from CgmsclNocMainDHS.aspx.cs
 */
async function getNocList(facilityId, accYrSetId, status) {
  let statusClause = '';
  let yearClause = 'AND a.ACCYRSETID = :accYrSetId';
  const binds = { facilityId, accYrSetId };

  if (status && status !== 'All') {
    // Map frontend labels to DB single-char codes
    const statusMap = { Incomplete: 'I', Completed: 'C', Complete: 'C', Approved: 'A', Sent: 'S' };
    const dbStatus = statusMap[status] || status;
    statusClause = `AND a.Status = :status`;
    binds.status = dbStatus;
  }

  const query = `
    SELECT
      a.NOCID,
      a.NOCNumber,
      TO_CHAR(a.NOCDATE, 'dd-mm-yyyy') AS NOCDATE,
      CASE a.Status
        WHEN 'A' THEN 'Approved'
        WHEN 'I' THEN 'Incomplete'
        WHEN 'S' THEN 'Sent for Approval'
        WHEN 'C' THEN 'Completed'
        WHEN 'D' THEN 'Deleted'
      END AS STATUS,
      a.NOCSTATUS,
      a.DispatchNo,
      TO_CHAR(a.DispatchDate, 'dd-mm-yyyy') AS DISPATCHDATE,
      c.AccYear,
      a.facilityID
    FROM MASCGMSCNOC a
    LEFT JOIN MASACCYEARSETTINGS c ON a.ACCYRSETID = c.ACCYRSETID
    WHERE a.INDENTTYPE IS NULL
      ${yearClause}
      AND a.FACILITYID = :facilityId
      ${statusClause}
    ORDER BY a.NOCDATE DESC, a.NOCID DESC
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

/**
 * Get incomplete NOC entry for the facility in the current financial year.
 * Only current-year pending indents are returned so previous-year incomplete
 * indents do not block or auto-open when creating a new indent.
 */
async function getIncompleteNoc(facilityId) {
  const query = `
    SELECT NOCID, NOCNumber, TO_CHAR(NOCDATE, 'dd-mm-yyyy') AS NOCDATE, ACCYRSETID, PROGRAMID
    FROM MASCGMSCNOC
    WHERE STATUS = 'I'
      AND FACILITYID = :facilityId
      AND INDENTTYPE IS NULL
      AND ACCYRSETID = (
        SELECT ACCYRSETID FROM (
          SELECT ACCYRSETID,
                 CASE WHEN SYSDATE BETWEEN STARTDATE AND ENDDATE THEN 0 ELSE 1 END AS PRIORITY
          FROM MASACCYEARSETTINGS
          ORDER BY PRIORITY ASC, STARTDATE DESC
        ) WHERE ROWNUM = 1
      )
    ORDER BY NOCID DESC
  `;
  const result = await db.execute(query, { facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows.length > 0 ? result.rows[0] : null;
}

/**
 * Generate a new NOC/Indent number for the facility.
 * Pattern: FCODE/NC/<serial>/<shAccYear>
 */
async function generateNocNumber(facilityId) {
  // Step 1: (Skipped) Using facilityId directly instead of FacilityCode

  // Step 2: Get current financial year
  const yearResult = await db.execute(
    `SELECT SHAccYear FROM masAccYearSettings WHERE SYSDATE BETWEEN StartDate AND EndDate AND ROWNUM = 1`,
    {},
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  let shAccYear;
  if (!yearResult.rows || yearResult.rows.length === 0) {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    shAccYear = month >= 3
      ? `${year.toString().slice(-2)}-${(year + 1).toString().slice(-2)}`
      : `${(year - 1).toString().slice(-2)}-${year.toString().slice(-2)}`;
  } else {
    shAccYear = yearResult.rows[0].SHACCYEAR;
  }

  // Step 3: Get next serial number
  const pattern = `${facilityId}/NC%/${shAccYear}`;
  const serialResult = await db.execute(
    `SELECT LPAD(
       NVL(MAX(TO_NUMBER(
         SUBSTR(
           NOCNumber,
           INSTR(NOCNumber, '/NC') + 3,
           5
         )
       )), 0) + 1,
       5, '0'
     ) AS NOCSLNO
     FROM MASCGMSCNOC
     WHERE NOCNumber LIKE :pattern`,
    { pattern },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  const serial = serialResult.rows[0].NOCSLNO;

  // Step 4: Construct number: e.g. 23246/NC00012/26-27
  return `${facilityId}/NC${serial}/${shAccYear}`;
}

/**
 * Get all available programs.
 */
async function getPrograms() {
  return cache.getOrLoad('monthly-indent:programs', MASTER_TTL_MS, async () => {
    const query = `
      SELECT PROGRAMID, PROGRAM as PROGRAMNAME
      FROM MASPROGRAM
      ORDER BY PROGRAM
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows;
  });
}

/**
 * Get all available item categories.
 */
async function getItemCategories() {
  return cache.getOrLoad('monthly-indent:item-categories', MASTER_TTL_MS, async () => {
    const query = `
      SELECT MCID, MCATEGORY
      FROM MASITEMMAINCATEGORY
      ORDER BY MCID
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows;
  });
}

/**
 * Get all available item types.
 */
async function getItemTypes() {
  return cache.getOrLoad('monthly-indent:item-types', MASTER_TTL_MS, async () => {
    const query = `
      SELECT ITEMTYPEID, ITEMTYPENAME
      FROM MASITEMTYPES
      ORDER BY ITEMTYPENAME
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows;
  });
}

/**
 * Extract numeric sequence from a generated NOC number (e.g. "23303/NC00030/18-19" -> 30).
 */
function extractAutoNcCode(nocNumber) {
  if (!nocNumber) return null;
  const match = String(nocNumber).match(/\/NC(\d+)/i);
  return match ? parseInt(match[1], 10) : null;
}

/**
 * Create a new NOC header record.
 */
async function createNocHeader({ facilityId, accYrSetId, nocNumber, nocDate, programId, autoNccode }) {
  const parsedSeq =
    autoNccode !== undefined && autoNccode !== null && autoNccode !== ''
      ? Number(autoNccode)
      : extractAutoNcCode(nocNumber);
  const resolvedAutoNcCode = Number.isFinite(parsedSeq) ? parsedSeq : null;

  const query = `
    INSERT INTO MASCGMSCNOC
      (FACILITYID, ACCYRSETID, NOCNUMBER, NOCDATE, STATUS, INDENTTYPE, PROGRAMID, AUTO_NCCODE)
    VALUES
      (:facilityId, :accYrSetId, :nocNumber,
       TO_DATE(:nocDate, 'dd-mm-yyyy'), 'I', NULL, :programId, :autoNccode)
    RETURNING NOCID INTO :nocId
  `;
  const binds = {
    facilityId,
    accYrSetId,
    nocNumber,
    nocDate,
    programId: programId || null,
    autoNccode: resolvedAutoNcCode,
    nocId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER }
  };
  const result = await db.execute(query, binds, { autoCommit: true });
  return result.outBinds.nocId[0];
}

/**
 * Update an existing NOC header.
 */
async function updateNocHeader({ nocId, nocDate, programId, accYrSetId }) {
  const query = `
    UPDATE MASCGMSCNOC
    SET NOCDATE = TO_DATE(:nocDate, 'dd-mm-yyyy'),
        PROGRAMID = :programId,
        ACCYRSETID = :accYrSetId
    WHERE NOCID = :nocId
  `;
  await db.execute(query, { nocId, nocDate, programId: programId || null, accYrSetId }, { autoCommit: true });
}

/**
 * Delete a NOC request and all its items.
 * Mirrors btnDelete_Click from CgmsclNocDHS.aspx.cs
 */
async function deleteNoc(nocId) {
  const checkIndentQuery = `SELECT NOCID FROM TBINDENTS WHERE NOCID = :nocId`;
  const refRes = await db.execute(checkIndentQuery, { nocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  if (refRes.rows && refRes.rows.length > 0) {
    throw new Error("Reference Found. Cannot delete NOC.");
  }

  let connection;
  try {
    connection = await db.getConnection();
    await connection.execute(
      `DELETE FROM MASCGMSCNOCITEMS WHERE NOCID = :nocId`,
      { nocId },
      { autoCommit: false }
    );
    await connection.execute(
      `DELETE FROM MASCGMSCNOC WHERE NOCID = :nocId`,
      { nocId },
      { autoCommit: false }
    );
    await connection.commit();
  } catch (err) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rbErr) {
        console.error('deleteNoc rollback error:', rbErr.message);
      }
    }
    throw err;
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeErr) {
        console.error('deleteNoc close error:', closeErr.message);
      }
    }
  }
}

const DHS_FACILITY_TYPE_IDS = new Set([
  352, 353, 354, 355, 356, 357, 358, 365, 367, 369, 370, 372, 375, 377, 379,
  381, 382, 383, 384, 385, 386, 387, 388, 391, 392,
]);

/**
 * Resolve facility type & HOD profile for Monthly Indent / NOC workflows.
 * Used to distinguish DHS (HODID=2), DME (364/378), AYUSH (371), and Other.
 */
async function resolveFacilityIndentProfile(facilityId, hints = {}) {
  let ftId = hints.facilityTypeId !== undefined && hints.facilityTypeId !== null && hints.facilityTypeId !== ''
    ? Number(hints.facilityTypeId)
    : null;
  let hodId = hints.hodId !== undefined && hints.hodId !== null && hints.hodId !== ''
    ? Number(hints.hodId)
    : null;

  if (facilityId && (!ftId || hodId === null || Number.isNaN(hodId))) {
    const res = await db.execute(
      `SELECT f.FACILITYTYPEID, ft.HODID
       FROM MASFACILITIES f
       LEFT JOIN MASFACILITYTYPES ft ON ft.FACILITYTYPEID = f.FACILITYTYPEID
       WHERE f.FACILITYID = :facilityId`,
      { facilityId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    ).catch(fallbackEmptyRowsOnNonFatal);
    if (res.rows && res.rows.length > 0) {
      if (!ftId && res.rows[0].FACILITYTYPEID !== undefined && res.rows[0].FACILITYTYPEID !== null) {
        ftId = Number(res.rows[0].FACILITYTYPEID);
      }
      if ((hodId === null || Number.isNaN(hodId)) && res.rows[0].HODID !== undefined && res.rows[0].HODID !== null) {
        hodId = Number(res.rows[0].HODID);
      }
    }
  }

  const userTypeUpper = String(hints.userType || '').trim().toUpperCase();
  const isDME = Boolean(hints.isMC) || ftId === 364 || ftId === 378 || hodId === 3 || userTypeUpper === 'DME';
  const isAYUSH = !isDME && (ftId === 371 || hodId === 7 || userTypeUpper === 'AYUSH');
  const isDHS = !isDME && !isAYUSH && userTypeUpper !== 'OTHER' && (
    hodId === 2 ||
    userTypeUpper === 'DHS' ||
    ((hodId === null || Number.isNaN(hodId)) && ftId !== null && DHS_FACILITY_TYPE_IDS.has(ftId))
  );
  const isOTHER = !isDME && !isAYUSH && !isDHS;

  return {
    facilityTypeId: ftId && !Number.isNaN(ftId) ? String(ftId) : '',
    hodId: hodId !== null && !Number.isNaN(hodId) ? hodId : null,
    isDME,
    isAYUSH,
    isDHS,
    isOTHER,
  };
}

/**
 * Complete a NOC request (set status to 'C').
 * Mirrors btnComplete_Click from CgmsclNocDHS.aspx.cs
 */
async function completeNoc(nocId, { facilityId = null, facilityTypeId = null } = {}) {
  const countCheck = `SELECT COUNT(*) AS CNT FROM MASCGMSCNOCITEMS WHERE NOCID = :nocId`;
  const countRes = await db.execute(countCheck, { nocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  if (!countRes.rows || countRes.rows[0].CNT === 0) {
    throw new Error("Please enter Item details first.");
  }

  let resolvedFtId = facilityTypeId ? String(facilityTypeId).trim() : '';
  if (!resolvedFtId) {
    const facRes = await db.execute(
      `SELECT f.FACILITYTYPEID
       FROM MASCGMSCNOC nc
       INNER JOIN MASFACILITIES f ON f.FACILITYID = nc.FACILITYID
       WHERE nc.NOCID = :nocId`,
      { nocId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    ).catch(fallbackEmptyRowsOnNonFatal);
    if (facRes.rows && facRes.rows.length > 0 && facRes.rows[0].FACILITYTYPEID !== null) {
      resolvedFtId = String(facRes.rows[0].FACILITYTYPEID).trim();
    }
  }

  let shouldClearCmhoRemarks = false;
  if (resolvedFtId === '352' || resolvedFtId === '353') {
    const cmhoSelRes = await db.execute(
      `SELECT nci.SR, nci.CGMSCLREMARKS, nci.CMHOAPPLIEDDTTIME
       FROM MASCGMSCNOC nc
       INNER JOIN MASCGMSCNOCITEMS nci ON nci.NOCID = nc.NOCID
       INNER JOIN MASFACILITIES f ON f.FACILITYID = nc.FACILITYID
       WHERE f.FACILITYTYPEID IN (352, 353)
         AND NVL(nci.APPROVEDQTY, 0) > 0
         AND nc.NOCDATE > TO_DATE('01-SEP-2024', 'DD-MON-YYYY')
         AND nc.NOCID = :nocId`,
      { nocId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    ).catch(fallbackEmptyRowsOnNonFatal);

    shouldClearCmhoRemarks = Boolean(cmhoSelRes.rows && cmhoSelRes.rows.length > 0);
  }

  if (shouldClearCmhoRemarks) {
    let connection;
    try {
      connection = await db.getConnection();
      await connection.execute(
        `UPDATE MASCGMSCNOCITEMS
         SET CGMSCLREMARKS = NULL,
             CMHOAPPLIEDDTTIME = SYSDATE
         WHERE SR IN (
           SELECT DISTINCT nci.SR
           FROM MASCGMSCNOC nc
           INNER JOIN MASCGMSCNOCITEMS nci ON nci.NOCID = nc.NOCID
           INNER JOIN MASFACILITIES f ON f.FACILITYID = nc.FACILITYID
           WHERE f.FACILITYTYPEID IN (352, 353)
             AND NVL(nci.APPROVEDQTY, 0) > 0
             AND nc.NOCDATE > TO_DATE('01-SEP-2024', 'DD-MON-YYYY')
             AND nc.NOCID = :nocId
         )`,
        { nocId },
        { autoCommit: false }
      );
      await connection.execute(
        `UPDATE MASCGMSCNOC SET STATUS = 'C', NOCDATE = SYSDATE WHERE NOCID = :nocId`,
        { nocId },
        { autoCommit: false }
      );
      await connection.commit();
    } catch (err) {
      if (connection) {
        try {
          await connection.rollback();
        } catch (rbErr) {
          console.error('completeNoc rollback error:', rbErr.message);
        }
      }
      throw err;
    } finally {
      if (connection) {
        try {
          await connection.close();
        } catch (closeErr) {
          console.error('completeNoc close error:', closeErr.message);
        }
      }
    }
    return;
  }

  await db.execute(
    `UPDATE MASCGMSCNOC SET STATUS = 'C', NOCDATE = SYSDATE WHERE NOCID = :nocId`,
    { nocId },
    { autoCommit: true }
  );
}

/**
 * Check if a completed NOC has indent/NOC quantities.
 * Mirrors CheckNOC_Indent() from CgmsclNocMainDHS.aspx.cs
 */
async function checkNocIndent(nocId, facilityId) {
  const query = `
    SELECT
      NVL(SUM(NVL(b.BOOKEDQTY, 0)), 0) AS INDENT,
      NVL(SUM(NVL(b.APPROVEDQTY, 0)), 0) AS NOC
    FROM MASCGMSCNOCITEMS b
    INNER JOIN MASCGMSCNOC m ON m.NOCID = b.NOCID
    WHERE m.FACILITYID = :facilityId
      AND b.NOCID = :nocId
  `;
  const result = await db.execute(query, { nocId, facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows[0] || { INDENT: 0, NOC: 0 };
}

/**
 * Get the NOC header by ID.
 */
async function getNocById(nocId) {
  const query = `
    SELECT
      a.NOCID, a.NOCNUMBER, a.FACILITYID, a.ACCYRSETID,
      TO_CHAR(a.NOCDATE, 'dd-mm-yyyy') AS NOCDATE,
      a.STATUS, a.NOCSTATUS, a.PROGRAMID,
      p.PROGRAM as PROGRAMNAME,
      c.AccYear
    FROM MASCGMSCNOC a
    JOIN MASACCYEARSETTINGS c ON a.ACCYRSETID = c.ACCYRSETID
    LEFT JOIN MASPROGRAM p ON a.PROGRAMID = p.PROGRAMID
    WHERE a.NOCID = :nocId
  `;
  const result = await db.execute(query, { nocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows.length > 0 ? result.rows[0] : null;
}

/**
 * Get NOC items for a given NOCID.
 * For DHS facilities (!isMC), executes the exact PopulateItems query from CgmsclNocDHS.aspx.cs.
 */
async function getNocItems(nocId, facilityId = null, isMC = false, opts = {}) {
  const safeNocId = Number(nocId) || nocId;
  const safeFacId = facilityId ? (Number(facilityId) || facilityId) : null;
  const profile = (!isMC && safeFacId)
    ? await resolveFacilityIndentProfile(safeFacId, {
        isMC,
        facilityTypeId: opts.facilityTypeId ?? null,
        hodId: opts.hodId ?? null,
        userType: opts.userType ?? null,
      })
    : { isDHS: false };

  if (!isMC && safeFacId && profile.isDHS) {
    try {
      const dhsQuery = `
        SELECT 
          0 AS SlNo,
          b.SR,
          b.SR AS NOCITEMID,
          b.ItemID,
          mi.ITEMCODE,
          mi.ITEMNAME,
          mi.STRENGTH1,
          mi.UNIT,
          NVL(mi.UNITCOUNT, 1) AS UNITCOUNT,
          case when mi.ISEDL = 1 then 'EDL' else 'Non-EDL' end as EDL,
          b.requestedqty * NVL(mi.unitcount, 1) AS AbsQty,
          b.requestedqty * NVL(mi.unitcount, 1) AS REQUESTEDQTY,
          a.status AS STATUS,
          a.NocId AS NOCID,
          a.Remarks AS NOCREMARKS,
          NVL(b.whStock, 0) * NVL(mi.unitcount, 1) AS WHStock,
          b.ItemRemarks AS ITEMREMARKS,
          b.ItemRemarks AS REMARKS,
          NVL(b.WHStockQCPending, 0) * NVL(mi.unitcount, 1) AS WHStockQCPending,
          TO_CHAR(b.EstimatedDate, 'dd-mm-yyyy') AS EstimatedDate,
          b.CgmsclRemarks AS CGMSCLRemarks,
          b.WHID,
          NVL(b.Otherwhstock, 0) AS Otherwhstock,
          NVL(b.approvedqty, 0) * NVL(mi.unitcount, 1) AS APPROVEDQTY,
          NVL(b.BookedQTY, 0) * NVL(mi.unitcount, 1) AS BOOKEDQTY,
          NVL(b.STOCKINHAND, 0) AS STOCKINHAND,
          NVL(ind.Indentqty, 0) AS AIQTY,
          NVL(ind.issueqty, 0) AS WHISSUEQTY,
          NVL(ind.NOcQty, 0) AS NOCQTY,
          NVL(ind.BalIndentqty, 0) AS BALAIQTY,
          NVL(ind.TranIssueQty, 0) AS TRANISSUEQTY,
          NVL(ind.TranQtyRecv, 0) AS TRANQTYRECV
        FROM MASCGMSCNOC a
        INNER JOIN MASCGMSCNOCITEMS b ON a.nocid = b.nocid
        INNER JOIN masitems mi ON mi.ItemID = b.ItemID 
        LEFT OUTER JOIN 
        (
          SELECT 
            m.itemid,
            NVL(II.Indentqty, 0) AS Indentqty,
            NVL(Iss.issueqty, 0) * NVL(m.unitcount, 1) AS issueqty,
            NVL(Noc.NOcQty, 0) * NVL(m.unitcount, 1) AS NOcQty,
            (NVL(II.Indentqty, 0) + NVL(ITR.TranQtyRecv, 0)) AS totRecv,
            ((((NVL(Iss.issueqty, 0) + NVL(Noc.NOcQty, 0))) * NVL(m.unitcount, 1)) + NVL(ITI.TranIssueQty, 0)) AS toIssue,
            NVL((NVL(II.Indentqty, 0) + NVL(ITR.TranQtyRecv, 0)) - ((((NVL(Iss.issueqty, 0) + NVL(Noc.NOcQty, 0))) * NVL(m.unitcount, 1)) + NVL(ITI.TranIssueQty, 0)), 0) AS BalIndentqty,
            NVL(ITR.TranQtyRecv, 0) AS TranQtyRecv,
            NVL(ITI.TranIssueQty, 0) AS TranIssueQty 
          FROM MASCGMSCNOC mn 
          INNER JOIN MASCGMSCNOCITEMS mni ON mni.nocid = mn.nocid 
          INNER JOIN masitems m ON m.ItemID = mni.ItemID 
          LEFT OUTER JOIN (
            SELECT ai.itemid, SUM(ROUND(NVL(ai.cmhodistqty, 0), 0)) AS Indentqty, MAX(NVL(m.unitcount, 1)) AS unitcount
            FROM masanualindent ma
            INNER JOIN anualindent ai ON ai.indentid = ma.indentid
            INNER JOIN masitems m ON m.itemid = ai.itemid
            WHERE ai.status = 'C' AND ma.status = 'C' AND ai.facilityid = :facilityId 
              AND ai.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate)
              AND NVL(ai.cmhodistqty, 0) > 0 
            GROUP BY ai.itemid
          ) II ON II.itemid = m.itemid
          LEFT OUTER JOIN 
          (
            SELECT tb.facilityid, tbi.itemid, SUM(tbo.issueqty) AS issueqty 
            FROM tbindents tb
            INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
            INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
            WHERE tb.facilityid = :facilityId AND tb.status = 'C' 
              AND tb.indentdate BETWEEN (SELECT startdate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate AND ROWNUM = 1) 
                                    AND (SELECT enddate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate AND ROWNUM = 1)
            GROUP BY tb.facilityid, tbi.itemid 
          ) Iss ON Iss.itemid = m.itemid
          LEFT OUTER JOIN 
          (
            SELECT mn.facilityid, mni.itemid, SUM(mni.approvedqty) AS NOcQty 
            FROM mascgmscnoc mn 
            INNER JOIN mascgmscnocitems mni ON mni.nocid = mn.nocid
            WHERE mn.status = 'C' AND mn.facilityid = :facilityId 
              AND mn.nocdate BETWEEN (SELECT startdate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate AND ROWNUM = 1) 
                                 AND (SELECT enddate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate AND ROWNUM = 1)
            GROUP BY mn.facilityid, mni.itemid 
          ) Noc ON Noc.itemid = m.itemid
          LEFT OUTER JOIN 
          (
            SELECT itemid, SUM(NVL(transferqty, 0)) AS TranQtyRecv
            FROM (
              SELECT ai.transferqty, ai.itemid, a.facilityid
              FROM MASFACILITYAITRANSFER a
              INNER JOIN facilityaitransferitems ai ON ai.aitransferid = a.aitransferid
              WHERE a.status = 'C' AND a.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate)
                AND a.facilityid = :facilityId 
            ) GROUP BY itemid
          ) ITR ON ITR.itemid = m.itemid
          LEFT OUTER JOIN 
          (
            SELECT itemid, SUM(NVL(transferqty, 0)) AS TranIssueQty
            FROM (
              SELECT ai.transferqty, ai.itemid, ai.fromfacilityid AS facilityid
              FROM MASFACILITYAITRANSFER a
              INNER JOIN facilityaitransferitems ai ON ai.aitransferid = a.aitransferid
              WHERE a.status = 'C' AND a.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate)
                AND ai.fromfacilityid = :facilityId 
            ) GROUP BY itemid
          ) ITI ON ITI.itemid = m.itemid 
          WHERE mn.nocid = :nocId
        ) ind ON ind.itemid = b.itemid
        WHERE a.nocid = b.nocid AND a.NOCID = :nocId 
        ORDER BY b.sr
      `;
      const res = await db.execute(dhsQuery, { nocId: safeNocId, facilityId: safeFacId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      if (res && res.rows) {
        return res.rows;
      }
    } catch (dhsErr) {
      if (isFatalDbError(dhsErr)) {
        throw dhsErr;
      }
      console.warn('dhsQuery in getNocItems failed, falling back to direct query:', dhsErr.message);
    }
  }

  const query = `
    SELECT
      b.SR as NOCITEMID,
      b.SR,
      b.NOCID,
      b.ITEMID,
      m.ITEMCODE,
      m.ITEMNAME,
      m.STRENGTH1,
      m.UNIT,
      NVL(m.UNITCOUNT, 1) AS UNITCOUNT,
      case when m.ISEDL = 1 then 'EDL' else 'Non-EDL' end as EDL,
      b.REQUESTEDQTY * NVL(m.UNITCOUNT, 1) AS REQUESTEDQTY,
      b.REQUESTEDQTY * NVL(m.UNITCOUNT, 1) AS ABSQTY,
      NVL(b.WHSTOCK, 0) * NVL(m.UNITCOUNT, 1) AS WHSTOCK,
      NVL(b.WHSTOCKQCPENDING, 0) * NVL(m.UNITCOUNT, 1) AS WHSTOCKQCPENDING,
      NVL(b.OTHERWHSTOCK, 0) AS OTHERWHSTOCK,
      TO_CHAR(b.ESTIMATEDDATE, 'dd-mm-yyyy') AS ESTIMATEDDATE,
      NVL(b.BOOKEDQTY, 0) * NVL(m.UNITCOUNT, 1) AS BOOKEDQTY,
      NVL(b.APPROVEDQTY, 0) * NVL(m.UNITCOUNT, 1) AS APPROVEDQTY,
      NVL(b.STOCKINHAND, 0) AS STOCKINHAND,
      b.ITEMREMARKS as REMARKS,
      b.ITEMREMARKS,
      b.CGMSCLREMARKS
    FROM MASCGMSCNOCITEMS b
    LEFT OUTER JOIN MASITEMS m ON m.ITEMID = b.ITEMID
    WHERE b.NOCID = :nocId
    ORDER BY b.SR
  `;
  const result = await db.execute(query, { nocId: safeNocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  
  if (safeFacId && result.rows && result.rows.length > 0) {
    // Resolve facility warehouseId once instead of repeating whQuery for every row
    const whRes = await db.execute(
      `SELECT warehouseid FROM masfacilitywh WHERE facilityid = :facilityId`,
      { facilityId: safeFacId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const cachedWhId = whRes.rows && whRes.rows.length > 0 ? whRes.rows[0].WAREHOUSEID : '0';

    await mapWithConcurrency(result.rows, NOC_ITEMS_ENRICH_CONCURRENCY, async (row) => {
      const stockDetails = await getItemStockDetails(safeFacId, row.ITEMID, isMC, { whId: cachedWhId });
      if (row.WHSTOCK === null || row.WHSTOCK === undefined) row.WHSTOCK = stockDetails.whStock;
      if (row.WHSTOCKQCPENDING === null || row.WHSTOCKQCPENDING === undefined) row.WHSTOCKQCPENDING = stockDetails.qcStock;
      if (row.OTHERWHSTOCK === null || row.OTHERWHSTOCK === undefined) row.OTHERWHSTOCK = stockDetails.otherWhStock;
      if (!row.ESTIMATEDDATE) row.ESTIMATEDDATE = stockDetails.estDate;
      row.AIQTY = stockDetails.aiQty ?? 0;
      row.WHISSUEQTY = stockDetails.whIssueQty ?? 0;
      row.NOCQTY = stockDetails.nocQty ?? 0;
      row.BALAIQTY = stockDetails.balAiQty ?? 0;
      row.TRANISSUEQTY = stockDetails.tranIssueQty ?? 0;
      row.TRANQTYRECV = stockDetails.tranQtyRecv ?? 0;
      if (!row.STRENGTH1) row.STRENGTH1 = stockDetails.strength;
      if (!row.UNIT) row.UNIT = stockDetails.sku;
      row.UNITCOUNT = stockDetails.unitCount ?? 1;
      row.ITEMTYPENAME = stockDetails.itemTypeName;
      row.EDLTYPE = stockDetails.edlType;
    });
  }

  return result.rows || [];
}

async function getFacilityStockInHand(facilityId, itemId) {
  const query = `
    SELECT
        SUM(
            CASE
                WHEN b.QASTATUS = '1'
                THEN (NVL(b.ABSRQTY, 0) - NVL(iq.ISSUEQTY, 0))
                ELSE 0
            END
        ) AS STOCK
    FROM TBFACILITYRECEIPTBATCHES b
    INNER JOIN TBFACILITYRECEIPTITEMS i
        ON b.FACRECEIPTITEMID = i.FACRECEIPTITEMID
    INNER JOIN TBFACILITYRECEIPTS t
        ON t.FACRECEIPTID = i.FACRECEIPTID
    INNER JOIN VMASITEMS mi
        ON mi.ITEMID = i.ITEMID
    LEFT JOIN
    (
        SELECT
            fs.FACILITYID,
            fsi.ITEMID,
            ftbo.INWNO,
            SUM(NVL(ftbo.ISSUEQTY, 0)) AS ISSUEQTY
        FROM TBFACILITYISSUES fs
        INNER JOIN TBFACILITYISSUEITEMS fsi
            ON fsi.ISSUEID = fs.ISSUEID
        INNER JOIN TBFACILITYOUTWARDS ftbo
            ON ftbo.ISSUEITEMID = fsi.ISSUEITEMID
        WHERE fs.STATUS = 'C'
        GROUP BY fs.FACILITYID, fsi.ITEMID, ftbo.INWNO
    ) iq
        ON iq.INWNO = b.INWNO
       AND iq.ITEMID = i.ITEMID
       AND iq.FACILITYID = t.FACILITYID
    WHERE t.STATUS = 'C'
      AND (b.WHISSUEBLOCK = 0 OR b.WHISSUEBLOCK IS NULL)
      AND b.EXPDATE > SYSDATE
      AND t.FACILITYID = :facilityId
      AND mi.ITEMID = :itemId
    GROUP BY
        t.FACILITYID,
        mi.ITEMID,
        mi.ITEMCODE,
        mi.ITEMNAME
  `;
  const binds = { facilityId, itemId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows.length > 0 ? (Number(result.rows[0].STOCK) || 0) : 0;
}

async function getOtherWarehouseStock(facilityId, itemId) {
  const query = `
    SELECT nvl(sum(Ready_QC),0) stk 
    FROM ( 
      SELECT (CASE WHEN sum(A.ReadyForIssue)>0 THEN sum(A.ReadyForIssue) ELSE 0 END) Ready_QC
      FROM 
      (                   
        SELECT w.WAREHOUSENAME, mi.ITEMCODE, b.inwno, mi.ITEMNAME, mi.strength1, mi.unit as SKU, 
               (CASE WHEN b.qastatus ='1' THEN (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) * nvl(mi.unitcount,1)
                     ELSE (CASE WHEN mi.Qctest ='N' THEN (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) * nvl(mi.unitcount,1) 
                     END) 
                END) ReadyForIssue, 
               CASE WHEN mi.qctest='N' THEN 0 
                    ELSE (CASE WHEN b.qastatus = 0 OR b.qastatus = 3 THEN (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) * nvl(mi.unitcount,1) 
                    END) 
                END Pending 
        FROM tbreceiptbatches b  
        INNER JOIN tbreceiptitems i ON b.receiptitemid=i.receiptitemid 
        INNER JOIN tbreceipts t ON t.receiptid=i.receiptid 
        INNER JOIN masitems mi ON mi.itemid=i.itemid 
        INNER JOIN MASWAREHOUSES w ON w.warehouseid=t.warehouseid  
        LEFT OUTER JOIN 
        (  
          SELECT tb.warehouseid, tbi.itemid, tbo.inwno, sum(nvl(tbo.issueqty,0)) issueqty   
          FROM tboutwards tbo, tbindentitems tbi, tbindents tb 
          WHERE tbi.itemid = :itemId
            AND tbo.indentitemid=tbi.indentitemid 
            AND tbi.indentid=tb.indentid 
            AND tb.notindpdmis IS NULL 
            AND tbo.notindpdmis IS NULL 
            AND tbi.notindpdmis IS NULL 
            AND tb.warehouseid NOT IN (SELECT warehouseid FROM masfacilitywh WHERE facilityid=:facilityId)
          GROUP BY tbi.itemid, tb.warehouseid, tbo.inwno  
        ) iq ON b.inwno = iq.inwno 
               AND iq.itemid=i.itemid 
               AND iq.warehouseid=t.warehouseid 
        WHERE T.Status = 'C' 
          AND (b.ExpDate >= SysDate OR nvl(b.ExpDate,SysDate) >= SysDate)  
          AND (b.Whissueblock = 0 OR b.Whissueblock IS NULL) 
          AND mi.itemid = :itemId
          AND t.notindpdmis IS NULL 
          AND b.notindpdmis IS NULL  
          AND i.notindpdmis IS NULL 
          AND w.warehouseid NOT IN (SELECT warehouseid FROM masfacilitywh WHERE facilityid=:facilityId)
      ) A 
      GROUP BY WAREHOUSENAME, A.itemcode, A.ItemName, A.strength1, A.SKU  
      HAVING sum(nvl(A.ReadyForIssue,0)) > 0 OR sum(nvl(A.Pending,0)) > 0
    )
  `;
  const binds = { facilityId, itemId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows.length > 0 ? (Number(result.rows[0].STK) || 0) : 0;
}

/**
 * Check if previous NOC has items not cancelled or converted to PO.
 * Mirrors CheckNOCancel() from CgmsclNocDHS.aspx.cs
 */
async function checkNocCancel(facilityId) {
  const query = `
    SELECT facilityid, facilityname, nocid, nocnumber, TO_CHAR(nocdate, 'dd-MM-yyyy') AS nocdate,
           COUNT(DISTINCT itemid) AS cntNoitems, COUNT(DISTINCT LPITEMID) AS cntlpitems,
           COUNT(DISTINCT cacelitemid) AS cacelitemid,
           COUNT(DISTINCT itemid) - (COUNT(DISTINCT LPITEMID) + COUNT(DISTINCT cacelitemid)) AS cntbal
    FROM (
      SELECT m.itemcode, mn.nocid, mn.nocnumber, mn.nocdate, f.facilityname, mn.facilityid, mni.itemid,
             lp.LPITEMID, lp.pono, lp.podate, mni.Iscancel,
             CASE WHEN NVL(mni.Iscancel, 'N') = 'Y' THEN mni.itemid END AS cacelitemid
      FROM mascgmscnoc mn
      INNER JOIN mascgmscnocitems mni ON mni.nocid = mn.nocid
      INNER JOIN masfacilities f ON f.facilityid = mn.facilityid
      INNER JOIN masitems m ON m.itemid = mni.itemid
      LEFT OUTER JOIN (
        SELECT lp.PSAID AS Facilityid, lp.ponoid, lp.PONO, lp.PODATE, lpi.LPITEMID, NOCID, m.itemcode
        FROM lpsoorderplaced lp 
        INNER JOIN lpsoordereditems lpi ON lpi.ponoid = lp.ponoid
        INNER JOIN vmasitems mv ON mv.itemid = lpi.LPITEMID
        INNER JOIN masitems m ON m.itemcode = mv.EDLITEMCODE
        WHERE lp.PSAID = :facilityId
          AND lp.ACCYRSETID IN (SELECT accyrsetid FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate) 
          AND NOCID IS NOT NULL
      ) lp ON lp.Facilityid = mn.facilityid AND mn.nocid = lp.NOCID AND lp.itemcode = m.itemcode
      WHERE mn.status = 'C' AND NVL(mni.approvedqty, 0) > 0  
        AND mn.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate) 
        AND mn.facilityid = :facilityId
    ) GROUP BY nocid, nocnumber, nocdate, facilityid, facilityname
    HAVING COUNT(DISTINCT itemid) - (COUNT(DISTINCT LPITEMID) + COUNT(DISTINCT cacelitemid)) > 0
  `;
  try {
    const res = await db.execute(query, { facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return res.rows && res.rows.length > 0;
  } catch (e) {
    console.error('Error in checkNocCancel:', e);
    return false;
  }
}

/**
 * Check if item EDL category is permitted for NOC by facility type (358, 369, 365).
 * Mirrors CheckNoCgategory() from CgmsclNocDHS.aspx.cs
 */
async function checkNoCategory(facilityTypeId, itemId) {
  const query = `
    SELECT SUM(edlindent) AS EDLINDENT,
           SUM(edlcat) AS EDLCAT,
           CASE WHEN SUM(edlindent) >= SUM(edlcat) THEN 'true' ELSE 'false' END AS CHECKNOCINDET
    FROM (
      SELECT 0 AS edlindent, edlcat FROM masitems WHERE itemid = :itemId
      UNION
      SELECT edlindent, 0 AS edlcat FROM masfacilitytypes WHERE facilitytypeid = :facilityTypeId
    )
  `;
  try {
    const res = await db.execute(
      query,
      { itemId, facilityTypeId: Number(facilityTypeId) || facilityTypeId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return Boolean(
      res.rows &&
      res.rows.length > 0 &&
      String(res.rows[0].CHECKNOCINDET || '').toLowerCase() === 'true'
    );
  } catch (e) {
    console.error('Error in checkNoCategory:', e);
    return false;
  }
}

/**
 * Check if item is active in annual indent.
 * Mirrors CheckItemIsActive(itemid) from CgmsclNocDHS.aspx.cs
 */
async function checkItemIsActive(facilityId, itemId) {
  const query = `
    SELECT ai.itemid, ROUND(SUM(NVL(ai.cmhodistqty, 0)), 0) AS Indentqty
    FROM anualindent ai
    INNER JOIN masanualindent a ON a.indentid = ai.indentid
    INNER JOIN masitems m ON m.itemid = ai.itemid
    WHERE m.isfreezed IS NULL AND ai.status = 'C' AND a.status = 'C' 
      AND ai.itemid = :itemId
      AND ai.facilityid = :facilityId
      AND ai.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate)
    GROUP BY ai.itemid, m.unitcount
    HAVING ROUND(SUM(NVL(ai.cmhodistqty, 0)), 0) > 0
  `;
  try {
    const res = await db.execute(query, { itemId, facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return res.rows && res.rows.length > 0 && Number(res.rows[0].INDENTQTY) > 0;
  } catch (e) {
    console.error('Error in checkItemIsActive:', e);
    return false;
  }
}

/**
 * Check if item already exists in this NOC request.
 * Mirrors IsItemExist(nocid, itemID) from CgmsclNocDHS.aspx.cs
 */
async function isItemExist(nocId, itemId) {
  const query = `SELECT itemid FROM mascgmscnocitems WHERE nocid = :nocId AND itemid = :itemId`;
  const res = await db.execute(query, { nocId, itemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return res.rows && res.rows.length > 0;
}

/**
 * Compute booked vs. NOC-approval quantities and status flags.
 * For DHS facilities (!isMC), warehouse stock does not block or split the indent.
 */
function computeNocItemAllocation(absQty, whStock, isMC = false) {
  const safeWhStock = Math.max(0, Number(whStock) || 0);
  if (!isMC) {
    return {
      bookedQty: absQty,
      approvedQty: 0,
      cgmsclRemarks: 'Indent Placed',
      status: 'N',
      bookedFlag: 'B',
    };
  }

  if (safeWhStock >= absQty) {
    return {
      bookedQty: absQty,
      approvedQty: 0,
      cgmsclRemarks: 'Fully Booked',
      status: 'I',
      bookedFlag: null,
    };
  }
  return {
    bookedQty: safeWhStock,
    approvedQty: absQty - safeWhStock,
    cgmsclRemarks: 'Noc Pending For Approval',
    status: 'I',
    bookedFlag: null,
  };
}

/**
 * Check if item exists in DME-approved annual indent for current year.
 * Mirrors IsNOCItemExist(mfacilityid, itemID) from CgmsclNoc.aspx.cs
 */
async function checkMcNocItemExist(facilityId, itemId) {
  const query = `
    SELECT ai.itemid, ROUND(SUM(NVL(ai.facilityindentQTY, 0)) / NVL(m.unitcount, 1), 0) AS Indentqty
    FROM anualindent ai
    INNER JOIN dmeapproval dmai ON dmai.indentid = ai.indentid
    INNER JOIN masitems m ON m.itemid = ai.itemid
    WHERE ai.status = 'C' AND dmai.status = 'C'
      AND ai.itemid = :itemId
      AND ai.facilityid = :facilityId
      AND ai.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate)
    GROUP BY ai.itemid, m.unitcount
  `;
  try {
    const res = await db.execute(query, { itemId, facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return res.rows && res.rows.length > 0 && Number(res.rows[0].INDENTQTY) > 0;
  } catch (e) {
    console.error('Error in checkMcNocItemExist:', e);
    return false;
  }
}

/**
 * Compute remaining annual indent balance in Nos for a DME facility.
 * Mirrors CheckBalIndebtQty(mfacilityid, itemID) from CgmsclNoc.aspx.cs
 */
async function checkMcBalIndentQty(facilityId, itemId) {
  const query = `
    SELECT Indentqty, NVL(issueqty, 0) AS issueqty, NVL(Noc.NOcQty, 0) AS NOcQty,
           Indentqty - (NVL(issueqty, 0) + NVL(Noc.NOcQty, 0)) AS BalIndentqtyold,
           NVL(NVL((Indentqty - (NVL(issueqty, 0) + NVL(Noc.NOcQty, 0))), 0) * unitcount, 0) AS BalIndentqty
    FROM (
      SELECT ai.itemid, ROUND(SUM(NVL(ai.facilityindentQTY, 0)) / NVL(m.unitcount, 1), 0) AS Indentqty, NVL(m.unitcount, 1) AS unitcount
      FROM anualindent ai
      INNER JOIN dmeapproval dmai ON dmai.indentid = ai.indentid
      INNER JOIN masitems m ON m.itemid = ai.itemid
      WHERE ai.status = 'C' AND dmai.status = 'C'
        AND ai.itemid = :itemId
        AND ai.facilityid = :facilityId
        AND ai.accyrsetid IN (SELECT accyrsetid FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate)
      GROUP BY ai.itemid, m.unitcount
    ) II
    LEFT OUTER JOIN (
      SELECT tb.facilityid, tbi.itemid, SUM(tbo.issueqty) AS issueqty
      FROM tbindents tb
      INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
      INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
      WHERE tb.facilityid = :facilityId AND tb.status = 'C' AND tbi.itemid = :itemId
        AND tb.indentdate BETWEEN (SELECT startdate FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate AND ROWNUM = 1)
                              AND (SELECT enddate FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate AND ROWNUM = 1)
      GROUP BY tb.facilityid, tbi.itemid
    ) Iss ON Iss.itemid = :itemId
    LEFT OUTER JOIN (
      SELECT mn.facilityid, mni.itemid, SUM(mni.approvedqty) AS NOcQty
      FROM mascgmscnoc mn
      INNER JOIN mascgmscnocitems mni ON mni.nocid = mn.nocid
      WHERE 1 = 1 AND NVL(mni.ISCANCEL, 'N') = 'N'
        AND mn.facilityid = :facilityId AND mni.itemid = :itemId
        AND mn.nocdate BETWEEN (SELECT startdate FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate AND ROWNUM = 1)
                           AND (SELECT enddate FROM masaccyearsettings WHERE SYSDATE BETWEEN startdate AND enddate AND ROWNUM = 1)
      GROUP BY mn.facilityid, mni.itemid
    ) Noc ON Noc.itemid = :itemId
    WHERE NVL(Indentqty, 0) > 0
  `;
  const res = await db.execute(query, { facilityId, itemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  if (res.rows && res.rows.length > 0 && Number(res.rows[0].INDENTQTY) > 0) {
    return Number(res.rows[0].BALINDENTQTY) || 0;
  }
  return 0;
}

function parseDateParts(value) {
  if (!value || value === 'null' || value === '0') return null;
  if (value instanceof Date && !isNaN(value.getTime())) {
    return { year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() };
  }
  const clean = String(value).trim().split(' ')[0].split('T')[0];
  const parts = clean.split(/[-/]/);
  if (parts.length !== 3) return null;
  if (parts[0].length === 4) {
    return { year: Number(parts[0]), month: Number(parts[1]), day: Number(parts[2]) };
  }
  if (parts[2].length === 4) {
    return { year: Number(parts[2]), month: Number(parts[1]), day: Number(parts[0]) };
  }
  return null;
}

function getTodayDateParts() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

function addDaysToParts(parts, days) {
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + Math.trunc(days)));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

function diffCalendarDays(a, b) {
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.trunc((msA - msB) / 86400000);
}

function formatSlashDateParts(parts) {
  const dd = String(parts.day).padStart(2, '0');
  const mm = String(parts.month).padStart(2, '0');
  return `${dd}/${mm}/${parts.year}`;
}

function toJsDateFromParts(parts) {
  if (!parts) return null;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

/**
 * Compute NOC item allocation, Urgent NOC prompt, and validation for DME (CgmsclNoc.aspx.cs)
 * or DHS (CgmsclNocDHS.aspx.cs).
 */
async function computeNocItemPlan({
  mode = 'DME',
  facilityId,
  facilityTypeId = null,
  itemId,
  absQty,
  unitCount = 1,
  whStock = 0,
  qcStock = 0,
  otherWhStock = 0,
  balAiQty = 0,
  estDate = null,
  nocDate = null,
  whId = '0',
  itemRemarks = null,
  urgentNoc = null,
  urgentRemark = null,
  isDmeType = true,
  todayParts = getTodayDateParts(),
  checkNocItemExistFn = checkMcNocItemExist,
  checkBalIndentQtyFn = checkMcBalIndentQty,
  checkNoCategoryFn = checkNoCategory,
  checkNocCancelFn = checkNocCancel,
}) {
  const isDhsMode = String(mode).toUpperCase() === 'DHS';
  const isAyushMode = String(mode).toUpperCase() === 'AYUSH';
  const nocExpiryAddDays = isAyushMode && String(facilityId || '').trim() === '23676' ? 60 : 30;
  const mAbsQty = Math.trunc(Number(absQty) || 0);
  const safeUnitCount = Math.max(1, Math.trunc(Number(unitCount) || 1));
  const mWHstock = Math.trunc(Number(whStock) || 0);
  const mWHstockQC = Math.trunc(Number(qcStock) || 0);
  let mOtherWHstk = Math.trunc(Number(otherWhStock) || 0);
  const mBalIndentqty = Math.trunc(Number(balAiQty) || 0);
  let mWHID = whId ?? '0';
  const nocDateParts = parseDateParts(nocDate) || todayParts;
  let estDateParts = mWHstockQC > 0 ? parseDateParts(estDate) : null;
  const ftStr = facilityTypeId !== undefined && facilityTypeId !== null ? String(facilityTypeId).trim() : '';
  const requiresCategoryGate = isDhsMode && (ftStr === '358' || ftStr === '369' || ftStr === '365');

  let cachedItemExist = null;
  const hasAiItem = async () => {
    if (cachedItemExist === null) {
      cachedItemExist = Boolean(await checkNocItemExistFn(facilityId, itemId));
    }
    return cachedItemExist;
  };

  let cachedBalQty = null;
  const getBalIndentQty = async () => {
    if (cachedBalQty === null) {
      cachedBalQty = Number(await checkBalIndentQtyFn(facilityId, itemId)) || 0;
    }
    return cachedBalQty;
  };

  const resolveDhsApproved = async (targetNos, remarkFn) => {
    const rawCapped = mBalIndentqty >= targetNos ? targetNos : mBalIndentqty;
    let qty = Math.max(0, Math.trunc(Number(rawCapped) || 0));
    if (requiresCategoryGate) {
      const catOk = await checkNoCategoryFn(ftStr, itemId);
      if (!catOk) qty = 0;
    }
    return { qty, remarks: remarkFn(qty) };
  };

  const calcProRataEndDate = (approvedNos) => {
    const divisor = Math.max(1, Math.trunc(mAbsQty / 30));
    const day = Math.trunc(Math.max(0, approvedNos) / divisor);
    return addDaysToParts(nocDateParts, day + 1);
  };

  let mStatus = 'N';
  let mApprovedQty = 0;
  let mBookedQty = 0;
  let mBookedFlag = null;
  let mcgmsclRemarks = null;
  let spnoc = null;
  let isIwhTransfer = null;
  let finalItemRemarks = itemRemarks === 'null' ? null : (itemRemarks || null);

  // Branch 1: WHStock = 0, QC = 0, OtherWHStock > 0 -> Urgent NOC confirmation modal
  if (mWHstock === 0 && mWHstockQC === 0 && mOtherWHstk > 0) {
    const choice = typeof urgentNoc === 'string' ? urgentNoc.trim().toUpperCase() : '';
    if (choice !== 'YES' && choice !== 'NO') {
      return {
        requiresConfirmation: true,
        message: 'Urgent NOC Required:?',
        whStock: mWHstock,
        qcStock: mWHstockQC,
        otherWhStock: mOtherWHstk,
      };
    }

    finalItemRemarks = urgentRemark && urgentRemark !== 'null' ? String(urgentRemark).trim() : null;

    if (choice === 'YES') {
      mStatus = 'Y';
      mBookedQty = 0;
      mBookedFlag = null;
      spnoc = 'Y';
      const st1 = addDaysToParts(nocDateParts, isDhsMode ? 30 : nocExpiryAddDays);

      if (isDhsMode) {
        const res = await resolveDhsApproved(
          mAbsQty,
          (q) => `NOC Granted for ${q} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`
        );
        mApprovedQty = res.qty;
        mcgmsclRemarks = res.remarks;
      } else {
        mApprovedQty = mAbsQty;
        const bqty = Math.trunc(mBookedQty / safeUnitCount);
        const aqty = Math.trunc(mAbsQty / safeUnitCount);
        const whstockPacks = Math.trunc(mWHstock / safeUnitCount);
        const qcqty = Math.trunc(mWHstockQC / safeUnitCount);
        let appqty = Math.trunc(mApprovedQty / safeUnitCount);

        if (isDmeType) {
          if (appqty > 0 && bqty === 0) {
            if (await hasAiItem()) {
              const balIndent = await getBalIndentQty();
              const totBalIndentQty = Math.trunc(balIndent) - bqty;
              if (totBalIndentQty >= appqty) {
                mcgmsclRemarks = `NOC Granted for ${appqty} as requested qty is not available in the WH.`;
              } else if (totBalIndentQty > 0) {
                if (totBalIndentQty < appqty) {
                  appqty = totBalIndentQty;
                }
              } else {
                appqty = 0;
                mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
              }
            } else {
              throw new Error('Item Is not in Annual Indent 23-24. NOC can not generated.');
            }
          } else if (appqty > 0 && bqty > 0) {
            if (await hasAiItem()) {
              const balIndent = await getBalIndentQty();
              const totBalIndentQty = Math.trunc(balIndent) - bqty;
              if (totBalIndentQty >= appqty) {
                // keep appqty
              } else if (totBalIndentQty > 0) {
                if (totBalIndentQty < appqty) {
                  appqty = totBalIndentQty;
                }
              } else {
                appqty = 0;
                mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
              }
            } else {
              appqty = 0;
              mcgmsclRemarks = `NOC Granted for 0 qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
            }
          }
        } else {
          mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
        }

        return {
          requiresConfirmation: false,
          aqty,
          whstockPacks,
          qcqty,
          bqty,
          appqty,
          mOtherWHstk,
          mWHID,
          mStatus,
          mBookedFlag,
          mcgmsclRemarks,
          itemRemarks: finalItemRemarks,
          estimatedDate: toJsDateFromParts(estDateParts),
          spnoc,
          isIwhTransfer,
        };
      }
    } else {
      // choice === 'NO' (nogvItemlistcontdition)
      if (isDhsMode && mBalIndentqty < mAbsQty) {
        throw new Error('Indent Qty is greater Than Balance Indent Qty');
      }
      isIwhTransfer = 'Y';
      if (mOtherWHstk > 0 && mOtherWHstk < mAbsQty) {
        mBookedFlag = 'B';
        mBookedQty = mOtherWHstk;
        mStatus = 'Y';
        if (isDhsMode) {
          const cappedNos = mBalIndentqty >= (mAbsQty - mOtherWHstk) ? (mAbsQty - mOtherWHstk) : mBalIndentqty;
          const st = calcProRataEndDate(cappedNos);
          const res = await resolveDhsApproved(
            mAbsQty - mOtherWHstk,
            (q) => `NOC ${mBookedQty} qty not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting , and NOC Granted for ${q} qty upto ${formatSlashDateParts(st)} ONLY.`
          );
          mApprovedQty = res.qty;
          mcgmsclRemarks = res.remarks;
        } else {
          mApprovedQty = mAbsQty - mOtherWHstk;
          const st = calcProRataEndDate(mApprovedQty);
          mcgmsclRemarks = `NOC ${mBookedQty} qty not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting , and NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
        }
      } else {
        mcgmsclRemarks = 'NOC not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting';
        mStatus = 'N';
        mApprovedQty = 0;
        mBookedQty = mAbsQty;
        mBookedFlag = 'B';
      }

      if (!isDhsMode) {
        return {
          requiresConfirmation: false,
          aqty: Math.trunc(mAbsQty / safeUnitCount),
          whstockPacks: Math.trunc(mWHstock / safeUnitCount),
          qcqty: Math.trunc(mWHstockQC / safeUnitCount),
          bqty: Math.trunc(mBookedQty / safeUnitCount),
          appqty: Math.trunc(mApprovedQty / safeUnitCount),
          mOtherWHstk,
          mWHID,
          mStatus,
          mBookedFlag,
          mcgmsclRemarks,
          itemRemarks: finalItemRemarks,
          estimatedDate: toJsDateFromParts(estDateParts),
          spnoc,
          isIwhTransfer,
        };
      }
    }
  } else if (mWHstock === 0 && mWHstockQC === 0) {
    // Branch 2: WHStock = 0, QC = 0 (and OtherWHStock = 0)
    mStatus = 'Y';
    const st1 = addDaysToParts(nocDateParts, isDhsMode ? 30 : nocExpiryAddDays);

    if (isDhsMode) {
      const res = await resolveDhsApproved(
        mAbsQty,
        (q) => `NOC Granted for ${q} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`
      );
      mApprovedQty = res.qty;
      mcgmsclRemarks = res.remarks;
    } else {
      mApprovedQty = mAbsQty;
      if (isDmeType) {
        if (mApprovedQty > 0) {
          if (await hasAiItem()) {
            const balIndentQty1 = await getBalIndentQty();
            if (balIndentQty1 > 0) {
              if (balIndentQty1 < mApprovedQty) {
                mApprovedQty = Math.trunc(balIndentQty1);
              }
              mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
            }
          } else {
            mcgmsclRemarks = `NOC Granted for 0 qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
          }
        }
      } else {
        mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st1)}, as requested qty is not available in the WH.`;
      }
    }
  } else if (mWHstock > 0 && mWHstock >= mAbsQty) {
    // Branch 3: Complete WH stock available
    mcgmsclRemarks = 'Indent Placed';
    mStatus = 'N';
    mApprovedQty = 0;
    mBookedQty = mAbsQty;
    mBookedFlag = 'B';
  } else if (mWHstock > 0 && mWHstock < mAbsQty) {
    // Branch 4: Partial WH stock available
    mBookedQty = mWHstock;
    mBookedFlag = 'B';
    mStatus = 'Y';

    if (isDhsMode) {
      const preCap = mBalIndentqty >= (mAbsQty - mWHstock) ? (mAbsQty - mWHstock) : (mBalIndentqty > 0 ? mBalIndentqty : 0);
      const st = calcProRataEndDate(preCap);
      const res = await resolveDhsApproved(
        mAbsQty - mWHstock,
        (q) => `${mBookedQty} qty is booked in WH, and NOC Granted for ${q} qty upto ${formatSlashDateParts(st)} ONLY.`
      );
      mApprovedQty = res.qty;
      mcgmsclRemarks = res.remarks;
    } else {
      mApprovedQty = mAbsQty - mWHstock;
      const st = calcProRataEndDate(mApprovedQty);
      if (isDmeType) {
        if (mApprovedQty > 0) {
          if (await hasAiItem()) {
            mcgmsclRemarks = `${mBookedQty} qty is booked in WH, and NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
          } else {
            mcgmsclRemarks = `${mBookedQty} qty is booked in WH, and NOC Granted for 0 qty upto ${formatSlashDateParts(st)} ONLY.`;
          }
        }
      } else {
        mcgmsclRemarks = `${mBookedQty} qty is booked in WH, and NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
      }
    }
  } else if (mWHstockQC > 0 && mWHstock === 0) {
    // Branch 5: WHStock = 0 and QC Pending > 0
    if (estDateParts) {
      const isToday = diffCalendarDays(estDateParts, todayParts) === 0;
      const isPast = diffCalendarDays(estDateParts, nocDateParts) < 0;
      if (isToday || isPast) {
        estDateParts = null;
        mStatus = 'Y';
        if (isDhsMode) {
          const preCap = Math.max(0, mBalIndentqty >= mAbsQty ? mAbsQty : mBalIndentqty);
          const st = calcProRataEndDate(preCap);
          const res = await resolveDhsApproved(
            mAbsQty,
            (q) => `NOC Granted for ${q} qty upto ${formatSlashDateParts(st)} ONLY.`
          );
          mApprovedQty = res.qty;
          mcgmsclRemarks = res.remarks;
        } else {
          mApprovedQty = mAbsQty;
          const st = calcProRataEndDate(mApprovedQty);
          if (isDmeType) {
            if (mApprovedQty > 0) {
              if (await hasAiItem()) {
                mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
              } else {
                mcgmsclRemarks = `NOC Granted for 0 qty upto ${formatSlashDateParts(st)} ONLY.`;
              }
            }
          } else {
            mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
          }
        }
      } else {
        const days = diffCalendarDays(estDateParts, nocDateParts);
        let targetQty = mAbsQty;
        if (days !== 0) {
          const req = Math.trunc((mAbsQty * days) / 30);
          targetQty = req > mAbsQty ? mAbsQty : req;
        }
        const dt = addDaysToParts(nocDateParts, days);
        const s = formatSlashDateParts(dt);
        mStatus = 'Y';

        if (isDhsMode) {
          const res = await resolveDhsApproved(
            targetQty,
            (q) => `NOC Granted for ${q} qty as per Clause-2 upto ${s}`
          );
          mApprovedQty = res.qty;
          mcgmsclRemarks = res.remarks;
        } else {
          mApprovedQty = targetQty;
          if (isDmeType) {
            if (mApprovedQty > 0) {
              if (await hasAiItem()) {
                mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty as per Clause-2 upto ${s}`;
              } else {
                mcgmsclRemarks = `NOC Granted for 0 qty as per Clause-2 upto ${s}`;
              }
            }
          } else {
            mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty as per Clause-2 upto ${s}`;
          }
        }
      }
    } else {
      estDateParts = null;
      mStatus = 'Y';
      if (isDhsMode) {
        const preCap = Math.max(0, mBalIndentqty >= mAbsQty ? mAbsQty : mBalIndentqty);
        const st = calcProRataEndDate(preCap);
        const res = await resolveDhsApproved(
          mAbsQty,
          (q) => `NOC Granted for ${q} qty upto ${formatSlashDateParts(st)} ONLY.`
        );
        mApprovedQty = res.qty;
        mcgmsclRemarks = res.remarks;
      } else {
        mApprovedQty = mAbsQty;
        const st = calcProRataEndDate(mApprovedQty);
        if (isDmeType) {
          if (mApprovedQty > 0) {
            if (await hasAiItem()) {
              mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
            } else {
              mcgmsclRemarks = `NOC Granted for 0 qty upto ${formatSlashDateParts(st)} ONLY.`;
            }
          }
        } else {
          mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty upto ${formatSlashDateParts(st)} ONLY.`;
        }
      }
    }
  } else {
    mStatus = 'Y';
    mWHID = '0';
    mOtherWHstk = 0;

    if (isDhsMode) {
      const res = await resolveDhsApproved(
        mAbsQty,
        (q) => `NOC Granted for ${q} qty of 1 month.`
      );
      mApprovedQty = res.qty;
      mcgmsclRemarks = res.remarks;
    } else {
      mApprovedQty = mAbsQty;
      if (isDmeType) {
        if (mApprovedQty > 0) {
          if (await hasAiItem()) {
            mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty of 1 month.`;
          } else {
            mcgmsclRemarks = `NOC Granted for 0 qty of 1 month.`;
          }
        }
      } else {
        mcgmsclRemarks = `NOC Granted for ${mApprovedQty} qty of 1 month.`;
      }
    }
  }

  // Post-calculation pack conversion & validation (#region Save Data)
  const bqty = Math.trunc(mBookedQty / safeUnitCount);
  const aqty = Math.trunc(mAbsQty / safeUnitCount);
  const whstockPacks = Math.trunc(mWHstock / safeUnitCount);
  const qcqty = Math.trunc(mWHstockQC / safeUnitCount);
  let appqty = Math.trunc(Math.max(0, mApprovedQty) / safeUnitCount);

  if (isDhsMode) {
    if (appqty > 0 && (await checkNocCancelFn(facilityId))) {
      throw new Error("NOC can't be Gengerated.(Suggestion :Please Cancel Previous NOC Or Generate Local PO On Previous NOC.)");
    }
    if (appqty <= 0 && bqty <= 0) {
      throw new Error('This Drug is not in Your Annual Indent then NOC can not be Generated');
    }

    const isSpecialRemarksFac = ftStr === '364' || ftStr === '378' || ftStr === '371';
    return {
      requiresConfirmation: false,
      aqty,
      whstockPacks,
      qcqty,
      bqty,
      appqty,
      mOtherWHstk,
      mWHID,
      mStatus,
      mBookedFlag,
      mcgmsclRemarks: isSpecialRemarksFac ? mcgmsclRemarks : null,
      computedRemarks: mcgmsclRemarks,
      itemRemarks: finalItemRemarks,
      estimatedDate: toJsDateFromParts(estDateParts),
      spnoc,
      isIwhTransfer,
    };
  }

  if (isDmeType) {
    if (appqty > 0 && bqty === 0) {
      if (await hasAiItem()) {
        const balIndent = await getBalIndentQty();
        const totBalIndentQty = Math.trunc(balIndent) - bqty;
        if (totBalIndentQty >= appqty) {
          // keep appqty
        } else if (totBalIndentQty > 0) {
          if (totBalIndentQty < appqty) {
            appqty = totBalIndentQty;
          }
        } else {
          appqty = 0;
          mcgmsclRemarks = null;
        }
      } else {
        throw new Error('Item Is not in Annual Indent 23-24. NOC can not generated.');
      }
    } else if (appqty > 0 && bqty > 0) {
      if (await hasAiItem()) {
        const balIndent = await getBalIndentQty();
        const totBalIndentQty = Math.trunc(balIndent) - bqty;
        if (totBalIndentQty >= appqty) {
          // keep appqty
        } else if (totBalIndentQty > 0) {
          if (totBalIndentQty < appqty) {
            appqty = totBalIndentQty;
          }
        } else {
          appqty = 0;
          mcgmsclRemarks = null;
        }
      } else {
        appqty = 0;
        mcgmsclRemarks = null;
      }
    }
  }

  if (!isAyushMode && appqty <= 0 && bqty === 0) {
    throw new Error('NOC Not Granted');
  }

  return {
    requiresConfirmation: false,
    aqty,
    whstockPacks,
    qcqty,
    bqty,
    appqty,
    mOtherWHstk,
    mWHID,
    mStatus,
    mBookedFlag,
    mcgmsclRemarks,
    itemRemarks: finalItemRemarks,
    estimatedDate: toJsDateFromParts(estDateParts),
    spnoc,
    isIwhTransfer,
  };
}

/**
 * Compute exact DME NOC item allocation and validation matching CgmsclNoc.aspx.cs.
 */
async function computeDmeNocItemPlan(params) {
  return computeNocItemPlan({ ...params, mode: 'DME', isDmeType: params?.isDmeType ?? true });
}

/**
 * Compute exact DHS NOC item allocation and validation matching CgmsclNocDHS.aspx.cs.
 */
async function computeDhsNocItemPlan(params) {
  return computeNocItemPlan({ ...params, mode: 'DHS', isDmeType: false });
}

/**
 * Compute exact AYUSH NOC item allocation and validation matching CgmsclNocAyush.aspx.cs.
 */
async function computeAyushNocItemPlan(params) {
  return computeNocItemPlan({ ...params, mode: 'AYUSH', isDmeType: false });
}

/**
 * Compute exact Other facility NOC item allocation matching LocalPurchases_CgmsclNoc_1 (CgmsclNoc.aspx.cs non-364/378).
 */
async function computeOtherNocItemPlan(params) {
  return computeNocItemPlan({ ...params, mode: 'OTHER', isDmeType: false });
}

async function selectNocItemPlan(profile, useMcFlag, planParams) {
  if (useMcFlag) return computeDmeNocItemPlan({ ...planParams, isDmeType: true });
  if (profile.isDHS) return computeDhsNocItemPlan(planParams);
  if (profile.isAYUSH) return computeAyushNocItemPlan(planParams);
  return computeOtherNocItemPlan(planParams);
}

/**
 * Save an item into MASCGMSCNOCITEMS.
 * Implements business rules, validations, and storage for monthly indent / NOC items.
 */
async function saveNocItem({
  nocId, facilityId, itemId, requestedqty, stockInHand, itemRemarks,
  isMC = false, facilityTypeId = null, hodId = null, userType = null,
  urgentNoc = null, urgentRemark = null
}) {
  // 1. Get warehouse ID
  const whQuery = `SELECT warehouseid FROM masfacilitywh WHERE facilityid = :facilityId`;
  const whRes = await db.execute(whQuery, { facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const whId = whRes.rows.length > 0 ? whRes.rows[0].WAREHOUSEID : '0';

  // 2. Get item unit count
  const itemQuery = `SELECT NVL(unitcount, 1) AS UNITCOUNT FROM masitems WHERE itemid = :itemId`;
  const itemRes = await db.execute(itemQuery, { itemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const unitCount = itemRes.rows.length > 0 ? (Number(itemRes.rows[0].UNITCOUNT) || 1) : 1;

  const mAbsQty = Number(requestedqty) || 0;
  if (mAbsQty <= 0) {
    throw new Error("Requested Qty must be greater than 0");
  }
  if (mAbsQty % unitCount !== 0) {
    throw new Error(`Enter Quantity Should be Multiple of ${unitCount}`);
  }

  // 3. Prevent duplicate item in same NOC
  const exists = await isItemExist(nocId, itemId);
  if (exists) {
    throw new Error("This item is already added to this Request. Please edit the existing item below.");
  }

  const profile = await resolveFacilityIndentProfile(facilityId, { facilityTypeId, hodId, userType, isMC });
  const useMcFlag = Boolean(isMC || profile.isDME);

  // 4. Fetch dynamic stock & indent details
  const stock = await getItemStockDetails(facilityId, itemId, useMcFlag);
  const mWHstock = Number(stock.whStock) || 0;
  const mWHstockQC = Number(stock.qcStock) || 0;
  const mOtherWHstk = Number(stock.otherWhStock) || 0;
  const mStockInhand = stockInHand !== undefined && stockInHand !== null ? Number(stockInHand) : (Number(stock.facStock) || 0);
  const mEstimatedDate = stock.estDate || null;

  if (useMcFlag || profile.isDHS || profile.isAYUSH || profile.isOTHER) {
    const nocHeader = await getNocById(nocId);
    const planParams = {
      facilityId,
      facilityTypeId: profile.facilityTypeId,
      itemId,
      absQty: mAbsQty,
      unitCount,
      whStock: mWHstock,
      qcStock: mWHstockQC,
      otherWhStock: mOtherWHstk,
      balAiQty: Number(stock.balAiQty) || 0,
      estDate: mEstimatedDate,
      nocDate: nocHeader?.NOCDATE || null,
      whId,
      itemRemarks,
      urgentNoc,
      urgentRemark,
    };
    const plan = await selectNocItemPlan(profile, useMcFlag, planParams);

    if (plan.requiresConfirmation) {
      return plan;
    }

    const isCmhoAppliedFac = profile.isDHS && (profile.facilityTypeId === '352' || profile.facilityTypeId === '353');
    const extraCol = isCmhoAppliedFac ? ', CMHOAPPLIEDDTTIME' : '';
    const extraVal = isCmhoAppliedFac ? ', SYSDATE' : '';

    const insertPlanQuery = `
      INSERT INTO MASCGMSCNOCITEMS
        (NOCID, ITEMID, REQUESTEDQTY, WHSTOCK, ITEMREMARKS,
         WHSTOCKQCPENDING, ESTIMATEDDATE, WHID, CGMSCLREMARKS,
         OTHERWHSTOCK, STATUS, APPROVEDQTY, BOOKEDQTY, BOOKEDFLAG, STOCKINHAND,
         SPNOC, ISIWHTRANSFER, ENTRY_DATE${extraCol})
      VALUES
        (:nocId, :itemId, :requestedqty, :whStock, :itemRemarks,
         :whStockQcPending, :estimatedDate, :whId, :cgmsclRemarks,
         :otherWhStock, :status, :approvedQty, :bookedQty, :bookedFlag, :stockInHand,
         :spnoc, :isIwhTransfer, SYSDATE${extraVal})
      RETURNING SR INTO :nocItemId
    `;
    const insertPlanBinds = {
      nocId,
      itemId,
      requestedqty: plan.aqty,
      whStock: plan.whstockPacks,
      itemRemarks: plan.itemRemarks,
      whStockQcPending: plan.qcqty,
      estimatedDate: plan.estimatedDate,
      whId: plan.mWHID || 0,
      cgmsclRemarks: plan.mcgmsclRemarks || null,
      otherWhStock: plan.mOtherWHstk || 0,
      status: plan.mStatus,
      approvedQty: plan.appqty,
      bookedQty: plan.bqty,
      bookedFlag: plan.mBookedFlag,
      stockInHand: mStockInhand,
      spnoc: plan.spnoc,
      isIwhTransfer: plan.isIwhTransfer,
      nocItemId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER }
    };
    const planResult = await db.execute(insertPlanQuery, insertPlanBinds, { autoCommit: true });
    return planResult.outBinds.nocItemId[0];
  }

  const {
    bookedQty: mBookedQty,
    approvedQty: mApprovedQty,
    cgmsclRemarks: mcgmsclRemarks,
    status: mStatus,
    bookedFlag: mBookedFlag,
  } = computeNocItemAllocation(mAbsQty, mWHstock, false);

  // Convert quantities to PACKS for storage in MASCGMSCNOCITEMS
  const aqty = Math.floor(mAbsQty / unitCount);
  const whstockPacks = Math.floor(mWHstock / unitCount);
  const qcqty = Math.floor(mWHstockQC / unitCount);
  const bqty = Math.floor(mBookedQty / unitCount);
  const appqty = Math.floor(mApprovedQty / unitCount);

  if (appqty > 0) {
    const isActive = await checkItemIsActive(facilityId, itemId);
    if (!isActive) {
      throw new Error("This Drug is not in Your Annual Indent then NOC can not be Generated");
    }
  }

  let safeEstDateObj = null;
  if (mEstimatedDate && mEstimatedDate !== 'null' && mEstimatedDate !== '0') {
    const parts = String(mEstimatedDate).split(/[-/]/);
    if (parts.length === 3 && parts[2].length === 4) {
      safeEstDateObj = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
    } else {
      safeEstDateObj = new Date(mEstimatedDate);
    }
    if (isNaN(safeEstDateObj)) safeEstDateObj = null;
  }

  const query = `
    INSERT INTO MASCGMSCNOCITEMS
      (NOCID, ITEMID, REQUESTEDQTY, WHSTOCK, ITEMREMARKS, 
       WHSTOCKQCPENDING, ESTIMATEDDATE, WHID, CGMSCLREMARKS, 
       OTHERWHSTOCK, STATUS, APPROVEDQTY, BOOKEDQTY, BOOKEDFLAG, STOCKINHAND,
       ENTRY_DATE)
    VALUES
      (:nocId, :itemId, :requestedqty, :whStock, :itemRemarks, 
       :whStockQcPending, :estimatedDate, :whId, :cgmsclRemarks, 
       :otherWhStock, :status, :approvedQty, :bookedQty, :bookedFlag, :stockInHand,
       SYSDATE)
    RETURNING SR INTO :nocItemId
  `;

  const binds = {
    nocId,
    itemId,
    requestedqty: aqty,
    whStock: whstockPacks,
    itemRemarks: itemRemarks || null,
    whStockQcPending: qcqty,
    estimatedDate: safeEstDateObj,
    whId: whId || 0,
    cgmsclRemarks: mcgmsclRemarks || null,
    otherWhStock: mOtherWHstk || 0,
    status: mStatus,
    approvedQty: appqty,
    bookedQty: bqty,
    bookedFlag: mBookedFlag,
    stockInHand: mStockInhand,
    nocItemId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER }
  };

  const result = await db.execute(query, binds, { autoCommit: true });
  return result.outBinds.nocItemId[0];
}

/**
 * Update an existing NOC item row.
 * Mirrors RowUpdating edit mode in CgmsclNocDHS.aspx.cs / CgmsclNoc.aspx.cs.
 */
async function updateNocItem({
  nocItemId, facilityId = null, requestedqty, stockInHand, itemRemarks,
  isMC = false, facilityTypeId = null, hodId = null, userType = null,
  urgentNoc = null, urgentRemark = null
}) {
  const fetchQuery = `
    SELECT b.NOCID, b.ITEMID, b.WHSTOCK, b.WHSTOCKQCPENDING, b.OTHERWHSTOCK, b.STATUS, b.WHID,
           m.FACILITYID, TO_CHAR(m.NOCDATE, 'dd-mm-yyyy') AS NOCDATE, mi.UNITCOUNT,
           f.FACILITYTYPEID, ft.HODID
    FROM MASCGMSCNOCITEMS b
    INNER JOIN MASCGMSCNOC m ON m.NOCID = b.NOCID
    INNER JOIN MASITEMS mi ON mi.ITEMID = b.ITEMID
    LEFT JOIN MASFACILITIES f ON f.FACILITYID = m.FACILITYID
    LEFT JOIN MASFACILITYTYPES ft ON ft.FACILITYTYPEID = f.FACILITYTYPEID
    WHERE b.SR = :nocItemId
  `;
  const res = await db.execute(fetchQuery, { nocItemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  if (!res.rows || res.rows.length === 0) throw new Error("Item not found");

  const row = res.rows[0];
  const unitCount = Number(row.UNITCOUNT) || 1;
  const mAbsQty = Number(requestedqty) || 0;
  if (mAbsQty <= 0) throw new Error("Requested Qty must be greater than 0");
  if (mAbsQty % unitCount !== 0) throw new Error(`Enter Quantity Should be Multiple of ${unitCount}`);

  const mStockInhand = stockInHand !== undefined ? Number(stockInHand) : 0;
  const resolvedFacId = facilityId || row.FACILITYID;
  const profile = await resolveFacilityIndentProfile(resolvedFacId, {
    facilityTypeId: facilityTypeId ?? row.FACILITYTYPEID,
    hodId: hodId ?? row.HODID,
    userType,
    isMC,
  });
  const useMcFlag = Boolean(isMC || profile.isDME);

  if (useMcFlag || profile.isDHS || profile.isAYUSH || profile.isOTHER) {
    const stock = await getItemStockDetails(resolvedFacId, row.ITEMID, useMcFlag);
    const planParams = {
      facilityId: resolvedFacId,
      facilityTypeId: profile.facilityTypeId,
      itemId: row.ITEMID,
      absQty: mAbsQty,
      unitCount,
      whStock: Number(stock.whStock) || 0,
      qcStock: Number(stock.qcStock) || 0,
      otherWhStock: Number(stock.otherWhStock) || 0,
      balAiQty: Number(stock.balAiQty) || 0,
      estDate: stock.estDate || null,
      nocDate: row.NOCDATE || null,
      whId: row.WHID || 0,
      itemRemarks,
      urgentNoc,
      urgentRemark,
    };
    const plan = await selectNocItemPlan(profile, useMcFlag, planParams);

    if (plan.requiresConfirmation) {
      return plan;
    }

    const isCmhoAppliedFac = profile.isDHS && (profile.facilityTypeId === '352' || profile.facilityTypeId === '353');
    const cmhoSetClause = isCmhoAppliedFac ? ',\n        CMHOAPPLIEDDTTIME = SYSDATE' : '';

    // Preserve exact C# Update column set in MASCGMSCNOCITEMS
    const planUpdateQuery = `
      UPDATE MASCGMSCNOCITEMS SET
        REQUESTEDQTY     = :aqty,
        WHSTOCK          = :whstockPacks,
        ITEMREMARKS      = :itemRemarks,
        WHSTOCKQCPENDING = :qcqty,
        BOOKEDQTY        = :bqty,
        APPROVEDQTY      = :appqty,
        STOCKINHAND      = :stockInHand${cmhoSetClause}
      WHERE SR = :nocItemId
    `;
    await db.execute(
      planUpdateQuery,
      {
        nocItemId,
        aqty: plan.aqty,
        whstockPacks: plan.whstockPacks,
        itemRemarks: plan.itemRemarks,
        qcqty: plan.qcqty,
        bqty: plan.bqty,
        appqty: plan.appqty,
        stockInHand: mStockInhand,
      },
      { autoCommit: true }
    );
    return { updated: true };
  }

  // WHSTOCK in DB is in packs, convert to Nos:
  const mWHstock = (Number(row.WHSTOCK) || 0) * unitCount;
  const {
    bookedQty: mBookedQty,
    approvedQty: mApprovedQty,
    cgmsclRemarks,
    status,
    bookedFlag,
  } = computeNocItemAllocation(mAbsQty, mWHstock, false);

  const aqty = Math.floor(mAbsQty / unitCount);
  const whstockPacks = Number(row.WHSTOCK) || 0;
  const qcqty = Number(row.WHSTOCKQCPENDING) || 0;
  const bqty = Math.floor(mBookedQty / unitCount);
  const appqty = Math.floor(mApprovedQty / unitCount);

  const query = `
    UPDATE MASCGMSCNOCITEMS SET
      REQUESTEDQTY     = :aqty,
      WHSTOCK          = :whstockPacks,
      ITEMREMARKS      = :itemRemarks,
      WHSTOCKQCPENDING = :qcqty,
      BOOKEDQTY        = :bqty,
      APPROVEDQTY      = :appqty,
      CGMSCLREMARKS    = :cgmsclRemarks,
      STATUS           = :status,
      BOOKEDFLAG       = :bookedFlag,
      STOCKINHAND      = :stockInHand
    WHERE SR = :nocItemId
  `;
  await db.execute(
    query,
    { 
      nocItemId, 
      aqty, 
      whstockPacks,
      itemRemarks: itemRemarks === 'null' ? null : (itemRemarks || null),
      qcqty,
      bqty, 
      appqty,
      cgmsclRemarks,
      status,
      bookedFlag,
      stockInHand: mStockInhand
    },
    { autoCommit: true }
  );
  return { updated: true };
}

/**
 * Delete a single NOC item.
 */
async function deleteNocItem(nocItemId) {
  await db.execute(
    `DELETE FROM MASCGMSCNOCITEMS WHERE SR = :nocItemId`,
    { nocItemId },
    { autoCommit: true }
  );
}

/**
 * Fetch FM-items based on facility rules.
 */
async function getFmItemsForFacility(facilityId, itemType, categoryId = 1) {
  const query = `
    SELECT l.itemid, l.ITEMCODE, l.ITEMNAME, l.STRENGTH1, l.UNIT, l.UNITCOUNT, l.edl,
           READYQTY*nvl(UNITCOUNT,1) as ReadyStockWHNos,
           UQQTY*nvl(UNITCOUNT,1) as UQCStockWHNos,
           IWHPIPQTY*nvl(UNITCOUNT,1) as IWHPiplineStockNos,
           CGMSCFM, GROUPNAME, ITEMTYPENAME, e.edlcat, l.RECEIPTDATEWH, l.QCPASSEDDT,
           nvl(facstock.itemstock,0) as FACILITYSTOCK,
           nvl(bal.BalanceAIQTYNOS, 0) as BALANCEAIQTYNOS
    FROM V_WH_CURRENTSTOCK_STOCKSTATUS_Live l
    LEFT OUTER JOIN masedl e ON e.edl = l.edl
    LEFT OUTER JOIN
    (
        select itemid, sum(batchstock) as itemstock
        from
        (
            select b.batchno,
                   (case
                        when b.qastatus='1'
                        then (nvl(b.absrqty,0)-nvl(iq.issueqty,0))
                    end) BatchStock,
                   b.inwno,
                   case
                        when mi.EDLITEMCODE is not null
                        then edlitemcode
                        else mi.itemcode
                   end as ITEMCODE,
                   case
                        when mi.EDLITEMCODE is not null
                        then mvm.itemid
                        else 0
                   end as itemid
            from tbfacilityreceiptbatches b
            inner join tbfacilityreceiptitems i
                on b.facreceiptitemid=i.facreceiptitemid
            inner join tbfacilityreceipts t
                on t.facreceiptid=i.facreceiptid
            inner join vmasitems mi
                on mi.itemid=i.itemid
            inner join masfacilities f
                on f.facilityid=t.facilityid
               and f.facilityid=:facilityId
            inner join mv_masitems mvm
                on mvm.itemcode=mi.EDLITEMCODE
            left outer join
            (
                select fs.facilityid,
                       fsi.itemid,
                       ftbo.inwno,
                       sum(nvl(ftbo.issueqty,0)) issueqty
                from tbfacilityissues fs
                inner join tbfacilityissueitems fsi
                    on fsi.issueid=fs.issueid
                inner join tbfacilityoutwards ftbo
                    on ftbo.issueitemid=fsi.issueitemid
                where fs.status='C'
                  and fs.facilityid=:facilityId
                group by fsi.itemid,
                         fs.facilityid,
                         ftbo.inwno
            ) iq
                on b.inwno=iq.inwno
               and iq.itemid=i.itemid
               and iq.facilityid=t.facilityid

            where T.Status='C'
              and (b.Whissueblock=0 or b.Whissueblock is null)
              and b.expdate>sysdate
              and f.facilityid=:facilityId
              and (
                    case
                        when b.qastatus='1'
                        then (nvl(b.absrqty,0)-nvl(iq.issueqty,0))
                    end
                  ) > 0
        )
        group by itemid
    ) facstock
        on facstock.itemid=l.itemid
    left outer join
    (
        select a.itemid,
               case when (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) > 0 
                    then (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) 
                    else 0 end as BalanceAIQTYNOS
        from anualindent a 
        inner join masaccyearsettings yr on yr.accyrsetid = a.accyrsetid
        left outer join (
            select tbi.itemid, sum((tbo.issueqty + nvl(tbo.reconcile_qty,0)) * nvl(m.unitcount,1)) as IssuedQTYNos
            from tbindents tb
            inner join tbindentitems tbi on tbi.indentid = tb.indentid
            inner join masitems m on m.itemid = tbi.itemid
            inner join tboutwards tbo on tbo.indentitemid = tbi.indentitemid
            inner join masaccyearsettings ay on tb.INDENTDATE between ay.startdate and ay.enddate
            where tb.issuetype = 'NO' and sysdate between ay.startdate and ay.enddate
              and tb.status = 'C' and tb.facilityid = :facilityId
            group by tbi.itemid
        ) iss on iss.itemid = a.itemid
        where a.status = 'C' and a.facilityid = :facilityId
          and sysdate between yr.startdate and yr.enddate
        group by a.itemid, iss.IssuedQTYNos
    ) bal on bal.itemid = l.itemid
    WHERE (l.MCID = :categoryId OR :categoryId IS NULL OR :categoryId = 0 OR :categoryId = '0') 
      AND WAREHOUSEID IN (SELECT WAREHOUSEID FROM MASFACILITYWH WHERE FACILITYID = :facilityId)
      AND CGMSCFM = :itemType
      AND (nvl(READYQTY,0) + nvl(UQQTY,0) + nvl(IWHPIPQTY,0)) > 0
      AND e.edlcat <= (SELECT eldcat FROM masfacilityTypes ty 
                       INNER JOIN masfacilities f ON f.facilitytypeid = ty.facilitytypeid 
                       WHERE f.facilityid = :facilityId)
    ORDER BY GROUPNAME, ITEMNAME
  `;
  const binds = { facilityId, itemType, categoryId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

/**
 * Get Available or Stock Out items from the warehouse for the facility.
 * itemType should be 'AVAILABLE', 'STOCKOUT', or 'STOCK_AND_AVAILABLE'.
 */
async function getWarehouseItemsForFacility(facilityId, itemType, categoryId = 1) {
  // Determine condition string based on itemType
  let qtyCondition = '1=1';
  if (itemType === 'AVAILABLE') {
    qtyCondition = '(nvl(READYQTY,0)+nvl(UQQTY,0)+nvl(IWHPIPQTY,0)+nvl(PIPELINEQTY,0)) > 0';
  } else if (itemType === 'STOCKOUT') {
    qtyCondition = '(nvl(READYQTY,0)+nvl(UQQTY,0)+nvl(IWHPIPQTY,0)+nvl(PIPELINEQTY,0)) <= 0';
  } else if (itemType === 'STOCK_AND_AVAILABLE') {
    qtyCondition = '(nvl(l.READYQTY,0) > 0 and nvl(facstock.itemstock,0) = 0)';
  }

  const query = `
select WAREHOUSENAME,WAREHOUSEID,MCATEGORY,MCID,EDLTYPE,PROGRAM,PROGRAMITEMS,AISTATUS,
       ITEMNAME,ITEMCODE,STRENGTH1,UNIT,l.ITEMID,UNITCOUNT,l.edl,l.RECEIPTDATEWH,l.QCPASSEDDT,
       READYQTY*nvl(UNITCOUNT,1) as ReadyStockWHNos,
       NEAREXPQTY3MONTH*nvl(UNITCOUNT,1) as NEAREXPQTY3MONTH,
       UQQTY*nvl(UNITCOUNT,1) as UQCStockWHNos,
       IWHPIPQTY*nvl(UNITCOUNT,1) as IWHPiplineStockNos,
       PIPELINEQTY*nvl(UNITCOUNT,1) as PIPELINEQTY,
       RECEIPTDATEATWAREHOUSE,
       CGMSCFM,
       GROUPNAME,
       ITEMTYPENAME,
       ABCCATEGORY,
       VEDCATEGORY,
       nvl(facstock.itemstock,0) as FACILITYSTOCK,
       nvl(bal.BalanceAIQTYNOS, 0) as BALANCEAIQTYNOS
from V_WH_CURRENTSTOCK_STOCKSTATUS_Live l
left outer join masedl e
    on e.edl=l.edl

left outer join
(
    select itemid, sum(batchstock) as itemstock
    from
    (
        select b.batchno,
               (case
                    when b.qastatus='1'
                    then (nvl(b.absrqty,0)-nvl(iq.issueqty,0))
                end) BatchStock,
               b.inwno,
               case
                    when mi.EDLITEMCODE is not null
                    then edlitemcode
                    else mi.itemcode
               end as ITEMCODE,
               case
                    when mi.EDLITEMCODE is not null
                    then mvm.itemid
                    else 0
               end as itemid
        from tbfacilityreceiptbatches b
        inner join tbfacilityreceiptitems i
            on b.facreceiptitemid=i.facreceiptitemid
        inner join tbfacilityreceipts t
            on t.facreceiptid=i.facreceiptid
        inner join vmasitems mi
            on mi.itemid=i.itemid
        inner join masfacilities f
            on f.facilityid=t.facilityid
           and f.facilityid=:facilityId
        inner join mv_masitems mvm
            on mvm.itemcode=mi.EDLITEMCODE
        left outer join
        (
            select fs.facilityid,
                   fsi.itemid,
                   ftbo.inwno,
                   sum(nvl(ftbo.issueqty,0)) issueqty
            from tbfacilityissues fs
            inner join tbfacilityissueitems fsi
                on fsi.issueid=fs.issueid
            inner join tbfacilityoutwards ftbo
                on ftbo.issueitemid=fsi.issueitemid
            where fs.status='C'
              and fs.facilityid=:facilityId
            group by fsi.itemid,
                     fs.facilityid,
                     ftbo.inwno
        ) iq
            on b.inwno=iq.inwno
           and iq.itemid=i.itemid
           and iq.facilityid=t.facilityid

        where T.Status='C'
          and (b.Whissueblock=0 or b.Whissueblock is null)
          and b.expdate>sysdate
          and f.facilityid=:facilityId
          and (
                case
                    when b.qastatus='1'
                    then (nvl(b.absrqty,0)-nvl(iq.issueqty,0))
                end
              ) > 0
    )
    group by itemid
) facstock
    on facstock.itemid=l.itemid
left outer join
(
    select a.itemid,
           case when (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) > 0 
                then (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) 
                else 0 end as BalanceAIQTYNOS
    from anualindent a 
    inner join masaccyearsettings yr on yr.accyrsetid = a.accyrsetid
    left outer join (
        select tbi.itemid, sum((tbo.issueqty + nvl(tbo.reconcile_qty,0)) * nvl(m.unitcount,1)) as IssuedQTYNos
        from tbindents tb
        inner join tbindentitems tbi on tbi.indentid = tb.indentid
        inner join masitems m on m.itemid = tbi.itemid
        inner join tboutwards tbo on tbo.indentitemid = tbi.indentitemid
        inner join masaccyearsettings ay on tb.INDENTDATE between ay.startdate and ay.enddate
        where tb.issuetype = 'NO' and sysdate between ay.startdate and ay.enddate
          and tb.status = 'C' and tb.facilityid = :facilityId
        group by tbi.itemid
    ) iss on iss.itemid = a.itemid
    where a.status = 'C' and a.facilityid = :facilityId
      and sysdate between yr.startdate and yr.enddate
    group by a.itemid, iss.IssuedQTYNos
) bal on bal.itemid = l.itemid

where (l.MCID = :categoryId OR :categoryId IS NULL OR :categoryId = 0 OR :categoryId = '0')

and WAREHOUSEID in
(
    select warehouseid from masfacilitywh where facilityid=:facilityId
)
and ${qtyCondition}
and (e.edlcat is null or e.edlcat <= (select eldcat from masfacilityTypes ty 
                 inner join masfacilities f on f.facilitytypeid=ty.facilitytypeid 
                 where f.facilityid=:facilityId))
order by GROUPNAME, ITEMNAME
  `;
  const binds = { facilityId, categoryId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

/**
 * Get DHS Indent items from the warehouse for the facility.
 */
async function getDhsIndentItemsForFacility(facilityId, categoryId = 1) {
  const query = `
select
    WAREHOUSENAME,
    WAREHOUSEID,
    MCATEGORY,
    l.DIRECTORATEAI,
    MCID,
    EDLTYPE,
    PROGRAM,
    PROGRAMITEMS,
    AISTATUS,
    ITEMNAME,
    ITEMCODE,
    STRENGTH1,
    UNIT,
    l.ITEMID,
    UNITCOUNT,
    l.edl,
    l.RECEIPTDATEWH,
    l.QCPASSEDDT,
    READYQTY * nvl(UNITCOUNT,1) as ReadyStockWHNos,
    NEAREXPQTY3MONTH * nvl(UNITCOUNT,1) as NEAREXPQTY3MONTH,
    UQQTY * nvl(UNITCOUNT,1) as UQCStockWHNos,
    IWHPIPQTY * nvl(UNITCOUNT,1) as IWHPiplineStockNos,
    PIPELINEQTY * nvl(UNITCOUNT,1) as PIPELINEQTY,
    RECEIPTDATEATWAREHOUSE,
    CGMSCFM,
    GROUPNAME,
    ITEMTYPENAME,
    ABCCATEGORY,
    VEDCATEGORY,
    nvl(facstock.itemstock,0) as FACILITYSTOCK,
    nvl(bal.BalanceAIQTYNOS, 0) as BALANCEAIQTYNOS
from V_WH_CURRENTSTOCK_STOCKSTATUS_Live l

left outer join masedl e
    on e.edl = l.edl

left outer join
(
    select
        itemid,
        sum(batchstock) as itemstock
    from
    (
        select
            b.batchno,
            (case
                when b.qastatus = '1'
                then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
             end) BatchStock,
            b.inwno,
            case
                when mi.EDLITEMCODE is not null
                then edlitemcode
                else mi.itemcode
            end as ITEMCODE,
            case
                when mi.EDLITEMCODE is not null
                then mvm.itemid
                else 0
            end as itemid
        from tbfacilityreceiptbatches b

        inner join tbfacilityreceiptitems i
            on b.facreceiptitemid = i.facreceiptitemid

        inner join tbfacilityreceipts t
            on t.facreceiptid = i.facreceiptid

        inner join vmasitems mi
            on mi.itemid = i.itemid

        inner join masfacilities f
            on f.facilityid = t.facilityid
           and f.facilityid = :facilityId

        inner join mv_masitems mvm
            on mvm.itemcode = mi.EDLITEMCODE

        left outer join
        (
            select
                fs.facilityid,
                fsi.itemid,
                ftbo.inwno,
                sum(nvl(ftbo.issueqty,0)) issueqty
            from tbfacilityissues fs

            inner join tbfacilityissueitems fsi
                on fsi.issueid = fs.issueid

            inner join tbfacilityoutwards ftbo
                on ftbo.issueitemid = fsi.issueitemid

            where fs.status = 'C'
              and fs.facilityid = :facilityId

            group by
                fsi.itemid,
                fs.facilityid,
                ftbo.inwno

        ) iq
            on b.inwno = iq.inwno
           and iq.itemid = i.itemid
           and iq.facilityid = t.facilityid

        where T.Status = 'C'
          and (b.Whissueblock = 0 or b.Whissueblock is null)
          and b.expdate > sysdate
          and f.facilityid = :facilityId
          and (
                case
                    when b.qastatus = '1'
                    then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
                end
              ) > 0
    )
    group by itemid

) facstock
    on facstock.itemid = l.itemid

left outer join
(
    select a.itemid,
           case when (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) > 0 
                then (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) 
                else 0 end as BalanceAIQTYNOS
    from anualindent a 
    inner join masaccyearsettings yr on yr.accyrsetid = a.accyrsetid
    left outer join (
        select tbi.itemid, sum((tbo.issueqty + nvl(tbo.reconcile_qty,0)) * nvl(m.unitcount,1)) as IssuedQTYNos
        from tbindents tb
        inner join tbindentitems tbi on tbi.indentid = tb.indentid
        inner join masitems m on m.itemid = tbi.itemid
        inner join tboutwards tbo on tbo.indentitemid = tbi.indentitemid
        inner join masaccyearsettings ay on tb.INDENTDATE between ay.startdate and ay.enddate
        where tb.issuetype = 'NO' and sysdate between ay.startdate and ay.enddate
          and tb.status = 'C' and tb.facilityid = :facilityId
        group by tbi.itemid
    ) iss on iss.itemid = a.itemid
    where a.status = 'C' and a.facilityid = :facilityId
      and sysdate between yr.startdate and yr.enddate
    group by a.itemid, iss.IssuedQTYNos
) bal on bal.itemid = l.itemid

where (l.MCID = :categoryId OR :categoryId IS NULL OR :categoryId = 0 OR :categoryId = '0')
  and WAREHOUSEID in
(
    select warehouseid
    from MASFACILITYWH
    where facilityid = :facilityId
)
  and (nvl(READYQTY,0)
     + nvl(UQQTY,0)
     + nvl(IWHPIPQTY,0)
     + nvl(PIPELINEQTY,0)) > 0
  and l.DIRECTORATEAI = 'DHS Annul Indent'
  and e.edlcat <=
  (
      select eldcat
      from masfacilityTypes ty
      inner join masfacilities f
          on f.facilitytypeid = ty.facilitytypeid
         and f.facilityid = :facilityId
  )

order by
    GROUPNAME,
    ITEMNAME
  `;
  const binds = { facilityId, categoryId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

/**
 * Fetch a specific item details for 'OTHER' item type.
 */
async function getOtherItemForFacility(facilityId, itemCode) {
  const query = `
    select 
        WAREHOUSENAME,
        WAREHOUSEID,
        MCATEGORY,
        MCID,
        EDLTYPE,
        PROGRAM,
        PROGRAMITEMS,
        AISTATUS,
        ITEMNAME,
        ITEMCODE,
        STRENGTH1,
        UNIT,
        l.ITEMID,
        UNITCOUNT,
        l.edl,
        l.RECEIPTDATEWH,
        l.QCPASSEDDT,
        READYQTY * nvl(UNITCOUNT,1) as READYSTOCKWHNOS,
        NEAREXPQTY3MONTH * nvl(UNITCOUNT,1) as NEAREXPQTY3MONTH,
        UQQTY * nvl(UNITCOUNT,1) as UQCSTOCKWHNOS,
        IWHPIPQTY * nvl(UNITCOUNT,1) as IWHPIPLINESTOCKNOS,
        PIPELINEQTY * nvl(UNITCOUNT,1) as PIPELINEQTY,
        RECEIPTDATEATWAREHOUSE,
        CGMSCFM,
        GROUPNAME,
        ITEMTYPENAME,
        ABCCATEGORY,
        VEDCATEGORY,
        nvl(facstock.itemstock,0) as FACILITYSTOCK,
        nvl(bal.BalanceAIQTYNOS, 0) as BALANCEAIQTYNOS
    from V_WH_CURRENTSTOCK_STOCKSTATUS_Live l
    left outer join masedl e
        on e.edl = l.edl
    left outer join
    (
        select itemid, sum(batchstock) as itemstock
        from
        (
            select
                b.batchno,
                case
                    when b.qastatus = '1'
                    then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
                end as BatchStock,
                b.inwno,
                case
                    when mi.EDLITEMCODE is not null
                    then edlitemcode
                    else mi.itemcode
                end as ITEMCODE,
                case
                    when mi.EDLITEMCODE is not null
                    then mvm.itemid
                    else 0
                end as itemid
            from tbfacilityreceiptbatches b
            inner join tbfacilityreceiptitems i
                on b.facreceiptitemid = i.facreceiptitemid
            inner join tbfacilityreceipts t
                on t.facreceiptid = i.facreceiptid
            inner join vmasitems mi
                on mi.itemid = i.itemid
            inner join masfacilities f
                on f.facilityid = t.facilityid
               and f.facilityid = :facilityId
            inner join mv_masitems mvm
                on mvm.itemcode = mi.EDLITEMCODE
            left outer join
            (
                select
                    fs.facilityid,
                    fsi.itemid,
                    ftbo.inwno,
                    sum(nvl(ftbo.issueqty,0)) as issueqty
                from tbfacilityissues fs
                inner join tbfacilityissueitems fsi
                    on fsi.issueid = fs.issueid
                inner join tbfacilityoutwards ftbo
                    on ftbo.issueitemid = fsi.issueitemid
                where fs.status = 'C'
                  and fs.facilityid = :facilityId
                group by
                    fs.facilityid,
                    fsi.itemid,
                    ftbo.inwno
            ) iq
                on iq.inwno = b.inwno
               and iq.itemid = i.itemid
               and iq.facilityid = t.facilityid
            where t.status = 'C'
              and (b.whissueblock = 0 or b.whissueblock is null)
              and b.expdate > sysdate
              and f.facilityid = :facilityId
              and (
                    case
                        when b.qastatus = '1'
                        then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
                    end
                  ) > 0
        )
        group by itemid
    ) facstock
        on facstock.itemid = l.itemid
    left outer join
    (
        select a.itemid,
               case when (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) > 0 
                    then (sum(nvl(a.CMHODISTQTY,0)) - nvl(iss.IssuedQTYNos,0)) 
                    else 0 end as BalanceAIQTYNOS
        from anualindent a 
        inner join masaccyearsettings yr on yr.accyrsetid = a.accyrsetid
        left outer join (
            select tbi.itemid, sum((tbo.issueqty + nvl(tbo.reconcile_qty,0)) * nvl(m.unitcount,1)) as IssuedQTYNos
            from tbindents tb
            inner join tbindentitems tbi on tbi.indentid = tb.indentid
            inner join masitems m on m.itemid = tbi.itemid
            inner join tboutwards tbo on tbo.indentitemid = tbi.indentitemid
            inner join masaccyearsettings ay on tb.INDENTDATE between ay.startdate and ay.enddate
            where tb.issuetype = 'NO' and sysdate between ay.startdate and ay.enddate
              and tb.status = 'C' and tb.facilityid = :facilityId
            group by tbi.itemid
        ) iss on iss.itemid = a.itemid
        where a.status = 'C' and a.facilityid = :facilityId
          and sysdate between yr.startdate and yr.enddate
        group by a.itemid, iss.IssuedQTYNos
    ) bal on bal.itemid = l.itemid
    where l.warehouseid in (select warehouseid from masfacilitywh where facilityid = :facilityId)
      and l.itemcode = :itemCode
      and (nvl(READYQTY,0) + nvl(UQQTY,0) + nvl(IWHPIPQTY,0)) > 0
      and e.edlcat <=
      (
          select eldcat
          from masfacilitytypes ty
          inner join masfacilities f
              on f.facilitytypeid = ty.facilitytypeid
             and f.facilityid = :facilityId
      )
  `;
  const binds = { facilityId, itemCode };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

async function getAgainstApprovalIndentItemsForFacility(facilityId, categoryId = 1) {
  const { resolveNocPermissionColumn } = require('../utils/schemaHelper');
  const nocCol = await resolveNocPermissionColumn();
  const query = `
select NOCPermission,a.itemid,facilityname,facAI_Nos,AIDist_Nos
,nvl(itemstock,0) as FACStock
,nvl(IssuedQTYNos,0) as WHIssuedCFY, case when (AIDist_Nos-nvl(IssuedQTYNos,0))>0 then AIDist_Nos-nvl(IssuedQTYNos,0) else 0 end as BalanceAIQTYNOS
,ReadyWHSKU,ReadyWHNos,UQCNOS,UQCSKU,RECEIPTDATEATWAREHOUSE,QCPASSEDDATE,
FACILITYID,hodid,accyrsetid,facilitytypeid,Statusyear,m.unitcount,a.WAREHOUSEID,
    m.ITEMNAME,
    m.ITEMCODE,
    m.STRENGTH,
    m.UNIT,m.MCATEGORY,ITEMTYPENAME,GROUPNAME
from 
(

select a.itemid,sum(FACILITYINDENTQTY) facAI_Nos,sum(nvl(CMHODISTQTY,0)) AIDist_Nos,a.FACILITYID
    ,a.accyrsetid,hodid,t.facilitytypeid,f.facilityname
    ,case when sysdate between yr.startdate and yr.enddate then 'Y' else 'N' end as Statusyear
    ,${nocCol.selectExpr},wf.WAREHOUSEID
            from anualindent a 
            inner join masfacilities f  on f.facilityid=a.facilityid     
            inner join masfacilitywh wf on wf.facilityid=f.facilityid
             inner join masfacilitytypes t on t.facilitytypeid=f.facilitytypeid
             inner join masaccyearsettings yr on yr.accyrsetid=a.accyrsetid
            where a.status = 'C' and f.isactive=1  and f.facilityid=:facilityId
            and (case when sysdate between yr.startdate and yr.enddate then 'Y' else 'N' end)='Y'     
            group by ${nocCol.groupByExpr}a.itemid,a.accyrsetid,hodid,t.facilitytypeid,f.facilityname,a.FACILITYID
           , yr.startdate,yr.enddate,wf.WAREHOUSEID
         having sum(nvl(CMHODISTQTY,0))>0  
         )a
         
         left outer join 
         (
         select  itemid ,warehouseid, READYQTY * nvl(UNITCOUNT,1) as ReadyWHNos,READYQTY as ReadyWHSKU,
    NEAREXPQTY3MONTH * nvl(UNITCOUNT,1) as NEAREXPQTY3MONTH,NEAREXPQTY3MONTH as NEAREXPQTY3MONTHSKU,
    UQQTY * nvl(UNITCOUNT,1) as UQCNOS,UQQTY as UQCSKU,QCPASSEDDATE,RECEIPTDATEATWAREHOUSE from V_WH_CURRENTSTOCK_STOCKSTATUS_Live l   
         ) whst on whst.itemid=a.itemid and whst.WAREHOUSEID=a.WAREHOUSEID
         
         left outer join
(
    select
        itemid,
        sum(batchstock) as itemstock
    from
    (
        select
            b.batchno,
            (case
                when b.qastatus = '1'
                then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
             end) BatchStock,
            b.inwno,
            case
                when mi.EDLITEMCODE is not null
                then edlitemcode
                else mi.itemcode
            end as ITEMCODE,
            case
                when mi.EDLITEMCODE is not null
                then mvm.itemid
                else 0
            end as itemid
        from tbfacilityreceiptbatches b

        inner join tbfacilityreceiptitems i
            on b.facreceiptitemid = i.facreceiptitemid

        inner join tbfacilityreceipts t
            on t.facreceiptid = i.facreceiptid

        inner join vmasitems mi
            on mi.itemid = i.itemid

        inner join masfacilities f
            on f.facilityid = t.facilityid
           and f.facilityid = :facilityId

        inner join mv_masitems mvm
            on mvm.itemcode = mi.EDLITEMCODE

        left outer join
        (
            select
                fs.facilityid,
                fsi.itemid,
                ftbo.inwno,
                sum(nvl(ftbo.issueqty,0)) issueqty
            from tbfacilityissues fs

            inner join tbfacilityissueitems fsi
                on fsi.issueid = fs.issueid

            inner join tbfacilityoutwards ftbo
                on ftbo.issueitemid = fsi.issueitemid

            where fs.status = 'C'
              and fs.facilityid = :facilityId
     

            group by
                fsi.itemid,
                fs.facilityid,
                ftbo.inwno

        ) iq
            on b.inwno = iq.inwno
           and iq.itemid = i.itemid
           and iq.facilityid = t.facilityid

        where T.Status = 'C'
          and (b.Whissueblock = 0 or b.Whissueblock is null)
          and b.expdate > sysdate
          and f.facilityid = :facilityId
          and (
                case
                    when b.qastatus = '1'
                    then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
                end
              ) > 0
    )
    group by itemid

) facstock
    on facstock.itemid = a.itemid
    
    
    left outer join 
    (
    select itemid,sum(iss_qty)iss_qty,sum(IssuedQTYNos) as IssuedQTYNos 
from 
(

SELECT
    tb.facilityid,
    tbi.itemid,
    (tbo.issueqty + NVL(tbo.reconcile_qty,0)) AS iss_qty,
    (tbo.issueqty + NVL(tbo.reconcile_qty,0))*nvl(m.unitcount,1) AS IssuedQTYNos,

    ay.ACCYRSETID
FROM tbindents tb
INNER JOIN masfacilities f
    ON f.facilityid = tb.facilityid
INNER JOIN masfacilitytypes t
    ON t.facilitytypeid = f.facilitytypeid
INNER JOIN tbindentitems tbi
    ON tbi.indentid = tb.indentid
    inner join masitems m on m.itemid=tbi.itemid
INNER JOIN tboutwards tbo
    ON tbo.indentitemid = tbi.indentitemid
INNER JOIN tbreceiptbatches rb
    ON rb.inwno = tbo.inwno
INNER JOIN masaccyearsettings ay
    ON tb.INDENTDATE BETWEEN ay.startdate AND ay.enddate
WHERE tb.issuetype = 'NO' and sysdate between ay.startdate and ay.enddate
  AND tb.status = 'C' and f.facilityid=:facilityId
  ) group by facilityid,itemid
    ) iss on iss.itemid=a.itemid
    
    inner join mv_masitems m on m.itemid=a.itemid
    where (m.MCID = :categoryId OR :categoryId IS NULL OR :categoryId = 0 OR :categoryId = '0')
  `;
  const binds = { facilityId, categoryId };
  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return result.rows;
}

async function getItemStockDetails(facilityId, itemId, isMC = false, options = {}) {
  const whQuery = `SELECT warehouseid FROM masfacilitywh WHERE facilityid = :facilityId`;
  const itemDetailsQuery = `
    SELECT NVL(m.UNITCOUNT, 1) AS UNITCOUNT,
           m.STRENGTH1,
           m.UNIT,
           m.ITEMCODE,
           m.ITEMNAME,
           NVL(m.EDLCAT, 0) AS EDLCAT,
           m.ISEDL,
           t.ITEMTYPENAME
    FROM masitems m
    LEFT JOIN MASITEMTYPES t ON t.ITEMTYPEID = m.ITEMTYPEID
    WHERE m.itemid = :itemId
  `;

  // 5. Facility Stock
  const facStockQuery = `
    select sum(batchstock) as FACSTOCK
    from
    (
        select
            b.batchno,
            case
                when b.qastatus = '1'
                then (nvl(b.absrqty,0) - nvl(iq.issueqty,0))
            end as BatchStock,
            b.inwno,
            mi.itemid
        from tbfacilityreceiptbatches b
        inner join tbfacilityreceiptitems i on b.facreceiptitemid = i.facreceiptitemid
        inner join tbfacilityreceipts t on t.facreceiptid = i.facreceiptid
        inner join vmasitems mi on mi.itemid = i.itemid
        left outer join
        (
            select fs.facilityid, fsi.itemid, ftbo.inwno, sum(nvl(ftbo.issueqty,0)) as issueqty
            from tbfacilityissues fs
            inner join tbfacilityissueitems fsi on fsi.issueid = fs.issueid
            inner join tbfacilityoutwards ftbo on ftbo.issueitemid = fsi.issueitemid
            where fs.status = 'C' and fs.facilityid = :facilityId
            group by fsi.itemid, fs.facilityid, ftbo.inwno
        ) iq on b.inwno = iq.inwno and iq.itemid = i.itemid and iq.facilityid = t.facilityid
        where t.Status = 'C'
          and (b.Whissueblock = 0 or b.Whissueblock is null)
          and b.expdate > sysdate
          and t.facilityid = :facilityId
          and i.itemid = :itemId
          and (case when b.qastatus = '1' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) end) > 0
    )
  `;

  const aiQuery = isMC
    ? `
      select 
        nvl(Indentqty,0)*nvl(m.unitcount,1) AIQTY,
        nvl(issueqty,0)*nvl(m.unitcount,1) WHISSUEQTY,
        nvl(Noc.NOcQty,0)*nvl(m.unitcount,1) NOCQTY,
        nvl(Indentqty-(nvl(issueqty,0)+nvl(Noc.NOcQty,0)),0)*nvl(m.unitcount,1) BALAIQTY 
      from masitems m
      left outer join (
        select  itemid,round(sum(nvl(facilityindentQTY,0))/nvl(unitcount,1),0) as Indentqty
        ,nvl(unitcount,1) unitcount
        from
        (
        select  distinct  ai.ANUALINDENTID, ai.itemid,nvl(ai.facilityindentQTY,0) as facilityindentQTY,nvl(m.unitcount,1) as unitcount
        from anualindent ai
        inner join dmeapproval dmai on dmai.indentid=ai.indentid  
        inner join  masitems m on m.itemid = ai.itemid
        where ai.status='C' and dmai.status='C' and ai.itemid=:itemId  and ai.facilityid=:facilityId 
        and ai.accyrsetid in (select accyrsetid from masaccyearsettings where sysdate between startdate and enddate)
        )
        group by itemid,unitcount
      ) II on II.itemid=m.itemid
      left outer join 
      (
        select  tb.facilityid,tbi.itemid,sum(tbo.issueqty) issueqty from tbindents tb
        inner join tbindentitems  tbi on tbi.indentid=tb.indentid
        inner join tboutwards  tbo on tbo.indentitemid=tbi.indentitemid
        where tb.facilityid=:facilityId  and tb.status='C' and tbi.itemid=:itemId
        and tb.indentdate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1) and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
        group by tb.facilityid,tbi.itemid 
      ) Iss on Iss.itemid=m.itemid
      left outer join 
      (
        select mn.facilityid,mni.itemid,sum(mni.approvedqty) NOcQty from mascgmscnoc mn 
        inner join mascgmscnocitems  mni on mni.nocid=mn.nocid
        where mn.status='C'  and nvl(mni.ISCANCEL,'N')='N' and  facilityid=:facilityId and mni.itemid=:itemId
        and mn.nocdate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1) and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
        group by mn.facilityid,mni.itemid 
      ) Noc on Noc.itemid=m.itemid where m.itemid=:itemId
    `
    : `
      select nvl(Indentqty,0) Indentqty,
             nvl(issueqty,0)*nvl(m.unitcount,1) issueqty,
             nvl(Noc.NOcQty,0)*nvl(m.unitcount,1) NOcQty,
             (Indentqty+nvl(ITR.TranQtyRecv,0)) as totRecv,
             ((((nvl(issueqty,0)+nvl(Noc.NOcQty,0)))*nvl(m.unitcount,1) )+nvl(ITI.TranIssueQty,0)) as toIssue,
             nvl((nvl(Indentqty,0)+nvl(rf.FRReceiptqty,0)+nvl(ITR.TranQtyRecv,0))-(( ( nvl(issueqty,0)+nvl(Noc.NOcQty,0) )*nvl(m.unitcount,1) )+nvl(ITI.TranIssueQty,0)),0) BalIndentqty,
             nvl(ITR.TranQtyRecv,0) as TranQtyRecv,
             nvl(ITI.TranIssueQty,0) as TranIssueQty,
             nvl(rf.FRReceiptqty,0) as FRReceiptqty
      from masitems m
      left outer join (
        select ai.itemid, round(nvl(ai.cmhodistqty,0),0) as Indentqty, nvl(m.unitcount,1) unitcount
        from masanualindent ma
        inner join anualindent ai on ai.indentid=ma.indentid
        inner join masitems m on m.itemid=ai.itemid
        where ai.status='C' and ma.status='C' and ai.itemid = :itemId and ai.facilityid = :facilityId  
          and ai.accyrsetid in (select accyrsetid from masaccyearsettings where sysdate between startdate and enddate)
          and nvl(ai.cmhodistqty,0)>0 
      ) II on II.itemid=m.itemid
      left outer join 
      (
        select tb.facilityid, tbi.itemid, sum(tbo.issueqty) issueqty 
        from tbindents tb
        inner join tbindentitems tbi on tbi.indentid=tb.indentid
        inner join tboutwards tbo on tbo.indentitemid=tbi.indentitemid
        where tb.facilityid = :facilityId and tb.status='C' and tbi.itemid = :itemId
          and tb.indentdate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1) 
                                and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
        group by tb.facilityid, tbi.itemid 
      ) Iss on Iss.itemid = :itemId
      left outer join 
      (
        select mn.facilityid, mni.itemid, sum(mni.approvedqty) NOcQty 
        from mascgmscnoc mn 
        inner join mascgmscnocitems mni on mni.nocid=mn.nocid
        where mn.status='C' and nvl(mni.ISCANCEL,'N')='N' and mn.facilityid = :facilityId and mni.itemid = :itemId
          and mn.nocdate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1) 
                             and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
        group by mn.facilityid, mni.itemid 
      ) Noc on Noc.itemid = :itemId
      left outer join 
      (
        select itemid, sum(nvl(transferqty,0)) as TranQtyRecv
        from (
          select ai.transferqty, ai.itemid, a.facilityid
          from MASFACILITYAITRANSFER a
          inner join facilityaitransferitems ai on ai.aitransferid=a.aitransferid
          where a.status='C' and a.accyrsetid in (select accyrsetid from masaccyearsettings where sysdate between startdate and enddate)
            and a.facilityid = :facilityId and itemid = :itemId 
        ) group by itemid
      ) ITR on ITR.itemid = :itemId 
      left outer join 
      (
        select itemid, sum(nvl(transferqty,0)) as TranIssueQty
        from (
          select ai.transferqty, ai.itemid, ai.fromfacilityid as facilityid
          from MASFACILITYAITRANSFER a
          inner join facilityaitransferitems ai on ai.aitransferid=a.aitransferid
          where a.status='C' and a.accyrsetid in (select accyrsetid from masaccyearsettings where sysdate between startdate and enddate)
            and ai.fromfacilityid = :facilityId and itemid = :itemId 
        ) group by itemid
      ) ITI on ITI.itemid = :itemId
      left outer join
      (
        select fr.ITEMID, sum(nvl(wr.Receiptqty, 0)) as FRReceiptqty
        from (
          select fs.issueid, fsi.itemid, sum(fst.issueqty) as issueqty
          from tbfacilityissues fs
          inner join tbfacilityissueitems fsi on fsi.issueid = fs.issueid
          inner join tbfacilityoutwards fst on fst.issueitemid = fsi.issueitemid
          where fs.issuetype = 'RF' and fs.status = 'C'
            and fs.facilityid = :facilityId and fsi.itemid = :itemId
            and fs.issuedate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
                                 and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
          group by fs.issueid, fsi.itemid
        ) fr
        inner join (
          select r.receiptid, ri.itemid, r.issueid, sum(rb.absrqty) * nvl(m.unitcount, 1) as Receiptqty
          from tbreceipts r
          inner join tbreceiptitems ri on ri.receiptid = r.receiptid
          inner join tbreceiptbatches rb on rb.RECEIPTITEMID = ri.RECEIPTITEMID
          inner join masitems m on m.itemid = ri.itemid
          where r.status = 'C' and r.receipttype = 'RF'
            and r.receiptdate between (select startdate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
                                  and (select enddate from masaccyearsettings where sysdate between startdate and enddate and rownum = 1)
            and r.facilityid = :facilityId and m.itemid = :itemId
          group by r.receiptid, ri.itemid, r.issueid, m.unitcount
        ) wr on wr.issueid = fr.issueid and wr.itemid = fr.itemid
        group by fr.ITEMID
      ) rf on rf.itemid = m.itemid
      where m.itemid = :itemId
    `;

  const otherWhQuery = isMC
    ? `
      select nvl(sum(Ready_QC),0) stk from ( select (case when sum( A.ReadyForIssue)>0 then sum( A.ReadyForIssue) else 0 end)  Ready_QC
              from 
             (                   
                select w.WAREHOUSENAME,mi.ITEMCODE, b.inwno,mi.ITEMNAME , mi.strength1 ,mi.unit as SKU , (case when b.qastatus ='1' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) else (case when mi.Qctest ='N' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0) )  end ) end ) ReadyForIssue, 
             case when  mi.qctest='N' then 0 else (case when b.qastatus = 0 or b.qastatus = 3 then (nvl(b.absrqty,0)- nvl(iq.issueqty,0)) end) end  Pending 
              from tbreceiptbatches b  
              inner join tbreceiptitems i on b.receiptitemid=i.receiptitemid 
              inner join tbreceipts t on t.receiptid=i.receiptid 
              inner join masitems mi on mi.itemid=i.itemid 
             inner join MASWAREHOUSES w  on w.warehouseid=t.warehouseid  
             left outer join 
              (  
               select  tb.warehouseid,tbi.itemid,tbo.inwno,sum(nvl(tbo.issueqty,0)) issueqty   
               from tboutwards tbo, tbindentitems tbi , tbindents tb 
               where tbi.itemid = :itemId and  tbo.indentitemid=tbi.indentitemid and tbi.indentid=tb.indentid 
               and tb.notindpdmis is null and tbo.notindpdmis is null and tbi.notindpdmis is null 
               and tb.warehouseid  not in ( select warehouseid from masfacilitywh where facilityid = :facilityId )
               group by tbi.itemid,tb.warehouseid,tbo.inwno  
             ) iq on b.inwno = Iq.inwno and iq.itemid=i.itemid and iq.warehouseid=t.warehouseid 
             Where  T.Status = 'C' and (b.ExpDate >= SysDate or nvl(b.ExpDate,SysDate) >= SysDate)  And (b.Whissueblock = 0 or b.Whissueblock is null) 
             and  mi.itemid = :itemId and t.notindpdmis is null and b.notindpdmis is null  and i.notindpdmis is null 
            and w.warehouseid  not in ( select warehouseid from masfacilitywh where facilityid = :facilityId )
             ) A 
             group by WAREHOUSENAME,A.itemcode,A.ItemName, A.strength1,A.SKU  
            having sum(nvl(A.ReadyForIssue,0)) >0 or  sum(nvl(A.Pending,0)) >0 )
    `
    : `
      select nvl(sum(Ready_QC),0) stk from ( select (case when sum( A.ReadyForIssue)>0 then sum( A.ReadyForIssue) else 0 end) Ready_QC
      from 
      ( 
        select w.WAREHOUSENAME,mi.ITEMCODE, b.inwno,mi.ITEMNAME , mi.strength1 ,mi.unit as SKU , 
        (case when b.qastatus ='1' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) * nvl(mi.unitcount,1) else (case when mi.Qctest ='N' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0) ) * nvl(mi.unitcount,1) end ) end ) ReadyForIssue, 
        case when mi.qctest='N' then 0 else (case when b.qastatus = 0 or b.qastatus = 3 then (nvl(b.absrqty,0)- nvl(iq.issueqty,0)) * nvl(mi.unitcount,1) end) end Pending 
        from tbreceiptbatches b 
        inner join tbreceiptitems i on b.receiptitemid=i.receiptitemid 
        inner join tbreceipts t on t.receiptid=i.receiptid 
        inner join masitems mi on mi.itemid=i.itemid 
        inner join MASWAREHOUSES w on w.warehouseid=t.warehouseid 
        left outer join 
        ( 
          select tb.warehouseid,tbi.itemid,tbo.inwno,sum(nvl(tbo.issueqty,0)) issueqty 
          from tboutwards tbo, tbindentitems tbi , tbindents tb 
          where tbi.itemid = :itemId and tbo.indentitemid=tbi.indentitemid and tbi.indentid=tb.indentid 
            and tb.notindpdmis is null and tbo.notindpdmis is null and tbi.notindpdmis is null 
            and tb.warehouseid not in ( select warehouseid from masfacilitywh where facilityid= :facilityId)
          group by tbi.itemid,tb.warehouseid,tbo.inwno 
        ) iq on b.inwno = Iq.inwno and iq.itemid=i.itemid and iq.warehouseid=t.warehouseid 
        Where T.Status = 'C' and (b.ExpDate >= SysDate or nvl(b.ExpDate,SysDate) >= SysDate) And (b.Whissueblock = 0 or b.Whissueblock is null) 
          and mi.itemid = :itemId and t.notindpdmis is null and b.notindpdmis is null and i.notindpdmis is null 
          and w.warehouseid not in ( select warehouseid from masfacilitywh where facilityid= :facilityId)
      ) A 
      group by WAREHOUSENAME,A.itemcode,A.ItemName, A.strength1,A.SKU 
      having sum(nvl(A.ReadyForIssue,0)) >0 or sum(nvl(A.Pending,0)) >0 )
    `;

  const execQuery = async (label, sql, binds, { optional = false } = {}) => {
    try {
      return await db.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    } catch (err) {
      const code = err?.code || err?.errorNum || 'N/A';
      logger.error(`getItemStockDetails [${label}] failed [code=${code}]: ${err.message}`);
      if (!optional || isFatalDbError(err)) {
        throw err;
      }
      return { rows: [] };
    }
  };

  // Round-trip 1: run core + optional sub-queries with bounded concurrency to avoid pool bursts
  const hasCachedWhId = options && options.whId !== undefined && options.whId !== null;
  const round1Tasks = [
    hasCachedWhId
      ? () => Promise.resolve({ rows: [{ WAREHOUSEID: options.whId }] })
      : () => execQuery('warehouseId', whQuery, { facilityId }),
    () => execQuery('itemDetails', itemDetailsQuery, { itemId }),
    () => execQuery('facilityStock', facStockQuery, { facilityId, itemId }),
    () => execQuery('annualIndent', aiQuery, { facilityId, itemId }),
    () => execQuery('otherWhStock', otherWhQuery, { itemId, facilityId }, { optional: true }),
  ];
  const [whRes, itemRes, facStockRes, aiRes, otherWhRes] = await mapWithConcurrency(
    round1Tasks,
    STOCK_DETAILS_SUBQUERY_CONCURRENCY,
    (task) => task()
  );

  const whId = whRes.rows.length > 0 ? whRes.rows[0].WAREHOUSEID : '0';

  let unitCount = 1, strength = '', sku = '', edlType = '', itemTypeName = '', itemCode = '', itemName = '';
  if (itemRes.rows.length > 0) {
    const r = itemRes.rows[0];
    unitCount = r.UNITCOUNT || 1;
    strength = r.STRENGTH1;
    sku = r.UNIT;
    itemCode = r.ITEMCODE || '';
    itemName = r.ITEMNAME || '';
    itemTypeName = r.ITEMTYPENAME || '';
    edlType = r.EDLCAT > 0 ? String(r.EDLCAT) : (r.ISEDL == 1 ? 'Y' : 'Non-EDL');
  }

  // Round-trip 2: WH stock & QC release date concurrently
  const whReadyQcQueryMC = `
    select A.itemid,
           (case when sum( A.ReadyForIssue)>0 then sum( A.ReadyForIssue) else 0 end) as ReadyForIssue,
           (case when sum(nvl(Pending,0)) >0 then sum(nvl(Pending,0)) else 0 end) Pending 
    from  
    (  
      select mi.itemid,w.WAREHOUSENAME,mi.ITEMCODE, b.inwno,mi.ITEMNAME , mi.strength1 ,mi.unit as SKU , (case when b.qastatus ='1' then (nvl(b.absrqty,0) - nvl(iq.issueqty,0)) end) ReadyForIssue, 
      (case when b.qastatus = 0 or b.qastatus = 3 then (nvl(b.absrqty,0)- nvl(iq.issueqty,0)) end) Pending 
      from tbreceiptbatches b  
      inner join tbreceiptitems i on b.receiptitemid=i.receiptitemid 
      inner join tbreceipts t on t.receiptid=i.receiptid 
      inner join masitems mi on mi.itemid=i.itemid 
      inner join MASWAREHOUSES w  on w.warehouseid=t.warehouseid  
      left outer join 
      (  
        select  tb.warehouseid,tbi.itemid,tbo.inwno,sum(nvl(tbo.issueqty,0)) issueqty   
        from tboutwards tbo, tbindentitems tbi , tbindents tb 
        where  tbo.indentitemid=tbi.indentitemid and tbi.indentid=tb.indentid and tb.status = 'C' and tb.notindpdmis is null and tbo.notindpdmis is null and tbi.notindpdmis is null 
        group by tbi.itemid,tb.warehouseid,tbo.inwno  
      ) iq on b.inwno = Iq.inwno and iq.itemid=i.itemid and iq.warehouseid=t.warehouseid  
      Where  T.Status = 'C'  And (b.Whissueblock = 0 or b.Whissueblock is null)  and w.warehouseid= :whId and t.notindpdmis is null and b.notindpdmis is null  and i.notindpdmis is null 
    ) A 
    inner join masitems mia on mia.ITEMCODE=A.ITEMCODE  
    inner join masitemcategories mc on mc.CategoryID=mia.CategoryID
    where A.itemid= :itemId
    group by WAREHOUSENAME,A.itemcode,A.itemid
    having sum(nvl(A.ReadyForIssue,0)) >0 or  sum(nvl(A.Pending,0)) >0 
  `;
  const stockQuery = isMC
    ? whReadyQcQueryMC
    : `Select NVL(cgmscl.getStockWH1(:itemId, :whId), '0-0') as WHStock from dual`;
  const estDateQuery = `Select cgmscl.getQCPassDate(:itemId, :whId) as EstDate from dual`;

  const [stockRes, estDateRes] = await Promise.all([
    execQuery('whStock', stockQuery, { itemId, whId }),
    execQuery('estQcPassDate', estDateQuery, { itemId, whId }, { optional: true }),
  ]);

  let readyStock = 0, qcStock = 0;
  if (stockRes.rows.length > 0) {
    if (isMC) {
      readyStock = parseInt(stockRes.rows[0].READYFORISSUE || 0) * unitCount;
      qcStock = parseInt(stockRes.rows[0].PENDING || 0) * unitCount;
    } else {
      const data = String(stockRes.rows[0].WHSTOCK || '0-0').split('-');
      readyStock = parseInt(data[0] || 0) * unitCount;
      qcStock = parseInt(data[1] || 0) * unitCount;
    }
  }

  const estDate = estDateRes.rows.length > 0 ? estDateRes.rows[0].ESTDATE : null;
  const facStock = facStockRes.rows.length > 0 ? facStockRes.rows[0].FACSTOCK : 0;

  let balAiQty = 0, aiQty = 0, whIssueQty = 0, nocQty = 0, tranIssueQty = 0, tranQtyRecv = 0, frReceiptQty = 0;
  if (aiRes.rows.length > 0) {
    const aRow = aiRes.rows[0];
    if (isMC) {
      balAiQty = aRow.BALAIQTY;
      aiQty = aRow.AIQTY;
      whIssueQty = aRow.WHISSUEQTY;
      nocQty = aRow.NOCQTY;
    } else {
      balAiQty = Number(aRow.BALINDENTQTY) || 0;
      aiQty = Number(aRow.INDENTQTY) || 0;
      whIssueQty = Number(aRow.ISSUEQTY) || 0;
      nocQty = Number(aRow.NOCQTY) || 0;
      tranIssueQty = Number(aRow.TRANISSUEQTY) || 0;
      tranQtyRecv = Number(aRow.TRANQTYRECV) || 0;
      frReceiptQty = Number(aRow.FRRECEIPTQTY) || 0;
    }
  }

  let otherWhStock = 0;
  if (otherWhRes.rows.length > 0) {
    otherWhStock = isMC
      ? parseInt(otherWhRes.rows[0].STK || 0) * unitCount
      : (Number(otherWhRes.rows[0].STK) || 0);
  }

  return {
    whStock: readyStock,
    qcStock: qcStock,
    estDate: estDate,
    facStock: facStock || 0,
    aiQty,
    whIssueQty,
    nocQty,
    balAiQty,
    tranIssueQty,
    tranQtyRecv,
    frReceiptQty,
    otherWhStock,
    unitCount,
    strength,
    sku,
    itemTypeName,
    edlType,
    itemCode,
    itemName
  };
}

module.exports = {
  getPrograms,
  getItemCategories,
  getItemTypes,
  getNocList,
  getIncompleteNoc,
  generateNocNumber,
  extractAutoNcCode,
  createNocHeader,
  updateNocHeader,
  deleteNoc,
  completeNoc,
  checkNocIndent,
  getNocById,
  getNocItems,
  saveNocItem,
  updateNocItem,
  deleteNocItem,
  getFmItemsForFacility,
  getWarehouseItemsForFacility,
  getDhsIndentItemsForFacility,
  getAgainstApprovalIndentItemsForFacility,
  getOtherItemForFacility,
  getItemStockDetails,
  checkNocCancel,
  checkNoCategory,
  checkItemIsActive,
  checkMcNocItemExist,
  checkMcBalIndentQty,
  computeNocItemPlan,
  computeDmeNocItemPlan,
  computeDhsNocItemPlan,
  computeAyushNocItemPlan,
  computeOtherNocItemPlan,
  resolveFacilityIndentProfile,
  isItemExist,
};
