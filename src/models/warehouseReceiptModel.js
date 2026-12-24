const db = require('../config/db');
const oracledb = require('oracledb');

async function resolveAccYearId(accYear) {
    const str = accYear !== undefined && accYear !== null ? String(accYear).trim() : '';
    if (str && str.toLowerCase() !== 'current') {
        const parsed = Number(str);
        return Number.isFinite(parsed) ? parsed : accYear;
    }
    const query = `
        SELECT ACCYRSETID AS "id"
        FROM (
            SELECT ACCYRSETID,
                   CASE WHEN SYSDATE BETWEEN StartDate AND EndDate THEN 0 ELSE 1 END AS PRIORITY
            FROM masAccYearSettings
            ORDER BY PRIORITY ASC, StartDate DESC
        )
        WHERE ROWNUM = 1
    `;
    const res = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (!res.rows || res.rows.length === 0) {
        throw new Error('No financial year settings found');
    }
    return Number(res.rows[0].id || res.rows[0].ID);
}

async function getWarehouseIndents(facilityId, accYear) {
    const parsedFacilityId = Number(facilityId);
    const resolvedAccYear = await resolveAccYearId(accYear);

    // Mirrors PopulateWHIndents() from live WarehouseRectReturnsFAC.aspx.cs
    // Isolates the ~facility+year indents once in target_indents CTE using sargable date predicates
    const indentsQuery = `
        WITH target_indents AS (
            SELECT /*+ MATERIALIZE */
                e1.IndentId,
                e1.indentno,
                e1.FacilityID,
                e1.WarehouseID,
                m1.WarehouseName,
                e1.IndentDate,
                e1.nocid,
                nf.nocnumber,
                nf.nocdate,
                NVL(e1.status, 'I') AS WHStatus
            FROM tbIndents e1
            INNER JOIN masAccYearSettings yr
                ON (e1.IndentDate >= TRUNC(yr.StartDate) AND e1.IndentDate < TRUNC(yr.EndDate) + 1)
            INNER JOIN mascgmscnoc nf
                ON (nf.FacilityID = e1.FacilityID AND nf.nocid = e1.nocid)
            INNER JOIN masWarehouses m1
                ON (m1.WarehouseID = e1.WarehouseID)
            WHERE yr.AccYrSetID = :accYear
              AND e1.FacilityID = :facilityId
              AND e1.Status NOT IN ('IN', 'D')
              AND nf.nocnumber IS NOT NULL
        ),
        qty_summary AS (
            SELECT
                ti.IndentId,
                SUM(NVL(e3.IssueQty, 0)) AS IssueQty,
                SUM(NVL(fri.AbsRQty, 0)) AS AbsRQty,
                SUM(NVL(e3.IssueQty, 0)) - SUM(NVL(fri.AbsRQty, 0)) AS remain
            FROM target_indents ti
            INNER JOIN tbIndentItems e2 ON (e2.IndentId = ti.IndentId)
            INNER JOIN masitems mi ON (mi.itemid = e2.itemid)
            INNER JOIN tbOutwards e3 ON (e3.IndentItemId = e2.IndentItemId)
            LEFT OUTER JOIN tbFacilityReceipts fr ON (fr.FacilityID = ti.FacilityID AND fr.IndentId = ti.IndentId)
            LEFT OUTER JOIN tbFacilityReceiptItems fri ON (fri.FacReceiptId = fr.FacReceiptId AND fri.itemid = e2.itemid)
            WHERE e3.IssueQty > 0
            GROUP BY ti.IndentId
        ),
        del_summary AS (
            SELECT
                tbi.indentid AS IndID,
                MAX(tbi.DROPDATE) AS DROPDATE
            FROM TBINDENTTRAVALE tbi
            INNER JOIN target_indents ti ON (ti.IndentId = tbi.indentid)
            INNER JOIN TBTRAVALEMASTER tb ON (tb.voucherid = tbi.voucherid)
            INNER JOIN masvehical v ON (v.vid = tb.vid)
            WHERE tbi.DROPDATE IS NOT NULL
            GROUP BY tbi.indentid
        )
        SELECT /*+ NO_PARALLEL */
            ti.WarehouseID AS "warehouseId",
            ti.WarehouseName AS "warehouse",
            ti.IndentId AS "indentId",
            ti.indentno AS "whIssueNo",
            TO_CHAR(ti.IndentDate, 'DD-MM-YYYY') AS "whIssueDate",
            ti.IndentDate AS "rawWhIssueDate",
            ti.nocnumber AS "indentNo",
            TO_CHAR(ti.nocdate, 'DD-MM-YYYY') AS "indentDate",
            ti.FacilityID AS "facilityId",
            qs.IssueQty AS "issueQty",
            qs.AbsRQty AS "absRQty",
            qs.remain AS "remain",
            CASE
                WHEN qs.IssueQty = qs.AbsRQty THEN 'Received'
                ELSE (
                    CASE
                        WHEN qs.IssueQty = qs.remain THEN 'Yet to be Received'
                        ELSE 'Partial Receipt'
                    END
                )
            END AS "indentReceiptStatus",
            ti.WHStatus AS "whStatus",
            CAST(ds.DROPDATE AS DATE) AS "dropDate1",
            TO_CHAR(ds.DROPDATE, 'DD-MM-YYYY') AS "deliveryDate",
            TO_CHAR(ds.DROPDATE, 'DD-MM-RR HH24:MI:SS') AS "dropDateTime",
            CASE
                WHEN ds.DROPDATE IS NOT NULL THEN ROUND(SYSDATE - CAST(ds.DROPDATE AS DATE))
                ELSE 0
            END AS "daysSinceDelivery"
        FROM target_indents ti
        INNER JOIN qty_summary qs ON (qs.IndentId = ti.IndentId)
        LEFT JOIN del_summary ds ON (ds.IndID = ti.IndentId)
        ORDER BY ti.IndentDate DESC, ti.IndentId DESC
    `;

    // Mirrors PopulateReceipts() from live WarehouseRectReturnsFAC.aspx.cs (ordered by FacReceiptNo DESC)
    const receiptsQuery = `
        SELECT /*+ NO_PARALLEL */
            a1.IndentID AS "indentId",
            a1.FacReceiptID AS "receiptId",
            a1.FacReceiptNo AS "receiptNo",
            TO_CHAR(a1.FacReceiptDate, 'DD-MM-YYYY') AS "receiptDate",
            a1.Status AS "rawStatus",
            CASE 
                WHEN a1.Status = 'C' THEN 'Completed'
                WHEN a1.Status = 'I' THEN 'Incomplete'
                WHEN a1.Status IS NULL THEN ''
                ELSE 'Incomplete'
            END AS "status"
        FROM tbIndents a
        INNER JOIN tbFacilityReceipts a1 ON (a1.IndentID = a.IndentID)
        INNER JOIN masAccYearSettings yr ON (a.IndentDate >= TRUNC(yr.StartDate) AND a.IndentDate < TRUNC(yr.EndDate) + 1)
        WHERE a1.FacilityID = :facilityId
          AND yr.AccYrSetID = :accYear
        ORDER BY a1.FacReceiptNo DESC, a1.FacReceiptDate DESC
    `;

    const params = {
        facilityId: Number.isFinite(parsedFacilityId) ? parsedFacilityId : facilityId,
        accYear: resolvedAccYear
    };

    try {
        // Run both queries concurrently in one parallel DB roundtrip
        const [indentsResult, receiptsResult] = await Promise.all([
            db.execute(indentsQuery, params, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
            db.execute(receiptsQuery, params, { outFormat: oracledb.OUT_FORMAT_OBJECT })
        ]);

        const indents = indentsResult.rows || [];
        if (indents.length === 0) {
            return [];
        }

        const receiptRows = receiptsResult.rows || [];

        const receiptsByIndent = new Map();
        for (const r of receiptRows) {
            const key = String(r.indentId);
            if (!receiptsByIndent.has(key)) {
                receiptsByIndent.set(key, []);
            }
            receiptsByIndent.get(key).push({
                slNo: receiptsByIndent.get(key).length + 1,
                receiptId: r.receiptId,
                receiptNo: r.receiptNo,
                receiptDate: r.receiptDate,
                rawStatus: r.rawStatus,
                status: r.status
            });
        }

        const mappedRows = indents.map((row, idx) => {
            const indentReceipts = receiptsByIndent.get(String(row.indentId)) || [];
            const primaryReceipt = indentReceipts[0] || null;
            const hasReceipts = indentReceipts.length > 0;

            // Live gvWarehouseIssues_RowDataBound rule:
            // Only allow creating new receipt when WHStatus == 'C', no receipts exist yet, and status != 'Completed'
            const canCreateReceipt =
                row.whStatus === 'C' &&
                !hasReceipts &&
                row.indentReceiptStatus !== 'Completed';

            let receiptStatus;
            if (hasReceipts) {
                const hasIncomplete = indentReceipts.some((r) => r.rawStatus === 'I' || r.status === 'Incomplete');
                const hasCompleted = indentReceipts.some((r) => r.rawStatus === 'C' || r.status === 'Completed');
                receiptStatus = hasIncomplete ? 'Incomplete' : (hasCompleted ? 'Completed' : (primaryReceipt.status || 'Incomplete'));
            } else {
                receiptStatus = row.indentReceiptStatus || 'Yet to be Received';
            }

            const { daysSinceDelivery, rawWhIssueDate, ...rest } = row;
            return {
                ...rest,
                _origIdx: idx,
                receiptStatus,
                receiptNo: primaryReceipt ? primaryReceipt.receiptNo : null,
                receiptDate: primaryReceipt ? primaryReceipt.receiptDate : null,
                receiptId: primaryReceipt ? primaryReceipt.receiptId : null,
                receipts: indentReceipts,
                canCreateReceipt,
                noOfDaysSinceDeliveredNotReceived: primaryReceipt?.receiptDate ? 0 : (daysSinceDelivery || 0)
            };
        });

        mappedRows.sort((a, b) => {
            const rA = a.receiptNo ? String(a.receiptNo).trim() : '';
            const rB = b.receiptNo ? String(b.receiptNo).trim() : '';
            if (!rA && rB) return -1;
            if (rA && !rB) return 1;
            if (rA && rB) {
                const cmp = rB.localeCompare(rA, undefined, { numeric: true, sensitivity: 'base' });
                if (cmp !== 0) return cmp;
            }
            return a._origIdx - b._origIdx;
        });

        return mappedRows.map(({ _origIdx, ...row }, idx) => ({
            ...row,
            slNo: idx + 1
        }));
    } catch (err) {
        console.error("Error executing getWarehouseIndents query:", err);
        throw err;
    }
}

async function getReceiptsByIndent(facilityId, indentId) {
    const parsedFacilityId = Number(facilityId);
    const parsedIndentId = Number(indentId);
    const query = `
        SELECT 
            a1.FacReceiptNo AS "receiptNo",
            a1.FacReceiptID AS "receiptId",
            TO_CHAR(a1.FacReceiptDate, 'DD-MM-YYYY') AS "receiptDate",
            a1.Status AS "rawStatus",
            CASE 
                WHEN a1.Status = 'C' THEN 'Completed'
                WHEN a1.Status = 'I' THEN 'Incomplete'
                WHEN a1.Status IS NULL THEN ''
                ELSE 'Incomplete'
            END AS "status"
        FROM tbIndents a
        INNER JOIN tbFacilityReceipts a1 ON (a1.IndentID = a.IndentID)
        WHERE a1.IndentID = :indentId
          AND a1.FacilityID = :facilityId
        ORDER BY a1.FacReceiptNo DESC, a1.FacReceiptDate DESC
    `;
    const params = {
        facilityId: Number.isFinite(parsedFacilityId) ? parsedFacilityId : facilityId,
        indentId: Number.isFinite(parsedIndentId) ? parsedIndentId : indentId
    };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return (result.rows || []).map((row, idx) => ({
            ...row,
            slNo: idx + 1
        }));
    } catch (err) {
        console.error("Error executing getReceiptsByIndent query:", err);
        throw err;
    }
}

