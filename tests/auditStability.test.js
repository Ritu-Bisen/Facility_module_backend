const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const indentToOtherFacilityModel = require('../src/models/indentToOtherFacilityModel');
const storageLocationModel = require('../src/models/storageLocationModel');
const { startup } = require('../src/server');

describe('Oracle Pool, Concurrency, and Server Stability Audit Tests', () => {
  const origGetPool = db.oracledb.getPool;
  const origCreatePool = db.oracledb.createPool;
  const origExecute = db.execute;
  const origGetConnection = db.getConnection;

  afterEach(async () => {
    await db.close();
    db.oracledb.getPool = origGetPool;
    db.oracledb.createPool = origCreatePool;
    db.execute = origExecute;
    db.getConnection = origGetConnection;
  });

  it('1. Initializes single Oracle pool with stmtCacheSize and prevents duplicate pool creation under concurrent calls', async () => {
    let createPoolCalls = 0;
    let connectionsInUse = 0;
    let createdOpts = null;

    db.oracledb.getPool = () => {
      throw new Error('NJS-047: pool does not exist');
    };
    db.oracledb.createPool = async (opts) => {
      createPoolCalls++;
      createdOpts = opts;
      await new Promise((r) => setTimeout(r, 20));
      return {
        status: db.oracledb.POOL_STATUS_OPEN,
        connectionsOpen: 5,
        get connectionsInUse() {
          return connectionsInUse;
        },
        poolMin: opts.poolMin,
        poolMax: opts.poolMax,
        poolIncrement: opts.poolIncrement,
        poolTimeout: opts.poolTimeout,
        queueTimeout: opts.queueTimeout,
        poolPingInterval: opts.poolPingInterval,
        stmtCacheSize: opts.stmtCacheSize,
        close: async () => {},
        getConnection: async () => {
          connectionsInUse++;
          let closed = false;
          return {
            callTimeout: 0,
            execute: async () => ({ rows: [{ OK: 1 }] }),
            close: async () => {
              if (!closed) {
                closed = true;
                connectionsInUse--;
              }
            }
          };
        }
      };
    };

    const results = await Promise.all(
      Array.from({ length: 15 }, () => db.execute('SELECT 1 AS OK FROM DUAL'))
    );

    assert.equal(createPoolCalls, 1, 'Pool must be initialized only once across concurrent callers');
    assert.ok(createdOpts.stmtCacheSize >= 1);
    assert.ok(createdOpts.poolMin <= createdOpts.poolMax);
    assert.equal(results.length, 15);
    assert.equal(connectionsInUse, 0, 'All pooled connections must be released after concurrent queries');
  });

  it('2. Retries broken connection errors without leaking connections and does NOT retry non-recoverable SQL errors', async () => {
    let connectionsInUse = 0;
    let droppedCount = 0;
    let brokenAttempts = 0;
    let sqlErrorAttempts = 0;

    db.oracledb.getPool = () => ({
      status: db.oracledb.POOL_STATUS_OPEN,
      connectionsOpen: 2,
      get connectionsInUse() {
        return connectionsInUse;
      },
      poolMin: 1,
      poolMax: 10,
      close: async () => {},
      getConnection: async () => {
        connectionsInUse++;
        let closed = false;
        return {
          callTimeout: 0,
          execute: async (sql) => {
            if (sql.includes('BROKEN_TEST')) {
              brokenAttempts++;
              if (brokenAttempts === 1) {
                const err = new Error('ORA-03113: end-of-file on communication channel');
                err.errorNum = 3113;
                throw err;
              }
              return { rows: [{ RECOVERED: 1 }] };
            }
            if (sql.includes('SQL_BAD_COLUMN')) {
              sqlErrorAttempts++;
              const err = new Error('ORA-00904: "NO_SUCH_COL": invalid identifier');
              err.errorNum = 904;
              throw err;
            }
            return { rows: [] };
          },
          close: async (opts) => {
            if (!closed) {
              closed = true;
              connectionsInUse--;
              if (opts && opts.drop === true) droppedCount++;
            }
          }
        };
      }
    });

    const recovered = await db.execute('SELECT 1 FROM BROKEN_TEST');
    assert.equal(recovered.rows[0].RECOVERED, 1);
    assert.equal(brokenAttempts, 2);
    assert.equal(droppedCount, 1);
    assert.equal(connectionsInUse, 0);

    await assert.rejects(() => db.execute('SELECT NO_SUCH_COL FROM SQL_BAD_COLUMN'), /ORA-00904/);
    assert.equal(sqlErrorAttempts, 1, 'Non-recoverable SQL errors must not be retried');
    assert.equal(connectionsInUse, 0, 'No connection leak after SQL error');
  });

  it('3. getItemStockDetails bounds concurrent sub-queries, propagates fatal DB errors, and tolerates auxiliary failures', async () => {
    let activeQueries = 0;
    let maxConcurrent = 0;

    db.execute = async (sql) => {
      activeQueries++;
      maxConcurrent = Math.max(maxConcurrent, activeQueries);
      await new Promise((r) => setTimeout(r, 15));
      activeQueries--;

      if (/FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 12 }] };
      if (/FROM masitems m/i.test(sql)) {
        return { rows: [{ UNITCOUNT: 10, STRENGTH1: '500mg', UNIT: 'Tab', ITEMCODE: 'D1', ITEMNAME: 'Drug', EDLCAT: 1, ISEDL: 1, ITEMTYPENAME: 'Tab' }] };
      }
      if (/getQCPassDate/i.test(sql)) {
        throw new Error('ORA-00904: auxiliary function unavailable');
      }
      if (/getStockWH1/i.test(sql)) return { rows: [{ WHSTOCK: '20-5' }] };
      return { rows: [] };
    };

    const details = await monthlyIndentModel.getItemStockDetails(100, 200, false);
    assert.ok(maxConcurrent <= 3, `Expected maxConcurrent <= 3, got ${maxConcurrent}`);
    assert.equal(details.whStock, 200);
    assert.equal(details.qcStock, 50);
    assert.equal(details.estDate, null);

    // Fatal pool exhaustion error must propagate instead of returning bogus 0 stock
    db.execute = async () => {
      const err = new Error('NJS-040: connection request timeout');
      err.code = 'NJS-040';
      throw err;
    };
    await assert.rejects(() => monthlyIndentModel.getItemStockDetails(100, 200, false), /NJS-040/);
  });

  it('4. getNocItems bounds item enrichment concurrency and reuses warehouseId query once', async () => {
    let whQueries = 0;
    let activeQueries = 0;
    let maxConcurrent = 0;

    db.execute = async (sql) => {
      activeQueries++;
      maxConcurrent = Math.max(maxConcurrent, activeQueries);
      try {
        if (/FROM MASCGMSCNOCITEMS b/i.test(sql)) {
          return {
            rows: Array.from({ length: 10 }, (_, idx) => ({
              NOCITEMID: idx + 1,
              ITEMID: 1000 + idx,
              WHSTOCK: null,
              WHSTOCKQCPENDING: null,
              OTHERWHSTOCK: null,
              ESTIMATEDDATE: null
            }))
          };
        }
        if (/^SELECT warehouseid FROM masfacilitywh/i.test(sql.trim())) {
          whQueries++;
          return { rows: [{ WAREHOUSEID: 15 }] };
        }
        await new Promise((r) => setTimeout(r, 10));
        if (/getStockWH1/i.test(sql)) return { rows: [{ WHSTOCK: '5-0' }] };
        return { rows: [] };
      } finally {
        activeQueries--;
      }
    };

    const rows = await monthlyIndentModel.getNocItems(77, 23278, false);
    assert.equal(rows.length, 10);
    assert.equal(whQueries, 1, 'Warehouse ID should be queried once for the facility instead of N times');
    assert.ok(maxConcurrent <= 10, `Expected bounded concurrency, got maxConcurrent=${maxConcurrent}`);
  });

  it('5. server.js prevents duplicate listeners and rejects cleanly on EADDRINUSE', async () => {
    db.oracledb.getPool = () => ({
      status: db.oracledb.POOL_STATUS_OPEN,
      connectionsOpen: 0,
      connectionsInUse: 0,
      poolMin: 0,
      poolMax: 5,
      close: async () => {}
    });

    // Occupy an ephemeral port first to simulate port-in-use
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, resolve));
    const busyPort = blocker.address().port;

    try {
      await assert.rejects(() => startup(busyPort), (err) => err && err.code === 'EADDRINUSE');
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }

    // Now start cleanly on an ephemeral port and verify second startup() reuses active listener
    const s1 = await startup(0);
    try {
      assert.ok(s1.listening);
      const s2 = await startup(s1.address().port);
      assert.strictEqual(s2, s1, 'Duplicate startup() must not open a second listener');
    } finally {
      await new Promise((resolve) => s1.close(resolve));
      await db.close();
    }
  });

  it('6. storageLocationModel.getLocations guards against missing/NaN facilityId (prevents NJS-105) and recognizes NJS-076 pool exhaustion', async () => {
    let executed = false;
    db.execute = async () => {
      executed = true;
      return { rows: [] };
    };

    const emptyRows = await storageLocationModel.getLocations(undefined, 1, 20, '');
    assert.deepEqual(emptyRows, []);
    assert.equal(executed, false, 'Must not hit Oracle with NaN facilityId');

    assert.equal(db.isPoolExhaustedError(new Error('NJS-076: connection request rejected. Pool queue length "queueMax" 500 reached')), true);
  });

  it('7. getNocItems() aborts immediately without fallback when dhsQuery fails with fatal DB error (NJS-123/040/076)', async () => {
    for (const errMsg of [
      'NJS-123: call timeout of 60000 ms exceeded',
      'NJS-040: connection request timeout',
      'NJS-076: connection request rejected. Pool queue length "queueMax" 500 reached'
    ]) {
      let queryCount = 0;
      db.execute = async () => {
        queryCount++;
        throw new Error(errMsg);
      };

      await assert.rejects(
        () => monthlyIndentModel.getNocItems(77, 23278, false, { facilityTypeId: 355, hodId: 2 }),
        (err) => err && err.message.includes(errMsg.slice(0, 7))
      );
      assert.equal(queryCount, 1, `Expected no fallback queries after fatal error: ${errMsg}`);
    }
  });

  it('8. getItemStockDetails() caps concurrent sub-queries at <= 2', async () => {
    let active = 0;
    let maxConcurrent = 0;

    db.execute = async (sql) => {
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      await new Promise((r) => setTimeout(r, 15));
      try {
        if (/SELECT facilitytypeid FROM masfacilities/i.test(sql)) return { rows: [{ FACILITYTYPEID: 355 }] };
        if (/SELECT warehouseid FROM masfacilitywh/i.test(sql)) return { rows: [{ WAREHOUSEID: 15 }] };
        if (/FROM masitems m/i.test(sql)) return { rows: [{ UNITCOUNT: 1, ITEMCODE: 'D1', ITEMNAME: 'Drug', UNIT: 'TAB' }] };
        return { rows: [] };
      } finally {
        active--;
      }
    };

    const details = await monthlyIndentModel.getItemStockDetails(1001, 23278);
    assert.equal(details.itemCode, 'D1');
    assert.ok(maxConcurrent <= 2, `Expected maxConcurrent <= 2, got ${maxConcurrent}`);
  });

  it('9. deleteNoc() and deleteIndent() use single transaction with commit, rollback on error, and close in finally', async () => {
    // Success paths
    const events = [];
    db.execute = async () => ({ rows: [] }); // checkIndentQuery in deleteNoc
    db.getConnection = async () => ({
      execute: async (sql, binds, opts) => {
        events.push({ op: 'execute', sql, autoCommit: opts?.autoCommit });
        return { rowsAffected: 1 };
      },
      commit: async () => events.push({ op: 'commit' }),
      rollback: async () => events.push({ op: 'rollback' }),
      close: async () => events.push({ op: 'close' })
    });

    await monthlyIndentModel.deleteNoc(501);
    assert.deepEqual(
      events.map((e) => e.op),
      ['execute', 'execute', 'commit', 'close']
    );
    assert.equal(events[0].autoCommit, false);
    assert.equal(events[1].autoCommit, false);

    events.length = 0;
    const ok = await indentToOtherFacilityModel.deleteIndent(601);
    assert.equal(ok, true);
    assert.deepEqual(
      events.map((e) => e.op),
      ['execute', 'execute', 'commit', 'close']
    );
    assert.equal(events[0].autoCommit, false);
    assert.equal(events[1].autoCommit, false);

    // Failure paths -> rollback + close
    for (const [label, fn] of [
      ['deleteNoc', () => monthlyIndentModel.deleteNoc(502)],
      ['deleteIndent', () => indentToOtherFacilityModel.deleteIndent(602)]
    ]) {
      const errEvents = [];
      db.getConnection = async () => ({
        execute: async (sql) => {
          errEvents.push({ op: 'execute', sql });
          if (errEvents.length === 2) throw new Error('ORA-02292: child record found');
          return { rowsAffected: 1 };
        },
        commit: async () => errEvents.push({ op: 'commit' }),
        rollback: async () => errEvents.push({ op: 'rollback' }),
        close: async () => errEvents.push({ op: 'close' })
      });

      await assert.rejects(fn, /ORA-02292/);
      assert.deepEqual(
        errEvents.map((e) => e.op),
        ['execute', 'execute', 'rollback', 'close'],
        `${label} must rollback and close connection on failure`
      );
    }
  });

  it('10. completeNoc() runs CMHO item and header UPDATEs in one transaction with commit, rollback on error, and close in finally', async () => {
    const events = [];
    db.execute = async (sql, binds, opts) => {
      events.push({ via: 'db.execute', sql, autoCommit: opts?.autoCommit });
      if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) {
        return { rows: [{ CNT: 1 }] };
      }
      if (/SELECT nci\.SR, nci\.CGMSCLREMARKS/i.test(sql)) {
        return { rows: [{ SR: 11 }] };
      }
      return { rowsAffected: 1 };
    };
    db.getConnection = async () => ({
      execute: async (sql, binds, opts) => {
        events.push({ via: 'conn.execute', sql, autoCommit: opts?.autoCommit });
        return { rowsAffected: 1 };
      },
      commit: async () => events.push({ via: 'commit' }),
      rollback: async () => events.push({ via: 'rollback' }),
      close: async () => events.push({ via: 'close' })
    });

    await monthlyIndentModel.completeNoc(900, { facilityTypeId: 352 });
    const txEvents = events.filter((e) => e.via !== 'db.execute');
    assert.deepEqual(
      txEvents.map((e) => e.via),
      ['conn.execute', 'conn.execute', 'commit', 'close']
    );
    assert.match(txEvents[0].sql, /UPDATE MASCGMSCNOCITEMS/i);
    assert.match(txEvents[1].sql, /UPDATE MASCGMSCNOC SET STATUS = 'C'/i);
    assert.equal(txEvents[0].autoCommit, false);
    assert.equal(txEvents[1].autoCommit, false);

    // Non-352/353 path executes single header update via db.execute with autoCommit: true
    events.length = 0;
    await monthlyIndentModel.completeNoc(901, { facilityTypeId: 355 });
    const headerExec = events.find((e) => e.via === 'db.execute' && /UPDATE MASCGMSCNOC SET STATUS = 'C'/i.test(e.sql));
    assert.ok(headerExec, 'Expected single header update via db.execute for non-CMHO facility');
    assert.equal(headerExec.autoCommit, true);
    assert.equal(events.some((e) => e.via === 'conn.execute'), false);

    // Rollback + close when second UPDATE fails (and rollback/close errors must not hide original error)
    const errEvents = [];
    db.getConnection = async () => ({
      execute: async (sql) => {
        errEvents.push({ via: 'conn.execute', sql });
        if (/UPDATE MASCGMSCNOC SET STATUS = 'C'/i.test(sql)) {
          throw new Error('ORA-02049: timeout: distributed transaction waiting for lock');
        }
        return { rowsAffected: 1 };
      },
      commit: async () => errEvents.push({ via: 'commit' }),
      rollback: async () => errEvents.push({ via: 'rollback' }),
      close: async () => errEvents.push({ via: 'close' })
    });

    await assert.rejects(
      () => monthlyIndentModel.completeNoc(902, { facilityTypeId: 353 }),
      /ORA-02049/
    );
    assert.deepEqual(
      errEvents.map((e) => e.via),
      ['conn.execute', 'conn.execute', 'rollback', 'close']
    );
  });

  it('11. resolveFacilityIndentProfile() rethrows fatal Oracle pool errors, preserves ordinary fallback, and prevents getNocItems() fallback cascade', async () => {
    for (const errMsg of [
      'NJS-040: connection request timeout',
      'NJS-047: pool does not exist',
      'NJS-076: connection request rejected. Pool queue length "queueMax" 500 reached',
      'NJS-123: call timeout of 60000 ms exceeded'
    ]) {
      let queryCount = 0;
      db.execute = async () => {
        queryCount++;
        throw new Error(errMsg);
      };

      await assert.rejects(
        () => monthlyIndentModel.resolveFacilityIndentProfile(23278, { facilityTypeId: 355 }),
        (err) => err && err.message.includes(errMsg.slice(0, 7))
      );
      assert.equal(queryCount, 1);

      queryCount = 0;
      await assert.rejects(
        () => monthlyIndentModel.getNocItems(77, 23278, false),
        (err) => err && err.message.includes(errMsg.slice(0, 7))
      );
      assert.equal(queryCount, 1, `Expected getNocItems() to abort with 0 fallback queries on ${errMsg}`);
    }

    // Ordinary SQL error must preserve existing fallback behavior
    db.execute = async () => {
      throw new Error('ORA-00904: invalid identifier');
    };
    const fallbackProfile = await monthlyIndentModel.resolveFacilityIndentProfile(23278, { facilityTypeId: 355 });
    assert.equal(fallbackProfile.facilityTypeId, '355');
    assert.equal(fallbackProfile.isDHS, true);
  });

  it('12. completeNoc() propagates fatal DB errors in facRes/cmhoSelRes without running UPDATEs and preserves ORA-00904 fallback', async () => {
    for (const errMsg of [
      'NJS-040: connection request timeout',
      'NJS-047: pool does not exist',
      'NJS-076: connection request rejected. Pool queue length "queueMax" 500 reached',
      'NJS-123: call timeout of 60000 ms exceeded'
    ]) {
      // Fatal error during facRes lookup
      const facSqls = [];
      db.execute = async (sql) => {
        facSqls.push(sql);
        if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
        if (/SELECT f\.FACILITYTYPEID/i.test(sql)) throw new Error(errMsg);
        return { rowsAffected: 1 };
      };
      await assert.rejects(
        () => monthlyIndentModel.completeNoc(910),
        (err) => err && err.message.includes(errMsg.slice(0, 7))
      );
      assert.equal(
        facSqls.some((s) => /^\s*UPDATE\b/i.test(s)),
        false,
        `No UPDATE must execute after fatal facRes error (${errMsg})`
      );

      // Fatal error during cmhoSelRes lookup
      const cmhoSqls = [];
      db.execute = async (sql) => {
        cmhoSqls.push(sql);
        if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
        if (/SELECT nci\.SR, nci\.CGMSCLREMARKS/i.test(sql)) throw new Error(errMsg);
        return { rowsAffected: 1 };
      };
      await assert.rejects(
        () => monthlyIndentModel.completeNoc(911, { facilityTypeId: 352 }),
        (err) => err && err.message.includes(errMsg.slice(0, 7))
      );
      assert.equal(
        cmhoSqls.some((s) => /^\s*UPDATE\b/i.test(s)),
        false,
        `No UPDATE must execute after fatal cmhoSelRes error (${errMsg})`
      );
    }

    // Ordinary ORA-00904 errors in facRes & cmhoSelRes preserve { rows: [] } fallback and complete header UPDATE
    const facFallbackCalls = [];
    db.execute = async (sql, binds, opts) => {
      facFallbackCalls.push({ sql, opts });
      if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
      if (/SELECT f\.FACILITYTYPEID/i.test(sql)) throw new Error('ORA-00904: invalid identifier');
      return { rowsAffected: 1 };
    };
    await monthlyIndentModel.completeNoc(912);
    assert.ok(
      facFallbackCalls.some((c) => /UPDATE MASCGMSCNOC SET STATUS = 'C'/i.test(c.sql) && c.opts?.autoCommit === true)
    );

    const cmhoFallbackCalls = [];
    db.execute = async (sql, binds, opts) => {
      cmhoFallbackCalls.push({ sql, opts });
      if (/SELECT COUNT\(\*\) AS CNT FROM MASCGMSCNOCITEMS/i.test(sql)) return { rows: [{ CNT: 1 }] };
      if (/SELECT nci\.SR, nci\.CGMSCLREMARKS/i.test(sql)) throw new Error('ORA-00904: invalid identifier');
      return { rowsAffected: 1 };
    };
    await monthlyIndentModel.completeNoc(913, { facilityTypeId: 353 });
    assert.ok(
      !cmhoFallbackCalls.some((c) => /UPDATE MASCGMSCNOCITEMS/i.test(c.sql)),
      'cmhoSelRes ORA-00904 fallback must skip MASCGMSCNOCITEMS update'
    );
    assert.ok(
      cmhoFallbackCalls.some((c) => /UPDATE MASCGMSCNOC SET STATUS = 'C'/i.test(c.sql) && c.opts?.autoCommit === true)
    );
  });
});
