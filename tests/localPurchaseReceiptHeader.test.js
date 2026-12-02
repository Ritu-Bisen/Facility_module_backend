const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const localPurchaseModel = require('../src/models/localPurchaseModel');

describe('Local Purchase Receipt Header', () => {
  it('getReceiptHeaderData uses LEFT JOIN for master tables and returns null for non-numeric id', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            poNoId: 103422,
            accYrSetId: 547,
            accYear: '2026-2027',
            sourceId: null,
            schemeId: null,
            sourceName: null,
            schemeName: null,
            poNo: '23391/LP00280/26-27',
            poDate: '26-11-2026',
            supplierName: 'Tuteja Medical General Agency',
            supplierId: null
          }
        ]
      };
    };

    try {
      const invalidRes = await localPurchaseModel.getReceiptHeaderData('create', 'abc', 23391);
      assert.equal(invalidRes, null);
      assert.equal(calls.length, 0);

      const createRes = await localPurchaseModel.getReceiptHeaderData('create', '103422', 23391);
      assert.equal(createRes.poNoId, 103422);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /LEFT JOIN masAccYearSettings/i);
      assert.match(calls[0].sql, /LEFT JOIN masSources/i);
      assert.match(calls[0].sql, /LEFT JOIN masSchemes/i);
      assert.equal(calls[0].binds.id, 103422);

      await localPurchaseModel.getReceiptHeaderData('edit', '501', 23391);
      assert.equal(calls.length, 2);
      assert.match(calls[1].sql, /LEFT JOIN masAccYearSettings/i);
      assert.match(calls[1].sql, /LEFT JOIN masSources/i);
      assert.match(calls[1].sql, /LEFT JOIN masSchemes/i);
      assert.equal(calls[1].binds.id, 501);
    } finally {
      db.execute = origExecute;
    }
  });

  it('saveReceiptHeader nullifies invalid sourceId/schemeId before inserting', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (sql.includes('MAX(FacReceiptID)')) {
        return { rows: [{ ID: 999 }] };
      }
      if (sql.includes('FROM masSources') || sql.includes('FROM masSchemes')) {
        return { rows: [] };
      }
      return { rowsAffected: 1 };
    };

    try {
      const newId = await localPurchaseModel.saveReceiptHeader(23391, {
        poNoId: 103422,
        sourceId: 1,
        schemeId: 1,
        supplierId: null,
        receiptNo: 'REC-01',
        receiptDate: '01-12-2026'
      });

      assert.equal(newId, 999);
      const insertCall = calls.find(c => c.sql.includes('INSERT INTO tbfacilityreceipts'));
      assert.ok(insertCall);
      assert.equal(insertCall.binds.sourceId, null);
      assert.equal(insertCall.binds.schemeId, null);
    } finally {
      db.execute = origExecute;
    }
  });
});
