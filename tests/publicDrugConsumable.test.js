const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const db = require('../src/config/db');
const app = require('../src/app');
const publicDrugConsumableModel = require('../src/models/publicDrugConsumableModel');
const publicDrugConsumableController = require('../src/controllers/publicDrugConsumableController');
const publicDrugConsumableRoutes = require('../src/routes/publicDrugConsumableRoutes');

describe('Public Drug & Consumable Warehouses API', () => {
  it('queries active maswarehouses and maps legacy table fields accurately', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            WAREHOUSEID: 101,
            WAREHOUSENAME: 'Raipur Warehouse',
            ADDS: 'Sector 27, Naya Raipur',
            CITY: 'Raipur',
            ZIP: '492015',
            PHONE1: '0771-123456',
            PHONE2: '0771-654321',
            EMAIL: 'wh.raipur@example.gov.in'
          },
          {
            WAREHOUSEID: 102,
            WAREHOUSENAME: 'Bilaspur Warehouse',
            ADDS: null,
            CITY: null,
            ZIP: '  ',
            PHONE1: null,
            PHONE2: null,
            EMAIL: ''
          }
        ]
      };
    };

    try {
      const rows = await publicDrugConsumableModel.getPublicWarehouses();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM maswarehouses/i);
      assert.match(calls[0].sql, /WHERE isactive = 1/i);
      assert.match(calls[0].sql, /address1 \|\| address2 \|\| address3 AS adds/i);
      assert.deepEqual(calls[0].binds, {});

      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], {
        sNo: 1,
        warehouseId: 101,
        warehouseName: 'Raipur Warehouse',
        address: 'Sector 27, Naya Raipur',
        city: 'CITY- Raipur',
        zip: 'ZIP CODE-492015',
        cityName: 'Raipur',
        zipCode: '492015',
        phone1: '0771-123456',
        phone2: '0771-654321',
        email: 'wh.raipur@example.gov.in'
      });

      assert.deepEqual(rows[1], {
        sNo: 2,
        warehouseId: 102,
        warehouseName: 'Bilaspur Warehouse',
        address: null,
        city: null,
        zip: null,
        cityName: null,
        zipCode: null,
        phone1: null,
        phone2: null,
        email: null
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('applies parameterized search filter when search term is provided', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      await publicDrugConsumableModel.getPublicWarehouses({ search: '  Raipur  ' });
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /UPPER\(warehousename\) LIKE UPPER\(:searchPattern\)/i);
      assert.match(calls[0].sql, /UPPER\(NVL\(city, ''\)\) LIKE UPPER\(:searchPattern\)/i);
      assert.match(calls[0].sql, /TO_CHAR\(warehouseid\) LIKE :searchPattern/i);
      assert.deepEqual(calls[0].binds, { searchPattern: '%Raipur%' });
    } finally {
      db.execute = origExecute;
    }
  });

  it('controller returns success response with count and data', async () => {
    const origExecute = db.execute;
    db.execute = async () => ({
      rows: [
        {
          WAREHOUSEID: 103,
          WAREHOUSENAME: 'Durg Warehouse',
          ADDS: 'Station Road',
          CITY: 'Durg',
          ZIP: '491001',
          PHONE1: '9999999999',
          PHONE2: null,
          EMAIL: 'durg@example.gov.in'
        }
      ]
    });

    try {
      let jsonBody = null;
      const req = { query: {} };
      const res = {
        json(payload) {
          jsonBody = payload;
          return this;
        }
      };
      let forwardedErr = null;
      await publicDrugConsumableController.getPublicWarehouses(req, res, (err) => {
        forwardedErr = err;
      });

      assert.equal(forwardedErr, null);
      assert.equal(jsonBody.success, true);
      assert.equal(jsonBody.count, 1);
      assert.equal(jsonBody.data[0].warehouseId, 103);
      assert.equal(jsonBody.data[0].city, 'CITY- Durg');
    } finally {
      db.execute = origExecute;
    }
  });

  it('controller forwards database errors to error middleware', async () => {
    const origExecute = db.execute;
    db.execute = async () => {
      throw new Error('ORA-12541: TNS:no listener');
    };

    try {
      const req = { query: {} };
      const res = { json() {} };
      let forwardedErr = null;
      await publicDrugConsumableController.getPublicWarehouses(req, res, (err) => {
        forwardedErr = err;
      });

      assert.ok(forwardedErr instanceof Error);
      assert.match(forwardedErr.message, /ORA-12541/);
    } finally {
      db.execute = origExecute;
    }
  });

  it('is mounted publicly on app without requiring authentication', async () => {
    const origExecute = db.execute;
    db.execute = async () => ({
      rows: [
        {
          WAREHOUSEID: 105,
          WAREHOUSENAME: 'Jagdalpur Warehouse',
          ADDS: 'Main Road',
          CITY: 'Jagdalpur',
          ZIP: '494001',
          PHONE1: '07782-111222',
          PHONE2: null,
          EMAIL: null
        }
      ]
    });

    try {
      const hasAuthMiddleware = publicDrugConsumableRoutes.stack.some(
        (layer) => layer.name === 'authenticate'
      );
      assert.equal(hasAuthMiddleware, false);

      const response = await new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = '/api/public/drug-consumable/warehouses';
        req.originalUrl = '/api/public/drug-consumable/warehouses';
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let statusCode = 200;
        let body = '';

        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode || statusCode, headers, body });
        };

        app.handle(req, res, reject);
      });

      assert.equal(response.statusCode, 200);
      const parsed = JSON.parse(response.body);
      assert.equal(parsed.success, true);
      assert.equal(parsed.count, 1);
      assert.equal(parsed.data[0].warehouseName, 'Jagdalpur Warehouse');
    } finally {
      db.execute = origExecute;
    }
  });
});

