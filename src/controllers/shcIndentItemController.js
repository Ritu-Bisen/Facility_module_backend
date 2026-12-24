const db = require('../config/db');
const oracledb = require('oracledb');
const https = require('https');

const AAMAPIMR_BASE_URL = 'https://dpdmis.in/AAMAPIMR/api/Receipt';

function fetchExternalJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false, timeout: 15000 }, (resp) => {
      let body = '';
      resp.on('data', (chunk) => {
        body += chunk;
      });
      resp.on('end', () => {
        if (resp.statusCode < 200 || resp.statusCode >= 300) {
          return reject(new Error(`External API returned status ${resp.statusCode}`));
        }
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch (parseErr) {
          reject(new Error(`Invalid JSON from external API: ${parseErr.message}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('External API request timed out'));
    });
    req.on('error', (err) => reject(err));
  });
}

function extractApiRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.value)) return payload.value;
  return [];
}

function extractFacilityIdFromRequestNo(nocNumber, fallbackFacilityId) {
  const prefix = String(nocNumber || '').split('/')[0].trim();
  if (/^\d+$/.test(prefix)) return prefix;
  return fallbackFacilityId ? String(fallbackFacilityId) : '';
}

function isIncompleteReceiptStatus(rstatus) {
  const s = String(rstatus ?? '').trim().toUpperCase();
  return s === 'I' || s === 'IN';
}

function getDeliveryDateValue(delivery) {
  if (!delivery) return '';
  return String(
    delivery.dropdatetime || delivery.dropdatE1 || delivery.dropdate || ''
  ).trim();
}

async function fetchWhReceiptAndDeliveryData(facilityId, status = 'I') {
  const receiptUrl = `${AAMAPIMR_BASE_URL}/getReceiptMasterFromWH?faclityId=${encodeURIComponent(facilityId)}&status=${encodeURIComponent(status)}`;
  const receiptPayload = await fetchExternalJson(receiptUrl);
  const allReceiptMasters = extractApiRows(receiptPayload);
  const receiptMasters = allReceiptMasters.filter((row) =>
    isIncompleteReceiptStatus(row.rstatus ?? row.RSTATUS)
  );

  const indentIds = Array.from(
    new Set(
      receiptMasters
        .map((row) => row.indentid ?? row.INDENTID)
        .filter((id) => id !== null && id !== undefined && String(id).trim() !== '')
        .map((id) => String(id).trim())
    )
  );

  const deliveryResults = await Promise.allSettled(
    indentIds.map(async (indentId) => {
      const deliveryUrl = `${AAMAPIMR_BASE_URL}/getDeliveryStatus?INDENTID=${encodeURIComponent(indentId)}`;
      const deliveryPayload = await fetchExternalJson(deliveryUrl);
      return extractApiRows(deliveryPayload).map((row) => ({
        ...row,
        indentid: row.indentid ?? indentId
      }));
    })
  );

  const deliveryStatuses = [];
  const deliveryErrors = [];

  deliveryResults.forEach((result, idx) => {
    if (result.status === 'fulfilled') {
      deliveryStatuses.push(...result.value);
    } else {
      deliveryErrors.push({
        indentId: indentIds[idx],
        message: result.reason?.message || 'Failed to fetch delivery status'
      });
    }
  });

  return { receiptMasters, deliveryStatuses, deliveryErrors };
}

exports.getIndentHeader = async (req, res) => {
  try {
    const { nocId } = req.params;

    const query = `
      SELECT
          a.NOCID,
          a.NOCNUMBER,
          TO_CHAR(a.NOCDATE,'DD-MM-YYYY') AS NOCDATE,
          f.FACILITYID,
          f.FACILITYNAME,
          d.DISTRICTNAME,
          p.PROGRAM,
          a.MNOCID,
          a.STATUS,
          a.ISPFACAPPROVAL
      FROM MASCGMSCNOC a
      INNER JOIN MASFACILITIES f
          ON f.FACILITYID = a.FACILITYID
      LEFT JOIN MASDISTRICTS d
          ON d.DISTRICTID = f.DISTRICTID
      LEFT JOIN MASPROGRAM p
          ON p.PROGRAMID = a.PROGRAMID
      WHERE a.NOCID = :nocId
      AND NVL(a.ISPFACAPPROVAL,'N') IN ('N','Y')
    `;

    const binds = { nocId: Number(nocId) };
    const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'NOC Header not found' });
    }

    return res.status(200).json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Error fetching NOC header:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getIndentItems = async (req, res) => {
  try {
    const { nocId } = req.params;

    const query = `
      SELECT
          i.SR,
          i.ITEMID,
          i.REQUESTEDQTY,
          NVL(i.BOOKEDQTY,i.REQUESTEDQTY) AS APPROVEDQTY,
          m.ITEMCODE,
          m.ITEMNAME,
          m.STRENGTH1,
          m.UNIT,
          m.UNITCOUNT,
          CASE
            WHEN NVL(i.ISPAPPROVED,'N')='Y'
            THEN 'Yes'
            ELSE 'No'
          END APRSTATUS,
          (SELECT ITEMTYPENAME FROM MASITEMTYPES WHERE ITEMTYPEID = m.ITEMTYPEID) AS ITEMTYPE
      FROM MASCGMSCNOCITEMS i
      INNER JOIN MASITEMS m
          ON m.ITEMID = i.ITEMID
      WHERE i.NOCID = :nocId
      ORDER BY i.SR
    `;

    const binds = { nocId: Number(nocId) };
    const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });

    return res.status(200).json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Error fetching NOC items:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.approveItem = async (req, res) => {
  try {
    const { sr, nocId, itemId, approvedQty } = req.body;

    const query = `
      UPDATE MASCGMSCNOCITEMS
      SET BOOKEDQTY = :approvedQty,
          ISPAPPROVED = 'Y'
      WHERE SR = :sr
    `;

    const binds = {
      approvedQty: Number(approvedQty),
      sr: Number(sr)
    };

    await db.execute(query, binds, { autoCommit: true });

    return res.status(200).json({ success: true, message: 'Item approved successfully' });
  } catch (error) {
    console.error('Error approving item:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.completeIndent = async (req, res) => {
  try {
    const { nocId } = req.params;

    const headerResult = await db.execute(
      `
        SELECT a.NOCNUMBER, a.FACILITYID, f.FACILITYNAME
        FROM MASCGMSCNOC a
        LEFT JOIN MASFACILITIES f ON f.FACILITYID = a.FACILITYID
        WHERE a.NOCID = :nocId
      `,
      { nocId: Number(nocId) },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const headerRow = headerResult.rows?.[0];
    const reqFacilityId = extractFacilityIdFromRequestNo(
      headerRow?.NOCNUMBER,
      headerRow?.FACILITYID
    );
    const facilityName = headerRow?.FACILITYNAME || 'this facility';

    if (reqFacilityId) {
      try {
        const { receiptMasters, deliveryStatuses } = await fetchWhReceiptAndDeliveryData(reqFacilityId, 'I');
        const deliveryByIndent = new Map();
        deliveryStatuses.forEach((d) => {
          const key = String(d?.indentid ?? '').trim();
          if (!key) return;
          if (!deliveryByIndent.has(key)) {
            deliveryByIndent.set(key, []);
          }
          deliveryByIndent.get(key).push(d);
        });

        const unreceivedDeliveries = [];
        receiptMasters.forEach((master) => {
          if (!isIncompleteReceiptStatus(master.rstatus ?? master.RSTATUS)) return;
          const key = String(master.indentid ?? master.INDENTID ?? '').trim();
          const matches = key ? deliveryByIndent.get(key) || [] : [];
          matches.forEach((delivery) => {
            const dropDt = getDeliveryDateValue(delivery);
            if (dropDt) {
              unreceivedDeliveries.push({
                indentId: key,
                issueVoucher: master.whissueno || delivery.issuevoucher || '',
                dropDateTime: dropDt,
                rstatus: master.rstatus ?? master.RSTATUS ?? ''
              });
            }
          });
        });

        if (unreceivedDeliveries.length > 0) {
          return res.status(400).json({
            success: false,
            code: 'PENDING_DELIVERY_RECEIPT',
            message: `The warehouse has already delivered the items to Facility ${facilityName}. Please receive the pending delivery first. After receiving the items, the new indent can be approved.`,
            pendingIssues: unreceivedDeliveries
          });
        }
      } catch (extErr) {
        console.warn('Warning checking external delivery status during completeIndent:', extErr.message);
      }
    }

    const validationQuery = `
      SELECT COUNT(*) AS TOTAL_ITEMS,
             SUM(CASE WHEN NVL(ISPAPPROVED,'N')='Y' THEN 1 ELSE 0 END) AS APPROVED_ITEMS
      FROM MASCGMSCNOCITEMS
      WHERE NOCID = :nocId
    `;
    const vBinds = { nocId: Number(nocId) };
    const vResult = await db.execute(validationQuery, vBinds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    
    if (vResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'No items found for this NOC' });
    }

    const { TOTAL_ITEMS, APPROVED_ITEMS } = vResult.rows[0];

    if (TOTAL_ITEMS !== APPROVED_ITEMS) {
      return res.status(400).json({
        success: false,
        message: 'All items must be approved before completion.'
      });
    }

    const updateQuery = `
      UPDATE MASCGMSCNOC
      SET STATUS='C',
          ISPFACAPPROVAL='Y',
          ISPFACAPPROVALDT=SYSDATE
      WHERE NOCID=:nocId
    `;
    const updateBinds = { nocId: Number(nocId) };
    await db.execute(updateQuery, updateBinds, { autoCommit: true });

    return res.status(200).json({ success: true, message: 'NOC completed successfully' });
  } catch (error) {
    console.error('Error completing NOC:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getWhReceiptAndDeliveryStatus = async (req, res) => {
  try {
    const facilityId = String(req.query.facilityId || '').trim();
    const status = String(req.query.status || 'I').trim();

    if (!facilityId) {
      return res.status(400).json({ success: false, message: 'facilityId is required' });
    }

    const { receiptMasters, deliveryStatuses, deliveryErrors } =
      await fetchWhReceiptAndDeliveryData(facilityId, status);

    return res.status(200).json({
      success: true,
      facilityId,
      status,
      receiptMasters,
      deliveryStatuses,
      deliveryErrors
    });
  } catch (error) {
    console.error('Error fetching WH receipt & delivery status:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch warehouse receipt and delivery status'
    });
  }
};
