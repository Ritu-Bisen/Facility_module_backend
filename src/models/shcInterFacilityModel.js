const db = require('../config/db');
const oracledb = require('oracledb');
const shcMariaSyncService = require('../services/shcMariaSyncService');

async function disableParallelDml(connection) {
    await connection.execute('ALTER SESSION DISABLE PARALLEL DML');
}

async function getTransfers(facilityId, accYrSetId, status) {
    let statusClause = '';
    const binds = {
        facilityId: Number(facilityId),
        accYrSetId: Number(accYrSetId)
    };

    const normalizedStatus = String(status || '0').trim();
    if (normalizedStatus === 'I' || normalizedStatus === 'IR' || normalizedStatus === 'Incomplete') {
        statusClause = `AND NVL(a.Status, 'I') = 'I'`;
    } else if (normalizedStatus === 'C' || normalizedStatus === 'CR' || normalizedStatus === 'Completed') {
        statusClause = `AND NVL(a.Status, 'I') = 'C'`;
    }

    const query = `
        SELECT 
            f.facilityname                         AS "facilityname",
            a.fromfacilityid                       AS "fromfacilityid",
            a.DispatchNo                           AS "DispatchNo",
            TO_CHAR(a.DispatchDate, 'DD-MM-YYYY')  AS "DispatchDate",
            a.indentid                             AS "NOCID",
            a.indentNo                             AS "NOCNumber",
            TO_CHAR(a.indentdate, 'DD-MM-YYYY')    AS "NOCDATE",
            CASE a.Status
                WHEN 'A' THEN 'Approved'
                WHEN 'I' THEN 'Incomplete'
                WHEN 'S' THEN 'Sent for Approval'
                WHEN 'C' THEN 'Completed'
                WHEN 'D' THEN 'Deleted'
            END                                    AS "statusR",
            NVL(a.Status, 'I')                     AS "Status",
            c.AccYear                              AS "AccYear",
            a.facilityid                           AS "facilityid",
            a.accyrsetid                           AS "accyrsetid",
            NVL(i.issueid, 0)                      AS "issueid",
            i.ISSUENO                              AS "ISSUENO",
            TO_CHAR(i.ISSUEDATE, 'DD-MM-YYYY')     AS "ISSUEDATE",
            NVL(i.STATUS, 'IN')                    AS "IssueStatus"
        FROM MASFACTRANSFERS a
        INNER JOIN masaccyearsettings c ON a.accyrsetid = c.accyrsetid
        INNER JOIN masfacilities f ON f.facilityid = a.facilityid
        LEFT OUTER JOIN tbfacilityissues i ON i.facindentid = a.indentid
        WHERE 1=1
          AND f.facilitytypeid = 377
          AND a.fromfacilityid = :facilityId
          AND a.accyrsetid = :accYrSetId
          ${statusClause}
        ORDER BY a.indentdate, i.issueid
    `;

    try {
        const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        const rows = result.rows || [];

        const grouped = new Map();
        for (const r of rows) {
            const nocId = r.NOCID ?? r.nocid;
            if (!grouped.has(nocId)) {
                grouped.set(nocId, {
                    facilityname: r.facilityname ?? r.FACILITYNAME,
                    fromfacilityid: r.fromfacilityid ?? r.FROMFACILITYID,
                    DispatchNo: r.DispatchNo ?? r.DISPATCHNO,
                    DispatchDate: r.DispatchDate ?? r.DISPATCHDATE,
                    NOCID: nocId,
                    NOCNumber: r.NOCNumber ?? r.NOCNUMBER,
                    NOCDATE: r.NOCDATE ?? r.nocdate,
                    statusR: r.statusR ?? r.STATUSR,
                    Status: r.Status ?? r.STATUS,
                    AccYear: r.AccYear ?? r.ACCYEAR,
                    facilityid: r.facilityid ?? r.FACILITYID,
                    accyrsetid: r.accyrsetid ?? r.ACCYRSETID,
                    issueid: Number(r.issueid ?? r.ISSUEID ?? 0),
                    ISSUENO: r.ISSUENO ?? r.issueno ?? null,
                    ISSUEDATE: r.ISSUEDATE ?? r.issuedate ?? null,
                    IssueStatus: r.IssueStatus ?? r.ISSUESTATUS ?? null,
                    issues: []
                });
            }

            const issueId = Number(r.issueid ?? r.ISSUEID ?? 0);
            if (issueId > 0) {
                grouped.get(nocId).issues.push({
                    IssueID: issueId,
                    NOCID: nocId,
                    ISSUENO: r.ISSUENO ?? r.issueno ?? '',
                    ISSUEDATE: r.ISSUEDATE ?? r.issuedate ?? '',
                    Status: r.IssueStatus ?? r.ISSUESTATUS ?? 'IN'
                });
            }
        }

        return Array.from(grouped.values());
    } catch (err) {
        console.error("Error executing getTransfers query.", err);
        throw err;
    }
}

