const oracledb = require('oracledb');
const mariadb = require('../config/mariadb');

function pick(row, ...keys) {
  if (!row) return undefined;
  for (const k of keys) {
    if (row[k] !== undefined) return row[k];
  }
  return undefined;
}

async function fetchOracleIssueHeader(oracleConn, issueId) {
  const res = await oracleConn.execute(
    `SELECT
        i.IssueID,
        i.FacilityID,
        i.IssueNo,
        TO_CHAR(i.IssueDate, 'YYYY-MM-DD') AS IssueDate,
        i.TOFACILITYID,
        i.WRequestBy,
        NVL(i.IssueType, 'SP') AS IssueType,
        NVL(TO_CHAR(i.IssueEDL), '1') AS IssueEDL,
        i.FacIndentID,
        i.MISSUEID,
        NVL(i.Status, 'IN') AS Status,
        m.MTRANSFERID
     FROM tbFacilityIssues i
     LEFT JOIN MASFACTRANSFERS m ON m.IndentID = i.FacIndentID
     WHERE i.IssueID = :issueId`,
    { issueId: Number(issueId) },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  return res.rows && res.rows.length > 0 ? res.rows[0] : null;
}

async function ensureMariaIssueHeader(oracleConn, mariaConn, issueId) {
  const hdr = await fetchOracleIssueHeader(oracleConn, issueId);
  if (!hdr) return { mIssueId: null, mTransferId: null };

  const oIssueId = Number(pick(hdr, 'ISSUEID', 'IssueID', 'issueid'));
  const facilityId = Number(pick(hdr, 'FACILITYID', 'FacilityID', 'facilityid'));
  const issueNo = pick(hdr, 'ISSUENO', 'IssueNo', 'issueno');
  const issueDate = pick(hdr, 'ISSUEDATE', 'IssueDate', 'issuedate');
  const toFacilityId = Number(pick(hdr, 'TOFACILITYID', 'ToFacilityID', 'tofacilityid'));
  const requestBy = pick(hdr, 'WREQUESTBY', 'WRequestBy', 'wrequestby') || '';
  const issueType = pick(hdr, 'ISSUETYPE', 'IssueType', 'issuetype') || 'SP';
  const issueEdl = String(pick(hdr, 'ISSUEEDL', 'IssueEDL', 'issueedl') ?? '1');
  const rawMTransferId = pick(hdr, 'MTRANSFERID', 'mtransferid');
  const mTransferId = rawMTransferId ? Number(rawMTransferId) : null;
  let mIssueId = pick(hdr, 'MISSUEID', 'mIssueId', 'missueid');
  mIssueId = mIssueId ? Number(mIssueId) : null;

  if (!mIssueId) {
    const [existing] = await mariaConn.query(
      `SELECT ISSUEID FROM tbfacilityissues WHERE OISSUEID = ? LIMIT 1`,
      [oIssueId]
    );
    if (existing.length > 0) {
      mIssueId = Number(existing[0].ISSUEID);
    }
  }

  if (mIssueId) {
    await mariaConn.query(
      `UPDATE tbfacilityissues
       SET FACILITYID = ?,
           ISSUENO = ?,
           ISSUEDATE = ?,
           WREQUESTBY = ?,
           TOFACILITYID = ?,
           ISSUEEDL = ?,
           FACINDENTID = COALESCE(?, FACINDENTID),
           OISSUEID = ?
       WHERE ISSUEID = ?`,
      [facilityId, issueNo, issueDate, requestBy, toFacilityId, issueEdl, mTransferId, oIssueId, mIssueId]
    );
  } else {
    const [ins] = await mariaConn.query(
      `INSERT INTO tbfacilityissues
        (FACILITYID, ISSUENO, ISSUEDATE, ISSUETYPE, WREQUESTBY, STATUS, TOFACILITYID, ISSUEEDL, FACINDENTID, OISSUEID)
       VALUES (?, ?, ?, ?, ?, 'IN', ?, ?, ?, ?)`,
      [facilityId, issueNo, issueDate, issueType, requestBy, toFacilityId, issueEdl, mTransferId, oIssueId]
    );
    mIssueId = Number(ins.insertId);
  }

  if (mIssueId && Number(pick(hdr, 'MISSUEID', 'missueid') || 0) !== mIssueId) {
    await oracleConn.execute(
      `UPDATE tbFacilityIssues SET MISSUEID = :mIssueId WHERE IssueID = :issueId`,
      { mIssueId, issueId: oIssueId }
    );
  }

  return { mIssueId, mTransferId };
}

async function syncMariaIssueItemAndOutwards(oracleConn, mariaConn, issueItemId, mIssueId) {
  const itemRes = await oracleConn.execute(
    `SELECT IssueItemID, IssueID, ItemID, CurrentStock, Allotted, IssueQty, MISSUEITEMID
     FROM tbFacilityIssueItems
     WHERE IssueItemID = :issueItemId`,
    { issueItemId: Number(issueItemId) },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );
  if (!itemRes.rows || itemRes.rows.length === 0) return null;

  const row = itemRes.rows[0];
  const oIssueItemId = Number(pick(row, 'ISSUEITEMID', 'IssueItemID', 'issueitemid'));
  const itemId = Number(pick(row, 'ITEMID', 'ItemID', 'itemid'));
  const currentStock = Number(pick(row, 'CURRENTSTOCK', 'CurrentStock', 'currentstock') || 0);
  const allotted = Number(pick(row, 'ALLOTTED', 'Allotted', 'allotted') || 0);
  const issueQty = Number(pick(row, 'ISSUEQTY', 'IssueQty', 'issueqty') || 0);
  let mIssueItemId = pick(row, 'MISSUEITEMID', 'missueitemid');
  mIssueItemId = mIssueItemId ? Number(mIssueItemId) : null;

  if (!mIssueItemId) {
    const [existing] = await mariaConn.query(
      `SELECT ISSUEITEMID FROM tbfacilityissueitems WHERE OISSUEITEMID = ? LIMIT 1`,
      [oIssueItemId]
    );
    if (existing.length > 0) {
      mIssueItemId = Number(existing[0].ISSUEITEMID);
    }
  }

  if (mIssueItemId) {
    await mariaConn.query(
      `UPDATE tbfacilityissueitems
       SET ISSUEID = ?, ITEMID = ?, CURRENTSTOCK = ?, ALLOTTED = ?, ISSUEQTY = ?, OISSUEITEMID = ?
       WHERE ISSUEITEMID = ?`,
      [mIssueId, itemId, currentStock, allotted, issueQty, oIssueItemId, mIssueItemId]
    );
  } else {
    const [ins] = await mariaConn.query(
      `INSERT INTO tbfacilityissueitems
        (ISSUEID, ITEMID, CURRENTSTOCK, ALLOTTED, ISSUEQTY, OISSUEITEMID)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [mIssueId, itemId, currentStock, allotted, issueQty, oIssueItemId]
    );
    mIssueItemId = Number(ins.insertId);
  }

  if (mIssueItemId && Number(pick(row, 'MISSUEITEMID', 'missueitemid') || 0) !== mIssueItemId) {
    await oracleConn.execute(
      `UPDATE tbFacilityIssueItems SET MISSUEITEMID = :mIssueItemId WHERE IssueItemID = :issueItemId`,
      { mIssueItemId, issueItemId: oIssueItemId }
    );
  }

  // Sync outward batch rows
  const outRes = await oracleConn.execute(
    `SELECT
        o.ItemID,
        o.FacReceiptItemID,
        o.IssueQty,
        NVL(o.Issued, 0) AS Issued,
        o.Status,
        o.Inwno,
        rb.WhInwno,
        rb.BatchNo,
        TO_CHAR(rb.MfgDate, 'YYYY-MM-DD') AS MfgDate,
        TO_CHAR(rb.ExpDate, 'YYYY-MM-DD') AS ExpDate,
        rb.QAStatus,
        rb.Whissueblock,
        rb.PonoID
     FROM tbFacilityOutwards o
     LEFT JOIN tbFacilityReceiptBatches rb
       ON rb.Inwno = o.Inwno AND rb.FacReceiptItemID = o.FacReceiptItemID
     WHERE o.IssueItemID = :issueItemId`,
    { issueItemId: oIssueItemId },
    { outFormat: oracledb.OUT_FORMAT_OBJECT }
  );

  await mariaConn.query(`DELETE FROM tbfacilityoutwards WHERE ISSUEITEMID = ?`, [mIssueItemId]);

  for (const out of outRes.rows || []) {
    await mariaConn.query(
      `INSERT INTO tbfacilityoutwards
        (ISSUEITEMID, ITEMID, FACRECEIPTITEMID, ISSUEQTY, ISSUED, STATUS, INWNO, WHINWNO, BATCHNO, MFGDATE, EXPDATE, QASTATUS, WHISSUEBLOCK, PONOID)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        mIssueItemId,
        Number(pick(out, 'ITEMID', 'ItemID', 'itemid')),
        pick(out, 'FACRECEIPTITEMID', 'FacReceiptItemID', 'facreceiptitemid') ?? null,
        Number(pick(out, 'ISSUEQTY', 'IssueQty', 'issueqty') || 0),
        Number(pick(out, 'ISSUED', 'Issued', 'issued') || 0),
        pick(out, 'STATUS', 'Status', 'status') ?? null,
        pick(out, 'INWNO', 'Inwno', 'inwno') ?? null,
        pick(out, 'WHINWNO', 'WhInwno', 'whinwno') ?? null,
        pick(out, 'BATCHNO', 'BatchNo', 'batchno') ?? null,
        pick(out, 'MFGDATE', 'MfgDate', 'mfgdate') ?? null,
        pick(out, 'EXPDATE', 'ExpDate', 'expdate') ?? null,
        pick(out, 'QASTATUS', 'QAStatus', 'qastatus') ?? null,
        String(pick(out, 'WHISSUEBLOCK', 'Whissueblock', 'whissueblock') ?? '0'),
        pick(out, 'PONOID', 'PonoID', 'ponoid') ?? null
      ]
    );
  }

  return mIssueItemId;
}