describe('Public Drug & Consumable CGMSCL Current Stock API', () => {
  it('queries CGMSCL current stock with default 50-row pagination and maps table columns accurately', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            EDLCAT: 'EDL',
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol Tablets-500mg',
            SKU: 'TAB',
            READYFORISSUE: 15000,
            PENDING: 2500,
            ISSUEQTY: 8400,
            TOTAL_COUNT: 120
          },
          {
            CATEGORYID: 53,
            CATEGORYNAME: 'SURGICAL CONSUMABLES',
            EDLCAT: 'Non-EDL',
            ITEMCODE: 'S2001',
            ITEMNAME: 'Surgical Gloves-',
            SKU: 'PAIR',
            READYFORISSUE: null,
            PENDING: 1200,
            ISSUEQTY: null,
            TOTAL_COUNT: 120
          }
        ]
      };
    };

    try {
      const { items, pagination } = await publicDrugConsumableModel.getCgmsclCurrentStock();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM tbreceiptbatches b/i);
      assert.match(calls[0].sql, /masaccyearsettings/i);
      assert.match(calls[0].sql, /mi\.ISFREEZ_ITPR IS NULL/i);
      assert.match(calls[0].sql, /COUNT\(\*\) OVER\(\) AS TOTAL_COUNT/i);
      assert.match(calls[0].sql, /HAVING SUM\(NVL\(A\.ReadyForIssue, 0\)\) > 0 OR SUM\(NVL\(A\.Pending, 0\)\) > 0/i);
      assert.match(calls[0].sql, /ORDER BY A\.CategoryID, A\.ITEMCODE/i);
      assert.match(calls[0].sql, /OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY/i);
      assert.deepEqual(calls[0].binds, { offset: 0, limit: 50 });

      assert.equal(items.length, 2);
      assert.deepEqual(items[0], {
        sNo: 1,
        categoryId: 52,
        categoryName: 'DRUGS',
        edlCat: 'EDL',
        itemCode: 'D1001',
        itemName: 'Paracetamol Tablets-500mg',
        sku: 'TAB',
        readyForIssue: 15000,
        pending: 2500,
        issueQty: 8400
      });
      assert.deepEqual(items[1], {
        sNo: 2,
        categoryId: 53,
        categoryName: 'SURGICAL CONSUMABLES',
        edlCat: 'Non-EDL',
        itemCode: 'S2001',
        itemName: 'Surgical Gloves-',
        sku: 'PAIR',
        readyForIssue: 0,
        pending: 1200,
        issueQty: 0
      });

      assert.deepEqual(pagination, {
        page: 1,
        limit: 50,
        offset: 0,
        total: 120,
        totalPages: 3,
        hasMore: true,
        nextPage: 2
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('supports next-page scrolling via page/limit and offset with continuous sNo', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            EDLCAT: 'EDL',
            ITEMCODE: 'D1051',
            ITEMNAME: 'Ibuprofen-400mg',
            SKU: 'TAB',
            READYFORISSUE: 500,
            PENDING: 0,
            ISSUEQTY: 200,
            TOTAL_COUNT: 75
          }
        ]
      };
    };

    try {
      const page2 = await publicDrugConsumableModel.getCgmsclCurrentStock({ page: 2, limit: 50 });
      assert.deepEqual(calls[0].binds, { offset: 50, limit: 50 });
      assert.equal(page2.items[0].sNo, 51);
      assert.deepEqual(page2.pagination, {
        page: 2,
        limit: 50,
        offset: 50,
        total: 75,
        totalPages: 2,
        hasMore: true,
        nextPage: 3
      });

      const byOffset = await publicDrugConsumableModel.getCgmsclCurrentStock({ offset: 74, limit: 50 });
      assert.deepEqual(calls[1].binds, { offset: 74, limit: 50 });
      assert.equal(byOffset.items[0].sNo, 75);
      assert.equal(byOffset.pagination.hasMore, false);
      assert.equal(byOffset.pagination.nextPage, null);

      const clamped = await publicDrugConsumableModel.getCgmsclCurrentStock({ page: -3, limit: 9999 });
      assert.deepEqual(calls[2].binds, { offset: 0, limit: 500 });
      assert.equal(clamped.pagination.page, 1);
      assert.equal(clamped.pagination.limit, 500);
    } finally {
      db.execute = origExecute;
    }
  });

  it('applies parameterized search, categoryId, and edlCat filters when provided', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      const { items, pagination } = await publicDrugConsumableModel.getCgmsclCurrentStock({
        search: ' Paracetamol ',
        categoryId: '52',
        edlCat: 'EDL'
      });
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /UPPER\(A\.itemcode\) LIKE UPPER\(:searchPattern\)/i);
      assert.match(calls[0].sql, /A\.categoryid = :categoryId/i);
      assert.match(calls[0].sql, /UPPER\(A\.edlcat\) = UPPER\(:edlCat\)/i);
      assert.deepEqual(calls[0].binds, {
        offset: 0,
        limit: 50,
        searchPattern: '%Paracetamol%',
        categoryId: '52',
        edlCat: 'EDL'
      });
      assert.equal(items.length, 0);
      assert.equal(pagination.hasMore, false);
      assert.equal(pagination.total, 0);
    } finally {
      db.execute = origExecute;
    }
  });

  it('controller returns success response with asOnDate, pagination metadata, and data', async () => {
    const origExecute = db.execute;
    db.execute = async () => ({
      rows: [
        {
          CATEGORYID: 52,
          CATEGORYNAME: 'DRUGS',
          EDLCAT: 'EDL',
          ITEMCODE: 'D1002',
          ITEMNAME: 'Amoxicillin-500mg',
          SKU: 'CAP',
          READYFORISSUE: 4000,
          PENDING: 0,
          ISSUEQTY: 1500,
          TOTAL_COUNT: 120
        }
      ]
    });

    try {
      let jsonBody = null;
      const req = { query: { page: '2', limit: '50' } };
      const res = {
        json(payload) {
          jsonBody = payload;
          return this;
        }
      };
      let forwardedErr = null;
      await publicDrugConsumableController.getCgmsclCurrentStock(req, res, (err) => {
        forwardedErr = err;
      });

      assert.equal(forwardedErr, null);
      assert.equal(jsonBody.success, true);
      assert.match(jsonBody.asOnDate, /^\d{2}-\d{2}-\d{4}$/);
      assert.equal(jsonBody.count, 1);
      assert.equal(jsonBody.page, 2);
      assert.equal(jsonBody.limit, 50);
      assert.equal(jsonBody.total, 120);
      assert.equal(jsonBody.totalPages, 3);
      assert.equal(jsonBody.hasMore, true);
      assert.equal(jsonBody.nextPage, 3);
      assert.equal(jsonBody.data[0].sNo, 51);
      assert.equal(jsonBody.data[0].itemCode, 'D1002');
      assert.equal(jsonBody.data[0].readyForIssue, 4000);
    } finally {
      db.execute = origExecute;
    }
  });

  it('cgmscl-stock route is mounted publicly on app without requiring authentication', async () => {
    const origExecute = db.execute;
    let capturedBinds = null;
    db.execute = async (sql, binds) => {
      capturedBinds = binds;
      return {
        rows: [
          {
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            EDLCAT: 'EDL',
            ITEMCODE: 'D1005',
            ITEMNAME: 'Metformin-500mg',
            SKU: 'TAB',
            READYFORISSUE: 9000,
            PENDING: 100,
            ISSUEQTY: 3000,
            TOTAL_COUNT: 120
          }
        ]
      };
    };

    try {
      const response = await new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = '/api/public/drug-consumable/cgmscl-stock?page=2&limit=50';
        req.originalUrl = '/api/public/drug-consumable/cgmscl-stock?page=2&limit=50';
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let statusCode = 200;
        let body = '';

        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode || statusCode, headers, body });
        };

        app.handle(req, res, reject);
      });

      assert.equal(response.statusCode, 200);
      assert.deepEqual(capturedBinds, { offset: 50, limit: 50 });
      const parsed = JSON.parse(response.body);
      assert.equal(parsed.success, true);
      assert.match(parsed.asOnDate, /^\d{2}-\d{2}-\d{4}$/);
      assert.equal(parsed.count, 1);
      assert.equal(parsed.page, 2);
      assert.equal(parsed.hasMore, true);
      assert.equal(parsed.nextPage, 3);
      assert.equal(parsed.data[0].sNo, 51);
      assert.equal(parsed.data[0].itemCode, 'D1005');
      assert.equal(parsed.data[0].issueQty, 3000);
    } finally {
      db.execute = origExecute;
    }
  });
});

