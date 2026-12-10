const assert = require('assert');
const test = require('node:test');

const db = require('../src/config/db');
const cmhoModel = require('../src/models/cmhoAnnualIndentModel');
const cmhoController = require('../src/controllers/cmhoAnnualIndentController');
const cmhoRoutes = require('../src/routes/cmhoAnnualIndentRoutes');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

test('CMHO Preapproval Report paginated model, controller, and routes', async (t) => {
  await t.test('getCmhoPreapprovalReport paginates 50 rows with offset/limit, filters, and preserves dash', async (st) => {
    let capturedQuery = '';
    let capturedBinds = null;

    st.mock.method(db, 'execute', async (sql, binds) => {
      capturedQuery = sql;
      capturedBinds = binds;
      return {
        rows: [
          {
            SLNO: 0,
            FACILITYNAME: 'CHC Sitapur',
            ITEMCODE: 'AC018',
            ITEMNAME: 'White Petrolium Jelly',
            STRENGTH: 'I.P.',
            FACILITYINDENTQTY: 500,
            CONSUMPTION: 12,
            CURRENTSTOCK: 3,
            BMOAPPROVEDQTY: 500,
            CMHOAPPROVEDQTY: '108',
            TOTAL_COUNT: 120,
            TOTAL_FAC_INDENT_QTY: 1500,
            TOTAL_BMO_APPROVED_QTY: 1200,
            TOTAL_CMHO_APPROVED_QTY: 600
          },
          {
            SLNO: 0,
            FACILITYNAME: 'PHC Vandana',
            ITEMCODE: 'AWC12',
            ITEMNAME: 'Absorbent 400 gms cotton roll',
            STRENGTH: '400gm x 1 rolls',
            FACILITYINDENTQTY: 60,
            CONSUMPTION: 0,
            CURRENTSTOCK: 0,
            BMOAPPROVEDQTY: 0,
            CMHOAPPROVEDQTY: '-',
            TOTAL_COUNT: 120,
            TOTAL_FAC_INDENT_QTY: 1500,
            TOTAL_BMO_APPROVED_QTY: 1200,
            TOTAL_CMHO_APPROVED_QTY: 600
          }
        ]
      };
    });

    const result = await cmhoModel.getCmhoPreapprovalReport(22, 547, {
      page: 2,
      limit: 50,
      itemCode: 'AC018',
      facilityName: 'CHC Sitapur'
    });

    assert.deepStrictEqual(capturedBinds, {
      distId: 22,
      fyId: 547,
      itemCode: 'AC018',
      facilityName: 'CHC Sitapur',
      offset: 50,
      limit: 50
    });
    assert.ok(capturedQuery.includes('mft.hodid = 2'));
    assert.ok(capturedQuery.includes('f.districtid = :distId'));
    assert.ok(capturedQuery.includes('ma.accyrsetid = :fyId'));
    assert.ok(capturedQuery.includes('m.itemcode = :itemCode'));
    assert.ok(capturedQuery.includes('f.facilityname = :facilityName'));
    assert.ok(capturedQuery.includes('OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY'));
    assert.ok(capturedQuery.includes("NVL(TO_CHAR(cmhoapprovedqty), '-') AS cmhoapprovedqty"));

    assert.strictEqual(result.rows.length, 2);
    assert.strictEqual(result.rows[0].slNo, 51);
    assert.strictEqual(result.rows[0].cmhoApprovedQty, '108');
    assert.strictEqual(result.rows[1].slNo, 52);
    assert.strictEqual(result.rows[1].cmhoApprovedQty, '-');

    assert.deepStrictEqual(result.pagination, {
      page: 2,
      limit: 50,
      totalCount: 120,
      hasMore: true
    });
    assert.deepStrictEqual(result.summary, {
      facilityIndentQty: 1500,
      bmoApprovedQty: 1200,
      cmhoApprovedQty: 600
    });
  });

  await t.test('getCmhoPreapprovalReport skips OFFSET/FETCH when all=true for export', async (st) => {
    let capturedQuery = '';
    let capturedBinds = null;

    st.mock.method(db, 'execute', async (sql, binds) => {
      capturedQuery = sql;
      capturedBinds = binds;
      return {
        rows: [
          {
            FACILITYNAME: 'CHC Udaipur',
            ITEMCODE: 'AC018',
            ITEMNAME: 'White Petrolium Jelly',
            STRENGTH: 'I.P.',
            FACILITYINDENTQTY: 5000,
            BMOAPPROVEDQTY: 5000,
            CMHOAPPROVEDQTY: '1081',
            TOTAL_COUNT: 1,
            TOTAL_FAC_INDENT_QTY: 5000,
            TOTAL_BMO_APPROVED_QTY: 5000,
            TOTAL_CMHO_APPROVED_QTY: 1081
          }
        ]
      };
    });

    const result = await cmhoModel.getCmhoPreapprovalReport(22, 547, { all: true });

    assert.deepStrictEqual(capturedBinds, { distId: 22, fyId: 547 });
    assert.ok(!capturedQuery.includes('OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY'));
    assert.strictEqual(result.pagination.hasMore, false);
    assert.strictEqual(result.rows[0].slNo, 1);
  });

  await t.test('getPreapprovalReport returns 403 for non-CMHO users', async () => {
    const req = {
      query: { finYearId: '547', page: '1', limit: '50' },
      user: {
        facilityId: 201,
        facilityTypeCode: 'PHC',
        facilityTypeName: 'PRIMARY HEALTH CENTRE',
        roleName: 'PHC'
      }
    };
    const res = createMockRes();

    await cmhoController.getPreapprovalReport(req, res);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
  });

  await t.test('getPreapprovalReport validates page and limit query params', async () => {
    const req = {
      query: { finYearId: '547', page: '0', limit: '50' },
      user: {
        facilityId: 101,
        districtId: 33,
        facilityTypeCode: 'CMHO',
        roleName: 'CMHO'
      }
    };
    const res = createMockRes();

    await cmhoController.getPreapprovalReport(req, res);

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  await t.test('getPreapprovalReport forwards page, limit, and filters and returns pagination + summary', async (st) => {
    st.mock.method(cmhoModel, 'getFacilityDistrictId', async () => 33);
    st.mock.method(cmhoModel, 'getCmhoPreapprovalReport', async (distId, fyId, opts) => {
      assert.strictEqual(distId, 33);
      assert.strictEqual(fyId, 547);
      assert.deepStrictEqual(opts, {
        page: 2,
        limit: 50,
        all: false,
        itemCode: 'D001',
        facilityName: 'CHC Sitapur'
      });
      return {
        rows: [{ slNo: 51, itemCode: 'D001', itemName: 'Paracetamol', cmhoApprovedQty: '-' }],
        pagination: { page: 2, limit: 50, totalCount: 120, hasMore: true },
        summary: { facilityIndentQty: 100, bmoApprovedQty: 80, cmhoApprovedQty: 60 }
      };
    });

    const req = {
      query: { finYearId: '547', page: '2', limit: '50', itemCode: 'D001', facilityName: 'CHC Sitapur' },
      user: { facilityId: 101, facilityTypeId: 353, roleName: 'CMHO' }
    };
    const res = createMockRes();

    await cmhoController.getPreapprovalReport(req, res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.length, 1);
    assert.deepStrictEqual(res.body.pagination, { page: 2, limit: 50, totalCount: 120, hasMore: true });
    assert.deepStrictEqual(res.body.summary, { facilityIndentQty: 100, bmoApprovedQty: 80, cmhoApprovedQty: 60 });
  });

  await t.test('getPreapprovalReportFilters returns distinct items and facilities', async (st) => {
    st.mock.method(cmhoModel, 'getFacilityDistrictId', async () => 33);
    st.mock.method(cmhoModel, 'getCmhoPreapprovalFilterOptions', async (distId, fyId) => {
      assert.strictEqual(distId, 33);
      assert.strictEqual(fyId, 547);
      return {
        items: [{ itemCode: 'AC018', itemName: 'White Petrolium Jelly' }],
        facilities: ['CHC Sitapur']
      };
    });

    const req = {
      query: { finYearId: '547' },
      user: { facilityId: 101, facilityTypeId: 353, roleName: 'CMHO' }
    };
    const res = createMockRes();

    await cmhoController.getPreapprovalReportFilters(req, res);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.deepStrictEqual(res.body.data, {
      items: [{ itemCode: 'AC018', itemName: 'White Petrolium Jelly' }],
      facilities: ['CHC Sitapur']
    });
  });

  await t.test('cmhoAnnualIndentRoutes registers preapproval-report and preapproval-report-filters', () => {
    const hasReportRoute = cmhoRoutes.stack.some(
      (layer) => layer.route && layer.route.path === '/preapproval-report' && layer.route.methods.get
    );
    const hasFilterRoute = cmhoRoutes.stack.some(
      (layer) => layer.route && layer.route.path === '/preapproval-report-filters' && layer.route.methods.get
    );
    assert.ok(hasReportRoute, 'GET /preapproval-report route should be registered');
    assert.ok(hasFilterRoute, 'GET /preapproval-report-filters route should be registered');
  });

  await t.test('getCmhoDrugs, getCmhoItemApprovalData, and getCmhoAllItemsApprovalData include item strength and categoryName', async (st) => {
    const queries = [];
    st.mock.method(db, 'execute', async (sql) => {
      queries.push(sql);
      return {
        rows: [
          {
            itemId: 10,
            itemCode: 'D452',
            itemName: 'Ranitidine HCL Tablet IP',
            strength: '150mg',
            categoryName: 'DRUGS',
            displayName: 'D452-Ranitidine HCL Tablet IP',
            cmhoApprovedQty: 900000
          }
        ]
      };
    });

    const drugs = await cmhoModel.getCmhoDrugs(22, 547);
    assert.strictEqual(drugs[0].strength, '150mg');
    assert.strictEqual(drugs[0].categoryName, 'DRUGS');
    assert.ok(queries[0].includes('m.strength1 AS "strength"'));
    assert.ok(queries[0].includes('NVL(MAX(mt.categoryname), \'\') AS "categoryName"'));

    const singleItem = await cmhoModel.getCmhoItemApprovalData(22, 547, 10, 101);
    assert.strictEqual(singleItem.itemMeta.categoryName, 'DRUGS');

    const allItems = await cmhoModel.getCmhoAllItemsApprovalData(22, 547, 101);
    assert.strictEqual(allItems[0].itemCode, 'D452');
    assert.strictEqual(allItems[0].itemName, 'Ranitidine HCL Tablet IP');
    assert.strictEqual(allItems[0].strength, '150mg');
    assert.strictEqual(allItems[0].categoryName, 'DRUGS');
    const allItemsSql = queries[queries.length - 1];
    assert.ok(allItemsSql.includes('GROUP BY m.itemid, m.itemcode, m.itemname, m.strength1'));
    assert.ok(allItemsSql.includes('NVL(MAX(mt.categoryname), \'\') AS "categoryName"'));
    assert.ok(allItemsSql.includes('NVL(MAX(mt.categoryname), \'\'),'));

    const summaryItems = await cmhoModel.getCmhoSummaryReport(22, 101, 547);
    assert.strictEqual(summaryItems[0].categoryName, 'DRUGS');
    const summarySql = queries[queries.length - 1];
    assert.ok(summarySql.includes('NVL(MAX(mt.categoryname), \'\') AS "categoryName"'));
    assert.ok(summarySql.includes('NVL(MAX(mt.categoryname), \'\'),'));
  });
});
