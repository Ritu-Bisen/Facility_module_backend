const db = require('../config/db');
const oracledb = require('oracledb');

async function getWarehouseIndents(facilityId, accYear) {
    let query = `
        SELECT 
            w.WarehouseName as "warehouse",
            COALESCE(i.RequestDocNo, n.NOCNumber) as "indentNo",
            i.IndentID as "indentId",
            TO_CHAR(COALESCE(i.RequestDate, n.NOCDate, i.IndentDate), 'DD-MM-YYYY') as "indentDate",
            i.IndentNo as "whIssueNo",
            TO_CHAR(i.IndentDate, 'DD-MM-YYYY') as "whIssueDate",
            CASE 
                WHEN r.FacReceiptID IS NOT NULL AND r.Status = 'C' THEN 'Completed'
                WHEN r.FacReceiptID IS NOT NULL THEN 'Incomplete'
                WHEN (SELECT COUNT(*) FROM tbFacilityReceipts r2 WHERE r2.IndentID = i.IndentID) > 0 THEN 'Partial Receipt'
                ELSE 'Yet to be Received'
            END as "receiptStatus",
            r.FacReceiptNo as "receiptNo",
            TO_CHAR(r.FacReceiptDate, 'DD-MM-YYYY') as "receiptDate",
            r.FacReceiptID as "receiptId",
            CAST(del.DROPDATE AS DATE) AS "dropDate1",
            TO_CHAR(del.DROPDATE, 'DD-MM-YYYY') AS "deliveryDate",
            TO_CHAR(del.DROPDATE, 'DD-MM-RR HH24:MI:SS') AS "dropDateTime",
            case when r.facreceiptdate is null and del.DROPDATE is not null then round(sysdate-CAST(del.DROPDATE AS DATE)) else 0 end as "noOfDaysSinceDeliveredNotReceived"
        FROM tbIndents i
        LEFT JOIN masWarehouses w ON i.WarehouseID = w.WarehouseID
        LEFT JOIN masCGMSCNOC n ON n.NOCID = i.NOCID
        INNER JOIN masAccYearSettings y ON (TRUNC(COALESCE(i.RequestDate, n.NOCDate, i.IndentDate)) BETWEEN TRUNC(y.StartDate) AND TRUNC(y.EndDate))
        LEFT JOIN tbFacilityReceipts r ON r.IndentID = i.IndentID
        LEFT JOIN (
            SELECT tbb.indentid as IndID, tbi.DROPDATE 
            FROM TBTRAVALEMASTER tb 
            INNER JOIN masvehical v ON v.vid = tb.vid
            INNER JOIN TBINDENTTRAVALE tbi ON tbi.voucherid = tb.voucherid
            INNER JOIN tbindents tbb ON tbb.indentid = tbi.indentid
            WHERE tbi.DROPDATE IS NOT NULL AND tbb.facilityid = :facilityId
        ) del ON del.IndID = i.indentid
        WHERE i.FacilityID = :facilityId
          AND y.ACCYRSETID = :accYear
          AND i.Status NOT IN ('I', 'D')
        ORDER BY COALESCE(i.RequestDate, n.NOCDate, i.IndentDate) DESC, i.IndentID DESC, r.FacReceiptDate DESC
    `;
    const params = { facilityId, accYear };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
    } catch (err) {
        console.error("Error executing getWarehouseIndents query:", err);
        throw err;
    }
}