describe('Public Drug & Consumable Warehouse-wise Current Stock API', () => {
  it('returns warehouse dropdown options including All Warehouses', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          { WAREHOUSEID: 101, WAREHOUSENAME: 'Bilaspur Warehouse' },
          { WAREHOUSEID: 102, WAREHOUSENAME: 'Raipur Warehouse' }
        ]
      };
    };

    try {
      const data = await publicDrugConsumableModel.getWarehouseStockDropdowns();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM maswarehouses/i);
      assert.match(calls[0].sql, /ORDER BY warehousename/i);
      assert.deepEqual(data.warehouses, [
        { warehouseId: 'all', warehouseName: 'All Warehouses' },
        { warehouseId: 101, warehouseName: 'Bilaspur Warehouse' },
        { warehouseId: 102, warehouseName: 'Raipur Warehouse' }
      ]);
    } finally {
      db.execute = origExecute;
    }
  });

  it('queries All Warehouses stock with 50-row pagination and maps all table columns', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            WAREHOUSENAME: 'Raipur Warehouse',
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol-500mg',
            ITEMTYPENAME: 'TABLET',
            SKU: 'TAB',
            READYFORISSUE: 500,
            PENDING: 50,
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            GROUPNAME: 'ANALGESICS',
            EDL: 'EDL',
            TOTAL_COUNT: 80
          }
        ]
      };
    };

    try {
      const result = await publicDrugConsumableModel.getWarehouseWiseStock();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /WHERE mia\.ISFREEZ_ITPR IS NULL/i);
      assert.doesNotMatch(calls[0].sql, /w\.warehouseid = :warehouseId/i);
      assert.match(calls[0].sql, /COUNT\(\*\) OVER\(\) AS TOTAL_COUNT/i);
      assert.match(calls[0].sql, /OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY/i);
      assert.deepEqual(calls[0].binds, { offset: 0, limit: 50 });

      assert.equal(result.warehouseName, 'All Warehouses');
      assert.deepEqual(result.items[0], {
        sNo: 1,
        warehouseName: 'Raipur Warehouse',
        itemCode: 'D1001',
        itemName: 'Paracetamol-500mg',
        itemTypeName: 'TABLET',
        sku: 'TAB',
        readyForIssue: 500,
        pending: 50,
        categoryId: 52,
        categoryName: 'DRUGS',
        groupName: 'ANALGESICS',
        edl: 'EDL'
      });
      assert.deepEqual(result.pagination, {
        page: 1,
        limit: 50,
        offset: 0,
        total: 80,
        totalPages: 2,
        hasMore: true,
        nextPage: 2
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('filters by specific warehouseId, search, categoryId, and paginates page 2', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            WAREHOUSENAME: 'Durg Warehouse',
            ITEMCODE: 'D2051',
            ITEMNAME: 'Azithromycin-500mg',
            ITEMTYPENAME: 'TABLET',
            SKU: 'TAB',
            READYFORISSUE: 250,
            PENDING: 0,
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            GROUPNAME: 'ANTIBIOTICS',
            EDL: null,
            TOTAL_COUNT: 51
          }
        ]
      };
    };

    try {
      const result = await publicDrugConsumableModel.getWarehouseWiseStock({
        warehouseId: '105',
        search: 'Azithro',
        categoryId: '52',
        page: 2,
        limit: 50
      });

      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /AND w\.warehouseid = :warehouseId/i);
      assert.match(calls[0].sql, /mc\.CategoryID = :categoryId/i);
      assert.match(calls[0].sql, /UPPER\(A\.itemcode\) LIKE UPPER\(:searchPattern\)/i);
      assert.deepEqual(calls[0].binds, {
        offset: 50,
        limit: 50,
        warehouseId: '105',
        searchPattern: '%Azithro%',
        categoryId: '52'
      });
      assert.equal(result.warehouseName, 'Durg Warehouse');
      assert.equal(result.items[0].sNo, 51);
      assert.equal(result.items[0].edl, '-');
      assert.equal(result.pagination.hasMore, false);
      assert.equal(result.pagination.nextPage, null);
    } finally {
      db.execute = origExecute;
    }
  });

  it('warehouse-stock and dropdowns routes are publicly accessible via app.handle', async () => {
    const origExecute = db.execute;
    db.execute = async (sql) => {
      if (/FROM maswarehouses\s+ORDER BY/i.test(sql)) {
        return { rows: [{ WAREHOUSEID: 101, WAREHOUSENAME: 'Raipur Warehouse' }] };
      }
      return {
        rows: [
          {
            WAREHOUSENAME: 'Raipur Warehouse',
            ITEMCODE: 'D1009',
            ITEMNAME: 'Ciprofloxacin-500mg',
            ITEMTYPENAME: 'TABLET',
            SKU: 'TAB',
            READYFORISSUE: 300,
            PENDING: 10,
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            GROUPNAME: 'ANTIBIOTICS',
            EDL: 'EDL',
            TOTAL_COUNT: 55
          }
        ]
      };
    };

    const dispatchGet = (url) =>
      new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = url;
        req.originalUrl = url;
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let body = '';
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { res.statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode, headers, body });
        };
        app.handle(req, res, reject);
      });

    try {
      const ddRes = await dispatchGet('/api/public/drug-consumable/warehouse-stock/dropdowns');
      assert.equal(ddRes.statusCode, 200);
      const ddJson = JSON.parse(ddRes.body);
      assert.equal(ddJson.success, true);
      assert.equal(ddJson.data.warehouses.length, 2);

      const stockRes = await dispatchGet('/api/public/drug-consumable/warehouse-stock?warehouseId=101&page=1&limit=50');
      assert.equal(stockRes.statusCode, 200);
      const stockJson = JSON.parse(stockRes.body);
      assert.equal(stockJson.success, true);
      assert.match(stockJson.asOnDate, /^\d{2}-\d{2}-\d{4}$/);
      assert.equal(stockJson.warehouseName, 'Raipur Warehouse');
      assert.equal(stockJson.hasMore, true);
      assert.equal(stockJson.nextPage, 2);
      assert.equal(stockJson.data[0].itemCode, 'D1009');
    } finally {
      db.execute = origExecute;
    }
  });
});

