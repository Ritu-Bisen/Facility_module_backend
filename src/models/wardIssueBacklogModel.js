const oracledb = require('oracledb');
const db = require('../config/db');
const cache = require('../utils/memoryCache');

const MASTER_TTL_MS = 5 * 60 * 1000;
// Restrict backlog expired batches to expiry dates from 01-04-2026 up to current date
const EXPIRED_BATCH_DATE_CONDITION = `rb.ExpDate >= TO_DATE('01-04-2026', 'DD-MM-YYYY') AND rb.ExpDate < SYSDATE`;

function buildExpiredBatchDateFilter(issueDate) {
    const normalizedIssueDate = formatDateForOracle(issueDate);
    if (normalizedIssueDate) {
        return {
            clause: `TRUNC(rb.ExpDate) > TO_DATE(:issueDate, 'YYYY-MM-DD') AND TRUNC(rb.ExpDate) < TRUNC(SYSDATE)`,
            binds: { issueDate: normalizedIssueDate }
        };
    }
    return {
        clause: EXPIRED_BATCH_DATE_CONDITION,
        binds: {}
    };
}

/**
 * Fetch active wards for a facility.
 */
async function getWards(facilityId) {
    const query = `
        SELECT a.WardID, a.WardName
        FROM masFacilityWards a
        WHERE a.IsActive = 1 AND a.FacilityID = :facilityId
        ORDER BY a.WardName
    `;
    const result = await db.execute(query, { facilityId });
    return result.rows;
}

/**
 * Generate next Ward Issue Backlog number using the same format/sequence as Ward Issue:
 * <FacilityCode>/NO/<5-digit seq>/<SHAccYear>.
 */
async function generateIssueNo(facilityId) {
    const facilityResult = await db.execute(
        'SELECT FacilityCode FROM masFacilities WHERE FacilityID = :facilityId',
        { facilityId }
    );

    if (!facilityResult.rows || facilityResult.rows.length === 0) {
        throw new Error('Facility Code not found for the given facility ID.');
    }

    const facilityCode = Array.isArray(facilityResult.rows[0])
        ? facilityResult.rows[0][0]
        : facilityResult.rows[0].FACILITYCODE;

    const yearResult = await db.execute(
        'SELECT SHAccYear FROM masAccYearSettings WHERE SYSDATE BETWEEN StartDate AND EndDate',
        {}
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
        shAccYear = Array.isArray(yearResult.rows[0]) ? yearResult.rows[0][0] : yearResult.rows[0].SHACCYEAR;
    }

    const issueNoPattern = `${facilityCode}/NO/%/${shAccYear}`;
    const serialResult = await db.execute(
        `SELECT LPAD(
           NVL(MAX(TO_NUMBER(SUBSTR(IssueNo, INSTR(IssueNo, '/NO/') + 4, 5))), 0) + 1,
           5,
           '0'
         ) AS WHSlNo
         FROM tbFacilityIssues
         WHERE IssueNo LIKE :issueNoPattern`,
        { issueNoPattern }
    );

    const whSlNo = Array.isArray(serialResult.rows[0])
        ? serialResult.rows[0][0]
        : serialResult.rows[0].WHSLNO;

    return `${facilityCode}/NO/${whSlNo}/${shAccYear}`;
}

/**
 * Fetch only items whose batch expiry is strictly after issueDate (when provided)
 * and strictly before current date, with positive remaining quantity in the facility.
 */
