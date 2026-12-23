const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const warehouseReceiptModel = require('../src/models/warehouseReceiptModel');

describe('Warehouse Receipt Quantities in Nos (UNITCOUNT)', () => {
  it('getReceiptItems multiplies indentQty and whIssueQty by masItems.UNITCOUNT', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            facReceiptId: 1,
            facReceiptItemId: null,
            itemId: 10,
            itemCode: 'D382',
            packQty: 100,
            indentQty: 5000,
            whIssueQty: 5000,
            receiptQty: 0
          }
        ]
      };
    };

    try {
      const items = await warehouseReceiptModel.getReceiptItems(32718, 1);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /NVL\(ii\.NEEDED, 0\) \* NVL\(m1\.UNITCOUNT, 1\) as "indentQty"/i);
      assert.match(calls[0].sql, /NVL\(SUM\(ot\.ISSUEQTY\), 0\) AS issueQty/i);
      assert.match(calls[0].sql, /NVL\(ot_agg\.issueQty, 0\) \* NVL\(m1\.UNITCOUNT, 1\) as "whIssueQty"/i);
      assert.equal(items[0].indentQty, 5000);
      assert.equal(items[0].whIssueQty, 5000);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getReceiptItems converts legacy completed pack-based AbsRQty to Nos using masItems.UNITCOUNT', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            facReceiptId: 1,
            facReceiptItemId: 201,
            itemId: 106,
            itemCode: 'D106',
            packQty: 100,
            indentQty: 2000,
            whIssueQty: 2000,
            receiptQty: 2000
          }
        ]
      };
    };

    try {
      const items = await warehouseReceiptModel.getReceiptItems(5033, 6);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /WHEN a\.Status = 'C'[\s\S]*NVL\(b\.AbsRQty, 0\) \* NVL\(m1\.UNITCOUNT, 1\)[\s\S]*as "receiptQty"/i);
      assert.equal(items[0].receiptQty, 2000);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getReceiptBatches multiplies ot.issueqty by mi.unitcount', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [{ batchNo: 'B1', issueQty: 5000 }] };
    };

    try {
      const batches = await warehouseReceiptModel.getReceiptBatches(501);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /NVL\(ot\.issueqty, 0\) \* NVL\(mi\.unitcount, 1\) AS "issueQty"/i);
      assert.equal(batches[0].issueQty, 5000);
    } finally {
      db.execute = origExecute;
    }
  });

  it('completeFacilityReceipt validates whIssueQty in Nos using masItems.UNITCOUNT', async () => {
    const executed = [];
    const origGetConnection = db.getConnection;
    db.getConnection = async () => ({
      async execute(sql, binds) {
        executed.push({ sql, binds });
        if (sql.includes('COUNT(1) AS ITEM_COUNT')) return { rows: [[1]] };
        if (sql.includes('BatchTotal')) return { rows: [[5000, 0, 5000]] };
        if (sql.includes('as whIssueQty')) return { rows: [[5000, 0, 5000]] };
        if (sql.includes('rfb.ExpDate')) return { rows: [] };
        return { rowsAffected: 1 };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      const res = await warehouseReceiptModel.completeFacilityReceipt(1, 32718);
      assert.equal(res.success, true);
      const val3 = executed.find((e) => e.sql.includes('as whIssueQty'));
      assert.ok(val3);
      assert.match(val3.sql, /NVL\(SUM\(ot\.ISSUEQTY\), 0\) \* NVL\(m\.UNITCOUNT, 1\)[\s\S]*as whIssueQty/i);
      assert.match(val3.sql, /LEFT JOIN masItems m ON m\.itemid = ri\.itemid/i);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('saveReceiptItem stores Receipt Qty and Batch AbsRQty in Nos', async () => {
    const executed = [];
    const origGetConnection = db.getConnection;
    db.getConnection = async () => ({
      async execute(sql, binds) {
        executed.push({ sql, binds });
        if (sql.includes('INSERT INTO tbFacilityReceiptItems')) {
          return { outBinds: { outId: [901] } };
        }
        return { rowsAffected: 1 };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      const res = await warehouseReceiptModel.saveReceiptItem(32718, 1, {
        facReceiptItemId: null,
        indentItemId: 501,
        itemId: 10,
        receiptQty: 5000,
        stockLocation: 12,
        batches: [
          { batchNo: 'B1', mfgDate: '01/01/2025', expDate: '01/01/2027', issueQty: 5000 }
        ]
      });

      assert.equal(res.success, true);
      const itemInsert = executed.find((e) => e.sql.includes('INSERT INTO tbFacilityReceiptItems'));
      const batchInsert = executed.find((e) => e.sql.includes('INSERT INTO tbFacilityReceiptBatches'));
      const redundantShortQtyUpdate = executed.find((e) =>
        e.sql.includes('UPDATE tbFacilityReceiptItems') && e.sql.includes('ShortQty = NVL')
      );
      assert.equal(itemInsert.binds.receiptQty, 5000);
      assert.equal(itemInsert.binds.shortQty, 0);
      assert.equal(batchInsert.binds.absRQty, 5000);
      assert.equal(redundantShortQtyUpdate, undefined);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('saveReceiptItemsBulk saves only items with stockLocation and allocates ShortQty for partial receiptQty', async () => {
    const executed = [];
    const origGetConnection = db.getConnection;
    let nextId = 910;
    db.getConnection = async () => ({
      async execute(sql, binds) {
        executed.push({ sql, binds });
        if (sql.includes('INSERT INTO tbFacilityReceiptItems')) {
          return { outBinds: { outId: [nextId++] } };
        }
        return { rows: [], rowsAffected: 1 };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      const res = await warehouseReceiptModel.saveReceiptItemsBulk(32718, 1, [
        {
          facReceiptItemId: null,
          indentItemId: 501,
          itemId: 10,
          receiptQty: 70,
          stockLocation: 12,
          batches: [
            { batchNo: 'B1', mfgDate: '01/01/2025', expDate: '01/01/2027', issueQty: 77 }
          ]
        },
        {
          facReceiptItemId: null,
          indentItemId: 502,
          itemId: 11,
          receiptQty: 50,
          stockLocation: '', // Not selected -> must be skipped
          batches: [
            { batchNo: 'B2', mfgDate: '01/01/2025', expDate: '01/01/2027', issueQty: 50 }
          ]
        }
      ]);

      assert.equal(res.success, true);
      assert.equal(res.savedCount, 1);

      const itemInserts = executed.filter((e) => e.sql.includes('INSERT INTO tbFacilityReceiptItems'));
      const batchInserts = executed.filter((e) => e.sql.includes('INSERT INTO tbFacilityReceiptBatches'));
      assert.equal(itemInserts.length, 1);
      assert.equal(batchInserts.length, 1);
      assert.equal(itemInserts[0].binds.receiptQty, 70);
      assert.equal(itemInserts[0].binds.shortQty, 7);
      assert.equal(batchInserts[0].binds.absRQty, 70);
      assert.equal(batchInserts[0].binds.shortQty, 7);

      await assert.rejects(
        () => warehouseReceiptModel.saveReceiptItemsBulk(32718, 1, [
          {
            facReceiptItemId: null,
            indentItemId: 503,
            itemId: 12,
            receiptQty: 80,
            stockLocation: 12,
            batches: [{ batchNo: 'B3', mfgDate: '01/01/2025', expDate: '01/01/2027', issueQty: 77 }]
          }
        ]),
        /cannot be greater than Warehouse Issue Quantity/
      );
    } finally {
      db.getConnection = origGetConnection;
    }
  });
});