describe('Public Drug & Consumable Drug-wise Warehouse Stock API', () => {
  it('fetches categories and items for default category 52 in dropdowns', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (/FROM masitemcategories/i.test(sql)) {
        return {
          rows: [
            { CATEGORYID: 52, CATEGORYNAME: 'DRUGS' },
            { CATEGORYID: 53, CATEGORYNAME: 'CONSUMABLES' }
          ]
        };
      }
      return {
        rows: [
          {
            ITEMID: 5001,
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol',
            STRENGTH1: '500mg',
            ITEMNAMEDISPLAY: 'D1001 - Paracetamol-500mg'
          }
        ]
      };
    };

    try {
      const data = await publicDrugConsumableModel.getDrugWiseStockDropdowns();
      assert.equal(calls.length, 2);
      assert.equal(data.defaultCategoryId, '52');
      assert.equal(data.categories.length, 2);
      assert.deepEqual(data.items[0], {
        itemId: 5001,
        itemCode: 'D1001',
        itemName: 'Paracetamol',
        strength: '500mg',
        displayName: 'D1001 - Paracetamol-500mg'
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('fetches warehouse-wise stock, totals, drug metadata, and pagination for a given itemId', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      if (/FROM masitems\s+WHERE itemid = :itemId/i.test(sql)) {
        return {
          rows: [
            {
              ITEMID: 5001,
              ITEMCODE: 'D1001',
              ITEMNAME: 'Paracetamol',
              STRENGTH1: '500mg',
              SKU: 'TAB',
              DISPLAYNAME: 'D1001 - Paracetamol-500mg'
            }
          ]
        };
      }
      return {
        rows: [
          {
            WAREHOUSENAME: 'Bilaspur Warehouse',
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol-500mg',
            SKU: 'TAB',
            READYFORISSUE: 1200,
            PENDING: 100,
            ISSUEQTY: 400,
            TOTAL_READY_FOR_ISSUE: 3200,
            TOTAL_PENDING: 250,
            TOTAL_ISSUE_QTY: 900,
            TOTAL_COUNT: 2
          },
          {
            WAREHOUSENAME: 'Raipur Warehouse',
            ITEMCODE: null,
            ITEMNAME: null,
            SKU: null,
            READYFORISSUE: 0,
            PENDING: 0,
            ISSUEQTY: 0,
            TOTAL_READY_FOR_ISSUE: 3200,
            TOTAL_PENDING: 250,
            TOTAL_ISSUE_QTY: 900,
            TOTAL_COUNT: 2
          }
        ]
      };
    };

    try {
      const result = await publicDrugConsumableModel.getDrugWiseWarehouseStock({
        itemId: 5001,
        search: 'Raipur',
        page: 1,
        limit: 50
      });

      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0].binds, { itemId: '5001' });
      assert.match(calls[1].sql, /FROM maswarehouses w/i);
      assert.match(calls[1].sql, /WHERE UPPER\(w\.WAREHOUSENAME\) LIKE UPPER\(:searchPattern\)/i);
      assert.match(calls[1].sql, /OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY/i);
      assert.deepEqual(calls[1].binds, {
        itemId: '5001',
        offset: 0,
        limit: 50,
        searchPattern: '%Raipur%'
      });

      assert.deepEqual(result.drug, {
        itemId: 5001,
        itemCode: 'D1001',
        itemName: 'Paracetamol',
        strength: '500mg',
        sku: 'TAB',
        displayName: 'D1001 - Paracetamol-500mg'
      });
      assert.deepEqual(result.totals, {
        readyForIssue: 3200,
        pending: 250,
        issueQty: 900
      });
      assert.equal(result.items.length, 2);
      assert.equal(result.items[0].sNo, 1);
      assert.equal(result.items[0].warehouseName, 'Bilaspur Warehouse');
      assert.equal(result.items[1].readyForIssue, 0);
      assert.equal(result.pagination.total, 2);
      assert.equal(result.pagination.hasMore, false);
    } finally {
      db.execute = origExecute;
    }
  });

  it('rejects missing itemId with 400 and exposes dropdowns, items, and stock publicly', async () => {
    const origExecute = db.execute;
    db.execute = async (sql) => {
      if (/FROM masitemcategories/i.test(sql)) {
        return { rows: [{ CATEGORYID: 52, CATEGORYNAME: 'DRUGS' }] };
      }
      if (/FROM masitems\s+WHERE masitems\.itemid IN/i.test(sql)) {
        return {
          rows: [{ ITEMID: 5001, ITEMCODE: 'D1001', ITEMNAME: 'Paracetamol', STRENGTH1: '500mg', ITEMNAMEDISPLAY: 'D1001 - Paracetamol-500mg' }]
        };
      }
      if (/FROM masitems\s+WHERE itemid = :itemId/i.test(sql)) {
        return {
          rows: [{ ITEMID: 5001, ITEMCODE: 'D1001', ITEMNAME: 'Paracetamol', STRENGTH1: '500mg', SKU: 'TAB', DISPLAYNAME: 'D1001 - Paracetamol-500mg' }]
        };
      }
      return {
        rows: [
          {
            WAREHOUSENAME: 'Raipur Warehouse',
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol-500mg',
            SKU: 'TAB',
            READYFORISSUE: 500,
            PENDING: 20,
            ISSUEQTY: 150,
            TOTAL_READY_FOR_ISSUE: 500,
            TOTAL_PENDING: 20,
            TOTAL_ISSUE_QTY: 150,
            TOTAL_COUNT: 1
          }
        ]
      };
    };

    const dispatchGet = (url) =>
      new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = url;
        req.originalUrl = url;
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let body = '';
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { res.statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode, headers, body });
        };
        app.handle(req, res, reject);
      });

    try {
      const missingRes = await dispatchGet('/api/public/drug-consumable/drug-wise-stock');
      assert.equal(missingRes.statusCode, 400);

      const ddRes = await dispatchGet('/api/public/drug-consumable/drug-wise-stock/dropdowns');
      assert.equal(ddRes.statusCode, 200);
      assert.equal(JSON.parse(ddRes.body).data.categories.length, 1);

      const itemsRes = await dispatchGet('/api/public/drug-consumable/drug-wise-stock/items?categoryId=52');
      assert.equal(itemsRes.statusCode, 200);
      assert.equal(JSON.parse(itemsRes.body).data[0].itemId, 5001);

      const stockRes = await dispatchGet('/api/public/drug-consumable/drug-wise-stock?itemId=5001');
      assert.equal(stockRes.statusCode, 200);
      const stockJson = JSON.parse(stockRes.body);
      assert.equal(stockJson.success, true);
      assert.equal(stockJson.drugName, 'D1001 - Paracetamol-500mg');
      assert.deepEqual(stockJson.totals, { readyForIssue: 500, pending: 20, issueQty: 150 });
      assert.equal(stockJson.data[0].warehouseName, 'Raipur Warehouse');
    } finally {
      db.execute = origExecute;
    }
  });
});