async function getHeaderInfo(nocId) {
    const query = `
        SELECT 
            f.FacilityName as "facilityname",
            a.FromFacilityID as "fromfacilityid",
            a.DispatchNo as "DispatchNo",
            TO_CHAR(a.DispatchDate, 'DD-MM-YYYY') as "DispatchDate",
            a.IndentID as "NOCID",
            a.IndentNo as "NOCNumber",
            TO_CHAR(a.IndentDate, 'DD-MM-YYYY') as "NOCDATE",
            CASE a.Status
                WHEN 'A' THEN 'Approved'
                WHEN 'I' THEN 'Incomplete'
                WHEN 'S' THEN 'Sent for Approval'
                WHEN 'C' THEN 'Completed'
                WHEN 'D' THEN 'Deleted'
            END as "statusR",
            NVL(a.Status, 'I') as "Status",
            c.AccYear as "AccYear",
            a.FacilityID as "facilityid",
            a.AccYrSetID as "accyrsetid",
            NVL(a.MTRANSFERID, 0) as "MTRANSFERID"
        FROM MASFACTRANSFERS a 
        INNER JOIN masAccYearSettings c ON a.AccYrSetID = c.AccYrSetID 
        INNER JOIN masFacilities f ON f.FacilityID = a.FacilityID
        WHERE a.IndentID = :nocId
    `;

    try {
        const result = await db.execute(query, { nocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (err) {
        console.error("Error executing getHeaderInfo query.", err);
        throw err;
    }
}

async function getIssueHeaderByNocId(nocId) {
    const query = `
        SELECT 
            IssueID as "IssueID",
            FacilityID as "FacilityID",
            IssueNo as "IssueNo",
            TO_CHAR(IssueDate, 'YYYY-MM-DD') as "IssueDate",
            TOFACILITYID as "TOFACILITYID",
            WRequestBy as "WRequestBy",
            ISSUETYPE as "ISSUETYPE",
            IssueEDL as "IssueEDL",
            FacIndentID as "FacIndentID",
            MISSUEID as "MISSUEID",
            Status as "Status"
        FROM tbFacilityIssues 
        WHERE FacIndentID = :nocId
    `;
    try {
        const result = await db.execute(query, { nocId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (err) {
        console.error("Error executing getIssueHeaderByNocId query.", err);
        throw err;
    }
}

async function generateIssueNo(facilityId) {
    let connection;
    try {
        connection = await db.getConnection();
        
        const facQuery = `SELECT FacilityCode FROM masFacilities WHERE FacilityID = :facilityId`;
        const facResult = await connection.execute(facQuery, { facilityId });
        if (!facResult.rows || facResult.rows.length === 0) {
            throw new Error(`Facility not found for ID: ${facilityId}`);
        }
        const facilityCode = facResult.rows[0][0];

        const yrQuery = `
            SELECT SHAccYear 
            FROM masAccYearSettings 
            WHERE SYSDATE BETWEEN StartDate AND EndDate
        `;
        const yrResult = await connection.execute(yrQuery);
        let shAccYear = '';
        if (yrResult.rows && yrResult.rows.length > 0) {
            shAccYear = yrResult.rows[0][0];
        } else {
            const currentYear = new Date().getFullYear();
            const currentMonth = new Date().getMonth() + 1;
            if (currentMonth >= 4) {
                shAccYear = `${currentYear}-${(currentYear + 1).toString().substring(2)}`;
            } else {
                shAccYear = `${currentYear - 1}-${currentYear.toString().substring(2)}`;
            }
        }

        const issueNoPattern = `${facilityCode}/TR/%/${shAccYear}`;

        const seqQuery = `
            SELECT 
                NVL(MAX(TO_NUMBER(SUBSTR(IssueNo, INSTR(IssueNo, '/TR/') + 4, 5))), 0) + 1
            FROM tbFacilityIssues
            WHERE IssueNo LIKE :issueNoPattern
        `;
        
        const seqResult = await connection.execute(seqQuery, { issueNoPattern });
        let nextSeq = 1;
        if (seqResult.rows && seqResult.rows.length > 0) {
            nextSeq = seqResult.rows[0][0];
        }

        const sequenceStr = nextSeq.toString().padStart(5, '0');
        const generatedNo = `${facilityCode}/TR/${sequenceStr}/${shAccYear}`;
        
        return generatedNo;
    } catch (error) {
        console.error("Error generating issue no:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function saveIssueHeader(data) {
    let connection;
    try {
        connection = await db.getConnection();
        await disableParallelDml(connection);
        let savedIssueId;

        if (data.issueId && Number(data.issueId) > 0) {
            const updateQuery = `
                UPDATE tbFacilityIssues
                SET TOFACILITYID = :toFacilityId,
                    FacilityID = :facilityId,
                    IssueNo = :issueNo,
                    IssueDate = TO_DATE(:issueDate, 'YYYY-MM-DD'),
                    WRequestBy = :requestBy,
                    IssueEDL = 1
                WHERE IssueID = :issueId
            `;
            await connection.execute(updateQuery, {
                toFacilityId: Number(data.toFacilityId),
                facilityId: Number(data.facilityId),
                issueNo: data.issueNo,
                issueDate: data.issueDate,
                requestBy: data.requestBy || '',
                issueId: Number(data.issueId)
            });
            savedIssueId = Number(data.issueId);
        } else {
            const query = `
                INSERT INTO tbFacilityIssues 
                (FacilityID, IssueNo, IssueDate, TOFACILITYID, WRequestBy, ISSUETYPE, IssueEDL, FacIndentID) 
                VALUES (:facilityId, :issueNo, TO_DATE(:issueDate, 'YYYY-MM-DD'), :toFacilityId, :requestBy, 'SP', 1, :facIndentId)
                RETURNING IssueID INTO :newId
            `;
            
            const binds = {
                facilityId: Number(data.facilityId),
                issueNo: data.issueNo,
                issueDate: data.issueDate,
                toFacilityId: Number(data.toFacilityId),
                requestBy: data.requestBy || '',
                facIndentId: Number(data.facIndentId),
                newId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
            };
            
            const result = await connection.execute(query, binds);
            savedIssueId = result.outBinds.newId[0];
        }

        await shcMariaSyncService.syncIssueHeader(connection, savedIssueId);
        await connection.commit();
        return savedIssueId;
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        console.error("Error saving issue header:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function generateDirectIssueNo(data) {
    let connection;
    try {
        connection = await db.getConnection();
        
        const facilityCode = data.facilityId;

        // 2. Get financial year
        const yrQuery = `
            SELECT SHAccYear 
            FROM masAccYearSettings 
            WHERE SYSDATE BETWEEN StartDate AND EndDate
        `;
        const yrResult = await connection.execute(yrQuery);
        let shAccYear = '';
        if (yrResult.rows && yrResult.rows.length > 0) {
            shAccYear = yrResult.rows[0][0];
        } else {
            const currentYear = new Date().getFullYear();
            const currentMonth = new Date().getMonth() + 1;
            if (currentMonth >= 4) {
                shAccYear = `${currentYear}-${(currentYear + 1).toString().substring(2)}`;
            } else {
                shAccYear = `${currentYear - 1}-${currentYear.toString().substring(2)}`;
            }
        }

        // 3. Generate issue no (format: FCODE/SH/XXXXX/YY-YY)
        const issueNoPattern = `${facilityCode}/SH/%/${shAccYear}`;

        const seqQuery = `
            SELECT 
                NVL(MAX(TO_NUMBER(SUBSTR(IssueNo, INSTR(IssueNo, '/SH/') + 4, 5))), 0) + 1
            FROM tbFacilityIssues
            WHERE IssueNo LIKE :issueNoPattern
        `;
        
        const seqResult = await connection.execute(seqQuery, { issueNoPattern });
        let nextSeq = 1;
        if (seqResult.rows && seqResult.rows.length > 0) {
            nextSeq = seqResult.rows[0][0];
        }

        const sequenceStr = nextSeq.toString().padStart(5, '0');
        const generatedNo = `${facilityCode}/SH/${sequenceStr}/${shAccYear}`;
        
        // 4. Insert into tbFacilityIssues
        const query = `
            INSERT INTO tbFacilityIssues 
            (FacilityID, IssueNo, IssueDate, TOFACILITYID, WRequestBy, ISSUETYPE, IssueEDL) 
            VALUES (:facilityId, :issueNo, TO_DATE(:issueDate, 'YYYY-MM-DD'), :toFacilityId, :requestBy, 'SH', 1)
            RETURNING IssueID INTO :newId
        `;
        
        const binds = {
            facilityId: data.facilityId,
            issueNo: generatedNo,
            issueDate: data.issueDate,
            toFacilityId: data.toFacilityId,
            requestBy: data.requestBy || '',
            newId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
        };
        
        const result = await connection.execute(query, binds, { autoCommit: true });
        
        return {
            issueId: result.outBinds.newId[0],
            issueNo: generatedNo
        };
    } catch (error) {
        console.error("Error generating direct issue no:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function getItemsForIndent(nocId, issueId, facilityId) {
    const issueIdFilter = Number(issueId || 0);
    
    const query = `
        SELECT 
            m1.ItemID as "ItemID",
            m1.ItemCode as "ItemCode",
            m1.ItemName as "ItemName",
            NVL(b.APPROVEDQTY, 0) as "requestedqty",
            m1.Strength1 as "Strength",
            m1.Unit as "SKU",
            iss.IssueItemID as "IssueItemID",
            NVL(iss.IssueQty, 0) as "IssueQty",
            NVL(cr.CurStock, 0) as "CurStock",
            NVL(iss.Allotted, 0) as "Allotted"
        FROM vmasItems m1
        INNER JOIN MasFacDemandItems b ON b.itemid = m1.itemid
        INNER JOIN MASFACTRANSFERS a ON a.indentid = b.indentid
        LEFT OUTER JOIN (
            SELECT 
                a.itemid, 
                IssueItemID,
                a.IssueQty,
                a.Allotted,
                a1.facindentid 
            FROM tbFacilityIssueItems a 
            LEFT OUTER JOIN tbFacilityIssues a1 ON a1.IssueID = a.IssueID  
            WHERE a1.issueid = :issueIdFilter
        ) iss ON iss.facindentid = a.indentid AND iss.itemid = m1.itemid
        LEFT OUTER JOIN (
            SELECT 
                i.itemid,  
                SUM(NVL(rb.AbsRqty, 0)) - SUM(NVL(x.issueQty, 0)) as CurStock
            FROM tbFacilityReceiptBatches rb  
            INNER JOIN tbfacilityreceiptitems i ON rb.FACreceiptitemid = i.FACreceiptitemid  
            INNER JOIN tbfacilityreceipts r ON r.FACreceiptid = i.FACreceiptid 
            LEFT OUTER JOIN (
                SELECT  
                    FacilityID,
                    SUM(NVL(a.IssueQty, 0)) issueQty, 
                    a.Inwno   
                FROM tbfacilityoutwards a
                INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid   
                INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid    
                WHERE tb.FacilityID = :facilityId  
                GROUP BY a.Inwno, FacilityID   
            ) x ON x.inwno = rb.inwno AND x.FacilityID = r.FacilityID
            WHERE (rb.ExpDate >= SYSDATE OR NVL(rb.ExpDate, SYSDATE) >= SYSDATE)
              AND r.status = 'C'
              AND r.FacilityID = :facilityId
            GROUP BY i.itemid 
            HAVING (SUM(NVL(rb.AbsRqty, 0)) - SUM(NVL(x.issueQty, 0))) > 0
        ) cr ON cr.ItemID = m1.ItemID
        WHERE a.indentid = :nocId
        ORDER BY iss.IssueItemID
    `;
    
    try {
        const result = await db.execute(query, { nocId: Number(nocId), issueIdFilter, facilityId: Number(facilityId) }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        const items = result.rows || [];

        const batchesByIssueItemId = new Map();
        if (issueIdFilter > 0) {
            const batchesQuery = `
                SELECT
                    tbi.IssueItemID                         AS "IssueItemID",
                    ri.FacReceiptItemID                     AS "FacReceiptItemID",
                    rb.BatchNo                              AS "BatchNo",
                    TO_CHAR(rb.MfgDate, 'DD-MM-YYYY')       AS "MfgDate",
                    TO_CHAR(rb.ExpDate, 'DD-MM-YYYY')       AS "ExpDate",
                    NVL(a.IssueQty, 0)                      AS "IssueQty",
                    rb.Inwno                                AS "Inwno",
                    NVL(mr.locationno, rb.StockLocation)    AS "StockLocation"
                FROM tbfacilityoutwards a
                INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid
                INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid
                INNER JOIN tbFacilityReceiptBatches rb ON rb.inwno = a.inwno AND rb.facreceiptitemid = a.facreceiptitemid
                INNER JOIN tbfacilityreceiptitems ri ON ri.facreceiptitemid = rb.facreceiptitemid
                LEFT OUTER JOIN masracks mr ON TO_CHAR(mr.rackid) = rb.StockLocation
                WHERE tb.FacilityID = :facilityId
                  AND tbi.IssueID = :issueIdFilter
                ORDER BY rb.expdate
            `;
            const batchesResult = await db.execute(
                batchesQuery,
                { facilityId: Number(facilityId), issueIdFilter },
                { outFormat: oracledb.OUT_FORMAT_OBJECT }
            );
            for (const b of (batchesResult.rows || [])) {
                const key = String(b.IssueItemID ?? b.ISSUEITEMID);
                if (!batchesByIssueItemId.has(key)) {
                    batchesByIssueItemId.set(key, []);
                }
                batchesByIssueItemId.get(key).push({
                    FacReceiptItemID: b.FacReceiptItemID ?? b.FACRECEIPTITEMID,
                    BatchNo: b.BatchNo ?? b.BATCHNO,
                    MfgDate: b.MfgDate ?? b.MFGDATE,
                    ExpDate: b.ExpDate ?? b.EXPDATE,
                    IssueQty: Number(b.IssueQty ?? b.ISSUEQTY ?? 0),
                    Inwno: b.Inwno ?? b.INWNO,
                    StockLocation: b.StockLocation ?? b.STOCKLOCATION ?? ''
                });
            }
        }

        return items.map((it) => ({
            ...it,
            batches: it.IssueItemID ? (batchesByIssueItemId.get(String(it.IssueItemID)) || []) : []
        }));
    } catch (err) {
        console.error("Error executing getItemsForIndent query:", err);
        throw err;
    }
}

async function getMultiple(connection, itemId) {
    const query = `
        SELECT Multiple FROM masitems WHERE itemid = :itemId
        UNION
        SELECT Multiple FROM lpmasitems WHERE lpitemid = :itemId
    `;
    const result = await connection.execute(query, { itemId: Number(itemId) });
    if (result.rows && result.rows.length > 0) {
        const row = result.rows[0];
        return Number(Array.isArray(row) ? row[0] : (row.MULTIPLE ?? row.multiple ?? 0)) || 0;
    }
    return 0;
}

async function saveIssueItem(data) {
    let connection;
    try {
        connection = await db.getConnection();
        await disableParallelDml(connection);
        
        const issueQtyNum = Number(data.issueQty || 0);
        const curStockNum = Number(data.curStock || 0);
        if (issueQtyNum <= 0) {
            const err = new Error('Please enter a valid Issue Quantity greater than 0.');
            err.statusCode = 400;
            throw err;
        }
        const multiple = await getMultiple(connection, data.itemId);
        if (multiple > 0 && issueQtyNum % multiple !== 0) {
            const err = new Error(`Enter Quantity Should be Multiple of ${multiple}`);
            err.statusCode = 400;
            throw err;
        }
        if (issueQtyNum > curStockNum) {
            const err = new Error('Allotted Stock should not be Greater Than Current Stock.');
            err.statusCode = 400;
            throw err;
        }

        let issueItemId = data.issueItemId;
        
        if (!issueItemId || issueItemId == '0') {
            const dupRes = await connection.execute(
                'SELECT COUNT(1) FROM tbFacilityIssueItems WHERE IssueID = :issueId AND ItemID = :itemId',
                { issueId: Number(data.issueId), itemId: Number(data.itemId) }
            );
            const dupCount = Number(dupRes.rows?.[0]?.[0] || 0);
            if (dupCount > 0) {
                const err = new Error('Item already exists in this issue.');
                err.statusCode = 400;
                throw err;
            }

            const query = `
                INSERT INTO tbFacilityIssueItems 
                (IssueID, ItemID, CurrentStock, Allotted, IssueQty) 
                VALUES (:issueId, :itemId, :curStock, :allotted, :issueQty)
                RETURNING IssueItemID INTO :newId
            `;
            
            const binds = {
                issueId: Number(data.issueId),
                itemId: Number(data.itemId),
                curStock: curStockNum,
                allotted: Number(data.allotted || 0),
                issueQty: issueQtyNum,
                newId: { type: oracledb.NUMBER, dir: oracledb.BIND_OUT }
            };
            
            const result = await connection.execute(query, binds);
            issueItemId = result.outBinds.newId[0];
        } else {
            const query = `
                UPDATE tbFacilityIssueItems 
                SET IssueID = :issueId, ItemID = :itemId, CurrentStock = :curStock, 
                    Allotted = :allotted, IssueQty = :issueQty 
                WHERE IssueItemID = :issueItemId
            `;
            const binds = {
                issueId: Number(data.issueId),
                itemId: Number(data.itemId),
                curStock: curStockNum,
                allotted: Number(data.allotted || 0),
                issueQty: issueQtyNum,
                issueItemId: Number(issueItemId)
            };
            await connection.execute(query, binds);
        }
        
        await generateOutwards(connection, data.facilityId, data.itemId, issueQtyNum, issueItemId);
        await shcMariaSyncService.syncIssueItem(connection, Number(data.issueId), issueItemId);
        await connection.commit();
        
        return issueItemId;
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        console.error("Error saving issue item:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function generateOutwards(connection, facilityId, itemId, issueQty, issueItemId) {
    // Clear old outwards for this item
    await connection.execute(`DELETE FROM tbFacilityOutwards WHERE IssueItemID = :issueItemId`, { issueItemId });
    
    if (issueQty <= 0) return;
    
    // Find available batches in FEFO order
    const query = `
        SELECT rb.Inwno, rb.FacReceiptItemID, (NVL(rb.AbsRqty, 0) - NVL(x.issueQty, 0)) as AvailQty
        FROM tbFacilityReceiptBatches rb
        INNER JOIN tbfacilityreceiptitems i ON rb.FACreceiptitemid = i.FACreceiptitemid
        INNER JOIN tbfacilityreceipts r ON r.FACreceiptid = i.FACreceiptid
        LEFT OUTER JOIN (
            SELECT a.Inwno, SUM(NVL(a.IssueQty, 0)) as issueQty
            FROM tbfacilityoutwards a
            INNER JOIN tbfacilityissueitems tbi ON tbi.issueitemid = a.issueitemid
            INNER JOIN tbfacilityissues tb ON tb.issueid = tbi.issueid
            WHERE tb.FacilityID = :facilityId
            GROUP BY a.Inwno
        ) x ON x.Inwno = rb.Inwno
        WHERE i.itemid = :itemId
          AND r.FacilityID = :facilityId
          AND r.status = 'C'
          AND rb.qastatus = 1
          AND (rb.Whissueblock = 0 OR rb.Whissueblock IS NULL)
          AND (rb.ExpDate >= SYSDATE OR rb.ExpDate IS NULL)
          AND (NVL(rb.AbsRqty, 0) - NVL(x.issueQty, 0)) > 0
        ORDER BY rb.ExpDate ASC
    `;
    
    const result = await connection.execute(query, { facilityId: Number(facilityId), itemId: Number(itemId) });
    
    let remainingQty = parseFloat(issueQty);
    
    for (const row of result.rows) {
        if (remainingQty <= 0) break;
        
        const inwno = row[0];
        const facReceiptItemId = row[1];
        const availQty = parseFloat(row[2]);
        
        const qtyToIssue = Math.min(availQty, remainingQty);
        
        await connection.execute(`
            INSERT INTO tbFacilityOutwards (IssueItemID, ItemID, Inwno, FacReceiptItemID, IssueQty, Status, Issued)
            VALUES (:issueItemId, :itemId, :inwno, :facReceiptItemId, :qtyToIssue, 'I', 0)
        `, { issueItemId: Number(issueItemId), itemId: Number(itemId), inwno, facReceiptItemId, qtyToIssue });
        
        remainingQty -= qtyToIssue;
    }
}

async function deleteIssueItem(issueItemId) {
    const query1 = `DELETE FROM tbFacilityOutwards WHERE IssueItemID = :issueItemId`;
    const query2 = `DELETE FROM tbFacilityIssueItems WHERE IssueItemID = :issueItemId`;
    
    let connection;
    try {
        connection = await db.getConnection();
        await disableParallelDml(connection);
        const mRes = await connection.execute(
            `SELECT MISSUEITEMID FROM tbFacilityIssueItems WHERE IssueItemID = :issueItemId`,
            { issueItemId: Number(issueItemId) }
        );
        const mIssueItemId = mRes.rows?.[0]?.[0] || null;

        await connection.execute(query1, { issueItemId: Number(issueItemId) });
        await connection.execute(query2, { issueItemId: Number(issueItemId) });
        await shcMariaSyncService.deleteIssueItem(mIssueItemId);
        await connection.commit();
        return true;
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        console.error("Error deleting issue item:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function completeIssue(issueId) {
    let connection;
    try {
        connection = await db.getConnection();
        await disableParallelDml(connection);
        const idNum = Number(issueId);

        const itemsCheck = await connection.execute(
            `SELECT a.IssueItemID, a.IssueQty FROM tbFacilityIssueItems a WHERE a.IssueID = :issueId`,
            { issueId: idNum }
        );
        if (!itemsCheck.rows || itemsCheck.rows.length === 0) {
            const err = new Error('Add atleast one item under items tab. Status cannot be changed.');
            err.statusCode = 400;
            throw err;
        }

        const batchMismatch = await connection.execute(
            `SELECT a.IssueItemID, a.IssueQty, NVL(SUM(tbo.issueqty), 0) AS issqty
             FROM tbFacilityIssueItems a
             LEFT OUTER JOIN tbfacilityoutwards tbo ON tbo.issueitemid = a.issueitemid
             WHERE a.IssueID = :issueId
             GROUP BY a.IssueItemID, a.IssueQty
             HAVING (NVL(a.IssueQty, 0) = 0 OR NVL(a.IssueQty, 0) != NVL(SUM(NVL(tbo.issueqty, 0)), 0))`,
            { issueId: idNum }
        );
        if (batchMismatch.rows && batchMismatch.rows.length > 0) {
            const err = new Error('All items should have atleast one batch with quantity greater than zero. Status cannot be changed.');
            err.statusCode = 400;
            throw err;
        }

        const dateCheck = await connection.execute(
            `SELECT i2.ItemID, m1.ItemName, i1.IssueDate, MAX(r1.FacReceiptDate) AS FacReceiptDate
             FROM tbFacilityIssues i1
             INNER JOIN tbFacilityIssueItems i2 ON i2.IssueID = i1.IssueID
             INNER JOIN tbfacilityoutwards tbo ON tbo.IssueItemID = i2.IssueItemID
             INNER JOIN tbFacilityReceiptItems r2 ON r2.FacReceiptItemID = tbo.FacReceiptItemID
             INNER JOIN tbFacilityReceipts r1 ON r1.FacReceiptID = r2.FacReceiptID
             INNER JOIN vmasitems m1 ON m1.ItemID = i2.ItemID
             WHERE i1.IssueID = :issueId
             GROUP BY i2.ItemID, m1.ItemName, i1.IssueDate
             HAVING TRUNC(i1.IssueDate) < TRUNC(MAX(r1.FacReceiptDate))`,
            { issueId: idNum }
        );
        if (dateCheck.rows && dateCheck.rows.length > 0) {
            const itemName = dateCheck.rows[0][1] || '';
            const err = new Error(`Issue date should be greater than the batch receipt date. Check Item ${itemName}. Status cannot be changed.`);
            err.statusCode = 400;
            throw err;
        }
        
        const q1 = `UPDATE tbFacilityIssues SET Status = 'C', IssuedDate = SYSDATE WHERE IssueID = :issueId`;
        const q2 = `
            UPDATE tbFacilityOutwards SET Status = 'C', Issued = 1 
            WHERE IssueItemID IN (SELECT IssueItemID FROM tbFacilityIssueItems WHERE IssueID = :issueId)
        `;
        const q3 = `UPDATE tbFacilityIssueItems SET Status = 'C', Issued = 1 WHERE IssueID = :issueId`;
        
        // Also update MASFACTRANSFERS status to C
        const q4 = `
            UPDATE MASFACTRANSFERS SET Status = 'C' 
            WHERE IndentID = (SELECT FacIndentID FROM tbFacilityIssues WHERE IssueID = :issueId)
        `;
        
        await connection.execute(q1, { issueId: idNum });
        await connection.execute(q2, { issueId: idNum });
        await connection.execute(q3, { issueId: idNum });
        await connection.execute(q4, { issueId: idNum });
        await shcMariaSyncService.completeIssue(connection, idNum);
        await connection.commit();
        
        return true;
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        console.error("Error completing issue:", error);
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

async function getAllFacilities() {
    const query = `
        SELECT FacilityID as "facilityId", FacilityName as "facilityName"
        FROM masFacilities
        WHERE FacilityTypeID = 377 OR ISACTIVE = 1
        ORDER BY FacilityName ASC
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows || [];
}

async function getAccYears() {
    const query = `
        SELECT 
            ACCYRSETID as "id",
            AccYear as "year"
        FROM masAccYearSettings
        ORDER BY AccYear DESC
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return result.rows || [];
}

async function deleteIssueHeader(issueId) {
    let connection;
    try {
        connection = await db.getConnection();
        await disableParallelDml(connection);
        const idNum = Number(issueId);

        const statusRes = await connection.execute(
            `SELECT NVL(Status, 'IN'), MISSUEID FROM tbFacilityIssues WHERE IssueID = :issueId`,
            { issueId: idNum }
        );
        const status = statusRes.rows?.[0]?.[0];
        const mIssueId = statusRes.rows?.[0]?.[1] || null;
        if (status === 'C') {
            const err = new Error('Completed issue cannot be deleted.');
            err.statusCode = 400;
            throw err;
        }

        await connection.execute(
            `DELETE FROM tbFacilityOutwards WHERE IssueItemID IN (SELECT IssueItemID FROM tbFacilityIssueItems WHERE IssueID = :issueId)`,
            { issueId: idNum }
        );
        await connection.execute(
            `DELETE FROM tbFacilityIssueItems WHERE IssueID = :issueId`,
            { issueId: idNum }
        );
        await connection.execute(
            `DELETE FROM tbFacilityIssues WHERE IssueID = :issueId`,
            { issueId: idNum }
        );
        await shcMariaSyncService.deleteIssueHeader(mIssueId);
        await connection.commit();
        return true;
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch (_) {}
        }
        throw error;
    } finally {
        if (connection) {
            try {
                await connection.close();
            } catch (err) {
                console.error(err);
            }
        }
    }
}

module.exports = {
    getTransfers,
    getHeaderInfo,
    getIssueHeaderByNocId,
    generateIssueNo,
    generateDirectIssueNo,
    saveIssueHeader,
    getItemsForIndent,
    saveIssueItem,
    deleteIssueItem,
    deleteIssueHeader,
    completeIssue,
    getAllFacilities,
    getAccYears
};
