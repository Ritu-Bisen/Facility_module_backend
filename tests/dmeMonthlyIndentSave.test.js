const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const monthlyIndentController = require('../src/controllers/monthlyIndentController');

const { computeDmeNocItemPlan } = monthlyIndentModel;

describe('DME Facility Monthly Indent Save Item Logic (CgmsclNoc.aspx.cs parity)', () => {
  it('1. Prompts Urgent NOC confirmation when whStock=0, qcStock=0, and otherWhStock>0 without decision', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      nocDate: '22-12-2026',
    });

    assert.equal(plan.requiresConfirmation, true);
    assert.equal(plan.message, 'Urgent NOC Required:?');
  });

  it('2. Urgent NOC YES saves with spnoc=Y, approves requested qty, and caps by BalIndentqty', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      nocDate: '22-12-2026',
      urgentNoc: 'YES',
      urgentRemark: 'Emergency OT need',
      checkNocItemExistFn: async () => true,
      checkBalIndentQtyFn: async () => 50,
    });

    assert.equal(plan.requiresConfirmation, false);
    assert.equal(plan.spnoc, 'Y');
    assert.equal(plan.isIwhTransfer, null);
    assert.equal(plan.aqty, 30);
    assert.equal(plan.appqty, 30);
    assert.equal(plan.bqty, 0);
    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.itemRemarks, 'Emergency OT need');
    assert.equal(plan.mcgmsclRemarks, 'NOC Granted for 30 as requested qty is not available in the WH.');
  });

  it('3. Urgent NOC YES throws when item is not in Annual Indent', async () => {
    await assert.rejects(
      () =>
        computeDmeNocItemPlan({
          facilityId: 23416,
          itemId: 5001,
          absQty: 300,
          unitCount: 10,
          whStock: 0,
          qcStock: 0,
          otherWhStock: 200,
          nocDate: '22-12-2026',
          urgentNoc: 'YES',
          checkNocItemExistFn: async () => false,
        }),
      /Item Is not in Annual Indent 23-24\. NOC can not generated\./
    );
  });

  it('4. Urgent NOC NO with partial otherWhStock books otherWhStock, grants remainder, sets ISIWHTransfer=Y', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 100,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
      urgentRemark: 'Can wait IWH',
    });

    assert.equal(plan.requiresConfirmation, false);
    assert.equal(plan.isIwhTransfer, 'Y');
    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 10);
    assert.equal(plan.appqty, 20);
    assert.equal(
      plan.mcgmsclRemarks,
      'NOC 100 qty not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting , and NOC Granted for 200 qty upto 22/12/2026 ONLY.'
    );
  });

  it('5. Urgent NOC NO with full otherWhStock books full qty, approves 0, sets Status=N and ISIWHTransfer=Y', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 500,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
    });

    assert.equal(plan.isIwhTransfer, 'Y');
    assert.equal(plan.mStatus, 'N');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 30);
    assert.equal(plan.appqty, 0);
    assert.equal(
      plan.mcgmsclRemarks,
      'NOC not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting'
    );
  });

  it('6. WH stock full covers requested qty -> Indent Placed, Status=N, BookedFlag=B, ApprovedQty=0', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 400,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });

    assert.equal(plan.mStatus, 'N');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 30);
    assert.equal(plan.appqty, 0);
    assert.equal(plan.mcgmsclRemarks, 'Indent Placed');
  });

  it('7. Partial WH stock books WH stock and grants remainder up to pro-rata days', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 100,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
      checkNocItemExistFn: async () => true,
      checkBalIndentQtyFn: async () => 50,
    });

    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 10);
    assert.equal(plan.appqty, 20);
    assert.equal(
      plan.mcgmsclRemarks,
      '100 qty is booked in WH, and NOC Granted for 200 qty upto 22/12/2026 ONLY.'
    );
  });

  it('8. Zero WH & QC pending with future EstDate grants pro-rata Clause-2 qty', async () => {
    const plan = await computeDmeNocItemPlan({
      facilityId: 23416,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 500,
      otherWhStock: 0,
      estDate: '11-12-2026',
      nocDate: '01-12-2026',
      todayParts: { year: 2026, month: 12, day: 1 },
      checkNocItemExistFn: async () => true,
      checkBalIndentQtyFn: async () => 100,
    });

    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.appqty, 10); // (300 * 10 / 30) = 100 Nos = 10 packs
    assert.equal(plan.bqty, 0);
    assert.equal(plan.mcgmsclRemarks, 'NOC Granted for 100 qty as per Clause-2 upto 11/12/2026');
  });

  it('9. Zero WH, Zero QC, Zero OtherWH caps ApprovedQty by BalIndentQty and throws NOC Not Granted when balance=0', async () => {
    await assert.rejects(
      () =>
        computeDmeNocItemPlan({
          facilityId: 23416,
          itemId: 5001,
          absQty: 300,
          unitCount: 10,
          whStock: 0,
          qcStock: 0,
          otherWhStock: 0,
          nocDate: '01-12-2026',
          checkNocItemExistFn: async () => true,
          checkBalIndentQtyFn: async () => 0,
        }),
      /NOC Not Granted/
    );
  });

  it('10. Controller auto-detects DME facilityTypeId=364/378 and updates only C# update columns on PUT', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql)) {
        return {
          rows: [{
            NOCID: 10,
            ITEMID: 5001,
            WHSTOCK: 0,
            WHSTOCKQCPENDING: 0,
            OTHERWHSTOCK: 0,
            STATUS: 'Y',
            WHID: 1,
            FACILITYID: 23416,
            NOCDATE: '01-12-2026',
            UNITCOUNT: 10,
          }],
        };
      }
      if (/SELECT warehouseid FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 1 }] };
      if (/FROM masitems m/i.test(sql)) return { rows: [{ UNITCOUNT: 10, ITEMCODE: 'D1', ITEMNAME: 'Drug 1' }] };
      if (/FROM DUAL/i.test(sql) && /getStockWH1/i.test(sql)) return { rows: [] };
      if (/ReadyForIssue/i.test(sql) && !/not in/i.test(sql)) return { rows: [{ READYFORISSUE: 50, PENDING: 0 }] };
      if (/UPDATE MASCGMSCNOCITEMS SET/i.test(sql)) return { rowsAffected: 1 };
      return { rows: [] };
    };

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      return { out, status(c) { out.statusCode = c; return this; }, json(b) { out.body = b; return this; } };
    };

    try {
      const res = makeRes();
      await monthlyIndentController.updateNocItem(
        {
          params: { nocItemId: '999' },
          user: { facilityId: 23416, facilityTypeId: 364 },
          body: { requestedqty: 300, stockInHand: 10, itemRemarks: 'Updated note' },
        },
        res
      );

      assert.equal(res.out.statusCode, 200);
      assert.equal(res.out.body.message, 'Updated successfully');
      const updateCall = calls.find((c) => /UPDATE MASCGMSCNOCITEMS SET/i.test(c.sql));
      assert.ok(updateCall, 'Expected UPDATE statement on MASCGMSCNOCITEMS');
      assert.ok(!/CGMSCLREMARKS\s*=/i.test(updateCall.sql), 'DME update must preserve C# column list without overwriting CGMSCLREMARKS');
      assert.equal(updateCall.binds.bqty, 30);
      assert.equal(updateCall.binds.appqty, 0);
    } finally {
      db.execute = origExecute;
    }
  });

  it('11. STOCK_AND_AVAILABLE filters warehouse items by READYQTY > 0 and facility stock = 0', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      return { rows: [{ ITEMID: 101, READYSTOCKWHNOS: 50, FACILITYSTOCK: 0 }] };
    };

    try {
      const rows = await monthlyIndentModel.getWarehouseItemsForFacility(23416, 'STOCK_AND_AVAILABLE', 1);
      assert.equal(rows.length, 1);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /\(nvl\(l\.READYQTY,0\)\s*>\s*0\s+and\s+nvl\(facstock\.itemstock,0\)\s*=\s*0\)/i);
      assert.deepEqual(calls[0].binds, { facilityId: 23416, categoryId: 1 });
    } finally {
      db.execute = origExecute;
    }
  });
});
