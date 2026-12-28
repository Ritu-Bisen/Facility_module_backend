const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/config/db');
const daoAnnualIndentModel = require('../src/models/daoAnnualIndentModel');

describe('DAO Annual Indent Approve All Items', () => {
  it('approveAllDaoItems saves current page edits and bulk-approves all remaining unapproved district items', async () => {
    const origGetConnection = db.getConnection;
    const calls = [];
    let committed = false;

    db.getConnection = async () => ({
      async executeMany(sql, binds, opts) {
        calls.push({ type: 'executeMany', sql, binds, opts });
        return { rowsAffected: binds.length };
      },
      async execute(sql, binds, opts) {
        calls.push({ type: 'execute', sql, binds, opts });
        return { rowsAffected: 42 };
      },
      async commit() {
        committed = true;
      },
      async rollback() {},
      async close() {}
    });

    try {
      const result = await daoAnnualIndentModel.approveAllDaoItems(23633, 548, [
        { anualIndentId: 101, itemId: 10, facilityId: 23001, bmoApprovedQty: 15 },
        { anualIndentId: 102, itemId: 10, facilityId: 23002, bmoApprovedQty: 12 }
      ]);

      assert.equal(result.success, true);
      assert.equal(result.batchUpdatedCount, 2);
      assert.equal(result.bulkUpdatedCount, 42);
      assert.equal(result.count, 44);
      assert.equal(committed, true);

      assert.equal(calls.length, 2);
      assert.equal(calls[0].type, 'executeMany');
      assert.equal(calls[0].binds.length, 2);
      assert.equal(calls[0].binds[0].aprQty, 15);
      assert.equal(calls[0].binds[0].fyId, 548);

      assert.equal(calls[1].type, 'execute');
      assert.match(calls[1].sql, /update\s+\/\*\+\s*NO_PARALLEL\s*\*\/\s+Anualindent\s+a/i);
      assert.match(calls[1].sql, /CMHOAPPROVEDQTY\s*=\s*NVL\(a\.CMHOAPPROVEDQTY,\s*NVL\(a\.facilityindentqty,\s*0\)\)/i);
      assert.match(calls[1].sql, /CMHOAPRSTATUS\s*=\s*'Y'/i);
      assert.match(calls[1].sql, /a\.CMHOAPRSTATUS\s+is\s+null\s+or\s+a\.CMHOAPRSTATUS\s*<>\s*'Y'/i);
      assert.match(calls[1].sql, /mf\.facilitytypeid\s*=\s*371/i);
      assert.equal(calls[1].binds.facId, 23633);
      assert.equal(calls[1].binds.fyId, 548);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('approveAllDaoItems works without currentItems when no drug is selected', async () => {
    const origGetConnection = db.getConnection;
    const calls = [];

    db.getConnection = async () => ({
      async execute(sql, binds) {
        calls.push({ sql, binds });
        return { rowsAffected: 120 };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      const result = await daoAnnualIndentModel.approveAllDaoItems(23633, 548, []);
      assert.equal(result.success, true);
      assert.equal(result.batchUpdatedCount, 0);
      assert.equal(result.bulkUpdatedCount, 120);
      assert.equal(result.count, 120);
      assert.equal(calls.length, 1);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('getDaoDispatchDetails returns totalItemsCount and pendingItemsCount', async () => {
    const origExecute = db.execute;
    db.execute = async (sql) => {
      if (sql.includes('from masanualindent a')) {
        return {
          rows: [{
            DISPATCHNO: 'DISP-001',
            DISPATCHDATE: '23-12-2026',
            CHCAPPROVE: null,
            CMHOAPPROVE: null
          }]
        };
      }
      if (sql.includes('pending_cnt')) {
        return {
          rows: [{
            TOTAL_CNT: 150,
            PENDING_CNT: 0
          }]
        };
      }
      return { rows: [] };
    };

    try {
      const data = await daoAnnualIndentModel.getDaoDispatchDetails(23633, 548);
      assert.equal(data.dispatchNo, 'DISP-001');
      assert.equal(data.isCompleted, false);
      assert.equal(data.hideGeneralTab, false);
      assert.equal(data.totalItemsCount, 150);
      assert.equal(data.pendingItemsCount, 0);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getDaoDrugs and getDaoFacilityItems only fetch pending rows (a.CMHOAPRSTATUS is null) like DAOApproval.aspx.cs', async () => {
    const origExecute = db.execute;
    const queries = [];
    db.execute = async (sql) => {
      queries.push(sql);
      return { rows: [] };
    };

    try {
      await daoAnnualIndentModel.getDaoDrugs(23643, 548, 0);
      await daoAnnualIndentModel.getDaoFacilityItems(23643, 548, 11880);
      assert.equal(queries.length, 2);
      assert.match(queries[0], /a\.CMHOAPRSTATUS\s+is\s+null/i);
      assert.match(queries[1], /a\.CMHOAPRSTATUS\s+is\s+null/i);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getDaoFinYears queries only the future financial year starting from upcoming 1 April', async () => {
    const origExecute = db.execute;
    const calls = [];
    db.execute = async (sql) => {
      calls.push(sql);
      return {
        rows: [{ ACCYRSETID: 548, ACCYEAR: '2027-2028', IS_CURRENT: 'N' }]
      };
    };

    try {
      const years = await daoAnnualIndentModel.getDaoFinYears();
      assert.equal(calls.length, 1);
      assert.match(calls[0], /trunc\(startdate\)\s*>=\s*to_date/i);
      assert.match(calls[0], /-04-01/);
      assert.match(calls[0], /add_months/i);
      assert.deepEqual(years, [{ accYrSetId: 548, accYear: '2027-2028', isCurrent: false }]);
    } finally {
      db.execute = origExecute;
    }
  });

  it('freezeDaoIndent blocks freeze until all items of all facilities under the DAO have CMHOAPRSTATUS = Y', async () => {
    const origGetConnection = db.getConnection;
    const queries = [];

    db.getConnection = async () => ({
      async execute(sql) {
        queries.push(sql);
        if (sql.includes('count(distinct a.facilityid) as cnt')) return { rows: [{ CNT: 4 }] };
        if (sql.includes('select count(facilityid) as cnt')) return { rows: [{ CNT: 4 }] };
        if (sql.includes('sum(totAIcnt) as totAIcnt')) return { rows: [{ TOTAICNT: 10, CHCAPROVCNT: 8 }] };
        if (sql.includes("CMHOAPRSTATUS is null or a.CMHOAPRSTATUS <> 'Y'")) {
          return {
            rows: [
              { ITEMID: 1, FACILITYID: 23001, FACILITYNAME: 'Govt.Ayurveda Dispensary Akalvara', ITEMCODE: 'AGA1' },
              { ITEMID: 2, FACILITYID: 23002, FACILITYNAME: 'Govt.Ayurveda Dispensary Raniparteva', ITEMCODE: 'AGA2' }
            ]
          };
        }
        return { rowsAffected: 0, rows: [] };
      },
      async rollback() {},
      async close() {}
    });

    try {
      const result = await daoAnnualIndentModel.freezeDaoIndent(23633, 548);
      assert.equal(result.success, false);
      assert.equal(result.validationError, 'ITEMS_NOT_APPROVED');
      assert.equal(result.pendingItemsCount, 2);
      assert.match(result.detail, /Govt\.Ayurveda Dispensary Akalvara: AGA1/);
      assert.ok(!queries.some(q => /set\s+CMHOAPPROVE\s*=\s*'C'/i.test(q)), 'Freeze update must not run when unapproved items remain');
      const approvedCheckSql = queries.find(q => q.includes('sum(totAIcnt) as totAIcnt'));
      assert.match(approvedCheckSql, /a\.CMHOAPRSTATUS\s*=\s*'Y'/i);
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('freezeDaoIndent succeeds only when all facilities submitted and all items have CMHOAPRSTATUS = Y', async () => {
    const origGetConnection = db.getConnection;
    const queries = [];

    db.getConnection = async () => ({
      async execute(sql) {
        queries.push(sql);
        if (sql.includes('count(distinct a.facilityid) as cnt')) return { rows: [{ CNT: 4 }] };
        if (sql.includes('select count(facilityid) as cnt')) return { rows: [{ CNT: 4 }] };
        if (sql.includes('sum(totAIcnt) as totAIcnt')) return { rows: [{ TOTAICNT: 10, CHCAPROVCNT: 10 }] };
        if (/set\s+CMHOAPPROVE\s*=\s*'C'/i.test(sql)) return { rowsAffected: 4 };
        return { rows: [] };
      },
      async rollback() {},
      async close() {}
    });

    try {
      const result = await daoAnnualIndentModel.freezeDaoIndent(23633, 548);
      assert.equal(result.success, true);
      assert.equal(result.count, 4);
      assert.ok(queries.some(q => /set\s+CMHOAPPROVE\s*=\s*'C'/i.test(q)));
    } finally {
      db.getConnection = origGetConnection;
    }
  });
});