async function getFinancialYears() {
    let query = `
        SELECT 
            ACCYRSETID as "id",
            AccYear as "year"
        FROM masAccYearSettings
        ORDER BY AccYear DESC
    `;
    try {
        const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (e) {
        console.error("Error executing getFinancialYears query:", e);
        throw e;
    }
}

async function getReceiptHeader(facilityId, receiptId) {
    let query = `
        Select m6.AccYear as "accYear", m4.SourceName as "sourceName", m5.SchemeName as "schemeName",
            m1.WarehouseName as "warehouseName", b.IndentNo as "indentNo", TO_CHAR(b.IndentDate, 'DD-MM-YYYY') as "indentDate",
            a.FacReceiptNo as "facReceiptNo", TO_CHAR(a.FacReceiptDate, 'DD-MM-YYYY') as "facReceiptDate", a.Remarks as "remarks",
            a.Status as "status"
        from tbFacilityReceipts a
        Inner Join tbIndents b on (b.IndentID = a.IndentID)
        left outer Join masWarehouses m1 on (m1.WarehouseID = b.WarehouseID)
        left outer Join masSources m4 on (m4.SourceID = a.SourceID)
        left outer Join masSchemes m5 on (m5.SchemeID = a.SchemeID)
        left outer Join masAccYearSettings m6 on (COALESCE(b.IndentDate, b.RequestDate, a.FacReceiptDate) between m6.StartDate and m6.EndDate)
        where a.FacReceiptID = :receiptId AND a.FacilityID = :facilityId
    `;
    const params = { receiptId, facilityId };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows ? result.rows[0] : null;
    } catch (err) {
        console.error("Error executing getReceiptHeader query:", err);
        throw err;
    }
}