describe('Public Drug & Consumable Facility Issue Summary API', () => {
  it('returns drug dropdown options from masitems', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          { ITEMCODE: 'D1001', ITEMNAME: 'Paracetamol', ITEMNAMEDISPLAY: 'D1001-Paracetamol' },
          { ITEMCODE: 'D106', ITEMNAME: 'Cetrizine', ITEMNAMEDISPLAY: 'D106-Cetrizine' }
        ]
      };
    };

    try {
      const data = await publicDrugConsumableModel.getFacilityIssueSummaryDropdowns();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM masitems/i);
      assert.match(calls[0].sql, /WHERE ISFREEZ_ITPR IS NULL/i);
      assert.deepEqual(data.drugs, [
        { itemCode: 'all', itemName: '--Select Drug--', displayName: '--Select Drug--' },
        { itemCode: 'D1001', itemName: 'Paracetamol', displayName: 'D1001-Paracetamol' },
        { itemCode: 'D106', itemName: 'Cetrizine', displayName: 'D106-Cetrizine' }
      ]);
    } finally {
      db.execute = origExecute;
    }
  });

  it('queries facility issue summary with DD-MM-YYYY date parsing, itemCode filter, search, and pagination', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            ITEMCODE: 'D106',
            ITEMNAME: 'Cetrizine Tablet IP',
            STRENGTH: '10 mg',
            UNIT: '10 X 10',
            TOTAL_REQUESTED_QTY: 200,
            TOTAL_ISSUED_QTY: 180,
            TOTAL_COUNT: 65
          }
        ]
      };
    };

    try {
      const result = await publicDrugConsumableModel.getFacilityIssueSummary({
        fromDate: '01-12-2026',
        toDate: '07-12-2026',
        itemCode: 'D106',
        search: 'Cetrizine',
        page: 2,
        limit: 50
      });

      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /TRUNC\(tb\.indentdate\) BETWEEN TO_DATE\(:fromDate, 'YYYY-MM-DD'\) AND TO_DATE\(:toDate, 'YYYY-MM-DD'\)/i);
      assert.match(calls[0].sql, /m\.itemcode = :itemCode/i);
      assert.match(calls[0].sql, /OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY/i);
      assert.deepEqual(calls[0].binds, {
        offset: 50,
        limit: 50,
        fromDate: '2026-12-01',
        toDate: '2026-12-07',
        itemCode: 'D106',
        searchPattern: '%Cetrizine%'
      });

      assert.equal(result.fromDate, '01-12-2026');
      assert.equal(result.toDate, '07-12-2026');
      assert.deepEqual(result.items[0], {
        sNo: 51,
        itemCode: 'D106',
        itemName: 'Cetrizine Tablet IP',
        strength: '10 mg',
        unit: '10 X 10',
        totalRequestedQty: 200,
        totalIssuedQty: 180
      });
      assert.deepEqual(result.pagination, {
        page: 2,
        limit: 50,
        offset: 50,
        total: 65,
        totalPages: 2,
        hasMore: true,
        nextPage: 3
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('defaults omitted dates to today and validates invalid or reversed date ranges', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      const defResult = await publicDrugConsumableModel.getFacilityIssueSummary();
      assert.match(defResult.fromDate, /^\d{2}-\d{2}-\d{4}$/);
      assert.equal(defResult.fromDate, defResult.toDate);
      assert.match(calls[0].binds.fromDate, /^\d{4}-\d{2}-\d{2}$/);

      await assert.rejects(
        () => publicDrugConsumableModel.getFacilityIssueSummary({ fromDate: '99-99-2026' }),
        { status: 400 }
      );
      await assert.rejects(
        () => publicDrugConsumableModel.getFacilityIssueSummary({ fromDate: '10-12-2026', toDate: '01-12-2026' }),
        { status: 400 }
      );
    } finally {
      db.execute = origExecute;
    }
  });

  it('exposes facility-issue-summary and dropdowns routes publicly via app.handle', async () => {
    const origExecute = db.execute;
    db.execute = async (sql) => {
      if (/FROM masitems\s+WHERE ISFREEZ_ITPR IS NULL/i.test(sql)) {
        return { rows: [{ ITEMCODE: 'D106', ITEMNAME: 'Cetrizine', ITEMNAMEDISPLAY: 'D106-Cetrizine' }] };
      }
      return {
        rows: [
          {
            ITEMCODE: 'D106',
            ITEMNAME: 'Cetrizine Tablet IP',
            STRENGTH: '10 mg',
            UNIT: '10 X 10',
            TOTAL_REQUESTED_QTY: 50,
            TOTAL_ISSUED_QTY: 50,
            TOTAL_COUNT: 1
          }
        ]
      };
    };

    const dispatchGet = (url) =>
      new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = url;
        req.originalUrl = url;
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let body = '';
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { res.statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode, headers, body });
        };
        app.handle(req, res, reject);
      });

    try {
      const ddRes = await dispatchGet('/api/public/drug-consumable/facility-issue-summary/dropdowns');
      assert.equal(ddRes.statusCode, 200);
      assert.equal(JSON.parse(ddRes.body).data.drugs.length, 2);

      const badDateRes = await dispatchGet('/api/public/drug-consumable/facility-issue-summary?fromDate=invalid');
      assert.equal(badDateRes.statusCode, 400);

      const sumRes = await dispatchGet('/api/public/drug-consumable/facility-issue-summary?fromDate=01-12-2026&toDate=07-12-2026&itemCode=D106');
      assert.equal(sumRes.statusCode, 200);
      const sumJson = JSON.parse(sumRes.body);
      assert.equal(sumJson.success, true);
      assert.equal(sumJson.fromDate, '01-12-2026');
      assert.equal(sumJson.toDate, '07-12-2026');
      assert.equal(sumJson.data[0].itemCode, 'D106');
      assert.equal(sumJson.data[0].totalIssuedQty, 50);
    } finally {
      db.execute = origExecute;
    }
  });
});

