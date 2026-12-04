const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const { errorHandler } = require('../src/middleware/errorMiddleware');
const localPurchaseService = require('../src/services/localPurchaseService');
const localPurchaseModel = require('../src/models/localPurchaseModel');
const contractService = require('../src/services/contractService');
const contractModel = require('../src/models/contractModel');
const localItemsService = require('../src/services/localItemsService');
const localItemsModel = require('../src/models/localItemsModel');
const nocCancellationService = require('../src/services/nocCancellationService');
const ayushController = require('../src/controllers/ayushLocalPurchaseController');

describe('Local Purchase All-Menus Error & TypeError Prevention', () => {
  it('errorHandler preserves 400 validation message while blocking ORA- leaks', () => {
    const makeRes = () => {
      const out = {};
      return {
        out,
        locals: {},
        status(code) { out.status = code; return this; },
        json(body) { out.body = body; return this; }
      };
    };

    const r1 = makeRes();
    const err400 = new Error('Duplicate Supplier Code or Name found.');
    err400.statusCode = 400;
    errorHandler(err400, {}, r1, () => {});
    assert.equal(r1.out.status, 400);
    assert.equal(r1.out.body.message, 'Duplicate Supplier Code or Name found.');

    const r2 = makeRes();
    const oraErr = new Error('ORA-01858: non-numeric character');
    oraErr.statusCode = 400;
    errorHandler(oraErr, {}, r2, () => {});
    assert.equal(r2.out.status, 400);
    assert.equal(r2.out.body.message, 'An unexpected error occurred. Please try again later.');
  });

  it('Menu 1 & 2: validates budget detail and supplier inputs with 400 errors', async () => {
    await assert.rejects(
      () => localPurchaseService.addBudgetDetail({ lpBudgetId: '0', recvDate: '2026-12-04' }, 10),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => localPurchaseService.addBudgetDetail({ lpBudgetId: '1', recvDate: '04-12-2026', recvFund: '   ' }, 10),
      (err) => err.statusCode === 400 && /YYYY-MM-DD/.test(err.message)
    );
    await assert.rejects(
      () => localPurchaseService.createSupplier({ supplierName: '   ' }, 10),
      (err) => err.statusCode === 400 && /Supplier Name is required/.test(err.message)
    );
    await assert.rejects(
      () => localPurchaseService.getSupplierById('abc'),
      (err) => err.statusCode === 400
    );
  });

  it('Menu 3 & 4: validates tender/contract inputs and preserves 0 GST/basicRate', async () => {
    await assert.rejects(
      () => contractService.createTender(10, { tenderNo: 'T1', tenderDetails: 'D1', tenderDate: 'bad-date', accyrsetid: '542' }),
      (err) => err.statusCode === 400 && /YYYY-MM-DD/.test(err.message)
    );
    await assert.rejects(
      () => contractService.createContract(10, { finYear: '', supplier: '1', tenderNo: '1', contractNo: 'C1', contractDate: '2026-12-04' }),
      (err) => err.statusCode === 400
    );

    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rowsAffected: 1 };
    };
    try {
      await contractService.addContractItem(5, { lpItemId: '99', qty: '10', unitPrice: '0', gst: '0', basicRate: '0' });
      const insertCall = calls.find((c) => c.sql.includes('INSERT INTO LPContractItems'));
      assert.ok(insertCall);
      assert.equal(insertCall.binds.gst, 0);
      assert.equal(insertCall.binds.basicRate, 0);
      assert.equal(insertCall.binds.unitPrice, 0);
    } finally {
      db.execute = origExecute;
    }
  });

  it('Menu 5 & 7: getNocBalance preserves 0, getSupplyOrderEditDetails returns itemId/lpItemId/nocId, completeReceipt avoids Cartesian sum', async () => {
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      if (sql.includes('BalQyy')) {
        return { rows: [{ approvedqty: 100, poqty: 100, BalQyy: 0 }] };
      }
      if (sql.includes('FROM LPSoordereditems')) {
        return {
          rows: [
            {
              ORDERITEMID: 7,
              itemId: null,
              lpItemId: 44,
              nocId: 12,
              joinedItemName: 'Drug A',
              ABSQTY: 10,
              SINGLEUNITPRICE: 5,
              ITEMVALUE: 50,
              joinedNocNumber: 'NOC-12'
            }
          ]
        };
      }
      if (sql.includes('FROM LPsoOrderPlaced a')) {
        return { rows: [{ PONOID: 1, ACCYRSETID: 542, LPSUPPLIERID: 2, CONTRACTID: 3, PONO: 'PO-1', ITEMCNT: 1 }] };
      }
      if (sql.includes('FROM DUAL')) {
        return { rows: [{ itemQty: 300, batchQty: 300 }] };
      }
      if (sql.includes('FROM masfacilities b')) {
        return { rows: [{ facCode: 'DH01', slno: '00001' }] };
      }
      return { rowsAffected: 1, rows: [] };
    };

    try {
      const bal = await localPurchaseModel.getNocBalance(12, 44);
      assert.equal(bal.balQyy, 0);

      const editDetails = await localPurchaseModel.getSupplyOrderEditDetails(1);
      assert.equal(editDetails.items[0].lpItemId, 44);
      assert.equal(editDetails.items[0].nocId, 12);

      const mrc = await localPurchaseModel.completeReceipt(5, 23391);
      assert.equal(mrc, 'LP-DH0100001');
    } finally {
      db.execute = origExecute;
    }
  });

  it('Menu 6: ayushLocalPurchaseController rejects empty qty/basicRate instead of binding NaN', async () => {
    let statusCode;
    let body;
    let passedErr;
    const req = {
      params: { id: '1' },
      body: { lpItemId: '10', qty: '', basicRate: '5', gst: '0' }
    };
    const res = {
      status(c) { statusCode = c; return this; },
      json(p) { body = p; return this; }
    };
    await ayushController.addAyushOrderItem(req, res, (err) => { passedErr = err; });
    assert.equal(statusCode, undefined);
    assert.ok(passedErr);
    assert.equal(passedErr.statusCode, 400);
    assert.match(passedErr.message, /Quantity is required/i);
  });

  it('Menu 8 & 9 & 11: localItems validates required fields, nocCancellation rejects non-array srs, getPoAgainstNocReport binds safely', async () => {
    await assert.rejects(
      () => localItemsService.saveLocalItem({ isEdl: 'EDL', edlItemCode: '', itemName: 'X', categoryId: '1' }, 10),
      (err) => err.statusCode === 400 && /EDL Drug/i.test(err.message)
    );
    await assert.rejects(
      () => nocCancellationService.cancelNocItems('not-an-array', 1),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => nocCancellationService.getNocItemsForCancellation('abc'),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => localPurchaseService.getPoAgainstNocReport(10, 'abc', '01-04-2025', '04-12-2026'),
      (err) => err.statusCode === 400
    );
  });
});