async function getItems(facilityId, issueDate = null) {
    const dateFilter = buildExpiredBatchDateFilter(issueDate);
    const query = `
        SELECT
            mi.itemid,
            mi.itemcode,
            mi.itemname,
            mi.strength1,
            (mi.itemcode || '-' || mi.itemname || '-' || mi.strength1) AS displayname
        FROM tbfacilityreceiptbatches rb
        INNER JOIN tbfacilityreceiptitems i ON rb.facreceiptitemid = i.facreceiptitemid
        INNER JOIN vmasitems mi ON mi.itemid = i.itemid
        INNER JOIN tbfacilityreceipts r ON r.facreceiptid = i.facreceiptid
        LEFT OUTER JOIN (
            SELECT
                fs.facilityid,
                fsi.itemid,
                ftbo.inwno,
                SUM(NVL(ftbo.issueqty, 0)) AS issueqty
            FROM tbfacilityissues fs
            INNER JOIN tbfacilityissueitems fsi ON fsi.issueid = fs.issueid
            INNER JOIN tbfacilityoutwards ftbo ON ftbo.issueitemid = fsi.issueitemid
            WHERE fs.facilityid = :facilityId
            GROUP BY fsi.itemid, fs.facilityid, ftbo.inwno
        ) iq ON rb.inwno = iq.inwno AND iq.itemid = i.itemid AND iq.facilityid = r.facilityid
        WHERE r.facilityid = :facilityId
          AND r.status = 'C'
          AND rb.qastatus = '1'
          AND (rb.Whissueblock = 0 OR rb.Whissueblock IS NULL)
          AND ${dateFilter.clause}
        GROUP BY mi.itemid, mi.itemcode, mi.itemname, mi.strength1
        HAVING SUM(
            CASE
                WHEN NVL(rb.absrqty, 0) - NVL(iq.issueqty, 0) > 0
                THEN NVL(rb.absrqty, 0) - NVL(iq.issueqty, 0)
                ELSE 0
            END
        ) > 0
        ORDER BY mi.itemname
    `;
    const result = await db.execute(
        query,
        { facilityId, ...dateFilter.binds },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return (result.rows || []).map((row) => ({
        itemid: row.ITEMID ?? row.itemid,
        itemcode: row.ITEMCODE ?? row.itemcode,
        itemname: row.ITEMNAME ?? row.itemname,
        strength1: row.STRENGTH1 ?? row.strength1,
        displayname: row.DISPLAYNAME ?? row.displayname
    }));
}

async function getItemDetails(itemId) {
    const query = `
        SELECT
            mi.itemid,
            mi.itemcode,
            mi.itemname,
            mi.strength1,
            mi.unit,
            mit.itemtypecode AS type,
            mi.packingqty,
            mi.isedl2019
        FROM vmasitems mi
        LEFT JOIN masitemtypes mit ON mit.itemtypeid = mi.itemtypeid
        WHERE TO_CHAR(mi.itemid) = :itemId OR mi.itemcode = :itemId
    `;
    const result = await db.execute(query, { itemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (!result.rows || result.rows.length === 0) {
        return null;
    }
    const row = result.rows[0];
    return {
        itemid: row.ITEMID || row.itemid,
        itemcode: row.ITEMCODE || row.itemcode,
        itemname: row.ITEMNAME || row.itemname,
        strength1: row.STRENGTH1 || row.strength1,
        sku: row.UNIT || row.unit,
        type: row.TYPE || row.type,
        packqty: row.PACKINGQTY || row.packingqty,
        isedl2019: row.ISEDL2019 || row.isedl2019,
        edltype: row.ISEDL2019 || row.isedl2019
    };
}

async function getMultiple(itemId) {
    const query = 'SELECT Multiple FROM masitems WHERE itemid = :itemId UNION SELECT Multiple FROM lpmasitems WHERE lpitemid = :itemId';
    const result = await db.execute(query, { itemId });
    if (result.rows.length > 0) {
        const row = result.rows[0];
        return Array.isArray(row) ? row[0] : (row.MULTIPLE ?? row.multiple ?? 0);
    }
    return 0;
}

/**
 * Compute available EXPIRED facility stock for an item (after issueDate when given, before current date).
 */
async function getFacilityStock(facilityId, itemId, issueDate = null) {
    return getExpiredBatchStock(facilityId, itemId, null, issueDate);
}

const formatDateForOracle = (dStr) => {
    if (!dStr) return null;
    if (dStr instanceof Date) {
        return dStr.toISOString().split('T')[0];
    }
    const str = String(dStr).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.substring(0, 10);
    }
    if (/^\d{2}-\d{2}-\d{4}/.test(str)) {
        const parts = str.split('-');
        return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return str.split('T')[0];
};

async function getHeaderInfo(issueId) {
    const query = `
        SELECT a.IssueID, a.FacilityID, a.IssueNo,
               TO_CHAR(a.IssueDate, 'YYYY-MM-DD') AS IssueDate,
               a.WardID,
               TO_CHAR(a.WrequestDate, 'YYYY-MM-DD') AS WrequestDate,
               a.WRequestBy,
               a.Status,
               a.Remarks,
               w.WardName,
               w.WardCode
        FROM tbFacilityIssues a
        LEFT OUTER JOIN masFacilityWards w ON w.WardID = a.WardID
        WHERE a.IssueID = :issueId
          AND a.IssueType = 'BL'
    `;
    const result = await db.execute(query, { issueId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows && result.rows.length > 0 ? result.rows[0] : null;
}

let backlogColumnEnsured = false;

/**
 * Ensure tbFacilityIssues has a BACKLOG column (VARCHAR2(1)) before writing 'Y'.
 */
async function ensureBacklogColumn() {
    if (backlogColumnEnsured) return;

    const checkQuery = `
        SELECT COUNT(*) AS cnt
        FROM user_tab_columns
        WHERE table_name = 'TBFACILITYISSUES'
          AND column_name = 'BACKLOG'
    `;
    const result = await db.execute(checkQuery, {});
    const firstRow = result?.rows?.[0];
    if (!firstRow) {
        return;
    }

    const cnt = Number(Array.isArray(firstRow) ? firstRow[0] : (firstRow.CNT ?? firstRow.cnt ?? 0));
    if (cnt === 0) {
        try {
            await db.execute('ALTER TABLE tbFacilityIssues ADD (BACKLOG VARCHAR2(1))', {}, { autoCommit: true });
        } catch (err) {
            // Ignore ORA-01430 (column already exists due to concurrent request)
            if (err?.errorNum !== 1430 && !String(err?.message || '').includes('ORA-01430')) {
                throw err;
            }
        }
    }
    backlogColumnEnsured = true;
}

async function createHeaderInfo(data) {
    await ensureBacklogColumn();

    const issueDateStr = formatDateForOracle(data.issueDate) || formatDateForOracle(new Date());
    const requestDateStr = formatDateForOracle(data.requestedDt || data.requestDate || data.WrequestDate) || issueDateStr;
    const requestByStr = data.requestedBy || data.requestBy || data.WRequestBy || '';

    const query = `
        INSERT INTO tbFacilityIssues (FacilityID, IssueNo, IssueDate, WardID, WrequestDate, WRequestBy, IssueType, Status, BACKLOG)
        VALUES (:facilityId, :issueNo, TO_DATE(:issueDate, 'YYYY-MM-DD'), :wardId, TO_DATE(:requestDate, 'YYYY-MM-DD'), :requestBy, 'BL', 'IR', 'Y')
        RETURNING IssueID INTO :issueId
    `;
    const binds = {
        facilityId: data.facilityId,
        issueNo: data.issueNo,
        issueDate: issueDateStr,
        wardId: data.wardId,
        requestDate: requestDateStr,
        requestBy: requestByStr,
        issueId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER }
    };
    const result = await db.execute(query, binds, { autoCommit: true });
    return result.outBinds.issueId[0];
}

async function updateHeaderInfo(data) {
    await ensureBacklogColumn();

    const issueDateStr = formatDateForOracle(data.issueDate) || formatDateForOracle(new Date());
    const requestDateStr = formatDateForOracle(data.requestedDt || data.requestDate || data.WrequestDate) || issueDateStr;
    const requestByStr = data.requestedBy || data.requestBy || data.WRequestBy || '';
    const remarksStr = data.remarks || '';

    const query = `
        UPDATE tbFacilityIssues
        SET WardID = :wardId,
            FacilityID = :facilityId,
            IssueNo = :issueNo,
            IssueDate = TO_DATE(:issueDate, 'YYYY-MM-DD'),
            WrequestDate = TO_DATE(:requestDate, 'YYYY-MM-DD'),
            WRequestBy = :requestBy,
            Remarks = :remarks,
            BACKLOG = 'Y'
        WHERE IssueID = :issueId
          AND IssueType = 'BL'
    `;
    const binds = {
        wardId: data.wardId,
        facilityId: data.facilityId,
        issueNo: data.issueNo,
        issueDate: issueDateStr,
        requestDate: requestDateStr,
        requestBy: requestByStr,
        remarks: remarksStr,
        issueId: data.issueId
    };
    return db.execute(query, binds, { autoCommit: true });
}

async function getIssueItems(issueId, facilityId) {
    const header = await getHeaderInfo(issueId).catch(() => null);
    const dateFilter = buildExpiredBatchDateFilter(header?.ISSUEDATE ?? header?.IssueDate ?? null);
    const query = `
        SELECT 0 AS SlNo, m1.ItemID, m1.ItemCode, m1.ItemName,
               m1.Strength1 AS Strength, m1.Unit AS SKU, a.IssueItemID,
               a.IssueQty, NVL(cr.CurStock, 0) AS CurStock,
               a.Allotted, a.Remarks, NVL(cr.CurStock, 0) AS CurBal,
               (NVL(cr.CurStock, 0) + NVL(a.IssueQty, 0)) AS PrevStock
        FROM vmasItems m1
        INNER JOIN tbFacilityIssueItems a ON (a.ItemID = m1.ItemID)
        INNER JOIN tbFacilityIssues a1 ON (a1.IssueID = a.IssueID)
        LEFT OUTER JOIN (
            SELECT i.itemid, SUM(NVL(rb.AbsRqty, 0)) - SUM(NVL(x.issueQty, 0)) AS CurStock
            FROM tbFacilityReceiptBatches rb
            INNER JOIN tbfacilityreceiptitems i ON rb.FACreceiptitemid = i.FACreceiptitemid
            INNER JOIN tbfacilityreceipts r ON r.FACreceiptid = i.FACreceiptid
            LEFT OUTER JOIN (
                SELECT tb.FacilityID, SUM(NVL(a.IssueQty, 0)) AS issueQty, 0 AS AbsRQty, a.Inwno
                FROM tbfacilityoutwards a
                INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid
                INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid
                WHERE tb.FacilityID = :facilityId
                  AND tbi.itemid IN (SELECT DISTINCT itemid FROM tbfacilityissueitems WHERE IssueID = :issueId)
                GROUP BY a.Inwno, tb.FacilityID
            ) x ON x.inwno = rb.inwno AND x.FacilityID = r.FacilityID
            WHERE rb.qastatus = 1
              AND ${dateFilter.clause}
              AND r.status = 'C'
              AND r.FacilityID = :facilityId
              AND NVL(rb.Whissueblock, 0) IN (0)
              AND i.itemid IN (SELECT DISTINCT itemid FROM tbfacilityissueitems WHERE IssueID = :issueId)
            GROUP BY i.itemid
        ) cr ON cr.itemid = a.itemid
        WHERE a.IssueID = :issueId
          AND a1.IssueType = 'BL'
        ORDER BY a.IssueItemID
    `;
    const result = await db.execute(
        query,
        { issueId, facilityId, ...dateFilter.binds },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return result.rows;
}

async function checkDuplicateItem(issueId, itemId) {
    const query = 'SELECT COUNT(1) AS cnt FROM tbFacilityIssueItems WHERE IssueID = :issueId AND ItemID = :itemId';
    const result = await db.execute(query, { issueId, itemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    const row = result.rows[0];
    return (row?.CNT ?? row?.cnt ?? 0) > 0;
}

async function addIssueItem(data) {
    const query = `
        INSERT INTO tbFacilityIssueItems (IssueID, ItemID, CurrentStock, Allotted, IssueQty)
        VALUES (:issueId, :itemId, :curStock, :allotted, :issueQty)
        RETURNING IssueItemID INTO :issueItemId
    `;
    const binds = {
        issueId: Number(data.issueId),
        itemId: Number(data.itemId),
        curStock: Number(data.curStock ?? 0),
        allotted: Number(data.allotted ?? 0),
        issueQty: Number(data.issueQty ?? 0),
        issueItemId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER }
    };
    const result = await db.execute(query, binds, { autoCommit: true });
    return result.outBinds.issueItemId[0];
}

async function getIssueItemById(issueItemId) {
    if (!issueItemId) return null;
    const query = `
        SELECT IssueItemID, IssueID, ItemID, CurrentStock, Allotted, IssueQty
        FROM tbFacilityIssueItems
        WHERE IssueItemID = :issueItemId
    `;
    const result = await db.execute(query, { issueItemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (result.rows && result.rows.length > 0) {
        const row = result.rows[0];
        return {
            issueItemId: row.ISSUEITEMID || row.issueItemId,
            issueQty: parseFloat(row.ISSUEQTY || row.issueQty || 0),
            curStock: parseFloat(row.CURRENTSTOCK || row.curStock || 0)
        };
    }
    return null;
}

async function updateIssueItem(data) {
    const setClauses = [];
    const binds = { issueItemId: Number(data.issueItemId) };

    if (data.issueId !== undefined && data.issueId !== null && data.issueId !== '') {
        setClauses.push('IssueID = :issueId');
        binds.issueId = Number(data.issueId);
    }

    setClauses.push('ItemID = :itemId');
    binds.itemId = Number(data.itemId);

    setClauses.push('CurrentStock = :curStock');
    binds.curStock = Number(data.curStock ?? 0);

    setClauses.push('Allotted = :allotted');
    binds.allotted = Number(data.allotted ?? 0);

    setClauses.push('IssueQty = :issueQty');
    binds.issueQty = Number(data.issueQty ?? 0);

    const query = `
        UPDATE tbFacilityIssueItems
        SET ${setClauses.join(', ')}
        WHERE IssueItemID = :issueItemId
    `;
    await db.execute(query, binds, { autoCommit: true });
}

async function deleteIssueItem(issueItemId) {
    await db.execute('DELETE FROM tbFacilityOutwards WHERE IssueItemID = :issueItemId', { issueItemId }, { autoCommit: true });
    await db.execute('DELETE FROM tbFacilityIssueItems WHERE IssueItemID = :issueItemId', { issueItemId }, { autoCommit: true });
}

async function completeIssue(issueId) {
    await db.execute(
        "UPDATE tbFacilityIssues SET Status = 'C' WHERE IssueID = :issueId AND IssueType = 'BL'",
        { issueId },
        { autoCommit: true }
    );
}

async function deleteIssue(issueId) {
    const deleteOutwards = `
        DELETE FROM tbFacilityOutwards
        WHERE IssueItemID IN (
            SELECT tbi.IssueItemID
            FROM tbFacilityIssueItems tbi
            INNER JOIN tbFacilityIssues tb ON tb.IssueID = tbi.IssueID
            WHERE tbi.IssueID = :issueId AND tb.IssueType = 'BL'
        )
    `;
    await db.execute(deleteOutwards, { issueId }, { autoCommit: true });

    const deleteItems = `
        DELETE FROM tbFacilityIssueItems
        WHERE IssueID IN (
            SELECT IssueID FROM tbFacilityIssues WHERE IssueID = :issueId AND IssueType = 'BL'
        )
    `;
    await db.execute(deleteItems, { issueId }, { autoCommit: true });

    await db.execute("DELETE FROM tbFacilityIssues WHERE IssueID = :issueId AND IssueType = 'BL'", { issueId }, { autoCommit: true });
}

async function getMasItems() {
    const query = `
        SELECT ItemID,
               ItemCode || ' - (' || ItemName || ')' AS ItemName
        FROM masItems
        WHERE 1 = 1
        ORDER BY ItemName
    `;
    const result = await db.execute(query, {});
    return result.rows;
}

/**
 * Fetch available EXPIRED receipt batches in expiry order (after issueDate when given, before current date).
 * Optionally excludes outwards belonging to excludeIssueItemId (used during update validation).
 */
async function getAvailableExpiredBatches(facilityId, itemId, excludeIssueItemId = null, issueDate = null) {
    const excludeVal = excludeIssueItemId && Number(excludeIssueItemId) > 0 ? Number(excludeIssueItemId) : null;
    const dateFilter = buildExpiredBatchDateFilter(issueDate);
    const batchQuery = `
        SELECT DISTINCT rb.FACReceiptItemid AS FacReceiptItemID,
                        rb.BatchNo,
                        rb.MfgDate,
                        rb.ExpDate,
                        NVL(rb.AbsRqty, 0) AS AbsRQty,
                        NVL(x.issueQty, 0) AS AllotQty,
                        NVL(rb.AbsRqty, 0) - NVL(x.issueQty, 0) AS avlQty,
                        rb.Inwno,
                        rb.whinwno
        FROM tbFacilityReceiptBatches rb
        INNER JOIN tbfacilityreceiptitems i ON rb.FACreceiptitemid = i.FACreceiptitemid
        INNER JOIN tbfacilityreceipts r ON r.FACreceiptid = i.FACreceiptid
        LEFT OUTER JOIN (
            SELECT '' AS BatchNo, '' AS MfgDate, '' AS ExpDate,
                   SUM(NVL(a.IssueQty, 0)) AS issueQty,
                   0 AS AbsRQty,
                   a.Inwno
            FROM tbfacilityoutwards a
            INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid
            INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid
            WHERE tb.FacilityID = :facilityId
              AND tbi.itemid = :itemId
              AND (:excludeIssueItemId IS NULL OR a.IssueItemID <> :excludeIssueItemId)
            GROUP BY a.Inwno, tb.FacilityID
        ) x ON x.inwno = rb.inwno
        WHERE rb.qastatus = 1
          AND r.status = 'C'
          AND NVL(rb.whissueblock, 0) IN (0)
          AND r.FacilityID = :facilityId
          AND i.ItemID = :itemId
          AND ${dateFilter.clause}
          AND (NVL(rb.AbsRqty, 0) - NVL(x.issueQty, 0)) > 0
        ORDER BY rb.ExpDate
    `;

    const result = await db.execute(batchQuery, {
        facilityId,
        itemId,
        excludeIssueItemId: excludeVal,
        ...dateFilter.binds
    });

    return (result.rows || []).map((row) => ({
        facReceiptItemId: Array.isArray(row) ? row[0] : (row.FACRECEIPTITEMID ?? row.facReceiptItemId),
        avlQty: Array.isArray(row) ? Number(row[6] ?? 0) : Number(row.AVLQTY ?? row.avlQty ?? 0),
        inwNo: Array.isArray(row) ? row[7] : (row.INWNO ?? row.inwNo)
    })).filter((b) => b.avlQty > 0);
}

/**
 * Total available EXPIRED batch stock for an item (used to block saving if none exists).
 */
async function getExpiredBatchStock(facilityId, itemId, excludeIssueItemId = null, issueDate = null) {
    const batches = await getAvailableExpiredBatches(facilityId, itemId, excludeIssueItemId, issueDate);
    return batches.reduce((sum, b) => sum + b.avlQty, 0);
}

/**
 * Allocate EXPIRED receipt batches in expiry order.
 */
async function updateFacilityAllotQtyOP(facilityId, itemId, issueQty, issueItemId, issueDate = null) {
    await db.execute('DELETE FROM tbFacilityOutwards WHERE IssueItemID = :issueItemId', { issueItemId }, { autoCommit: true });

    if (issueQty <= 0) {
        return;
    }

    const batches = await getAvailableExpiredBatches(facilityId, itemId, null, issueDate);
    let remainingQty = Number(issueQty);

    for (const batch of batches) {
        const allot = Math.min(remainingQty, batch.avlQty);
        if (allot > 0) {
            const insertQuery = `
                INSERT INTO tbFacilityOutwards
                (IssueItemID, ItemID, FacReceiptItemID, IssueQty, Issued, Inwno)
                VALUES (:issueItemId, :itemId, :facReceiptItemId, :issueQty, 0, :inwNo)
            `;
            await db.execute(insertQuery, {
                issueItemId,
                itemId,
                facReceiptItemId: batch.facReceiptItemId,
                issueQty: allot,
                inwNo: batch.inwNo
            }, { autoCommit: true });

            remainingQty -= allot;
            if (remainingQty <= 0) {
                break;
            }
        }
    }
}

async function getIncompleteIssue(facilityId) {
    const query = `
        SELECT t.IssueID, t.IssueNo, t.WardID, t.IssueDate, t.WRequestDate, t.WRequestBy, t.Status, w.WardName
        FROM tbFacilityIssues t
        LEFT JOIN masFacilityWards w ON t.WardID = w.WardID
        INNER JOIN masAccYearSettings m1
            ON (TRUNC(t.IssueDate) BETWEEN TRUNC(m1.StartDate) AND TRUNC(m1.EndDate))
        WHERE t.FacilityID = :facilityId
          AND NVL(t.Status, 'IN') IN ('IN', 'IR')
          AND t.IssueType = 'BL'
          AND TRUNC(SYSDATE) BETWEEN TRUNC(m1.StartDate) AND TRUNC(m1.EndDate)
        ORDER BY t.IssueDate DESC, t.IssueID DESC
        FETCH FIRST 1 ROWS ONLY
    `;
    const result = await db.execute(query, { facilityId });
    if (result.rows.length > 0) {
        const row = result.rows[0];
        return Array.isArray(row) ? {
            IssueID: row[0],
            IssueNo: row[1],
            WardID: row[2],
            IssueDate: row[3],
            WRequestDate: row[4],
            WRequestBy: row[5],
            Status: row[6],
            WardName: row[7]
        } : {
            IssueID: row.ISSUEID || row.issueId,
            IssueNo: row.ISSUENO || row.issueNo,
            WardID: row.WARDID || row.wardId,
            IssueDate: row.ISSUEDATE || row.issueDate,
            WRequestDate: row.WREQUESTDATE || row.wrequestDate,
            WRequestBy: row.WREQUESTBY || row.wrequestBy,
            Status: row.STATUS || row.status,
            WardName: row.WARDNAME || row.wardName
        };
    }
    return null;
}

async function checkOpeningStockReceipt(facilityId) {
    const query = `
        SELECT a.facreceiptid
        FROM tbfacilityreceipts a, masfacilities b
        WHERE a.facilityid = b.facilityid
          AND a.facilityid IS NOT NULL
          AND FACReceiptType = 'FC'
          AND a.facilityid = :facilityId
    `;
    const result = await db.execute(query, { facilityId });
    return result.rows.length > 0;
}

async function getAccYears() {
    return cache.getOrLoad('ward-issue-backlog:acc-years', MASTER_TTL_MS, async () => {
        const query = `
            SELECT AccYrSetID, SHAccYear
            FROM masAccYearSettings
            ORDER BY StartDate DESC
        `;
        const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows;
    });
}

async function getWardIssueBacklogsList(facilityId, status, accYrSetId, itemId) {
    let filterCondition = '';
    const binds = { facilityId };

    if (status === 'IR') {
        filterCondition += " AND NVL(a.Status, 'IR') IN ('IR', 'IN')";
    } else if (status === 'CR') {
        filterCondition += " AND NVL(a.Status, 'IR') = 'C'";
    }

    if (accYrSetId) {
        filterCondition += ' AND m1.AccYrSetID = :accYrSetId';
        binds.accYrSetId = accYrSetId;
    }

    if (itemId) {
        filterCondition += ' AND a.IssueID IN (SELECT IssueID FROM tbFacilityIssueItems WHERE IssueID = a.IssueID AND ItemID = :itemId)';
        binds.itemId = itemId;
    }

    const query = `
        SELECT
            a.WardID,
            b.WardCode,
            b.WardName,
            c.StateName,
            fac.FacilityName,
            d.DistrictName,
            a.IssueNo,
            TO_CHAR(a.IssueDate, 'YYYY-MM-DD') AS IssueDate,
            TO_CHAR(a.WRequestDate, 'YYYY-MM-DD') AS WRequestDate,
            a.WRequestBy,
            NVL(a.Status, 'IR') AS Status,
            a.IssueID
        FROM tbFacilityIssues a
        LEFT OUTER JOIN masFacilityWards b ON (b.WardID = a.WardID)
        LEFT OUTER JOIN masFacilities fac ON (fac.FacilityID = a.FacilityID)
        LEFT OUTER JOIN masStates c ON (c.StateID = fac.StateID)
        LEFT OUTER JOIN masDistricts d ON (d.StateID = c.StateID AND d.DistrictID = fac.DistrictID)
        LEFT OUTER JOIN masAccYearSettings m1 ON (TRUNC(a.IssueDate) BETWEEN TRUNC(m1.StartDate) AND TRUNC(m1.EndDate))
        WHERE a.FacilityID = :facilityId
          AND a.IssueType = 'BL'
          ${filterCondition}
        ORDER BY a.IssueDate DESC, a.IssueID DESC
    `;
    const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows;
}

async function getBatches(facilityId, issueItemId) {
    const query = `
        SELECT 0 AS SlNo,
               ri.FacReceiptItemID,
               rb.BatchNo,
               rb.MfgDate,
               rb.ExpDate,
               NVL(a.IssueQty, 0) AS AbsRQty,
               NVL(a.IssueQty, 0) AS IssueQty,
               NVL(a.IssueQty, 0) AS AllotQty,
               rb.Inwno,
               NVL(mr.locationno, rb.StockLocation) AS StockLocation
        FROM tbfacilityoutwards a
        INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid
        INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid
        INNER JOIN tbFacilityReceiptBatches rb ON rb.inwno = a.inwno AND rb.facreceiptitemid = a.facreceiptitemid
        LEFT OUTER JOIN masracks mr ON TO_CHAR(mr.rackid) = rb.StockLocation
        INNER JOIN tbfacilityreceiptitems ri ON ri.facreceiptitemid = rb.facreceiptitemid
        WHERE tb.FacilityID = :facilityId
          AND tb.IssueType = 'BL'
          AND tbi.IssueItemID = :issueItemId
        ORDER BY rb.expdate
    `;
    const result = await db.execute(
        query,
        { facilityId, issueItemId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    return result.rows;
}

async function getPrintDetails(issueId, facilityId) {
    const headerQuery = `
        SELECT
            a.IssueID,
            a.IssueNo,
            a.IssueDate,
            a.WRequestDate,
            a.WRequestBy,
            a.Remarks,
            NVL(a.Status, 'IN') AS Status,
            COALESCE(b.WardName, toFac.FacilityName) AS WardName,
            COALESCE(b.WardCode, toFac.FacilityCode) AS WardCode,
            fac.FacilityName,
            d.DistrictName,
            c.StateName
        FROM tbFacilityIssues a
        LEFT JOIN masFacilityWards b ON (b.WardID = a.WardID)
        LEFT JOIN masFacilities toFac ON (toFac.FacilityID = a.ToFacilityID)
        INNER JOIN masFacilities fac ON (fac.FacilityID = a.FacilityID)
        INNER JOIN masStates c ON (c.StateID = fac.StateID)
        INNER JOIN masDistricts d ON (d.StateID = c.StateID AND d.DistrictID = fac.DistrictID)
        WHERE a.IssueID = :issueId
          AND a.FacilityID = :facilityId
          AND a.IssueType = 'BL'
    `;

    const itemsQuery = `
        SELECT
            a.IssueItemID,
            a.ItemID,
            m1.ItemCode,
            m1.ItemName,
            m1.Strength1 AS Strength,
            m1.Unit AS SKU,
            a.IssueQty,
            a.Allotted,
            a.CurrentStock
        FROM tbFacilityIssueItems a
        INNER JOIN vmasItems m1 ON (a.ItemID = m1.ItemID)
        WHERE a.IssueID = :issueId
        ORDER BY a.IssueItemID
    `;

    const batchesQuery = `
        SELECT
            a.IssueItemID,
            rb.BatchNo,
            rb.MfgDate,
            rb.ExpDate,
            NVL(a.IssueQty, 0) AS IssueQty,
            NVL(mr.locationno, '0') AS StockLocation
        FROM tbfacilityoutwards a
        INNER JOIN tbFacilityIssueItems fii ON fii.IssueItemID = a.IssueItemID
        INNER JOIN tbFacilityReceiptBatches rb
            ON rb.inwno = a.inwno
            AND rb.facreceiptitemid = a.facreceiptitemid
        LEFT JOIN masracks mr ON TO_CHAR(mr.rackid) = rb.StockLocation
        WHERE fii.IssueID = :issueId
        ORDER BY a.IssueItemID, rb.expdate
    `;

    const [headerResult, itemsResult, batchesResult] = await Promise.all([
        db.execute(headerQuery, { issueId, facilityId }),
        db.execute(itemsQuery, { issueId }),
        db.execute(batchesQuery, { issueId })
    ]);

    if (!headerResult?.rows || headerResult.rows.length === 0) return null;
    const header = headerResult.rows[0];
    const items = itemsResult?.rows || [];

    const batchesByItemId = new Map();
    for (const b of (batchesResult?.rows || [])) {
        const issueItemId = Array.isArray(b) ? b[0] : (b.ISSUEITEMID || b.issueItemId);
        const batchObj = Array.isArray(b) ? {
            BatchNo: b[1],
            MfgDate: b[2],
            ExpDate: b[3],
            IssueQty: b[4],
            StockLocation: b[5]
        } : {
            BatchNo: b.BATCHNO || b.batchNo,
            MfgDate: b.MFGDATE || b.mfgDate,
            ExpDate: b.EXPDATE || b.expDate,
            IssueQty: b.ISSUEQTY || b.issueQty,
            StockLocation: b.STOCKLOCATION || b.stockLocation
        };
        const key = String(issueItemId);
        if (!batchesByItemId.has(key)) {
            batchesByItemId.set(key, []);
        }
        batchesByItemId.get(key).push(batchObj);
    }

    const itemsWithBatches = items.map((item) => {
        const itemObj = Array.isArray(item) ? {
            IssueItemID: item[0],
            ItemID: item[1],
            ItemCode: item[2],
            ItemName: item[3],
            Strength: item[4],
            SKU: item[5],
            IssueQty: item[6],
            Allotted: item[7],
            CurrentStock: item[8]
        } : {
            IssueItemID: item.ISSUEITEMID || item.issueItemId,
            ItemID: item.ITEMID || item.itemId,
            ItemCode: item.ITEMCODE || item.itemCode,
            ItemName: item.ITEMNAME || item.itemName,
            Strength: item.STRENGTH || item.strength,
            SKU: item.SKU || item.sku,
            IssueQty: item.ISSUEQTY || item.issueQty,
            Allotted: item.ALLOTTED || item.allotted,
            CurrentStock: item.CURRENTSTOCK || item.currentStock
        };
        itemObj.batches = batchesByItemId.get(String(itemObj.IssueItemID)) || [];
        return itemObj;
    });

    const headerObj = Array.isArray(header) ? {
        IssueID: header[0],
        IssueNo: header[1],
        IssueDate: header[2],
        WRequestDate: header[3],
        WRequestBy: header[4],
        Remarks: header[5],
        Status: header[6],
        WardName: header[7],
        WardCode: header[8],
        FacilityName: header[9],
        DistrictName: header[10],
        StateName: header[11]
    } : {
        IssueID: header.ISSUEID || header.issueId,
        IssueNo: header.ISSUENO || header.issueNo,
        IssueDate: header.ISSUEDATE || header.issueDate,
        WRequestDate: header.WREQUESTDATE || header.wrequestDate,
        WRequestBy: header.WREQUESTBY || header.wrequestBy,
        Remarks: header.REMARKS || header.remarks,
        Status: header.STATUS || header.status,
        WardName: header.WARDNAME || header.wardName,
        WardCode: header.WARDCODE || header.wardCode,
        FacilityName: header.FACILITYNAME || header.facilityName,
        DistrictName: header.DISTRICTNAME || header.districtName,
        StateName: header.STATENAME || header.stateName
    };

    return {
        header: headerObj,
        items: itemsWithBatches
    };
}

module.exports = {
    getWards,
    generateIssueNo,
    getItems,
    getItemDetails,
    getMasItems,
    getHeaderInfo,
    getMultiple,
    getFacilityStock,
    createHeaderInfo,
    updateHeaderInfo,
    getIssueItems,
    checkDuplicateItem,
    addIssueItem,
    getIssueItemById,
    updateIssueItem,
    deleteIssueItem,
    completeIssue,
    deleteIssue,
    updateFacilityAllotQtyOP,
    getIncompleteIssue,
    checkOpeningStockReceipt,
    getAccYears,
    getWardIssueBacklogsList,
    getBatches,
    getPrintDetails,
    getExpiredBatchStock
};