async function getReceiptItems(facilityId, receiptId) {
    let query = `
        SELECT /*+ NO_PARALLEL */
            a.FacReceiptID as "facReceiptId", 
            b.FacReceiptItemID as "facReceiptItemId", 
            ii.ItemID as "itemId",
            m1.ItemCode as "itemCode", 
            m1.ItemName as "itemName", 
            m1.Strength1 as "strength",
            m1.Unit as "sku", 
            m2.ItemTypeName as "itemType", 
            CASE
                WHEN a.Status = 'C'
                 AND NVL(m1.UNITCOUNT, 1) > 1
                 AND NVL(b.AbsRQty, 0) > 0
                 AND (
                     NVL(b.AbsRQty, 0) + GREATEST(
                         NVL(b.ShortQty, 0),
                         NVL(rfb_agg.shortQty, 0)
                     )
                 ) <= NVL(ot_agg.issueQty, 0)
                THEN NVL(b.AbsRQty, 0) * NVL(m1.UNITCOUNT, 1)
                ELSE NVL(b.AbsRQty, 0)
            END as "receiptQty",
            COALESCE(b.STOCKLOCATION, rfb_agg.stockLocation) as "stockLocation",
            NVL(rc.locationno, '-') as "stockLocationName",
            NVL(m1.UNITCOUNT, 1) as "packQty",
            CASE WHEN m1.ISEDL = 1 THEN 'EDL' ELSE 'Non-EDL' END as "edlType",
            rfb_agg.batchNo as "batchNo", 
            TO_CHAR(rfb_agg.mfgDate, 'DD-MM-YYYY') as "mfgDate", 
            TO_CHAR(rfb_agg.expDate, 'DD-MM-YYYY') as "expDate", 
            NVL(rfb_agg.shortQty, 0) as "shortQty", 
            ii.indentitemid as "indentItemId",
            NVL(ii.NEEDED, 0) * NVL(m1.UNITCOUNT, 1) as "indentQty",
            NVL(ot_agg.issueQty, 0) * NVL(m1.UNITCOUNT, 1) as "whIssueQty"
        FROM tbFacilityReceipts a
        INNER JOIN tbIndentItems ii on (ii.IndentID = a.IndentID)
        LEFT OUTER JOIN tbFacilityReceiptItems b on (b.FacReceiptID = a.FacReceiptID and b.IndentItemID = ii.IndentItemID)
        LEFT OUTER JOIN (
            SELECT rfb.FacReceiptItemID,
                   MAX(rfb.STOCKLOCATION) AS stockLocation,
                   MAX(rfb.BatchNo) AS batchNo,
                   MAX(rfb.MfgDate) AS mfgDate,
                   MAX(rfb.ExpDate) AS expDate,
                   NVL(SUM(rfb.ShortQty), 0) AS shortQty
            FROM tbFacilityReceiptBatches rfb
            INNER JOIN tbFacilityReceiptItems fri ON fri.FacReceiptItemID = rfb.FacReceiptItemID
            WHERE fri.FacReceiptID = :receiptId
            GROUP BY rfb.FacReceiptItemID
        ) rfb_agg ON rfb_agg.FacReceiptItemID = b.FacReceiptItemID
        LEFT OUTER JOIN (
            SELECT ot.indentitemid,
                   NVL(SUM(ot.ISSUEQTY), 0) AS issueQty
            FROM tbOutwards ot
            INNER JOIN tbIndentItems ii2 ON ii2.indentitemid = ot.indentitemid
            INNER JOIN tbFacilityReceipts a2 ON a2.IndentID = ii2.IndentID
            WHERE a2.FacReceiptID = :receiptId
              AND a2.FacilityID = :facilityId
            GROUP BY ot.indentitemid
        ) ot_agg ON ot_agg.indentitemid = ii.indentitemid
        LEFT OUTER JOIN masracks rc on (TO_CHAR(rc.RackID) = COALESCE(b.STOCKLOCATION, rfb_agg.stockLocation))
        INNER JOIN masItems m1 on (m1.ItemID = ii.ItemID)
        INNER JOIN masItemTypes m2 on (m2.ItemTypeID = m1.ItemTypeID)
        WHERE a.FacReceiptID = :receiptId
          AND a.FacilityID = :facilityId
        ORDER BY m1.ItemCode
    `;
    const params = { receiptId, facilityId };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (err) {
        console.error("Error executing getReceiptItems query:", err);
        throw err;
    }
}

