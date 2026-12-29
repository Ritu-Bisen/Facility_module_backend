const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const monthlyIndentController = require('../src/controllers/monthlyIndentController');

const { computeAyushNocItemPlan } = monthlyIndentModel;

describe('AYUSH Facility Monthly Indent Save Item Logic (CgmsclNocAyush.aspx.cs parity)', () => {
  it('1. Prompts Urgent NOC confirmation when whStock=0, qcStock=0, and otherWhStock>0 without decision', async () => {
    const plan = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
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

  it('2. Urgent NOC YES saves spnoc=Y, approves full requested qty without AI cap, keeps CGMSCLRemarks, and uses 60d for 23676', async () => {
    const planDefault = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      balAiQty: 0,
      nocDate: '01-12-2026',
      urgentNoc: 'YES',
      urgentRemark: 'AYUSH urgent',
    });

    assert.equal(planDefault.requiresConfirmation, false);
    assert.equal(planDefault.spnoc, 'Y');
    assert.equal(planDefault.aqty, 30);
    assert.equal(planDefault.appqty, 30);
    assert.equal(planDefault.bqty, 0);
    assert.equal(planDefault.mStatus, 'Y');
    assert.equal(planDefault.itemRemarks, 'AYUSH urgent');
    assert.equal(
      planDefault.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 31/12/2026, as requested qty is not available in the WH.'
    );

    const plan23676 = await computeAyushNocItemPlan({
      facilityId: 23676,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      nocDate: '01-12-2026',
      urgentNoc: 'YES',
      urgentRemark: 'Special 60d facility',
    });

    assert.equal(
      plan23676.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 30/01/2027, as requested qty is not available in the WH.'
    );
  });

  it('3. Urgent NOC NO with partial or full otherWhStock does not reject on BalIndentqty and sets ISIWHTransfer=Y', async () => {
    const partial = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 100,
      balAiQty: 0,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
      urgentRemark: 'Shift from other WH',
    });

    assert.equal(partial.isIwhTransfer, 'Y');
    assert.equal(partial.mStatus, 'Y');
    assert.equal(partial.mBookedFlag, 'B');
    assert.equal(partial.bqty, 10);
    assert.equal(partial.appqty, 20);
    assert.equal(
      partial.mcgmsclRemarks,
      'NOC 100 qty not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting , and NOC Granted for 200 qty upto 22/12/2026 ONLY.'
    );

    const full = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 500,
      balAiQty: 0,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
    });

    assert.equal(full.isIwhTransfer, 'Y');
    assert.equal(full.mStatus, 'N');
    assert.equal(full.mBookedFlag, 'B');
    assert.equal(full.bqty, 30);
    assert.equal(full.appqty, 0);
    assert.equal(
      full.mcgmsclRemarks,
      'NOC not granted as required quantity, but available in other Warehouse so you will provided after iwh shifting'
    );
  });

  it('4. Branch 2 (0/0/0) uses +30d normally and +60d for facility 23676, keeping CGMSCLRemarks', async () => {
    const planNormal = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(planNormal.appqty, 30);
    assert.equal(
      planNormal.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 31/12/2026, as requested qty is not available in the WH.'
    );

    const plan23676 = await computeAyushNocItemPlan({
      facilityId: 23676,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(
      plan23676.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 30/01/2027, as requested qty is not available in the WH.'
    );
  });

  it('5. Full WH stock -> Indent Placed, Partial WH stock -> books WH and grants remainder, QC pending -> Clause-2', async () => {
    const fullWh = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 500,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(fullWh.mStatus, 'N');
    assert.equal(fullWh.mBookedFlag, 'B');
    assert.equal(fullWh.bqty, 30);
    assert.equal(fullWh.appqty, 0);
    assert.equal(fullWh.mcgmsclRemarks, 'Indent Placed');

    const partialWh = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 100,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(partialWh.mStatus, 'Y');
    assert.equal(partialWh.bqty, 10);
    assert.equal(partialWh.appqty, 20);
    assert.equal(
      partialWh.mcgmsclRemarks,
      '100 qty is booked in WH, and NOC Granted for 200 qty upto 22/12/2026 ONLY.'
    );

    const qcFuture = await computeAyushNocItemPlan({
      facilityId: 23601,
      facilityTypeId: 371,
      itemId: 9001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 500,
      otherWhStock: 0,
      estDate: '11-12-2026',
      nocDate: '01-12-2026',
      todayParts: { year: 2026, month: 12, day: 1 },
    });
    assert.equal(qcFuture.mStatus, 'Y');
    assert.equal(qcFuture.appqty, 10);
    assert.equal(qcFuture.mcgmsclRemarks, 'NOC Granted for 100 qty as per Clause-2 upto 11/12/2026');
  });

  it('6. Controller saveNocItem, updateNocItem, completeNoc, and getNocItems follow AYUSH rules (371 / HOD 7)', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      if (/SELECT itemid FROM mascgmscnocitems/i.test(sql)) return { rows: [] };
      if (/SELECT warehouseid FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 19 }] };
      if (/SELECT NVL\(unitcount, 1\) AS UNITCOUNT FROM masitems/i.test(sql)) return { rows: [{ UNITCOUNT: 10 }] };
      if (/FROM MASFACILITIES f/i.test(sql) && /WHERE f\.FACILITYID/i.test(sql)) {
        return { rows: [{ FACILITYTYPEID: 371, HODID: 7 }] };
      }
      if (/getStockWH1/i.test(sql)) return { rows: [{ WHSTOCK: '0-0' }] };
      if (/getQCPassDate/i.test(sql)) return { rows: [{ ESTDATE: null }] };
      if (/FROM MASCGMSCNOC a/i.test(sql)) return { rows: [{ NOCID: 88, NOCDATE: '01-12-2026' }] };
      if (/INSERT INTO MASCGMSCNOCITEMS/i.test(sql)) return { outBinds: { nocItemId: [999] } };
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql) && /WHERE b\.SR/i.test(sql)) {
        return {
          rows: [{
            NOCID: 88,
            ITEMID: 9001,
            WHSTOCK: 0,
            WHSTOCKQCPENDING: 0,
            OTHERWHSTOCK: 0,
            STATUS: 'Y',
            WHID: 19,
            FACILITYID: 23601,
            NOCDATE: '01-12-2026',
            UNITCOUNT: 10,
            FACILITYTYPEID: 371,
            HODID: 7,
          }],
        };
      }
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql) && /WHERE b\.NOCID/i.test(sql)) {
        return { rows: [{ NOCITEMID: 999, ITEMID: 9001, REQUESTEDQTY: 300, APPROVEDQTY: 300 }] };
      }
      if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
      return { rows: [] };
    };

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      return { out, status(c) { out.statusCode = c; return this; }, json(b) { out.body = b; return this; } };
    };

    try {
      const saveRes = makeRes();
      await monthlyIndentController.saveNocItem(
        {
          params: { nocId: '88' },
          user: { facilityId: 23601, facilityTypeId: 371 },
          body: { itemId: 9001, requestedqty: 300, stockInHand: 10, itemRemarks: 'AYUSH indent', userType: 'AYUSH' },
        },
        saveRes
      );
      assert.equal(saveRes.out.statusCode, 201);
      assert.equal(saveRes.out.body.nocItemId, 999);

      const insertCall = calls.find((c) => /INSERT INTO MASCGMSCNOCITEMS/i.test(c.sql));
      assert.ok(insertCall);
      assert.ok(!/CMHOAPPLIEDDTTIME/i.test(insertCall.sql), 'AYUSH insert must not include CMHOAPPLIEDDTTIME');
      assert.equal(
        insertCall.binds.cgmsclRemarks,
        'NOC Granted for 300 qty upto 31/12/2026, as requested qty is not available in the WH.'
      );
      assert.equal(insertCall.binds.approvedQty, 30);

      const updRes = makeRes();
      await monthlyIndentController.updateNocItem(
        {
          params: { nocItemId: '999' },
          user: { facilityId: 23601, facilityTypeId: 371 },
          body: { requestedqty: 200, stockInHand: 5, itemRemarks: 'Updated AYUSH', userType: 'AYUSH' },
        },
        updRes
      );
      assert.equal(updRes.out.statusCode, 200);
      const updateCall = calls.find((c) => /UPDATE MASCGMSCNOCITEMS SET/i.test(c.sql));
      assert.ok(updateCall);
      assert.ok(!/CMHOAPPLIEDDTTIME/i.test(updateCall.sql), 'AYUSH update must not include CMHOAPPLIEDDTTIME');
      assert.ok(!/CGMSCLREMARKS\s*=/i.test(updateCall.sql), 'AYUSH update must preserve C# update column list');
      assert.equal(updateCall.binds.appqty, 20);

      const itemsRes = makeRes();
      await monthlyIndentController.getNocItems(
        { params: { nocId: '88' }, user: { facilityId: 23601, facilityTypeId: 371 } },
        itemsRes
      );
      assert.equal(itemsRes.out.statusCode, 200);
      assert.ok(!calls.some((c) => /masanualindent/i.test(c.sql) && /FROM MASCGMSCNOC a/i.test(c.sql) === false && /b\.ItemID/i.test(c.sql)));

      const compRes = makeRes();
      await monthlyIndentController.completeNoc(
        { params: { nocId: '88' }, user: { facilityId: 23601, facilityTypeId: 371 }, body: { userType: 'AYUSH' } },
        compRes
      );
      assert.equal(compRes.out.statusCode, 200);
      assert.ok(!calls.some((c) => /SET CGMSCLREMARKS = NULL/i.test(c.sql)), 'AYUSH completeNoc must not clear CGMSCLREMARKS');
    } finally {
      db.execute = origExecute;
    }
  });
});
