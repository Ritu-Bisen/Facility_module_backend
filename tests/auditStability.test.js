const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const db = require('../src/config/db');
const monthlyIndentModel = require('../src/models/monthlyIndentModel');
const { startup } = require('../src/server');

describe('Oracle Pool, Concurrency, and Server Stability Audit Tests', () => {
  const origGetPool = db.oracledb.getPool;
  const origCreatePool = db.oracledb.createPool;
  const origExecute = db.execute;

  afterEach(async () => {
    await db.close();
    db.oracledb.getPool = origGetPool;
    db.oracledb.createPool = origCreatePool;
    db.execute = origExecute;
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
});
