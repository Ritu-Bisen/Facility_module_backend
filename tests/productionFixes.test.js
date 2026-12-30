const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const db = require('../src/config/db');
const wardIssueModel = require('../src/models/wardIssueModel');
const inFacilityTransferController = require('../src/controllers/inFacilityTransferController');
const warehouseReceiptModel = require('../src/models/warehouseReceiptModel');
const medicalCollegeAiModel = require('../src/models/medicalCollegeAiModel');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const schemaHelper = require('../src/utils/schemaHelper');
const userService = require('../src/services/userService');
const { errorHandler } = require('../src/middleware/errorMiddleware');

describe('Production Bug Fixes Verification', () => {
  beforeEach(() => {
    schemaHelper.resetNocPermissionCache();
  });

  it('1. wardIssueModel.updateIssueItem handles 5-key payloads without issueId (prevents NJS-098)', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds, opts) => {
      calls.push({ sql, binds, opts });
      return { rowsAffected: 1 };
    };

    try {
      await wardIssueModel.updateIssueItem({
        itemId: 101,
        curStock: 50,
        allotted: 10,
        issueQty: 10,
        issueItemId: 999
      });

      assert.equal(calls.length, 1);
      const { sql, binds } = calls[0];
      assert.ok(!/IssueID\s*=/i.test(sql), 'Should omit IssueID = :issueId when issueId is not provided');
      const placeholders = Array.from(new Set((sql.match(/:([a-zA-Z0-9_]+)/g) || []).map((p) => p.slice(1))));
      assert.deepEqual(placeholders.sort(), Object.keys(binds).sort());
      assert.equal(binds.issueItemId, 999);
    } finally {
      db.execute = origExecute;
    }
  });

  it('1b. wardIssueModel.updateIssueItem handles 6-key payloads with issueId cleanly', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rowsAffected: 1 };
    };

    try {
      await wardIssueModel.updateIssueItem({
        issueId: 55,
        itemId: 101,
        curStock: 50,
        allotted: 10,
        issueQty: 10,
        issueItemId: 999
      });

      assert.equal(calls.length, 1);
      const { sql, binds } = calls[0];
      const placeholders = Array.from(new Set((sql.match(/:([a-zA-Z0-9_]+)/g) || []).map((p) => p.slice(1))));
      assert.deepEqual(placeholders.sort(), Object.keys(binds).sort());
      assert.equal(binds.issueId, 55);
    } finally {
      db.execute = origExecute;
    }
  });

  it('2. getInFacilityTransferList rejects non-numeric query params and uses NO_PARALLEL + numeric binds', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      return {
        out,
        status(c) { out.statusCode = c; return this; },
        json(b) { out.body = b; return this; }
      };
    };

    try {
      const badRes = makeRes();
      await inFacilityTransferController.getInFacilityTransferList(
        { query: { facilityId: 'abc', accYearId: '547' }, originalUrl: '/api/in-facility-transfer/list' },
        badRes
      );
      assert.equal(badRes.out.statusCode, 400);
      assert.equal(calls.length, 0);

      const goodRes = makeRes();
      await inFacilityTransferController.getInFacilityTransferList(
        { query: { facilityId: '23197', accYearId: '547', status: 'IR' }, originalUrl: '/api/in-facility-transfer/list' },
        goodRes
      );
      assert.equal(goodRes.out.statusCode, 200);
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /\/\*\+\s*NO_PARALLEL\s*\*\//);
      assert.match(calls[0].sql, /TRUNC\(a\.IssueDate\)\s+BETWEEN\s+TRUNC\(m1\.StartDate\)/i);
      assert.strictEqual(typeof calls[0].binds.facilityId, 'number');
      assert.strictEqual(typeof calls[0].binds.accYearId, 'number');
      assert.equal(calls[0].binds.facilityId, 23197);
      assert.equal(calls[0].binds.accYearId, 547);
    } finally {
      db.execute = origExecute;
    }
  });

  it('3. NOCApplyPermission resolution avoids ORA-00904 across schema variants', async () => {
    const executed = [];
    const origExecute = db.execute;

    // Variant A: Column absent from both MASFACILITYTYPES and MASFACILITIES
    db.execute = async (sql, binds) => {
      executed.push({ sql, binds });
      if (sql.includes('USER_TAB_COLUMNS')) return { rows: [] };
      return { rows: [] };
    };

    try {
      await medicalCollegeAiModel.getMcHospitalAiVsIssuance(23393);
      const mcSql = executed.find((c) => c.sql.includes('from anualindent a'));
      assert.ok(mcSql);
      assert.ok(!/t\.NOCApplyPermission/i.test(mcSql.sql));
      assert.match(mcSql.sql, /'N' as NOCPermission/i);

      // Variant B: Column on MASFACILITIES instead of MASFACILITYTYPES
      schemaHelper.resetNocPermissionCache();
      executed.length = 0;
      db.execute = async (sql, binds) => {
        executed.push({ sql, binds });
        if (sql.includes('USER_TAB_COLUMNS')) return { rows: [{ TABLE_NAME: 'MASFACILITIES' }] };
        return { rows: [] };
      };

      await monthlyIndentModel.getAgainstApprovalIndentItemsForFacility(23393, 1);
      const miSql = executed.find((c) => c.sql.includes('from anualindent a'));
      assert.ok(miSql);
      assert.match(miSql.sql, /nvl\(f\.NOCApplyPermission,'N'\)/i);
      assert.ok(!/t\.NOCApplyPermission/i.test(miSql.sql));
    } finally {
      db.execute = origExecute;
    }
  });

  it('4. warehouseReceiptModel.completeFacilityReceipt counts batch ShortQty when ri.ShortQty is 0/null and rejects true mismatch', async () => {
    const origGetConnection = db.getConnection;

    // Valid short receipt stored on tbFacilityReceiptBatches
    db.getConnection = async () => ({
      async execute(sql) {
        if (sql.includes('COUNT(1) AS ITEM_COUNT')) return { rows: [[1]] };
        if (sql.includes('BatchTotal')) return { rows: [[80, 20, 100]] };
        if (sql.includes('as whIssueQty')) return { rows: [[80, 20, 100]] };
        if (sql.includes('rfb.ExpDate')) return { rows: [] };
        return { rowsAffected: 1 };
      },
      async commit() {},
      async rollback() {},
      async close() {}
    });

    try {
      const ok = await warehouseReceiptModel.completeFacilityReceipt(10, 23197);
      assert.equal(ok.success, true);

      // True mismatch must still throw exact validation message
      db.getConnection = async () => ({
        async execute(sql) {
          if (sql.includes('COUNT(1) AS ITEM_COUNT')) return { rows: [[1]] };
          if (sql.includes('BatchTotal')) return { rows: [[80, 10, 90]] };
          if (sql.includes('as whIssueQty')) return { rows: [[80, 10, 100]] };
          return { rows: [] };
        },
        async commit() {},
        async rollback() {},
        async close() {}
      });

      await assert.rejects(
        () => warehouseReceiptModel.completeFacilityReceipt(10, 23197),
        /Receipt Quantity \+ Short Quantity does not match Warehouse Issue Quantity\./
      );
    } finally {
      db.getConnection = origGetConnection;
    }
  });

  it('5. db.getPoolStats returns expected keys and no controller/model calls oracledb.getConnection directly', () => {
    const stats = db.getPoolStats();
    assert.ok('connectionsOpen' in stats);
    assert.ok('connectionsInUse' in stats);
    assert.ok('poolMin' in stats);
    assert.ok('poolMax' in stats);

    const srcRoot = path.resolve(__dirname, '../src');
    const directCalls = [];
    function scan(dir) {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) scan(full);
        else if (full.endsWith('.js') && !full.endsWith(path.join('config', 'db.js'))) {
          const content = fs.readFileSync(full, 'utf8');
          if (/oracledb['"]?\)?\.getConnection\s*\(/.test(content)) {
            directCalls.push(full);
          }
        }
      }
    }
    scan(srcRoot);
    assert.deepEqual(directCalls, [], `Found direct oracledb.getConnection() bypassing db.js: ${directCalls.join(', ')}`);
  });

  it('6. errorHandler logs route, method, status, and error code without leaking ORA messages to client', () => {
    const logs = [];
    const origErr = console.error;
    console.error = (m) => logs.push(m);

    const out = { status: null, body: null };
    const res = {
      locals: {},
      status(c) { out.status = c; return this; },
      json(b) { out.body = b; return this; }
    };

    try {
      const err = new Error('ORA-00904: invalid identifier');
      err.errorNum = 904;
      errorHandler(err, { method: 'GET', originalUrl: '/api/test/route' }, res, () => {});
      assert.equal(out.status, 500);
      assert.equal(out.body.message, 'An unexpected error occurred. Please try again later.');
      assert.ok(logs.some((l) => l.includes('route=/api/test/route') && l.includes('code=904')));
    } finally {
      console.error = origErr;
    }
  });

  it('7. userService.getUserMenus fetches all modules and screens in a single DB query without N+1 pool burst', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          { MODULEID: 1, MODULENAME: 'Master', MODULEURL: '/masters', MODULENO: 1, SCREENID: 10, SCREENNAME: 'Wards', SCREENURL: '/masters/facility-wards', SCREENNO: 1 },
          { MODULEID: 1, MODULENAME: 'Master', MODULEURL: '/masters', MODULENO: 1, SCREENID: 11, SCREENNAME: 'Info', SCREENURL: '/masters/facility-information', SCREENNO: 2 },
          { MODULEID: 2, MODULENAME: 'Reports', MODULEURL: '/reports', MODULENO: 2, SCREENID: 20, SCREENNAME: 'Stock', SCREENURL: '/reports/stock', SCREENNO: 1 }
        ]
      };
    };

    try {
      const menus = await userService.getUserMenus(42);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].binds.userId, 42);
      assert.equal(menus.length, 2);
      assert.equal(menus[0].screens.length, 2);
      assert.equal(menus[1].screens.length, 1);
      assert.equal(menus[0].screens[0].SCREENID, 10);
    } finally {
      db.execute = origExecute;
    }
  });

  it('8. db.execute and db.getConnection().close() call close() with 0 args instead of undefined (prevents NJS-005 leak)', async () => {
    const closeCalls = [];
    const origGetPool = db.oracledb.getPool;
    db.oracledb.getPool = () => ({
      status: db.oracledb.POOL_STATUS_OPEN,
      connectionsOpen: 1,
      connectionsInUse: 0,
      poolMin: 1,
      poolMax: 15,
      getConnection: async () => ({
        callTimeout: 0,
        execute: async () => ({ rows: [[1]] }),
        close: async function (...args) {
          closeCalls.push(args);
          if (args.length > 0 && args[0] === undefined) {
            const err = new Error('NJS-005: invalid value for parameter 1');
            err.code = 'NJS-005';
            throw err;
          }
        }
      })
    });

    try {
      await db.execute('SELECT 1 FROM DUAL');
      const conn = await db.getConnection();
      await conn.close();
      assert.equal(closeCalls.length, 2);
      assert.equal(closeCalls[0].length, 0);
      assert.equal(closeCalls[1].length, 0);
    } finally {
      db.oracledb.getPool = origGetPool;
    }
  });

  it('9. warehouseReceiptModel propagates DB errors instead of silently returning mock Raipur data', async () => {
    const origExecute = db.execute;
    db.execute = async () => {
      const err = new Error('NJS-040: connection request timeout');
      err.code = 'NJS-040';
      throw err;
    };

    try {
      await assert.rejects(
        () => warehouseReceiptModel.getWarehouseIndents(123, 547),
        /NJS-040/
      );
      await assert.rejects(
        () => warehouseReceiptModel.getFinancialYears(),
        /NJS-040/
      );
    } finally {
      db.execute = origExecute;
    }
  });

  it('10. db.getConnection() drops broken/timeout connections and falls back to drop:true if close() fails', async () => {
    await db.close();
    const closeCalls = [];
    const origGetPool = db.oracledb.getPool;
    let failFirstClose = true;

    db.oracledb.getPool = () => ({
      status: db.oracledb.POOL_STATUS_OPEN,
      connectionsOpen: 2,
      connectionsInUse: 1,
      poolMin: 1,
      poolMax: 15,
      close: async () => {},
      getConnection: async () => ({
        callTimeout: 0,
        execute: async () => {
          const err = new Error('ORA-03113: end-of-file on communication channel');
          err.errorNum = 3113;
          throw err;
        },
        close: async function (...args) {
          closeCalls.push(args);
          if (failFirstClose && args.length === 0) {
            failFirstClose = false;
            throw new Error('NJS-500: connection is broken');
          }
        }
      })
    });

    try {
      // Case A: execute hits ORA-03113 -> close() automatically passes { drop: true }
      const connA = await db.getConnection();
      await assert.rejects(() => connA.execute('SELECT 1 FROM DUAL'), /ORA-03113/);
      await connA.close();
      await connA.close(); // idempotent second close should be a no-op
      assert.equal(closeCalls.length, 1);
      assert.deepEqual(closeCalls[0], [{ drop: true }]);

      // Case B: normal close() throws -> falls back to close({ drop: true })
      closeCalls.length = 0;
      const connB = await db.getConnection();
      await connB.close();
      assert.equal(closeCalls.length, 2);
      assert.equal(closeCalls[0].length, 0);
      assert.deepEqual(closeCalls[1], [{ drop: true }]);
    } finally {
      await db.close();
      db.oracledb.getPool = origGetPool;
    }
  });
});