async function getReceiptsByIndent(facilityId, indentId) {
    let query = `
        SELECT 
            r.FacReceiptNo as "receiptNo",
            r.FacReceiptID as "receiptId",
            TO_CHAR(r.FacReceiptDate, 'DD-MM-YYYY') as "receiptDate",
            CASE 
                WHEN r.Status = 'C' THEN 'Completed'
                ELSE 'Incomplete'
            END as "status"
        FROM tbFacilityReceipts r
        WHERE r.IndentID = :indentId
          AND r.FacilityID = :facilityId
        ORDER BY r.FacReceiptDate DESC
    `;
    const params = { facilityId, indentId };
    try {
        const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows || [];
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
        SELECT 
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
                         NVL((SELECT SUM(rfb.ShortQty) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID), 0)
                     )
                 ) <= (SELECT NVL(SUM(ot.ISSUEQTY), 0) FROM tbOutwards ot WHERE ot.indentitemid = ii.indentitemid)
                THEN NVL(b.AbsRQty, 0) * NVL(m1.UNITCOUNT, 1)
                ELSE NVL(b.AbsRQty, 0)
            END as "receiptQty",
            COALESCE(b.STOCKLOCATION, (SELECT MAX(rfb.STOCKLOCATION) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID)) as "stockLocation",
            NVL(rc.locationno, '-') as "stockLocationName",
            NVL(m1.UNITCOUNT, 1) as "packQty",
            CASE WHEN m1.ISEDL = 1 THEN 'EDL' ELSE 'Non-EDL' END as "edlType",
            (SELECT MAX(rfb.BatchNo) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID) as "batchNo", 
            (SELECT TO_CHAR(MAX(rfb.MfgDate), 'DD-MM-YYYY') FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID) as "mfgDate", 
            (SELECT TO_CHAR(MAX(rfb.ExpDate), 'DD-MM-YYYY') FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID) as "expDate", 
            NVL((SELECT SUM(rfb.ShortQty) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID), 0) as "shortQty", 
            ii.indentitemid as "indentItemId",
            NVL(ii.NEEDED, 0) * NVL(m1.UNITCOUNT, 1) as "indentQty",
            (SELECT NVL(SUM(ot.ISSUEQTY), 0) * NVL(m1.UNITCOUNT, 1) FROM tbOutwards ot WHERE ot.indentitemid = ii.indentitemid) as "whIssueQty"
        FROM tbFacilityReceipts a
        INNER JOIN tbIndentItems ii on (ii.IndentID = a.IndentID)
        LEFT OUTER JOIN tbFacilityReceiptItems b on (b.FacReceiptID = a.FacReceiptID and b.IndentItemID = ii.IndentItemID)
        LEFT OUTER JOIN masracks rc on (TO_CHAR(rc.RackID) = COALESCE(b.STOCKLOCATION, (SELECT MAX(rfb.STOCKLOCATION) FROM tbFacilityReceiptBatches rfb WHERE rfb.FacReceiptItemID = b.FacReceiptItemID)))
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

async function saveReceiptItem(facilityId, receiptId, payload) {
    let { facReceiptItemId, indentItemId, itemId, receiptQty, stockLocation, batches } = payload;
    let connection;

    const parsedReceiptId = Number(receiptId);
    const parsedIndentItemId = Number(indentItemId);
    const parsedItemId = Number(itemId);
    const parsedReceiptQty = Number(receiptQty || 0);
    const normalizedStockLocation =
        stockLocation !== undefined && stockLocation !== null && stockLocation !== ''
            ? String(stockLocation)
            : null;
    const validBatches = Array.isArray(batches)
        ? batches.filter((b) => b && b.batchNo && b.mfgDate && b.expDate)
        : [];
    const totalShortQty = validBatches.reduce((sum, b) => sum + Number(b.shortQty || 0), 0);

    try {
        connection = await db.getConnection();
        // tbFacilityReceiptItems currently has no index in Oracle; allow slow segment writes without hitting 60s timeout
        connection.callTimeout = Math.max(connection.callTimeout || 0, 120000);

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
        if (validBatches.length > 0 && facReceiptItemId) {
            const batchQuery = `
                INSERT INTO tbFacilityReceiptBatches
                (FACReceiptItemID, ItemID, BatchNo, StockLocation, MfgDate, ExpDate, AbsRQty, ShortQty, qastatus)
                VALUES
                (:facReceiptItemId, :itemId, :batchNo, :stockLocation,
                 TO_DATE(:mfgDate,'DD/MM/YYYY'), TO_DATE(:expDate,'DD/MM/YYYY'),
                 :absRQty, :shortQty, '1')
            `;
            for (const b of validBatches) {
                await connection.execute(batchQuery, {
                    facReceiptItemId: Number(facReceiptItemId),
                    itemId: parsedItemId,
                    batchNo: b.batchNo,
                    stockLocation: normalizedStockLocation,
                    mfgDate: b.mfgDate,
                    expDate: b.expDate,
                    absRQty: Number(b.issueQty || 0),
                    shortQty: Number(b.shortQty || 0)
                });
            }
        }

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

        // Validation 4: Expiry Date Validation
        result = await connection.execute(
            `SELECT r.EntryDate, rfb.ExpDate 
             FROM tbFacilityReceipts r 
             INNER JOIN tbFacilityReceiptItems ri ON ri.FacReceiptID = r.FacReceiptID
             INNER JOIN tbFacilityReceiptBatches rfb ON rfb.FacReceiptItemID = ri.FacReceiptItemID
             WHERE r.FacReceiptID = :receiptId`,
            { receiptId }
        );
        for (let row of result.rows) {
            const entryDate = row[0];
            const expDate = row[1];
            if (entryDate && expDate && expDate < entryDate) {
                throw new Error("One or more batches are expired.");
            }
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
    getReceiptBatches,
    addBatch,
    completeFacilityReceipt,
    completeReceipt: completeFacilityReceipt,
    createWarehouseReceipt,
    deleteWarehouseReceipt
};
