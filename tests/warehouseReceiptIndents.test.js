const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const warehouseReceiptModel = require('../src/models/warehouseReceiptModel');

describe('Warehouse Receipt Table Data Fetching (mirrors live WarehouseRectReturnsFAC.aspx.cs)', () => {
  it('getWarehouseIndents mirrors live PopulateWHIndents + PopulateReceipts with DESC ordering and WHStatus check', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (sql.includes('mascgmscnoc nf')) {
        return {
          rows: [
            {
              warehouseId: 3,
              warehouse: 'Rajnandgaon',
              indentId: 103,
              whIssueNo: '03/NO/A/26-27/00778',
              whIssueDate: '18-05-2026',
              rawWhIssueDate: new Date('2026-05-18'),
              indentNo: '23562/NC00011/26-27',
              indentDate: '15-05-2026',
              facilityId: 23562,
              issueQty: 100,
              absRQty: 100,
              remain: 0,
              indentReceiptStatus: 'Received',
              whStatus: 'C',
              dropDate1: null,
              deliveryDate: null,
              dropDateTime: null,
              daysSinceDelivery: 0
            },
            {
              warehouseId: 3,
              warehouse: 'Rajnandgaon',
              indentId: 102,
              whIssueNo: '03/NO/A/26-27/00729',
              whIssueDate: '15-05-2026',
              rawWhIssueDate: new Date('2026-05-15'),
              indentNo: '23562/NC00010/26-27',
              indentDate: '15-05-2026',
              facilityId: 23562,
              issueQty: 100,
              absRQty: 0,
              remain: 100,
              indentReceiptStatus: 'Yet to be Received',
              whStatus: 'I',
              dropDate1: null,
              deliveryDate: null,
              dropDateTime: null,
              daysSinceDelivery: 0
            },
            {
              warehouseId: 3,
              warehouse: 'Rajnandgaon',
              indentId: 101,
              whIssueNo: '03/NO/A/26-27/00029',
              whIssueDate: '02-04-2026',
              rawWhIssueDate: new Date('2026-04-02'),
              indentNo: '23562/NC00001/26-27',
              indentDate: '01-04-2026',
              facilityId: 23562,
              issueQty: 100,
              absRQty: 0,
              remain: 100,
              indentReceiptStatus: 'Yet to be Received',
              whStatus: 'C',
              dropDate1: new Date('2026-04-05'),
              deliveryDate: '05-04-2026',
              dropDateTime: '05-04-26 10:00:00',
              daysSinceDelivery: 5
            }
          ]
        };
      }
      if (sql.includes('INNER JOIN tbFacilityReceipts a1')) {
        return {
          rows: [
            {
              indentId: 102,
              receiptId: 502,
              receiptNo: 'CG00067/NO/00016/26-27',
              receiptDate: '22-05-2026',
              rawStatus: 'C',
              status: 'Completed'
            },
            {
              indentId: 103,
              receiptId: 501,
              receiptNo: 'CG00067/NO/00012/26-27',
              receiptDate: '21-05-2026',
              rawStatus: 'C',
              status: 'Completed'
            }
          ]
        };
      }
      return { rows: [] };
    };

    try {
      const result = await warehouseReceiptModel.getWarehouseIndents('23562', '547');
      assert.equal(calls.length, 2);

      const indentsSql = calls[0].sql;
      assert.match(indentsSql, /WITH target_indents AS/i);
      assert.match(indentsSql, /INNER JOIN tbOutwards e3 ON \(e3\.IndentItemId = e2\.IndentItemId\)/i);
      assert.match(indentsSql, /e3\.IssueQty > 0/i);
      assert.match(indentsSql, /e1\.FacilityID = :facilityId/i);
      assert.match(indentsSql, /e1\.Status NOT IN \('IN', 'D'\)/i);
      assert.match(indentsSql, /e1\.IndentDate >= TRUNC\(yr\.StartDate\) AND e1\.IndentDate < TRUNC\(yr\.EndDate\) \+ 1/i);
      assert.match(indentsSql, /INNER JOIN mascgmscnoc nf\s+ON \(nf\.FacilityID = e1\.FacilityID AND nf\.nocid = e1\.nocid\)/i);
      assert.match(indentsSql, /nf\.nocnumber IS NOT NULL/i);
      assert.match(indentsSql, /ORDER BY ti\.IndentDate DESC/i);
      assert.equal(calls[0].binds.facilityId, 23562);
      assert.equal(calls[0].binds.accYear, 547);

      const receiptsSql = calls[1].sql;
      assert.match(receiptsSql, /ORDER BY a1\.FacReceiptNo DESC, a1\.FacReceiptDate DESC/i);

      assert.equal(result.length, 3);

      // Sorted with no receiptNo first, then receiptNo DESC: null (indent 101) -> 00016 (indent 102) -> 00012 (indent 103)
      assert.equal(result[0].slNo, 1);
      assert.equal(result[0].indentId, 101);
      assert.equal(result[0].receiptNo, null);
      assert.equal(result[0].indentReceiptStatus, 'Yet to be Received');
      assert.equal(result[0].receipts.length, 0);
      assert.equal(result[0].canCreateReceipt, true);
      assert.equal(result[0].noOfDaysSinceDeliveredNotReceived, 5);

      assert.equal(result[1].slNo, 2);
      assert.equal(result[1].indentId, 102);
      assert.equal(result[1].receiptNo, 'CG00067/NO/00016/26-27');
      assert.equal(result[1].canCreateReceipt, false);

      assert.equal(result[2].slNo, 3);
      assert.equal(result[2].indentId, 103);
      assert.equal(result[2].receiptNo, 'CG00067/NO/00012/26-27');
      assert.equal(result[2].indentReceiptStatus, 'Received');
      assert.equal(result[2].receipts.length, 1);
      assert.equal(result[2].canCreateReceipt, false);
      assert.equal(result[2].receiptStatus, 'Completed');
    } finally {
      db.execute = origExecute;
    }
  });

  it('getWarehouseIndents runs indents and receipts queries in parallel and resolves current year', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (sql.includes('FROM masAccYearSettings')) {
        return { rows: [{ id: 547 }] };
      }
      return { rows: [] };
    };

    try {
      const result = await warehouseReceiptModel.getWarehouseIndents(23562, 'current');
      assert.equal(calls.length, 3); // 1 year lookup + 2 parallel queries
      assert.equal(calls[1].binds.accYear, 547);
      assert.equal(calls[2].binds.accYear, 547);
      assert.deepEqual(result, []);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getReceiptsByIndent mirrors PopulateReceipts query and ordering', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          { receiptId: 11, receiptNo: 'R-001', receiptDate: '01-05-2026', rawStatus: 'I', status: 'Incomplete' },
          { receiptId: 12, receiptNo: 'R-002', receiptDate: '02-05-2026', rawStatus: 'C', status: 'Completed' }
        ]
      };
    };

    try {
      const rows = await warehouseReceiptModel.getReceiptsByIndent(23562, 101);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM tbIndents a\s+INNER JOIN tbFacilityReceipts a1 ON \(a1\.IndentID = a\.IndentID\)/i);
      assert.match(calls[0].sql, /WHERE a1\.IndentID = :indentId\s+AND a1\.FacilityID = :facilityId/i);
      assert.match(calls[0].sql, /ORDER BY a1\.FacReceiptNo DESC, a1\.FacReceiptDate DESC/i);
      assert.equal(rows[0].slNo, 1);
      assert.equal(rows[1].slNo, 2);
    } finally {
      db.execute = origExecute;
    }
  });

  it('createWarehouseReceipt requires receiptDate >= deliveryDate when deliveryDate is present', async () => {
    const origGetConnection = db.getConnection;
    const executed = [];
    db.getConnection = async () => ({
      async execute(sql, binds) {
        executed.push({ sql, binds });
        if (sql.includes('FROM tbFacilityReceipts')) {
          return { rows: [] };
        }
        if (sql.includes('TBINDENTTRAVALE')) {
          return {
            rows: [{
              whIssueYmd: '2026-05-07',
              whIssueDate: '07-05-2026',
              deliveryYmd: '2026-05-08',
              deliveryDate: '08-05-2026'
            }]
          };
        }
        if (sql.includes('FROM masFacilities')) {
          return { rows: [{ FACILITYCODE: '01109' }] };
        }
        if (sql.includes('FROM masAccYearSettings')) {
          return { rows: [{ SHACCYEAR: '26-27' }] };
        }
        if (sql.includes('NEXTSEQ')) {
          return { rows: [{ NEXTSEQ: '00001' }] };
        }
        if (sql.includes('INSERT INTO tbFacilityReceipts')) {
          return { outBinds: { outId: [999] } };
        }
        return { rows: [] };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      await assert.rejects(
        () => warehouseReceiptModel.createWarehouseReceipt(1, 101, '2026-05-07'),
        (err) => err.statusCode === 400 && /Delivery Date \(08-05-2026\)/.test(err.message)
      );

      const okRes = await warehouseReceiptModel.createWarehouseReceipt(1, 101, '2026-05-08');
      assert.equal(okRes.success, true);
      assert.equal(okRes.data.receiptId, 999);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('createWarehouseReceipt requires receiptDate >= whIssueDate when deliveryDate is absent', async () => {
    const origGetConnection = db.getConnection;
    db.getConnection = async () => ({
      async execute(sql) {
        if (sql.includes('FROM tbFacilityReceipts')) {
          return { rows: [] };
        }
        if (sql.includes('TBINDENTTRAVALE')) {
          return {
            rows: [{
              whIssueYmd: '2026-05-07',
              whIssueDate: '07-05-2026',
              deliveryYmd: null,
              deliveryDate: null
            }]
          };
        }
        if (sql.includes('FROM masFacilities')) {
          return { rows: [{ FACILITYCODE: '01109' }] };
        }
        if (sql.includes('FROM masAccYearSettings')) {
          return { rows: [{ SHACCYEAR: '26-27' }] };
        }
        if (sql.includes('NEXTSEQ')) {
          return { rows: [{ NEXTSEQ: '00002' }] };
        }
        if (sql.includes('INSERT INTO tbFacilityReceipts')) {
          return { outBinds: { outId: [1000] } };
        }
        return { rows: [] };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      await assert.rejects(
        () => warehouseReceiptModel.createWarehouseReceipt(1, 102, '2026-05-06'),
        (err) => err.statusCode === 400 && /Warehouse Issue Date \(07-05-2026\)/.test(err.message)
      );

      const okRes = await warehouseReceiptModel.createWarehouseReceipt(1, 102, '2026-05-07');
      assert.equal(okRes.success, true);
      assert.equal(okRes.data.receiptId, 1000);
    } finally {
      db.getConnection = origGetConnection;
    }
  });
});