describe('Public Drug & Consumable Rate Contract Report API', () => {
  it('returns category-wise valid RC extract summary excluding category 62', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          { CATEGORYID: 52, CATEGORYNAME: 'DRUGS', NOS: 320 },
          { CATEGORYID: 54, CATEGORYNAME: 'SURGICAL', NOS: 140 }
        ]
      };
    };

    try {
      const rows = await publicDrugConsumableModel.getRateContractCategorySummary();
      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM v_rcvalid r/i);
      assert.match(calls[0].sql, /m\.categoryid NOT IN \(62\)/i);
      assert.deepEqual(rows, [
        { sNo: 1, categoryId: 52, categoryName: 'DRUGS', nos: 320 },
        { sNo: 2, categoryId: 54, categoryName: 'SURGICAL', nos: 140 }
      ]);
    } finally {
      db.execute = origExecute;
    }
  });

  it('queries rate contract details with categoryId, search, and 50-row pagination', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            ITEMID: 5001,
            CATEGORYID: 52,
            CATEGORYNAME: 'DRUGS',
            SCHEMENAME: 'TENDER-2026-01',
            ITEMCODE: 'D1001',
            ITEMNAME: 'Paracetamol Tablet',
            ITEMTYPENAME: 'TABLET',
            STRENGTH1: '500mg',
            UNIT: '10 X 10',
            BASICRATE: 12.5,
            TAX: 5,
            RCDURATION: '24 Months',
            RCSTART: '01-01-2026',
            RCENDDT: '31-12-2027',
            GROUPNAME: 'ANALGESICS',
            SUPPLIERNAME: 'ABC Pharma',
            TOTAL_COUNT: 120
          }
        ]
      };
    };

    try {
      const result = await publicDrugConsumableModel.getRateContractReport({
        categoryId: '52',
        search: 'Paracetamol',
        page: 2,
        limit: 50
      });

      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /FROM v_rcvalid r/i);
      assert.match(calls[0].sql, /m\.categoryid = :categoryId/i);
      assert.match(calls[0].sql, /UPPER\(m\.itemcode\) LIKE UPPER\(:searchPattern\)/i);
      assert.match(calls[0].sql, /ORDER BY r\.RCEndDT DESC, m\.itemcode ASC/i);
      assert.match(calls[0].sql, /OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY/i);
      assert.deepEqual(calls[0].binds, {
        offset: 50,
        limit: 50,
        categoryId: '52',
        searchPattern: '%Paracetamol%'
      });

      assert.deepEqual(result.items[0], {
        sNo: 51,
        itemId: 5001,
        categoryId: 52,
        categoryName: 'DRUGS',
        schemeName: 'TENDER-2026-01',
        itemCode: 'D1001',
        itemName: 'Paracetamol Tablet',
        itemTypeName: 'TABLET',
        strength: '500mg',
        unit: '10 X 10',
        basicRate: 12.5,
        tax: 5,
        rcDuration: '24 Months',
        rcStart: '01-01-2026',
        rcEndDate: '31-12-2027',
        groupName: 'ANALGESICS',
        supplierName: 'ABC Pharma'
      });
      assert.deepEqual(result.pagination, {
        page: 2,
        limit: 50,
        offset: 50,
        total: 120,
        totalPages: 3,
        hasMore: true,
        nextPage: 3
      });
    } finally {
      db.execute = origExecute;
    }
  });

  it('exposes rate-contract summary, dropdowns, and report routes publicly via app.handle', async () => {
    const origExecute = db.execute;
    db.execute = async (sql) => {
      if (/COUNT\(DISTINCT itemid\) AS nos/i.test(sql)) {
        return {
          rows: [
            { CATEGORYID: 52, CATEGORYNAME: 'DRUGS', NOS: 300 },
            { CATEGORYID: 54, CATEGORYNAME: 'SURGICAL', NOS: 100 }
          ]
        };
      }
      return {
        rows: [
          {
            ITEMID: 5002,
            CATEGORYID: 54,
            CATEGORYNAME: 'SURGICAL',
            SCHEMENAME: 'TENDER-2026-02',
            ITEMCODE: 'S2001',
            ITEMNAME: 'Disposable Syringe',
            ITEMTYPENAME: 'SURGICAL',
            STRENGTH1: '5ml',
            UNIT: '1 Piece',
            BASICRATE: 2.1,
            TAX: 12,
            RCDURATION: '12 Months',
            RCSTART: '01-02-2026',
            RCENDDT: '31-01-2027',
            GROUPNAME: 'SYRINGES',
            SUPPLIERNAME: 'MedTech India',
            TOTAL_COUNT: 1
          }
        ]
      };
    };

    const dispatchGet = (url) =>
      new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = 'GET';
        req.url = url;
        req.originalUrl = url;
        req.headers = {};
        req.socket = { remoteAddress: '127.0.0.1' };
        req.connection = req.socket;

        const headers = {};
        let body = '';
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
        res.getHeader = (k) => headers[k.toLowerCase()];
        res.removeHeader = (k) => { delete headers[k.toLowerCase()]; };
        res.writeHead = (code) => { res.statusCode = code; return res; };
        res.write = (chunk) => { body += chunk.toString(); return true; };
        res.end = (chunk) => {
          if (chunk) body += chunk.toString();
          resolve({ statusCode: res.statusCode, headers, body });
        };
        app.handle(req, res, reject);
      });

    try {
      const sumRes = await dispatchGet('/api/public/drug-consumable/rate-contract/summary');
      assert.equal(sumRes.statusCode, 200);
      const sumJson = JSON.parse(sumRes.body);
      assert.equal(sumJson.success, true);
      assert.equal(sumJson.totalValidItems, 400);
      assert.equal(sumJson.data.length, 2);

      const ddRes = await dispatchGet('/api/public/drug-consumable/rate-contract/dropdowns');
      assert.equal(ddRes.statusCode, 200);
      const ddJson = JSON.parse(ddRes.body);
      assert.equal(ddJson.data.categories.length, 3);
      assert.equal(ddJson.data.categories[0].categoryId, 'all');

      const repRes = await dispatchGet('/api/public/drug-consumable/rate-contract?categoryId=54');
      assert.equal(repRes.statusCode, 200);
      const repJson = JSON.parse(repRes.body);
      assert.equal(repJson.success, true);
      assert.equal(repJson.data[0].itemCode, 'S2001');
      assert.equal(repJson.data[0].supplierName, 'MedTech India');
    } finally {
      db.execute = origExecute;
    }
  });
});
