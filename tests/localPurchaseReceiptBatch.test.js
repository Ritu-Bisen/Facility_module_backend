const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const localPurchaseService = require('../src/services/localPurchaseService');
const localPurchaseController = require('../src/controllers/localPurchaseController');

describe('Local Purchase Receipt Batch Validation & Persistence', () => {
  it('rejects non-date Mfg Date (e.g. swapped Batch No TR06T) with 400 validation error', async () => {
    await assert.rejects(
      () =>
        localPurchaseService.saveReceiptBatch({
          receiptItemId: 10,
          itemId: 20,
          batchNo: '10/27',
          mfgDate: 'TR06T',
          expDate: '9/25',
          stockLocation: 'ROOM NO. 43',
          qty: 300
        }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Mfg Date must be in MM\/YYYY format/i);
        return true;
      }
    );
  });

  it('rejects invalid month, non-positive qty, and expDate earlier than mfgDate', async () => {
    await assert.rejects(
      () =>
        localPurchaseService.saveReceiptBatch({
          receiptItemId: 10,
          itemId: 20,
          batchNo: 'TR06T',
          mfgDate: '13/2025',
          expDate: '10/2027',
          qty: 300
        }),
      (err) => err.statusCode === 400 && /invalid month/i.test(err.message)
    );

    await assert.rejects(
      () =>
        localPurchaseService.saveReceiptBatch({
          receiptItemId: 10,
          itemId: 20,
          batchNo: 'TR06T',
          mfgDate: '09/2025',
          expDate: '08/2025',
          qty: 300
        }),
      (err) => err.statusCode === 400 && /earlier than Mfg Date/i.test(err.message)
    );

    await assert.rejects(
      () =>
        localPurchaseService.saveReceiptBatch({
          receiptItemId: 10,
          itemId: 20,
          batchNo: 'TR06T',
          mfgDate: '09/2025',
          expDate: '10/2027',
          qty: 0
        }),
      (err) => err.statusCode === 400 && /positive whole number/i.test(err.message)
    );
  });

  it('normalizes M/YY dates like 9/25 and 10/27 to MM/YYYY before saving', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (sql.includes('MAX(InwNo)')) {
        return { rows: [{ ID: 55 }] };
      }
      return { rowsAffected: 1 };
    };

    try {
      await localPurchaseService.saveReceiptBatch({
        receiptItemId: 10,
        itemId: 20,
        batchNo: ' TR06T ',
        mfgDate: '9/25',
        expDate: '10/27',
        stockLocation: ' ROOM NO. 43 ',
        qty: 300
      });

      const insertCall = calls.find((c) => c.sql.includes('INSERT INTO tbfacilityreceiptbatches'));
      assert.ok(insertCall);
      assert.equal(insertCall.binds.inwNo, 55);
      assert.equal(insertCall.binds.batchNo, 'TR06T');
      assert.equal(insertCall.binds.mfgDate, '09/2025');
      assert.equal(insertCall.binds.expDate, '10/2027');
      assert.equal(insertCall.binds.stockLocation, 'ROOM NO. 43');
      assert.equal(insertCall.binds.qty, 300);
    } finally {
      db.execute = origExecute;
    }
  });

  it('controller returns HTTP 400 with validation error message', async () => {
    let statusCode;
    let body;
    const req = {
      params: { receiptId: '1' },
      body: {
        receiptItemId: 10,
        itemId: 20,
        batchNo: '10/27',
        mfgDate: 'TR06T',
        expDate: '9/25',
        qty: 300
      }
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      }
    };

    await localPurchaseController.saveReceiptBatch(req, res);
    assert.equal(statusCode, 400);
    assert.match(body.error, /Mfg Date must be in MM\/YYYY format/i);
  });
});