async function withMariaTransaction(fn) {
  if (!mariadb.isConfigured()) return null;
  let mariaConn;
  try {
    mariaConn = await mariadb.getConnection();
    await mariaConn.beginTransaction();
    const res = await fn(mariaConn);
    await mariaConn.commit();
    return res;
  } catch (err) {
    if (mariaConn) {
      try { await mariaConn.rollback(); } catch (_) {}
    }
    throw err;
  } finally {
    if (mariaConn) {
      mariaConn.release();
    }
  }
}

async function syncIssueHeader(oracleConn, issueId) {
  return withMariaTransaction((mariaConn) => ensureMariaIssueHeader(oracleConn, mariaConn, issueId));
}

async function syncIssueItem(oracleConn, issueId, issueItemId) {
  return withMariaTransaction(async (mariaConn) => {
    const { mIssueId } = await ensureMariaIssueHeader(oracleConn, mariaConn, issueId);
    if (!mIssueId) return null;
    return syncMariaIssueItemAndOutwards(oracleConn, mariaConn, issueItemId, mIssueId);
  });
}

async function deleteIssueItem(mIssueItemId) {
  if (!mIssueItemId) return;
  return withMariaTransaction(async (mariaConn) => {
    await mariaConn.query(`DELETE FROM tbfacilityoutwards WHERE ISSUEITEMID = ?`, [Number(mIssueItemId)]);
    await mariaConn.query(`DELETE FROM tbfacilityissueitems WHERE ISSUEITEMID = ?`, [Number(mIssueItemId)]);
  });
}

