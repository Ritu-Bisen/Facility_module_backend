const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const monthlyIndentController = require('../src/controllers/monthlyIndentController');

const { computeDhsNocItemPlan } = monthlyIndentModel;

describe('DHS Facility Monthly Indent Save Item Logic (CgmsclNocDHS.aspx.cs parity)', () => {
  it('1. Prompts Urgent NOC confirmation when whStock=0, qcStock=0, and otherWhStock>0 without decision', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 358,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      balAiQty: 500,
      nocDate: '22-12-2026',
    });

    assert.equal(plan.requiresConfirmation, true);
    assert.equal(plan.message, 'Urgent NOC Required:?');
  });

  it('2. Urgent NOC YES saves spnoc=Y, caps ApprovedQty by BalIndentqty in Nos, clears CGMSCLRemarks for DHS', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 200,
      balAiQty: 150,
      nocDate: '22-12-2026',
      urgentNoc: 'YES',
      urgentRemark: 'Urgent ward need',
      checkNocCancelFn: async () => false,
    });

    assert.equal(plan.requiresConfirmation, false);
    assert.equal(plan.spnoc, 'Y');
    assert.equal(plan.isIwhTransfer, null);
    assert.equal(plan.aqty, 30);
    assert.equal(plan.appqty, 15);
    assert.equal(plan.bqty, 0);
    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.itemRemarks, 'Urgent ward need');
    assert.equal(plan.mcgmsclRemarks, null);
  });

  it('3. Urgent NOC NO rejects when BalIndentqty < AbsQty (nogvItemlistcontdition)', async () => {
    await assert.rejects(
      () =>
        computeDhsNocItemPlan({
          facilityId: 23278,
          facilityTypeId: 356,
          itemId: 5001,
          absQty: 300,
          unitCount: 10,
          whStock: 0,
          qcStock: 0,
          otherWhStock: 100,
          balAiQty: 200,
          nocDate: '01-12-2026',
          urgentNoc: 'NO',
        }),
      /Indent Qty is greater Than Balance Indent Qty/
    );
  });

  it('4. Urgent NOC NO with partial otherWhStock books otherWhStock, grants remainder, sets ISIWHTransfer=Y', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 100,
      balAiQty: 400,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
      urgentRemark: 'Wait for IWH',
      checkNocCancelFn: async () => false,
    });

    assert.equal(plan.isIwhTransfer, 'Y');
    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 10);
    assert.equal(plan.appqty, 20);
    assert.equal(plan.mcgmsclRemarks, null);
  });

  it('5. Urgent NOC NO with full otherWhStock books full qty, approves 0, Status=N, ISIWHTransfer=Y', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 0,
      otherWhStock: 500,
      balAiQty: 300,
      nocDate: '01-12-2026',
      urgentNoc: 'NO',
      checkNocCancelFn: async () => false,
    });

    assert.equal(plan.isIwhTransfer, 'Y');
    assert.equal(plan.mStatus, 'N');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 30);
    assert.equal(plan.appqty, 0);
  });

  it('6. Full WH stock books requested qty -> Status=N, BookedFlag=B, ApprovedQty=0', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 400,
      qcStock: 0,
      otherWhStock: 0,
      balAiQty: 0,
      nocDate: '01-12-2026',
      checkNocCancelFn: async () => true, // Should not block when appqty = 0
    });

    assert.equal(plan.mStatus, 'N');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 30);
    assert.equal(plan.appqty, 0);
    assert.equal(plan.mcgmsclRemarks, null);
  });

  it('7. Partial WH stock books WH stock and caps remainder by BalIndentqty', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 100,
      qcStock: 0,
      otherWhStock: 0,
      balAiQty: 120,
      nocDate: '01-12-2026',
      checkNocCancelFn: async () => false,
    });

    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.mBookedFlag, 'B');
    assert.equal(plan.bqty, 10);
    assert.equal(plan.appqty, 12);
  });

  it('8. Zero WH & QC pending with future EstDate grants pro-rata Clause-2 qty capped by BalIndentqty', async () => {
    const plan = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 356,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 0,
      qcStock: 500,
      otherWhStock: 0,
      balAiQty: 500,
      estDate: '11-12-2026',
      nocDate: '01-12-2026',
      todayParts: { year: 2026, month: 12, day: 1 },
      checkNocCancelFn: async () => false,
    });

    assert.equal(plan.mStatus, 'Y');
    assert.equal(plan.appqty, 10); // (300 * 10 / 30) = 100 Nos = 10 packs
    assert.ok(plan.estimatedDate instanceof Date);
  });

  it('9. CheckNoCgategory blocks ApprovedQty for facilityTypeId=358/369/365 when item exceeds EDL category', async () => {
    // When WH stock = 0 -> bqty=0 and appqty=0 -> throws Annual Indent error
    await assert.rejects(
      () =>
        computeDhsNocItemPlan({
          facilityId: 23278,
          facilityTypeId: 358,
          itemId: 5001,
          absQty: 300,
          unitCount: 10,
          whStock: 0,
          qcStock: 0,
          otherWhStock: 0,
          balAiQty: 500,
          nocDate: '01-12-2026',
          checkNoCategoryFn: async () => false,
          checkNocCancelFn: async () => false,
        }),
      /This Drug is not in Your Annual Indent then NOC can not be Generated/
    );

    // When partial WH stock exists -> books WH stock, zeroes ApprovedQty
    const partial = await computeDhsNocItemPlan({
      facilityId: 23278,
      facilityTypeId: 369,
      itemId: 5001,
      absQty: 300,
      unitCount: 10,
      whStock: 100,
      qcStock: 0,
      otherWhStock: 0,
      balAiQty: 500,
      nocDate: '01-12-2026',
      checkNoCategoryFn: async () => false,
      checkNocCancelFn: async () => false,
    });
    assert.equal(partial.bqty, 10);
    assert.equal(partial.appqty, 0);
  });

  it('10. CheckNOCancel blocks saving when appqty > 0 and previous NOC has uncancelled items', async () => {
    await assert.rejects(
      () =>
        computeDhsNocItemPlan({
          facilityId: 23278,
          facilityTypeId: 356,
          itemId: 5001,
          absQty: 300,
          unitCount: 10,
          whStock: 0,
          qcStock: 0,
          otherWhStock: 0,
          balAiQty: 500,
          nocDate: '01-12-2026',
          checkNocCancelFn: async () => true,
        }),
      /Please Cancel Previous NOC Or Generate Local PO On Previous NOC/
    );
  });

  it('11. Controller saveNocItem, updateNocItem, and completeNoc follow DHS rules for DH/CMHO (352/353)', async () => {
    const calls = [];
    const origExecute = db.execute;
    const origGetConnection = db.getConnection;
    db.getConnection = async () => ({
      execute: async (sql, binds, opts) => db.execute(sql, binds, opts),
      commit: async () => {},
      rollback: async () => {},
      close: async () => {}
    });
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      if (/SELECT itemid FROM mascgmscnocitems/i.test(sql)) return { rows: [] };
      if (/SELECT warehouseid FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 12 }] };
      if (/SELECT NVL\(unitcount, 1\) AS UNITCOUNT FROM masitems/i.test(sql)) return { rows: [{ UNITCOUNT: 10 }] };
      if (/FROM MASFACILITIES f/i.test(sql) && /WHERE f\.FACILITYID/i.test(sql)) {
        return { rows: [{ FACILITYTYPEID: 352, HODID: 2 }] };
      }
      if (/getStockWH1/i.test(sql)) return { rows: [{ WHSTOCK: '0-0' }] };
      if (/getQCPassDate/i.test(sql)) return { rows: [{ ESTDATE: null }] };
      if (/FRReceiptqty/i.test(sql)) {
        return { rows: [{ BALINDENTQTY: 400, INDENTQTY: 400, ISSUEQTY: 0, NOCQTY: 0, TRANISSUEQTY: 0, TRANQTYRECV: 0, FRRECEIPTQTY: 0 }] };
      }
      if (/COUNT\(DISTINCT itemid\) - \(COUNT\(DISTINCT LPITEMID\)/i.test(sql)) return { rows: [] };
      if (/FROM MASCGMSCNOC a/i.test(sql)) return { rows: [{ NOCID: 77, NOCDATE: '29-12-2026' }] };
      if (/INSERT INTO MASCGMSCNOCITEMS/i.test(sql)) return { outBinds: { nocItemId: [888] } };
      if (/FROM MASCGMSCNOCITEMS b/i.test(sql)) {
        return {
          rows: [{
            NOCID: 77,
            ITEMID: 5001,
            WHSTOCK: 0,
            WHSTOCKQCPENDING: 0,
            OTHERWHSTOCK: 0,
            STATUS: 'Y',
            WHID: 12,
            FACILITYID: 23425,
            NOCDATE: '29-12-2026',
            UNITCOUNT: 10,
            FACILITYTYPEID: 352,
            HODID: 2,
          }],
        };
      }
      if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
      if (/SELECT nci\.SR, nci\.CGMSCLREMARKS/i.test(sql)) return { rows: [{ SR: 888 }] };
      return { rows: [] };
    };

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      return { out, status(c) { out.statusCode = c; return this; }, json(b) { out.body = b; return this; } };
    };

    try {
      // Save item for DHS DH facility (352)
      const saveRes = makeRes();
      await monthlyIndentController.saveNocItem(
        {
          params: { nocId: '77' },
          user: { facilityId: 23425, facilityTypeId: 352 },
          body: { itemId: 5001, requestedqty: 300, stockInHand: 20, itemRemarks: 'DHS note', userType: 'DHS' },
        },
        saveRes
      );
      assert.equal(saveRes.out.statusCode, 201);
      assert.equal(saveRes.out.body.nocItemId, 888);

      const insertCall = calls.find((c) => /INSERT INTO MASCGMSCNOCITEMS/i.test(c.sql));
      assert.ok(insertCall);
      assert.match(insertCall.sql, /CMHOAPPLIEDDTTIME/i);
      assert.equal(insertCall.binds.cgmsclRemarks, null);
      assert.equal(insertCall.binds.approvedQty, 30);
      assert.equal(insertCall.binds.bookedQty, 0);

      // Update item for DHS DH facility (352)
      const updRes = makeRes();
      await monthlyIndentController.updateNocItem(
        {
          params: { nocItemId: '888' },
          user: { facilityId: 23425, facilityTypeId: 352 },
          body: { requestedqty: 200, stockInHand: 15, itemRemarks: 'Updated DHS', userType: 'DHS' },
        },
        updRes
      );
      assert.equal(updRes.out.statusCode, 200);
      const updateCall = calls.find((c) => /UPDATE MASCGMSCNOCITEMS SET/i.test(c.sql));
      assert.ok(updateCall);
      assert.match(updateCall.sql, /CMHOAPPLIEDDTTIME\s*=\s*SYSDATE/i);
      assert.ok(!/CGMSCLREMARKS\s*=/i.test(updateCall.sql));
      assert.equal(updateCall.binds.appqty, 20);

      // Complete NOC clears CGMSCLREMARKS and updates CMHOAPPLIEDDTTIME for 352/353
      const compRes = makeRes();
      await monthlyIndentController.completeNoc(
        {
          params: { nocId: '77' },
          user: { facilityId: 23425, facilityTypeId: 352 },
          body: { userType: 'DHS' },
        },
        compRes
      );
      assert.equal(compRes.out.statusCode, 200);
      const cmhoCompUpd = calls.find((c) => /SET CGMSCLREMARKS = NULL/i.test(c.sql));
      assert.ok(cmhoCompUpd);
    } finally {
      db.execute = origExecute;
      db.getConnection = origGetConnection;
    }
  });
});