async function getReceiptBatchesByReceipt(facilityId, receiptId) {
    const query = `
        SELECT /*+ NO_PARALLEL */ DISTINCT
               ii.indentitemid AS "indentItemId",
               0 AS "slNo",
               NVL(rc.locationno, '-') AS "locationno",
               rb.inwno AS "inwNo",
               rb.batchno AS "batchNo",
               NVL(ot.issueqty, 0) * NVL(mi.unitcount, 1) AS "issueQty",
               TO_CHAR(rb.mfgdate, 'DD/MM/YYYY') AS "mfgDate",
               TO_CHAR(rb.expdate, 'DD/MM/YYYY') AS "expDate",
               ii.itemid AS "itemId",
               r.facreceiptid AS "facReceiptId",
               ri.facreceiptitemid AS "facReceiptItemId"
        FROM tbfacilityreceipts r
        INNER JOIN tbindentitems ii ON ii.indentid = r.indentid
        LEFT JOIN tboutwards ot ON ot.indentitemid = ii.indentitemid
        LEFT JOIN tbfacilityreceiptitems ri ON ri.facreceiptid = r.facreceiptid AND ri.indentitemid = ii.indentitemid
        LEFT JOIN tbfacilityreceiptbatches rfb ON rfb.facreceiptitemid = ri.facreceiptitemid
        LEFT JOIN tbreceiptbatches rb ON rb.inwno = ot.inwno
        INNER JOIN masitems mi ON mi.itemid = ii.itemid
        LEFT JOIN masracks rc ON TO_CHAR(rc.rackid) = COALESCE(ri.stocklocation, rfb.stocklocation)
        WHERE r.facreceiptid = :receiptId
          AND r.facilityid = :facilityId
    `;
    try {
        const result = await db.execute(query, { receiptId, facilityId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (err) {
        console.error("Error executing getReceiptBatchesByReceipt query:", err);
        throw err;
    }
}

async function getReceiptBatches(indentItemId) {
    let query = `
        SELECT DISTINCT 0 AS "slNo",
               NVL(rc.locationno,'-') AS "locationno",
               rb.inwno AS "inwNo",
               rb.batchno AS "batchNo",
               NVL(ot.issueqty, 0) * NVL(mi.unitcount, 1) AS "issueQty",
               TO_CHAR(rb.mfgdate, 'DD/MM/YYYY') AS "mfgDate",
               TO_CHAR(rb.expdate, 'DD/MM/YYYY') AS "expDate",
               ii.itemid AS "itemId",
               r.facreceiptid AS "facReceiptId",
               ri.facreceiptitemid AS "facReceiptItemId"
        FROM tbindentitems ii
        LEFT JOIN tboutwards ot ON ot.indentitemid = ii.indentitemid
        LEFT JOIN tbfacilityreceipts r ON r.indentid = ii.indentid
        LEFT JOIN tbfacilityreceiptitems ri ON ri.facreceiptid = r.facreceiptid AND ri.itemid = ii.itemid
        LEFT JOIN tbfacilityreceiptbatches rfb ON rfb.facreceiptitemid = ri.facreceiptitemid
        LEFT JOIN tbreceiptbatches rb ON rb.inwno = ot.inwno
        INNER JOIN masitems mi ON mi.itemid = ii.itemid
        LEFT JOIN masracks rc ON TO_CHAR(rc.rackid) = rfb.stocklocation
        WHERE ii.indentitemid = :indentItemId
    `;
    const params = { indentItemId };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (err) {
        console.error("Error executing getReceiptBatches query:", err);
        throw err;
    }
}

async function getStockLocations(facilityId) {
    let query = `
        SELECT NVL(RackID,0) AS "id",
               NVL(locationno,'Null') AS "name"
        FROM masracks
        WHERE warehouseid = :facilityId
        ORDER BY locationno
    `;
    const params = { facilityId };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (err) {
        console.error("Error executing getStockLocations query:", err);
        throw err;
    }
}

function normalizeBatchesForReceiptQty(validBatches, parsedReceiptQty) {
    if (!Array.isArray(validBatches) || validBatches.length === 0) {
        return { batches: [], totalShortQty: 0 };
    }

    const totalIssueQty = validBatches.reduce(
        (sum, b) => sum + Number(b.issueQty !== undefined && b.issueQty !== null ? b.issueQty : (b.absRQty || 0)),
        0
    );

    if (totalIssueQty > 0 && parsedReceiptQty > totalIssueQty) {
        throw new Error(`Receipt Qty (${parsedReceiptQty}) cannot be greater than Warehouse Issue Quantity (${totalIssueQty}).`);
    }

    const explicitAbsSum = validBatches.reduce((sum, b) => sum + Number(b.absRQty || 0), 0);
    const hasExplicitAllocation = validBatches.every(
        (b) => b.absRQty !== undefined && b.absRQty !== null && b.shortQty !== undefined && b.shortQty !== null
    ) && Math.abs(explicitAbsSum - parsedReceiptQty) <= 0.001;

    if (hasExplicitAllocation) {
        const normalized = validBatches.map((b) => ({
            ...b,
            computedAbsRQty: Number(b.absRQty || 0),
            computedShortQty: Number(b.shortQty || 0)
        }));
        const totalShortQty = normalized.reduce((sum, b) => sum + b.computedShortQty, 0);
        return { batches: normalized, totalShortQty };
    }

    let remainingReceiptQty = Math.max(0, parsedReceiptQty);
    const normalized = validBatches.map((b) => {
        const batchIssueQty = Number(b.issueQty !== undefined && b.issueQty !== null ? b.issueQty : (b.absRQty || 0));
        const batchAbsRQty = Math.min(batchIssueQty, remainingReceiptQty);
        const batchShortQty = Math.max(0, batchIssueQty - batchAbsRQty);
        remainingReceiptQty = Math.max(0, remainingReceiptQty - batchAbsRQty);
        return {
            ...b,
            computedAbsRQty: batchAbsRQty,
            computedShortQty: batchShortQty
        };
    });
    const totalShortQty = normalized.reduce((sum, b) => sum + b.computedShortQty, 0);
    return { batches: normalized, totalShortQty };
}

function parseDateToYmd(dateStr) {
    if (!dateStr) return null;
    const trimmed = String(dateStr).trim().split('T')[0].split(' ')[0];
    const dmyMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmyMatch) {
        const [, dd, mm, yyyy] = dmyMatch;
        return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }
    const ymdMatch = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (ymdMatch) {
        const [, yyyy, mm, dd] = ymdMatch;
        return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    }
    return null;
}

async function getReceiptDateBounds(connection, receiptId) {
    const res = await connection.execute(
        `SELECT TO_CHAR(TRUNC(FacReceiptDate), 'YYYY-MM-DD') AS "receiptDateYmd",
                TO_CHAR(TRUNC(FacReceiptDate), 'DD-MM-YYYY') AS "receiptDateStr"
         FROM tbFacilityReceipts
         WHERE FacReceiptID = :receiptId`,
        { receiptId: Number(receiptId) },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const row = res.rows && res.rows[0];
    return row
        ? {
              receiptDateYmd: row.receiptDateYmd || row.RECEIPTDATEYMD || null,
              receiptDateStr: row.receiptDateStr || row.RECEIPTDATESTR || ''
          }
        : { receiptDateYmd: null, receiptDateStr: '' };
}

function formatExpiredBatchesMessage(expiredEntries, receiptDateStr) {
    const label = expiredEntries.length > 1 ? 'Items' : 'Item';
    const listText = expiredEntries
        .map((e) => `${e.itemLabel} (Batch: ${e.batchNo || '-'}, Expiry Date: ${e.expDate})`)
        .join('; ');
    return `${label}: ${listText} | Receipt Date: ${receiptDateStr}. Please select a correct receipt date that is before the item's expiry date and try again.`;
}

async function validateBatchesNotExpired(connection, receiptId, itemId, batches, receiptDateInfo) {
    if (!Array.isArray(batches) || batches.length === 0) return;
    const dateInfo = receiptDateInfo || (await getReceiptDateBounds(connection, receiptId));
    if (!dateInfo?.receiptDateYmd) return;

    const expiredBatches = batches.filter((b) => {
        const expYmd = parseDateToYmd(b?.expDate);
        return expYmd && expYmd <= dateInfo.receiptDateYmd;
    });

    if (expiredBatches.length > 0) {
        let itemLabel = `ItemID ${itemId}`;
        if (Number.isFinite(Number(itemId))) {
            const itemRes = await connection.execute(
                `SELECT ItemCode AS "itemCode", ItemName AS "itemName" FROM masItems WHERE ItemID = :itemId`,
                { itemId: Number(itemId) },
                { outFormat: oracledb.OUT_FORMAT_OBJECT }
            );
            const itemRow = itemRes.rows && itemRes.rows[0];
            if (itemRow) {
                const code = itemRow.itemCode || itemRow.ITEMCODE || '';
                const name = itemRow.itemName || itemRow.ITEMNAME || '';
                itemLabel = code ? `${code} - ${name}`.trim() : (name || itemLabel);
            }
        }
        const err = new Error(
            formatExpiredBatchesMessage(
                expiredBatches.map((b) => ({
                    itemLabel,
                    batchNo: b.batchNo,
                    expDate: b.expDate
                })),
                dateInfo.receiptDateStr
            )
        );
        err.statusCode = 400;
        throw err;
    }
}

async function saveReceiptItemWithConnection(connection, receiptId, payload, receiptDateInfo = null) {
    let { facReceiptItemId, indentItemId, itemId, receiptQty, stockLocation, batches } = payload;

    const parsedReceiptId = Number(receiptId);
    const parsedIndentItemId = Number(indentItemId);
    const parsedItemId = Number(itemId);
    const parsedReceiptQty = Number(receiptQty || 0);
    if (!Number.isFinite(parsedReceiptQty) || parsedReceiptQty < 0) {
        throw new Error('Receipt Qty must be 0 or greater.');
    }

    const normalizedStockLocation =
        stockLocation !== undefined && stockLocation !== null && String(stockLocation).trim() !== ''
            ? String(stockLocation).trim()
            : null;
    if (!normalizedStockLocation) {
        throw new Error('Stock Location is required to save an item.');
    }

    const validBatches = Array.isArray(batches)
        ? batches.filter((b) => b && b.batchNo && b.mfgDate && b.expDate)
        : [];
    await validateBatchesNotExpired(connection, parsedReceiptId, parsedItemId, validBatches, receiptDateInfo);
    const { batches: normalizedBatches, totalShortQty } = normalizeBatchesForReceiptQty(validBatches, parsedReceiptQty);

    if (!facReceiptItemId && Number.isFinite(parsedReceiptId) && Number.isFinite(parsedIndentItemId)) {
        const existingRes = await connection.execute(
            `SELECT FacReceiptItemID FROM tbFacilityReceiptItems
             WHERE FacReceiptID = :receiptId AND IndentItemID = :indentItemId`,
            { receiptId: parsedReceiptId, indentItemId: parsedIndentItemId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        if (existingRes?.rows?.length > 0) {
            facReceiptItemId = existingRes.rows[0].FACRECEIPTITEMID || existingRes.rows[0].FacReceiptItemID;
        }
    }

    if (facReceiptItemId) {
        const parsedFacReceiptItemId = Number(facReceiptItemId);
        const query = `
            UPDATE tbFacilityReceiptItems
            SET AbsRQty = :receiptQty, StockLocation = :stockLocation, ShortQty = :shortQty
            WHERE FacReceiptItemID = :facReceiptItemId
        `;
        await connection.execute(query, {
            receiptQty: parsedReceiptQty,
            stockLocation: normalizedStockLocation,
            shortQty: totalShortQty,
            facReceiptItemId: parsedFacReceiptItemId
        });

        // Delete existing batches for this item to re-insert
        await connection.execute(
            `DELETE FROM tbFacilityReceiptBatches WHERE FacReceiptItemID = :facReceiptItemId`,
            [parsedFacReceiptItemId]
        );
        facReceiptItemId = parsedFacReceiptItemId;
    } else {
        const query = `
            INSERT INTO tbFacilityReceiptItems 
            (FacReceiptID, IndentItemID, ItemID, AbsRQty, StockLocation, ShortQty) 
            VALUES (:receiptId, :indentItemId, :itemId, :receiptQty, :stockLocation, :shortQty)
            RETURNING FacReceiptItemID INTO :outId
        `;
        const params = {
            receiptId: parsedReceiptId,
            indentItemId: parsedIndentItemId,
            itemId: parsedItemId,
            receiptQty: parsedReceiptQty,
            stockLocation: normalizedStockLocation,
            shortQty: totalShortQty,
            outId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
        };
        const result = await connection.execute(query, params);
        if (result.outBinds && result.outBinds.outId && result.outBinds.outId.length > 0) {
            facReceiptItemId = result.outBinds.outId[0];
        }
    }

    // Insert Batches
    if (normalizedBatches.length > 0 && facReceiptItemId) {
        const batchQuery = `
            INSERT INTO tbFacilityReceiptBatches
            (FACReceiptItemID, ItemID, BatchNo, StockLocation, MfgDate, ExpDate, AbsRQty, ShortQty, qastatus)
            VALUES
            (:facReceiptItemId, :itemId, :batchNo, :stockLocation,
             TO_DATE(:mfgDate,'DD/MM/YYYY'), TO_DATE(:expDate,'DD/MM/YYYY'),
             :absRQty, :shortQty, '1')
        `;
        for (const b of normalizedBatches) {
            await connection.execute(batchQuery, {
                facReceiptItemId: Number(facReceiptItemId),
                itemId: parsedItemId,
                batchNo: b.batchNo,
                stockLocation: normalizedStockLocation,
                mfgDate: b.mfgDate,
                expDate: b.expDate,
                absRQty: b.computedAbsRQty,
                shortQty: b.computedShortQty
            });
        }
    }

    return facReceiptItemId;
}

async function saveReceiptItem(facilityId, receiptId, payload) {
    let connection;
    try {
        connection = await db.getConnection();
        // tbFacilityReceiptItems currently has no index in Oracle; allow slow segment writes without hitting 60s timeout
        connection.callTimeout = Math.max(connection.callTimeout || 0, 120000);

        await saveReceiptItemWithConnection(connection, receiptId, payload);

        await connection.commit();
        return { success: true, message: 'Item and batches saved successfully' };
    } catch (err) {
        console.error("Error executing saveReceiptItem query", err);
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackErr) {
                console.error("Rollback error:", rollbackErr);
            }
        }
        throw err;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error("Error closing connection", err);
            }
        }
    }
}

async function saveReceiptItemsBulk(facilityId, receiptId, items) {
    const itemsToSave = (Array.isArray(items) ? items : []).filter(
        (item) => item && item.stockLocation !== undefined && item.stockLocation !== null && String(item.stockLocation).trim() !== ''
    );

    if (itemsToSave.length === 0) {
        throw new Error('No items with a selected stock location to save.');
    }

    let connection;
    try {
        connection = await db.getConnection();
        connection.callTimeout = Math.max(connection.callTimeout || 0, 120000);

        const receiptDateInfo = await getReceiptDateBounds(connection, receiptId);

        for (const item of itemsToSave) {
            await saveReceiptItemWithConnection(connection, receiptId, item, receiptDateInfo);
        }

        await connection.commit();
        return {
            success: true,
            savedCount: itemsToSave.length,
            message: `${itemsToSave.length} item(s) saved successfully`
        };
    } catch (err) {
        console.error("Error executing saveReceiptItemsBulk query", err);
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackErr) {
                console.error("Rollback error:", rollbackErr);
            }
        }
        throw err;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error("Error closing connection", err);
            }
        }
    }
}