async function deleteIssueHeader(mIssueId) {
  if (!mIssueId) return;
  const idNum = Number(mIssueId);
  return withMariaTransaction(async (mariaConn) => {
    await mariaConn.query(
      `DELETE FROM tbfacilityoutwards WHERE ISSUEITEMID IN (SELECT ISSUEITEMID FROM tbfacilityissueitems WHERE ISSUEID = ?)`,
      [idNum]
    );
    await mariaConn.query(`DELETE FROM tbfacilityissueitems WHERE ISSUEID = ?`, [idNum]);
    await mariaConn.query(`DELETE FROM tbfacilityissues WHERE ISSUEID = ?`, [idNum]);
  });
}

async function completeIssue(oracleConn, issueId) {
  return withMariaTransaction(async (mariaConn) => {
    const { mIssueId, mTransferId } = await ensureMariaIssueHeader(oracleConn, mariaConn, issueId);
    if (!mIssueId) return null;

    const itemsRes = await oracleConn.execute(
      `SELECT IssueItemID FROM tbFacilityIssueItems WHERE IssueID = :issueId`,
      { issueId: Number(issueId) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    for (const r of itemsRes.rows || []) {
      const itemRowId = pick(r, 'ISSUEITEMID', 'IssueItemID', 'issueitemid');
      if (itemRowId) {
        await syncMariaIssueItemAndOutwards(oracleConn, mariaConn, itemRowId, mIssueId);
      }
    }

    await mariaConn.query(
      `UPDATE tbfacilityissues SET STATUS = 'C', ISSUEDDATE = CURDATE() WHERE ISSUEID = ?`,
      [mIssueId]
    );
    await mariaConn.query(
      `UPDATE tbfacilityoutwards
       SET STATUS = 'C', ISSUED = 1
       WHERE ISSUEITEMID IN (SELECT ISSUEITEMID FROM tbfacilityissueitems WHERE ISSUEID = ?)`,
      [mIssueId]
    );
    await mariaConn.query(
      `UPDATE tbfacilityissueitems SET STATUS = 'C', ISSUED = 1 WHERE ISSUEID = ?`,
      [mIssueId]
    );
    if (mTransferId) {
      await mariaConn.query(
        `UPDATE masfactransfers SET STATUS = 'C' WHERE INDENTID = ?`,
        [mTransferId]
      );
    }

    return { mIssueId, mTransferId };
  });
}

module.exports = {
  syncIssueHeader,
  syncIssueItem,
  deleteIssueItem,
  deleteIssueHeader,
  completeIssue
};
