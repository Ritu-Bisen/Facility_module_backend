const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const monthlyIndentController = require('../src/controllers/monthlyIndentController');

const { computeOtherNocItemPlan, resolveFacilityIndentProfile } = monthlyIndentModel;

describe('OTHER Facility Monthly Indent Save Item Logic (CgmsclNoc.aspx.cs non-364/378 parity)', () => {
  it('1. resolveFacilityIndentProfile cleanly distinguishes OTHER from DHS, DME, and AYUSH', async () => {
    const otherByHod = await resolveFacilityIndentProfile(null, { facilityTypeId: 390, hodId: 4 });
    assert.equal(otherByHod.isOTHER, true);
    assert.equal(otherByHod.isDHS, false);
    assert.equal(otherByHod.isDME, false);
    assert.equal(otherByHod.isAYUSH, false);

    const otherByHint = await resolveFacilityIndentProfile(null, { facilityTypeId: 356, hodId: 2, userType: 'OTHER' });
    assert.equal(otherByHint.isOTHER, true);
    assert.equal(otherByHint.isDHS, false);

    const dhsByHod = await resolveFacilityIndentProfile(null, { facilityTypeId: 356, hodId: 2 });
    assert.equal(dhsByHod.isDHS, true);
    assert.equal(dhsByHod.isOTHER, false);
  });

  it('2. Prompts Urgent NOC confirmation and handles YES/NO without DME/DHS annual indent restrictions', async () => {
    const prompt = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      nocDate: '01-12-2026',
    });
    assert.equal(prompt.requiresConfirmation, true);
    assert.equal(prompt.message, 'Urgent NOC Required:?');

    const yesPlan = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      nocDate: '01-12-2026',
      urgentNoc: 'YES',
      urgentRemark: 'Other facility urgent need',
    });
    assert.equal(yesPlan.spnoc, 'Y');
    assert.equal(yesPlan.mStatus, 'Y');
    assert.equal(yesPlan.appqty, 30);
    assert.equal(yesPlan.bqty, 0);
    assert.equal(
      yesPlan.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 31/12/2026, as requested qty is not available in the WH.'
    );

    const noPartialPlan = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 100,
      balAiQty: 0,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
    });
    assert.equal(noPartialPlan.isIwhTransfer, 'Y');
    assert.equal(noPartialPlan.bqty, 10);
    assert.equal(noPartialPlan.appqty, 20);
  });

  it('3. Branch 2 (0/0/0), Branch 3 (full WH), Branch 4 (partial WH), and Branch 5 (QC Clause-2 + NOC Not Granted guard)', async () => {
    const zeroAll = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(zeroAll.appqty, 30);
    assert.equal(
      zeroAll.mcgmsclRemarks,
      'NOC Granted for 300 qty upto 31/12/2026, as requested qty is not available in the WH.'
    );

    const fullWh = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 300,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(fullWh.mcgmsclRemarks, 'Indent Placed');
    assert.equal(fullWh.bqty, 30);
    assert.equal(fullWh.appqty, 0);

    const partialWh = await computeOtherNocItemPlan({
      facilityId: 29001,
      facilityTypeId: 390,
      itemId: 7001,
      absQty: 300,
      unitCount: 10,
      whStock: 100,
      qcStock: 0,
      otherWhStock: 0,
      nocDate: '01-12-2026',
    });
    assert.equal(partialWh.bqty, 10);
    assert.equal(partialWh.appqty, 20);

    await assert.rejects(
      () =>
        computeOtherNocItemPlan({
          facilityId: 29001,
          facilityTypeId: 390,
          itemId: 7001,
          absQty: 10,
          unitCount: 10,
          whStock: 0,
          qcStock: 100,
          otherWhStock: 0,
          estDate: '02-12-2026',
          nocDate: '01-12-2026',
          todayParts: { year: 2026, month: 12, day: 1 },
        }),
      /NOC Not Granted/
    );
  });

  it('4. Controller saveNocItem, updateNocItem, getNocItems, and completeNoc follow CgmsclNoc rules for OTHER', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      if (/SELECT itemid FROM mascgmscnocitems/i.test(sql)) return { rows: [] };
      if (/SELECT warehouseid FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 15 }] };
      if (/FROM masitems/i.test(sql)) return { rows: [{ UNITCOUNT: 10, ITEMCODE: 'O1', ITEMNAME: 'Other Drug' }] };
      if (/FROM MASFACILITIES f/i.test(sql) && /WHERE f\.FACILITYID/i.test(sql)) {
        return { rows: [{ FACILITYTYPEID: 390, HODID: 4 }] };
      }
      if (/getStockWH1/i.test(sql)) return { rows: [{ WHSTOCK: '10-0' }] }; // 100 Nos in WH
      if (/getQCPassDate/i.test(sql)) return { rows: [{ ESTDATE: null }] };
      if (/FROM MASCGMSCNOC a/i.test(sql)) return { rows: [{ NOCID: 99, NOCDATE: '01-12-2026' }] };
      if (/INSERT INTO MASCGMSCNOCITEMS/i.test(sql)) return { outBinds: { nocItemId: [777] } };
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql) && /WHERE b\.SR/i.test(sql)) {
        return {
          rows: [{
            NOCID: 99,
            ITEMID: 7001,
            WHSTOCK: 10,
            WHSTOCKQCPENDING: 0,
            OTHERWHSTOCK: 0,
            STATUS: 'Y',
            WHID: 15,
            FACILITYID: 29001,
            NOCDATE: '01-12-2026',
            UNITCOUNT: 10,
            FACILITYTYPEID: 390,
            HODID: 4,
          }],
        };
      }
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql) && /WHERE b\.NOCID/i.test(sql)) {
        return { rows: [{ NOCITEMID: 777, ITEMID: 7001, REQUESTEDQTY: 300, BOOKEDQTY: 100, APPROVEDQTY: 200 }] };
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
          params: { nocId: '99' },
          user: { facilityId: 29001, facilityTypeId: 390, hodId: 4 },
          body: { itemId: 7001, requestedqty: 300, stockInHand: 5, itemRemarks: 'Other note', userType: 'OTHER' },
        },
        saveRes
      );
      assert.equal(saveRes.out.statusCode, 201);
      assert.equal(saveRes.out.body.nocItemId, 777);

      const insertCall = calls.find((c) => /INSERT INTO MASCGMSCNOCITEMS/i.test(c.sql));
      assert.ok(insertCall);
      assert.ok(!/CMHOAPPLIEDDTTIME/i.test(insertCall.sql));
      assert.equal(insertCall.binds.bookedQty, 10);
      assert.equal(insertCall.binds.approvedQty, 20);
      assert.equal(
        insertCall.binds.cgmsclRemarks,
        '100 qty is booked in WH, and NOC Granted for 200 qty upto 22/12/2026 ONLY.'
      );

      const updRes = makeRes();
      await monthlyIndentController.updateNocItem(
        {
          params: { nocItemId: '777' },
          user: { facilityId: 29001, facilityTypeId: 390, hodId: 4 },
          body: { requestedqty: 100, stockInHand: 5, itemRemarks: 'Updated other', userType: 'OTHER' },
        },
        updRes
      );
      assert.equal(updRes.out.statusCode, 200);
      const updateCall = calls.find((c) => /UPDATE MASCGMSCNOCITEMS SET/i.test(c.sql));
      assert.ok(updateCall);
      assert.ok(!/CMHOAPPLIEDDTTIME/i.test(updateCall.sql));
      assert.ok(!/CGMSCLREMARKS\s*=/i.test(updateCall.sql));
      assert.equal(updateCall.binds.bqty, 10);
      assert.equal(updateCall.binds.appqty, 0);

      const itemsRes = makeRes();
      await monthlyIndentController.getNocItems(
        { params: { nocId: '99' }, user: { facilityId: 29001, facilityTypeId: 390, hodId: 4 } },
        itemsRes
      );
      assert.equal(itemsRes.out.statusCode, 200);
      assert.ok(!calls.some((c) => /masanualindent/i.test(c.sql) && /b\.ItemID/i.test(c.sql)));

      const compRes = makeRes();
      await monthlyIndentController.completeNoc(
        { params: { nocId: '99' }, user: { facilityId: 29001, facilityTypeId: 390, hodId: 4 }, body: { userType: 'OTHER' } },
        compRes
      );
      assert.equal(compRes.out.statusCode, 200);
      assert.ok(!calls.some((c) => /SET CGMSCLREMARKS = NULL/i.test(c.sql)));
    } finally {
      db.execute = origExecute;
    }
  });
});