/**
 * addBatch — mirrors ASP.NET gvBatches_RowUpdating event
 *
 * Flow:
 *   1. Ensure tbFacilityReceiptItems row exists (INSERT if new, get ID if existing)
 *   2. INSERT one row into tbFacilityReceiptBatches with the selected StockLocation
 *   3. Commit. Rollback on any error.
 *
 * Values sourced from UI (batchNo, mfgDate, expDate, absRQty, stockLocation)
 * Values from DB / context (facReceiptItemId, itemId, indentItemId, receiptId)
 * ShortQty = issueQty - absRQty (calculated here, mirroring ASP.NET logic)
 */
async function addBatch(facilityId, receiptId, payload) {
    let {
        facReceiptItemId,   // null if item not yet saved
        indentItemId,
        itemId,
        receiptQty,         // AbsRQty for tbFacilityReceiptItems
        stockLocation,      // RackID from ddlLocation
        batchNo,            // entered by user
        mfgDate,            // entered by user  DD/MM/YYYY
        expDate,            // entered by user  DD/MM/YYYY
        absRQty,            // received qty for this batch
        issueQty            // warehouse issue qty (for ShortQty calc)
    } = payload;

    const shortQty = Math.max(0, (issueQty || 0) - (absRQty || 0));
    let connection;

    try {
        connection = await db.getConnection();

        // ── Step 1: Ensure FacilityReceiptItem row exists ─────────────────────
        if (!facReceiptItemId) {
            // Check if one already exists for this receipt + indent item
            const existing = await connection.execute(
                `SELECT FacReceiptItemID FROM tbFacilityReceiptItems
                 WHERE FacReceiptID = :receiptId AND IndentItemID = :indentItemId`,
                { receiptId, indentItemId },
                { outFormat: oracledb.OUT_FORMAT_OBJECT }
            );

            if (existing.rows && existing.rows.length > 0) {
                facReceiptItemId = existing.rows[0].FACRECEIPTITEMID;
                // Update qty + location
                await connection.execute(
                    `UPDATE tbFacilityReceiptItems
                     SET AbsRQty = :receiptQty, StockLocation = :stockLocation
                     WHERE FacReceiptItemID = :facReceiptItemId`,
                    { receiptQty: receiptQty || absRQty, stockLocation, facReceiptItemId }
                );
            } else {
                // INSERT new item row, capture generated PK
                const insertResult = await connection.execute(
                    `INSERT INTO tbFacilityReceiptItems
                     (FacReceiptID, IndentItemID, ItemID, AbsRQty, StockLocation)
                     VALUES (:receiptId, :indentItemId, :itemId, :receiptQty, :stockLocation)
                     RETURNING FacReceiptItemID INTO :outId`,
                    {
                        receiptId, indentItemId, itemId,
                        receiptQty: receiptQty || absRQty,
                        stockLocation,
                        outId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
                    }
                );
                facReceiptItemId = insertResult.outBinds.outId[0];
            }
        } else {
            // Item exists — just update qty + location
            await connection.execute(
                `UPDATE tbFacilityReceiptItems
                 SET AbsRQty = :receiptQty, StockLocation = :stockLocation
                 WHERE FacReceiptItemID = :facReceiptItemId`,
                { receiptQty: receiptQty || absRQty, stockLocation, facReceiptItemId }
            );
        }

        // ── Step 2: INSERT batch row into tbFacilityReceiptBatches ────────────
        // Mirrors: INSERT INTO tbFacilityReceiptBatches
        //   (FACReceiptItemID, ItemID, BatchNo, StockLocation,
        //    MfgDate, ExpDate, AbsRQty, ShortQty, QAStatus)
        if (!batchNo || !mfgDate || !expDate) {
            throw new Error('BatchNo, MfgDate, and ExpDate are required.');
        }

        await connection.execute(
            `INSERT INTO tbFacilityReceiptBatches
             (FACReceiptItemID, ItemID, BatchNo, StockLocation,
              MfgDate, ExpDate, AbsRQty, ShortQty, QAStatus)
             VALUES
             (:facReceiptItemId, :itemId, :batchNo, :stockLocation,
              TO_DATE(:mfgDate, 'DD/MM/YYYY'), TO_DATE(:expDate, 'DD/MM/YYYY'),
              :absRQty, :shortQty, '1')`,
            {
                facReceiptItemId,
                itemId,
                batchNo,
                stockLocation,
                mfgDate,
                expDate,
                absRQty,
                shortQty
            }
        );

        await connection.execute(
            `UPDATE tbFacilityReceiptItems
             SET ShortQty = NVL((SELECT SUM(NVL(ShortQty, 0)) FROM tbFacilityReceiptBatches WHERE FacReceiptItemID = :facReceiptItemId), 0)
             WHERE FacReceiptItemID = :facReceiptItemId`,
            { facReceiptItemId }
        );

        await connection.commit();
        return {
            success: true,
            message: 'Batch saved successfully',
            data: { facReceiptItemId }
        };
    } catch (err) {
        console.error('Error in addBatch:', err);
        if (connection) {
            try { await connection.rollback(); } catch (e) { /* ignore */ }
        }
        throw err;
    } finally {
        if (connection) {
            try { await connection.close(); } catch (e) { /* ignore */ }
        }
    }
}

async function completeFacilityReceipt(receiptId, facilityId) {
    let connection;
    try {
        connection = await db.getConnection();

        // Validation 1: At least one item exists
        let result = await connection.execute(
            `SELECT COUNT(1) AS ITEM_COUNT FROM tbFacilityReceiptItems WHERE FacReceiptID = :receiptId`,
            { receiptId }
        );
        if (result.rows[0][0] === 0) {
            throw new Error("No items found in the receipt to complete.");
        }

        // Validation 2: Batch Quantities Match Receipt Quantities
        result = await connection.execute(
            `SELECT NVL(ri.AbsRQty, 0),
             GREATEST(
               NVL(ri.ShortQty, 0),
               NVL((SELECT SUM(NVL(rfb.ShortQty, 0)) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = ri.FacReceiptItemID), 0)
             ) AS effectiveShortQty,
             (SELECT SUM(NVL(AbsRQty, 0) + NVL(ShortQty, 0)) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = ri.FacReceiptItemID) as BatchTotal 
             FROM tbFacilityReceiptItems ri WHERE FacReceiptID = :receiptId`,
            { receiptId }
        );
        for (let row of result.rows) {
            const absRQty = Number(row[0] || 0);
            const shortQty = Number(row[1] || 0);
            const batchTotal = Number(row[2] || 0);
            if (Math.abs((absRQty + shortQty) - batchTotal) > 0.001) {
                throw new Error("Batch details are missing or quantities do not match for one or more items.");
            }
        }

        // Validation 3: Issue Quantity Matches Receipt + Short Quantity (both in Nos)
        result = await connection.execute(
            `SELECT NVL(ri.AbsRQty, 0),
             GREATEST(
               NVL(ri.ShortQty, 0),
               NVL((SELECT SUM(NVL(rfb.ShortQty, 0)) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = ri.FacReceiptItemID), 0)
             ) AS effectiveShortQty,
             (SELECT NVL(SUM(ot.ISSUEQTY), 0) * NVL(m.UNITCOUNT, 1) FROM tbOutwards ot 
              WHERE ot.indentitemid = ri.indentitemid) as whIssueQty
             FROM tbFacilityReceiptItems ri
             LEFT JOIN masItems m ON m.itemid = ri.itemid
             WHERE ri.FacReceiptID = :receiptId`,
            { receiptId }
        );
        for (let row of result.rows) {
            const absRQty = Number(row[0] || 0);
            const shortQty = Number(row[1] || 0);
            const whIssueQty = Number(row[2] || 0);
            if (Math.abs((absRQty + shortQty) - whIssueQty) > 0.001) {
                throw new Error("Receipt Quantity + Short Quantity does not match Warehouse Issue Quantity.");
            }
        }

        // Validation 4: Expiry Date must be strictly greater than Receipt Date
        result = await connection.execute(
            `SELECT TO_CHAR(TRUNC(r.FacReceiptDate), 'YYYY-MM-DD') AS "receiptDateYmd",
                    TO_CHAR(TRUNC(r.FacReceiptDate), 'DD-MM-YYYY') AS "receiptDateStr",
                    TO_CHAR(TRUNC(rfb.ExpDate), 'YYYY-MM-DD') AS "expDateYmd",
                    TO_CHAR(TRUNC(rfb.ExpDate), 'DD/MM/YYYY') AS "expDateStr",
                    rfb.BatchNo AS "batchNo",
                    m.ItemCode AS "itemCode",
                    m.ItemName AS "itemName"
             FROM tbFacilityReceipts r 
             INNER JOIN tbFacilityReceiptItems ri ON ri.FacReceiptID = r.FacReceiptID
             INNER JOIN tbFacilityReceiptBatches rfb ON rfb.FacReceiptItemID = ri.FacReceiptItemID
             LEFT JOIN masItems m ON m.ItemID = ri.ItemID
             WHERE r.FacReceiptID = :receiptId`,
            { receiptId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        const expiredEntries = [];
        let receiptDateStrForMsg = '';
        for (const row of result.rows || []) {
            const receiptDateYmd = row.receiptDateYmd || row.RECEIPTDATEYMD;
            const receiptDateStr = row.receiptDateStr || row.RECEIPTDATESTR || '';
            const expDateYmd = row.expDateYmd || row.EXPDATEYMD;
            const expDateStr = row.expDateStr || row.EXPDATESTR || '';
            if (receiptDateStr && !receiptDateStrForMsg) {
                receiptDateStrForMsg = receiptDateStr;
            }
            if (receiptDateYmd && expDateYmd && expDateYmd <= receiptDateYmd) {
                const code = row.itemCode || row.ITEMCODE || '';
                const name = row.itemName || row.ITEMNAME || '';
                const itemLabel = code ? `${code} - ${name}`.trim() : (name || 'Selected item');
                expiredEntries.push({
                    itemLabel,
                    batchNo: row.batchNo || row.BATCHNO || '-',
                    expDate: expDateStr
                });
            }
        }
        if (expiredEntries.length > 0) {
            const err = new Error(formatExpiredBatchesMessage(expiredEntries, receiptDateStrForMsg));
            err.statusCode = 400;
            throw err;
        }

        // All validations pass, commit updates
        await connection.execute(
            `UPDATE tbFacilityReceiptItems SET Status = 'C' WHERE FacReceiptID = :receiptId`,
            { receiptId },
            { autoCommit: false }
        );
        
        await connection.execute(
            `UPDATE tbFacilityReceipts SET Status = 'C' WHERE FacReceiptID = :receiptId`,
            { receiptId },
            { autoCommit: false }
        );

        await connection.commit();
        return { success: true, message: "Receipt completed successfully." };
    } catch (err) {
        if (connection) {
            try { await connection.rollback(); } catch (e) { console.error(e); }
        }
        throw err;
    } finally {
        if (connection) {
            try { await connection.close(); } catch (e) { console.error(e); }
        }
    }
}


async function createWarehouseReceipt(facilityId, indentId, receiptDate) {
    let connection;
    try {
        connection = await db.getConnection();

        // 1. Check if a receipt already exists for this indent
        const checkQuery = `
            SELECT FacReceiptID as "receiptId" 
            FROM tbFacilityReceipts 
            WHERE IndentID = :indentId AND FacilityID = :facilityId
            ORDER BY FacReceiptID DESC
        `;
        const checkResult = await connection.execute(
            checkQuery,
            { indentId: Number(indentId), facilityId: Number(facilityId) },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        if (checkResult.rows && checkResult.rows.length > 0) {
            return { success: true, data: { receiptId: checkResult.rows[0].receiptId } };
        }

        // 1b. Validate receiptDate against Delivery Date (if present) or WH Issue Date
        if (receiptDate !== undefined && receiptDate !== null && String(receiptDate).trim() !== '') {
            const normalizedReceiptDate = String(receiptDate).trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedReceiptDate)) {
                const err = new Error('Invalid receipt date format. Expected YYYY-MM-DD.');
                err.statusCode = 400;
                throw err;
            }

            const dateBoundsRes = await connection.execute(
                `
                    SELECT
                        TO_CHAR(TRUNC(i.IndentDate), 'YYYY-MM-DD') AS "whIssueYmd",
                        TO_CHAR(TRUNC(i.IndentDate), 'DD-MM-YYYY') AS "whIssueDate",
                        TO_CHAR(TRUNC(ds.dropDate), 'YYYY-MM-DD') AS "deliveryYmd",
                        TO_CHAR(TRUNC(ds.dropDate), 'DD-MM-YYYY') AS "deliveryDate"
                    FROM tbIndents i
                    LEFT JOIN (
                        SELECT tbi.indentid, MAX(tbi.DROPDATE) AS dropDate
                        FROM TBINDENTTRAVALE tbi
                        INNER JOIN TBTRAVALEMASTER tb ON tb.voucherid = tbi.voucherid
                        INNER JOIN masvehical v ON v.vid = tb.vid
                        WHERE tbi.indentid = :indentId
                          AND tbi.DROPDATE IS NOT NULL
                        GROUP BY tbi.indentid
                    ) ds ON ds.indentid = i.IndentId
                    WHERE i.IndentId = :indentId
                      AND i.FacilityID = :facilityId
                `,
                { indentId: Number(indentId), facilityId: Number(facilityId) },
                { outFormat: oracledb.OUT_FORMAT_OBJECT }
            );

            const bounds = dateBoundsRes.rows && dateBoundsRes.rows[0];
            if (bounds) {
                const deliveryYmd = bounds.deliveryYmd || bounds.DELIVERYYMD;
                const deliveryDate = bounds.deliveryDate || bounds.DELIVERYDATE;
                const whIssueYmd = bounds.whIssueYmd || bounds.WHISSUEYMD;
                const whIssueDate = bounds.whIssueDate || bounds.WHISSUEDATE;

                if (deliveryYmd) {
                    if (normalizedReceiptDate < deliveryYmd) {
                        const err = new Error(`Receipt date cannot be earlier than Delivery Date (${deliveryDate})`);
                        err.statusCode = 400;
                        throw err;
                    }
                } else if (whIssueYmd && normalizedReceiptDate < whIssueYmd) {
                    const err = new Error(`Receipt date cannot be earlier than Warehouse Issue Date (${whIssueDate})`);
                    err.statusCode = 400;
                    throw err;
                }
            }
            receiptDate = normalizedReceiptDate;
        }

        // 2. Get Facility Code
        const facRes = await connection.execute(
            'SELECT FacilityCode FROM masFacilities WHERE FacilityID = :facilityId',
            { facilityId: Number(facilityId) },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        const facCode = (facRes.rows && facRes.rows.length > 0) ? (facRes.rows[0].FACILITYCODE || facRes.rows[0].FacilityCode || '01109') : '01109';

        // 3. Get AccYear
        const yrRes = await connection.execute(
            'SELECT SHAccYear FROM masAccYearSettings WHERE SYSDATE BETWEEN StartDate AND EndDate',
            {},
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );
        let shAccYear;
        if (!yrRes.rows || yrRes.rows.length === 0) {
            const d = new Date();
            const y = d.getFullYear();
            const m = d.getMonth();
            shAccYear = m >= 3 ? `${y.toString().slice(-2)}-${(y + 1).toString().slice(-2)}` : `${(y - 1).toString().slice(-2)}-${y.toString().slice(-2)}`;
        } else {
            shAccYear = yrRes.rows[0].SHACCYEAR || yrRes.rows[0].ShAccYear || '26-27';
        }

        // 4. Generate next receipt number
        const pattern = `${facCode}/NO/%/${shAccYear}`;
        const seqRes = await connection.execute(`
            SELECT LPAD(NVL(MAX(TO_NUMBER(SUBSTR(FacReceiptNo, INSTR(FacReceiptNo, '/NO/') + 4, 5))), 0) + 1, 5, '0') AS NEXTSEQ
            FROM tbFacilityReceipts
            WHERE FacReceiptNo LIKE :pattern
        `, { pattern }, { outFormat: oracledb.OUT_FORMAT_OBJECT });

        const nextSeq = (seqRes.rows && seqRes.rows.length > 0) ? (seqRes.rows[0].NEXTSEQ || '00001') : '00001';
        const facReceiptNo = `${facCode}/NO/${nextSeq}/${shAccYear}`;

        // 5. Insert new receipt with user-selected date or SYSDATE
        let insertQuery;
        let insertBinds = {
            facilityId: Number(facilityId),
            indentId: Number(indentId),
            facReceiptNo,
            outId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
        };

        if (receiptDate) {
            insertQuery = `
                INSERT INTO tbFacilityReceipts (FacilityID, IndentID, FacReceiptNo, FacReceiptDate, Status)
                VALUES (:facilityId, :indentId, :facReceiptNo, TO_DATE(:receiptDate, 'YYYY-MM-DD'), 'I')
                RETURNING FacReceiptID INTO :outId
            `;
            insertBinds.receiptDate = receiptDate;
        } else {
            insertQuery = `
                INSERT INTO tbFacilityReceipts (FacilityID, IndentID, FacReceiptNo, FacReceiptDate, Status)
                VALUES (:facilityId, :indentId, :facReceiptNo, SYSDATE, 'I')
                RETURNING FacReceiptID INTO :outId
            `;
        }

        const insertResult = await connection.execute(insertQuery, insertBinds);

        let newReceiptId;
        if (insertResult.outBinds && insertResult.outBinds.outId && insertResult.outBinds.outId.length > 0) {
            newReceiptId = insertResult.outBinds.outId[0];
        }

        await connection.commit();

        return {
            success: true,
            data: { receiptId: newReceiptId, receiptNo: facReceiptNo }
        };
    } catch (err) {
        console.error("Error executing createWarehouseReceipt query:", err);
        if (connection) {
            try { await connection.rollback(); } catch (e) {}
        }
        throw err;
    } finally {
        if (connection) {
            try { await connection.close(); } catch (e) {}
        }
    }
}

async function deleteWarehouseReceipt(facilityId, receiptId) {
    let connection;
    try {
        connection = await db.getConnection();

        // 1. Verify receipt exists and is Incomplete
        const checkRes = await connection.execute(
            `SELECT Status FROM tbFacilityReceipts WHERE FacReceiptID = :receiptId AND FacilityID = :facilityId`,
            { receiptId: Number(receiptId), facilityId: Number(facilityId) },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        if (!checkRes.rows || checkRes.rows.length === 0) {
            throw new Error('Receipt not found or not owned by this facility');
        }

        const status = checkRes.rows[0].STATUS || checkRes.rows[0].Status;
        if (status === 'C') {
            throw new Error('Completed receipts cannot be deleted');
        }

        // 2. Delete batches, receipt items, and receipt header
        await connection.execute(
            `DELETE FROM tbFacilityReceiptBatches WHERE FacReceiptItemID IN (SELECT FacReceiptItemID FROM tbFacilityReceiptItems WHERE FacReceiptID = :receiptId)`,
            { receiptId: Number(receiptId) }
        );
        await connection.execute(
            `DELETE FROM tbFacilityReceiptItems WHERE FacReceiptID = :receiptId`,
            { receiptId: Number(receiptId) }
        );
        await connection.execute(
            `DELETE FROM tbFacilityReceipts WHERE FacReceiptID = :receiptId AND FacilityID = :facilityId`,
            { receiptId: Number(receiptId), facilityId: Number(facilityId) }
        );

        await connection.commit();
        return { success: true, message: 'Receipt deleted successfully' };
    } catch (err) {
        console.error("Error executing deleteWarehouseReceipt:", err);
        if (connection) {
            try { await connection.rollback(); } catch (e) {}
        }
        throw err;
    } finally {
        if (connection) {
            try { await connection.close(); } catch (e) {}
        }
    }
}

module.exports = {
    getWarehouseIndents,
    getReceiptsByIndent,
    getFinancialYears,
    getReceiptHeader,
    getReceiptItems,
    getStockLocations,
    saveReceiptItem,
    saveReceiptItemsBulk,
    getReceiptBatches,
    getReceiptBatchesByReceipt,
    addBatch,
    completeFacilityReceipt,
    completeReceipt: completeFacilityReceipt,
    createWarehouseReceipt,
    deleteWarehouseReceipt
};
