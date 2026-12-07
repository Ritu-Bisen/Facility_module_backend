const db = require('../config/db');
const oracledb = require('oracledb');

/**
 * Formats a database field into a trimmed string or null when empty.
 * @param {string|number|null|undefined} value
 * @returns {string|null}
 */
function normalizeText(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Converts a database numeric field to a finite number (defaults to 0).
 * @param {string|number|null|undefined} value
 * @returns {number}
 */
function toNumber(value) {
  if (value === null || value === undefined || value === '') return 0;
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Fetches active warehouses for the public Drug & Consumable portal.
 * Mirrors the legacy warehouse.aspx GridView data from maswarehouses.
 *
 * @param {object} [filters]
 * @param {string} [filters.search] - Optional search filter for warehouse name, city, or ID
 * @returns {Promise<Array<object>>}
 */
async function getPublicWarehouses({ search = '' } = {}) {
  let query = `
    SELECT
      warehouseid,
      warehousename,
      address1 || address2 || address3 AS adds,
      city,
      zip,
      phone1,
      phone2,
      email
    FROM maswarehouses
    WHERE isactive = 1
  `;

  const binds = {};
  const trimmedSearch = typeof search === 'string' ? search.trim() : '';

  if (trimmedSearch) {
    query += `
      AND (
        UPPER(warehousename) LIKE UPPER(:searchPattern)
        OR UPPER(NVL(city, '')) LIKE UPPER(:searchPattern)
        OR TO_CHAR(warehouseid) LIKE :searchPattern
      )
    `;
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  query += `
    ORDER BY warehousename ASC, warehouseid ASC
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  return rows.map((row, index) => {
    const cityName = normalizeText(row.CITY ?? row.city);
    const zipCode = normalizeText(row.ZIP ?? row.zip);

    return {
      sNo: index + 1,
      warehouseId: row.WAREHOUSEID ?? row.warehouseid ?? null,
      warehouseName: normalizeText(row.WAREHOUSENAME ?? row.warehousename),
      address: normalizeText(row.ADDS ?? row.adds),
      city: cityName ? `CITY- ${cityName}` : null,
      zip: zipCode ? `ZIP CODE-${zipCode}` : null,
      cityName,
      zipCode,
      phone1: normalizeText(row.PHONE1 ?? row.phone1),
      phone2: normalizeText(row.PHONE2 ?? row.phone2),
      email: normalizeText(row.EMAIL ?? row.email)
    };
  });
}

/**
 * Normalizes pagination arguments with a default batch size of 50 (max 500).
 * @param {object} params
 * @returns {{ safePage: number, safeLimit: number, safeOffset: number }}
 */
function resolvePagination({ page = null, limit = 50, offset = null } = {}) {
  const parsedLimit = parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 50;

  let safePage = 1;
  let safeOffset = 0;

  if (page !== null && page !== undefined && page !== '') {
    const parsedPage = parseInt(page, 10);
    safePage = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    safeOffset = (safePage - 1) * safeLimit;
  } else if (offset !== null && offset !== undefined && offset !== '') {
    const parsedOffset = parseInt(offset, 10);
    safeOffset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    safePage = Math.floor(safeOffset / safeLimit) + 1;
  }

  return { safePage, safeLimit, safeOffset };
}

/**
 * Builds pagination metadata from Oracle rows containing TOTAL_COUNT.
 * @param {Array<object>} rows
 * @param {number} safePage
 * @param {number} safeLimit
 * @param {number} safeOffset
 * @returns {object}
 */
function buildPaginationMeta(rows, safePage, safeLimit, safeOffset) {
  const firstRowTotal = rows.length > 0
    ? (rows[0].TOTAL_COUNT ?? rows[0].total_count ?? rows[0].totalCount)
    : 0;
  const total = rows.length > 0
    ? (firstRowTotal !== undefined && firstRowTotal !== null ? toNumber(firstRowTotal) : safeOffset + rows.length)
    : 0;
  const totalPages = total > 0 ? Math.ceil(total / safeLimit) : 0;
  const hasMore = rows.length > 0 && (safeOffset + rows.length < total);

  return {
    page: safePage,
    limit: safeLimit,
    offset: safeOffset,
    total,
    totalPages,
    hasMore,
    nextPage: hasMore ? safePage + 1 : null
  };
}

/**
 * Fetches current CGMSCL warehouse stock summary (Ready For Issue, QC Pending, and Current FY Issuance)
 * for the public Drug & Consumable portal with pagination for infinite scroll.
 * Mirrors TotalStock1CGMSCL.aspx.cs.
 *
 * @param {object} [filters]
 * @param {string} [filters.search] - Optional search filter for item code, item name, or category name
 * @param {string|number} [filters.categoryId] - Optional category ID filter
 * @param {string} [filters.edlCat] - Optional EDL category filter ('EDL' or 'Non-EDL')
 * @param {number|string} [filters.page=1] - 1-based page number
 * @param {number|string} [filters.limit=50] - Number of rows per page (default 50, max 500)
 * @param {number|string} [filters.offset] - Optional explicit row offset (used when page is omitted)
 * @returns {Promise<{items: Array<object>, pagination: object}>}
 */
async function getCgmsclCurrentStock({
  search = '',
  categoryId = null,
  edlCat = '',
  page = null,
  limit = 50,
  offset = null
} = {}) {
  const outerConditions = [];
  const { safePage, safeLimit, safeOffset } = resolvePagination({ page, limit, offset });

  const binds = {
    offset: safeOffset,
    limit: safeLimit
  };

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    outerConditions.push(`(
      UPPER(A.itemcode) LIKE UPPER(:searchPattern)
      OR UPPER(A.ItemName || '-' || NVL(A.strength1, '')) LIKE UPPER(:searchPattern)
      OR UPPER(A.categoryname) LIKE UPPER(:searchPattern)
    )`);
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  const trimmedCategoryId = categoryId !== null && categoryId !== undefined ? String(categoryId).trim() : '';
  if (trimmedCategoryId && trimmedCategoryId !== '0' && trimmedCategoryId.toLowerCase() !== 'all') {
    outerConditions.push('A.categoryid = :categoryId');
    binds.categoryId = trimmedCategoryId;
  }

  const trimmedEdlCat = typeof edlCat === 'string' ? edlCat.trim() : '';
  if (trimmedEdlCat && trimmedEdlCat.toLowerCase() !== 'all') {
    outerConditions.push('UPPER(A.edlcat) = UPPER(:edlCat)');
    binds.edlCat = trimmedEdlCat;
  }

  const outerWhereClause = outerConditions.length > 0 ? `WHERE ${outerConditions.join(' AND ')}` : '';

  const query = `
    SELECT
      A.itemcode AS ITEMCODE,
      A.ItemName || '-' || A.strength1 AS ItemName,
      A.SKU,
      (CASE WHEN SUM(A.ReadyForIssue) > 0 THEN SUM(A.ReadyForIssue) ELSE 0 END) AS ReadyForIssue,
      (CASE WHEN SUM(NVL(Pending, 0)) > 0 THEN SUM(NVL(Pending, 0)) ELSE 0 END) AS Pending,
      NVL(iss.issueqty, 0) AS issueqty,
      A.categoryname,
      A.categoryid,
      A.edlcat,
      COUNT(*) OVER() AS TOTAL_COUNT
    FROM
    (
      SELECT
        w.WAREHOUSENAME,
        mc.categoryid,
        CASE WHEN mi.isedl2021 = 'Y' THEN 'EDL' ELSE 'Non-EDL' END AS edlcat,
        mc.categoryname,
        mi.itemid,
        mi.ITEMCODE,
        b.inwno,
        mi.ITEMNAME,
        mi.strength1,
        mi.unit AS SKU,
        (CASE
          WHEN b.qastatus = '1' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0))
          ELSE (CASE WHEN mi.Qctest = 'N' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END) AS ReadyForIssue,
        CASE
          WHEN mi.qctest = 'N' THEN 0
          ELSE (CASE WHEN b.qastatus = 0 OR b.qastatus = 3 THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END AS Pending
      FROM tbreceiptbatches b
      INNER JOIN tbreceiptitems i ON b.receiptitemid = i.receiptitemid
      INNER JOIN tbreceipts t ON t.receiptid = i.receiptid
      INNER JOIN masitems mi ON mi.itemid = i.itemid
      INNER JOIN masitemcategories mc ON mc.CategoryID = mi.CategoryID
      INNER JOIN MASWAREHOUSES w ON w.warehouseid = t.warehouseid
      LEFT OUTER JOIN
      (
        SELECT tb.warehouseid, tbi.itemid, tbo.inwno, SUM(NVL(tbo.issueqty, 0)) AS issueqty
        FROM tboutwards tbo, tbindentitems tbi, tbindents tb
        WHERE tbo.indentitemid = tbi.indentitemid
          AND tbi.indentid = tb.indentid
          AND tb.status = 'C'
        GROUP BY tbi.itemid, tb.warehouseid, tbo.inwno
      ) iq ON b.inwno = iq.inwno AND iq.itemid = i.itemid AND iq.warehouseid = t.warehouseid
      WHERE T.Status = 'C'
        AND (b.ExpDate >= SysDate OR NVL(b.ExpDate, SysDate) >= SysDate)
        AND (b.Whissueblock = 0 OR b.Whissueblock IS NULL)
        AND mi.ISFREEZ_ITPR IS NULL
    ) A
    LEFT OUTER JOIN
    (
      SELECT tbi.itemid, SUM(NVL(tbo.issueqty, 0)) AS issueqty
      FROM tbindents tb
      INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
      INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
      WHERE tb.status = 'C'
        AND tb.issuetype = 'NO'
        AND tb.indentdate BETWEEN
          (SELECT startdate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate)
          AND (SELECT enddate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate)
      GROUP BY tbi.itemid
    ) iss ON iss.itemid = A.itemid
    ${outerWhereClause}
    GROUP BY A.itemcode, A.ItemName, A.strength1, A.SKU, A.categoryname, A.categoryid, iss.issueqty, A.edlcat
    HAVING SUM(NVL(A.ReadyForIssue, 0)) > 0 OR SUM(NVL(A.Pending, 0)) > 0
    ORDER BY A.CategoryID, A.ITEMCODE
    OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const items = rows.map((row, index) => ({
    sNo: safeOffset + index + 1,
    categoryId: row.CATEGORYID ?? row.categoryid ?? row.categoryId ?? null,
    categoryName: normalizeText(row.CATEGORYNAME ?? row.categoryname ?? row.categoryName),
    edlCat: normalizeText(row.EDLCAT ?? row.edlcat ?? row.edlCat),
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode ?? row.itemCode),
    itemName: normalizeText(row.ITEMNAME ?? row.ItemName ?? row.itemName),
    sku: normalizeText(row.SKU ?? row.sku),
    readyForIssue: toNumber(row.READYFORISSUE ?? row.ReadyForIssue ?? row.readyForIssue),
    pending: toNumber(row.PENDING ?? row.Pending ?? row.pending),
    issueQty: toNumber(row.ISSUEQTY ?? row.issueqty ?? row.issueQty)
  }));

  return {
    items,
    pagination: buildPaginationMeta(rows, safePage, safeLimit, safeOffset)
  };
}

/**
 * Fetches warehouse dropdown options for Warehouse-wise Current Stock (RptWarehouseStockCGMSCL.aspx.cs).
 *
 * @returns {Promise<{warehouses: Array<{warehouseId: string|number, warehouseName: string}>}>}
 */
async function getWarehouseStockDropdowns() {
  const query = `
    SELECT warehousename, warehouseid
    FROM maswarehouses
    ORDER BY warehousename
  `;
  const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const warehouses = [
    { warehouseId: 'all', warehouseName: 'All Warehouses' },
    ...rows.map((row) => ({
      warehouseId: row.WAREHOUSEID ?? row.warehouseid ?? null,
      warehouseName: normalizeText(row.WAREHOUSENAME ?? row.warehousename)
    }))
  ];

  return { warehouses };
}

/**
 * Fetches Warehouse-wise Current Stock (Ready For Issue & Under QC) for the public Drug & Consumable portal.
 * Mirrors RptWarehouseStockCGMSCL.aspx.cs (supports both "All Warehouses" and a specific warehouseId) with pagination.
 *
 * @param {object} [filters]
 * @param {string|number} [filters.warehouseId='all'] - Specific warehouse ID, or 'all'/'0'/'10'/empty for all warehouses
 * @param {string} [filters.search] - Optional search filter for item code, item name, warehouse name, category, or group
 * @param {string|number} [filters.categoryId] - Optional category ID filter
 * @param {number|string} [filters.page] - 1-based page number
 * @param {number|string} [filters.limit=50] - Batch size (default 50, max 500)
 * @param {number|string} [filters.offset] - Optional explicit row offset
 * @returns {Promise<{warehouseName: string|null, items: Array<object>, pagination: object}>}
 */
async function getWarehouseWiseStock({
  warehouseId = 'all',
  search = '',
  categoryId = null,
  page = null,
  limit = 50,
  offset = null
} = {}) {
  const { safePage, safeLimit, safeOffset } = resolvePagination({ page, limit, offset });

  const normalizedWarehouseId = warehouseId !== null && warehouseId !== undefined
    ? String(warehouseId).trim()
    : '';
  const isAllWarehouses =
    !normalizedWarehouseId ||
    normalizedWarehouseId.toLowerCase() === 'all' ||
    normalizedWarehouseId === '0' ||
    normalizedWarehouseId === '10';

  const binds = {
    offset: safeOffset,
    limit: safeLimit
  };

  let innerWarehouseFilter = '';
  if (!isAllWarehouses) {
    innerWarehouseFilter = ' AND w.warehouseid = :warehouseId ';
    binds.warehouseId = normalizedWarehouseId;
  }

  const outerConditions = [];
  if (isAllWarehouses) {
    outerConditions.push('mia.ISFREEZ_ITPR IS NULL');
  }

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    outerConditions.push(`(
      UPPER(A.itemcode) LIKE UPPER(:searchPattern)
      OR UPPER(A.ItemName || '-' || NVL(A.strength1, '')) LIKE UPPER(:searchPattern)
      OR UPPER(WAREHOUSENAME) LIKE UPPER(:searchPattern)
      OR UPPER(mc.CategoryName) LIKE UPPER(:searchPattern)
      OR UPPER(NVL(g.groupname, '')) LIKE UPPER(:searchPattern)
    )`);
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  const trimmedCategoryId = categoryId !== null && categoryId !== undefined ? String(categoryId).trim() : '';
  if (trimmedCategoryId && trimmedCategoryId !== '0' && trimmedCategoryId.toLowerCase() !== 'all') {
    outerConditions.push('mc.CategoryID = :categoryId');
    binds.categoryId = trimmedCategoryId;
  }

  const outerWhereClause = outerConditions.length > 0 ? `WHERE ${outerConditions.join(' AND ')}` : '';
  const orderByClause = isAllWarehouses
    ? 'ORDER BY mc.CategoryID, ed.edlcat, WAREHOUSENAME, A.ITEMCODE'
    : 'ORDER BY mc.CategoryID, ed.edlcat, A.ITEMCODE';

  const query = `
    SELECT
      A.itemcode AS ITEMCODE,
      g.groupname,
      A.ItemName || '-' || A.strength1 AS ItemName,
      ty.itemtypename,
      A.SKU,
      (CASE WHEN SUM(NVL(A.ReadyForIssue, 0)) > 0 THEN SUM(NVL(A.ReadyForIssue, 0)) ELSE 0 END) AS ReadyForIssue,
      (CASE WHEN SUM(NVL(Pending, 0)) > 0 THEN SUM(NVL(Pending, 0)) ELSE 0 END) AS Pending,
      WAREHOUSENAME,
      mc.CategoryName,
      mc.CategoryID,
      NVL(ed.edl, '-') AS edl,
      COUNT(*) OVER() AS TOTAL_COUNT
    FROM
    (
      SELECT
        w.WAREHOUSENAME,
        mi.ITEMCODE,
        b.inwno,
        mi.ITEMNAME,
        mi.strength1,
        mi.unit AS SKU,
        (CASE
          WHEN b.qastatus = '1' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0))
          ELSE (CASE WHEN mi.Qctest = 'N' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END) AS ReadyForIssue,
        CASE
          WHEN mi.qctest = 'N' THEN 0
          ELSE (CASE WHEN b.qastatus = 0 OR b.qastatus = 3 THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END AS Pending
      FROM tbreceiptbatches b
      INNER JOIN tbreceiptitems i ON b.receiptitemid = i.receiptitemid
      INNER JOIN tbreceipts t ON t.receiptid = i.receiptid
      INNER JOIN masitems mi ON mi.itemid = i.itemid
      INNER JOIN MASWAREHOUSES w ON w.warehouseid = t.warehouseid
      LEFT OUTER JOIN
      (
        SELECT tb.warehouseid, tbi.itemid, tbo.inwno, SUM(NVL(tbo.issueqty, 0)) AS issueqty
        FROM tboutwards tbo, tbindentitems tbi, tbindents tb
        WHERE tbo.indentitemid = tbi.indentitemid
          AND tbi.indentid = tb.indentid
          AND tb.status = 'C'
          AND tb.notindpdmis IS NULL
          AND tbo.notindpdmis IS NULL
          AND tbi.notindpdmis IS NULL
        GROUP BY tbi.itemid, tb.warehouseid, tbo.inwno
      ) iq ON b.inwno = iq.inwno AND iq.itemid = i.itemid AND iq.warehouseid = t.warehouseid
      WHERE mi.ishide IS NULL
        AND T.Status = 'C'
        AND (b.Whissueblock = 0 OR b.Whissueblock IS NULL)
        AND (b.ExpDate >= SysDate OR NVL(b.ExpDate, SysDate) >= SysDate)
        ${innerWarehouseFilter}
        AND t.notindpdmis IS NULL
        AND b.notindpdmis IS NULL
        AND i.notindpdmis IS NULL
    ) A
    INNER JOIN masitems mia ON mia.ITEMCODE = A.ITEMCODE
    INNER JOIN masitemcategories mc ON mc.CategoryID = mia.CategoryID
    LEFT OUTER JOIN masedl ed ON ed.edlcat = mia.edlcat
    LEFT OUTER JOIN masitemgroups g ON g.groupid = mia.groupid
    LEFT OUTER JOIN masitemtypes ty ON ty.itemtypeid = mia.itemtypeid
    ${outerWhereClause}
    GROUP BY WAREHOUSENAME, A.itemcode, A.ItemName, A.strength1, A.SKU, mc.CategoryID, mc.CategoryName, ed.edl, ed.edlcat, g.groupname, ty.itemtypename
    HAVING SUM(NVL(A.ReadyForIssue, 0)) > 0 OR SUM(NVL(A.Pending, 0)) > 0
    ${orderByClause}
    OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const items = rows.map((row, index) => ({
    sNo: safeOffset + index + 1,
    warehouseName: normalizeText(row.WAREHOUSENAME ?? row.warehousename ?? row.warehouseName),
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode ?? row.itemCode),
    itemName: normalizeText(row.ITEMNAME ?? row.ItemName ?? row.itemName),
    itemTypeName: normalizeText(row.ITEMTYPENAME ?? row.itemtypename ?? row.itemTypeName),
    sku: normalizeText(row.SKU ?? row.sku),
    readyForIssue: toNumber(row.READYFORISSUE ?? row.ReadyForIssue ?? row.readyForIssue),
    pending: toNumber(row.PENDING ?? row.Pending ?? row.pending),
    categoryId: row.CATEGORYID ?? row.categoryid ?? row.categoryId ?? null,
    categoryName: normalizeText(row.CATEGORYNAME ?? row.categoryname ?? row.categoryName),
    groupName: normalizeText(row.GROUPNAME ?? row.groupname ?? row.groupName),
    edl: normalizeText(row.EDL ?? row.edl) || '-'
  }));

  const warehouseName = isAllWarehouses
    ? 'All Warehouses'
    : (items.length > 0 ? items[0].warehouseName : null);

  return {
    warehouseName,
    items,
    pagination: buildPaginationMeta(rows, safePage, safeLimit, safeOffset)
  };
}

/**
 * Fetches active item categories for the Drug-wise Warehouse Stock report (DrugWisewarehousesrptCGMSCL.aspx.cs).
 *
 * @returns {Promise<Array<{categoryId: number|string, categoryName: string}>>}
 */
async function getDrugWiseStockCategories() {
  const query = `
    SELECT categoryid, categoryname
    FROM masitemcategories
    ORDER BY categoryname
  `;
  const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return (result.rows || []).map((row) => ({
    categoryId: row.CATEGORYID ?? row.categoryid ?? null,
    categoryName: normalizeText(row.CATEGORYNAME ?? row.categoryname)
  }));
}

/**
 * Fetches active drugs/items for a given category that have completed receipts (DrugWisewarehousesrptCGMSCL.aspx.cs).
 *
 * @param {string|number} [categoryId=52]
 * @returns {Promise<Array<{itemId: number|string, itemCode: string|null, itemName: string|null, strength: string|null, displayName: string|null}>>}
 */
async function getDrugWiseStockItems(categoryId = 52) {
  const catId = categoryId !== null && categoryId !== undefined && String(categoryId).trim() !== ''
    ? String(categoryId).trim()
    : '52';

  const query = `
    SELECT
      masitems.itemid,
      masitems.itemcode,
      masitems.itemname,
      masitems.strength1,
      masitems.itemcode || ' - ' || masitems.itemname || '-' || masitems.strength1 AS ItemNameDisplay
    FROM masitems
    WHERE masitems.itemid IN (
      SELECT DISTINCT tbreceiptitems.itemid
      FROM tbreceiptitems, tbreceipts
      WHERE tbreceiptitems.receiptid = tbreceipts.receiptid
        AND tbreceipts.status IN ('C')
    )
      AND masitems.categoryid = :catId
      AND masitems.activeflag = 'Y'
      AND ISFREEZ_ITPR IS NULL
    ORDER BY masitems.itemcode
  `;

  const result = await db.execute(query, { catId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return (result.rows || []).map((row) => ({
    itemId: row.ITEMID ?? row.itemid ?? null,
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode),
    itemName: normalizeText(row.ITEMNAME ?? row.itemname),
    strength: normalizeText(row.STRENGTH1 ?? row.strength1),
    displayName: normalizeText(row.ITEMNAMEDISPLAY ?? row.itemnamedisplay ?? row.ItemNameDisplay)
  }));
}

/**
 * Fetches initial dropdowns (categories and items for selected/default category 52)
 * for the Drug-wise Warehouse Stock report.
 *
 * @param {string|number} [categoryId=52]
 * @returns {Promise<{defaultCategoryId: string, categories: Array<object>, items: Array<object>}>}
 */
async function getDrugWiseStockDropdowns(categoryId = 52) {
  const defaultCategoryId = categoryId !== null && categoryId !== undefined && String(categoryId).trim() !== ''
    ? String(categoryId).trim()
    : '52';

  const [categories, items] = await Promise.all([
    getDrugWiseStockCategories(),
    getDrugWiseStockItems(defaultCategoryId)
  ]);

  return {
    defaultCategoryId,
    categories,
    items
  };
}

/**
 * Fetches warehouse-wise Current Stock vs Current FY Issuance for a specific drug/item.
 * Mirrors Reports_DrugWisewarehousesrptCGMSCL.aspx.cs with pagination and footer totals.
 *
 * @param {object} params
 * @param {string|number} params.itemId - Required masitems.itemid
 * @param {string} [params.search] - Optional search filter on warehouse name
 * @param {number|string} [params.page] - 1-based page number
 * @param {number|string} [params.limit=50] - Batch size (default 50, max 500)
 * @param {number|string} [params.offset] - Optional explicit row offset
 * @returns {Promise<{drug: object|null, totals: object, items: Array<object>, pagination: object}>}
 */
async function getDrugWiseWarehouseStock({
  itemId,
  search = '',
  page = null,
  limit = 50,
  offset = null
} = {}) {
  const normalizedItemId = itemId !== null && itemId !== undefined ? String(itemId).trim() : '';
  if (!normalizedItemId || normalizedItemId === '0') {
    const err = new Error('itemId is required');
    err.status = 400;
    throw err;
  }

  const { safePage, safeLimit, safeOffset } = resolvePagination({ page, limit, offset });

  const binds = {
    itemId: normalizedItemId,
    offset: safeOffset,
    limit: safeLimit
  };

  let outerWhereClause = '';
  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    outerWhereClause = 'WHERE UPPER(w.WAREHOUSENAME) LIKE UPPER(:searchPattern)';
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  const drugInfoQuery = `
    SELECT
      itemid,
      itemcode,
      itemname,
      strength1,
      unit AS SKU,
      itemcode || ' - ' || itemname || '-' || strength1 AS displayName
    FROM masitems
    WHERE itemid = :itemId
  `;

  const stockQuery = `
    SELECT
      A.itemcode AS ITEMCODE,
      A.ItemName || '-' || A.strength1 AS ItemName,
      A.SKU,
      (CASE WHEN SUM(A.ReadyForIssue) > 0 THEN SUM(A.ReadyForIssue) ELSE 0 END) AS ReadyForIssue,
      (CASE WHEN SUM(NVL(Pending, 0)) > 0 THEN SUM(NVL(Pending, 0)) ELSE 0 END) AS Pending,
      NVL(iss.issueqty, 0) AS issueqty,
      w.WAREHOUSENAME,
      SUM(CASE WHEN SUM(A.ReadyForIssue) > 0 THEN SUM(A.ReadyForIssue) ELSE 0 END) OVER() AS TOTAL_READY_FOR_ISSUE,
      SUM(CASE WHEN SUM(NVL(Pending, 0)) > 0 THEN SUM(NVL(Pending, 0)) ELSE 0 END) OVER() AS TOTAL_PENDING,
      SUM(NVL(iss.issueqty, 0)) OVER() AS TOTAL_ISSUE_QTY,
      COUNT(*) OVER() AS TOTAL_COUNT
    FROM maswarehouses w
    LEFT OUTER JOIN
    (
      SELECT
        w.WAREHOUSEID,
        mi.ITEMCODE,
        b.inwno,
        mi.ITEMNAME,
        mi.strength1,
        mi.unit AS SKU,
        (CASE
          WHEN b.qastatus = '1' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0))
          ELSE (CASE WHEN mi.Qctest = 'N' THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END) AS ReadyForIssue,
        CASE
          WHEN mi.qctest = 'N' THEN 0
          ELSE (CASE WHEN b.qastatus = 0 OR b.qastatus = 3 THEN (NVL(b.absrqty, 0) - NVL(iq.issueqty, 0)) END)
        END AS Pending
      FROM tbreceiptbatches b
      INNER JOIN tbreceiptitems i ON b.receiptitemid = i.receiptitemid
      INNER JOIN tbreceipts t ON t.receiptid = i.receiptid
      INNER JOIN masitems mi ON mi.itemid = i.itemid
      LEFT OUTER JOIN MASWAREHOUSES w ON w.warehouseid = t.warehouseid
      LEFT OUTER JOIN
      (
        SELECT tb.warehouseid, tbi.itemid, tbo.inwno, SUM(NVL(tbo.issueqty, 0)) AS issueqty
        FROM tboutwards tbo, tbindentitems tbi, tbindents tb
        WHERE tbo.indentitemid = tbi.indentitemid
          AND tbi.indentid = tb.indentid
          AND tb.status = 'C'
          AND tb.notindpdmis IS NULL
          AND tbo.notindpdmis IS NULL
          AND tbi.notindpdmis IS NULL
        GROUP BY tbi.itemid, tb.warehouseid, tbo.inwno
      ) iq ON b.inwno = iq.inwno AND iq.itemid = i.itemid AND iq.warehouseid = t.warehouseid
      WHERE T.Status = 'C'
        AND (b.ExpDate >= SysDate OR NVL(b.ExpDate, SysDate) >= SysDate)
        AND (b.Whissueblock = 0 OR b.Whissueblock IS NULL)
        AND mi.itemid = :itemId
        AND t.notindpdmis IS NULL
        AND b.notindpdmis IS NULL
        AND i.notindpdmis IS NULL
    ) A ON A.warehouseid = w.warehouseid
    LEFT OUTER JOIN
    (
      SELECT tbi.itemid, tb.warehouseid, SUM(NVL(tbo.issueqty, 0)) AS issueqty
      FROM tbindents tb
      INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
      INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
      WHERE tb.status = 'C'
        AND tb.issuetype = 'NO'
        AND tbi.itemid = :itemId
        AND tb.indentdate BETWEEN
          (SELECT startdate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate + 1 ORDER BY startdate DESC FETCH FIRST 1 ROW ONLY)
          AND (SELECT enddate FROM masaccyearsettings WHERE sysdate BETWEEN startdate AND enddate + 1 ORDER BY startdate DESC FETCH FIRST 1 ROW ONLY)
      GROUP BY tbi.itemid, tb.warehouseid
    ) iss ON iss.warehouseid = w.warehouseid
    ${outerWhereClause}
    GROUP BY w.WAREHOUSENAME, A.itemcode, A.ItemName, A.strength1, A.SKU, iss.issueqty
    ORDER BY WAREHOUSENAME
    OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY
  `;

  const [drugRes, stockRes] = await Promise.all([
    db.execute(drugInfoQuery, { itemId: normalizedItemId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
    db.execute(stockQuery, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT })
  ]);

  const drugRow = (drugRes.rows || [])[0];
  const rows = stockRes.rows || [];

  const items = rows.map((row, index) => ({
    sNo: safeOffset + index + 1,
    warehouseName: normalizeText(row.WAREHOUSENAME ?? row.warehousename ?? row.warehouseName),
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode ?? row.itemCode),
    itemName: normalizeText(row.ITEMNAME ?? row.ItemName ?? row.itemName),
    sku: normalizeText(row.SKU ?? row.sku),
    readyForIssue: toNumber(row.READYFORISSUE ?? row.ReadyForIssue ?? row.readyForIssue),
    pending: toNumber(row.PENDING ?? row.Pending ?? row.pending),
    issueQty: toNumber(row.ISSUEQTY ?? row.issueqty ?? row.issueQty)
  }));

  const firstRow = rows[0];
  const totals = firstRow
    ? {
        readyForIssue: toNumber(firstRow.TOTAL_READY_FOR_ISSUE ?? firstRow.total_ready_for_issue ?? firstRow.totalReadyForIssue),
        pending: toNumber(firstRow.TOTAL_PENDING ?? firstRow.total_pending ?? firstRow.totalPending),
        issueQty: toNumber(firstRow.TOTAL_ISSUE_QTY ?? firstRow.total_issue_qty ?? firstRow.totalIssueQty)
      }
    : { readyForIssue: 0, pending: 0, issueQty: 0 };

  const drug = drugRow
    ? {
        itemId: drugRow.ITEMID ?? drugRow.itemid ?? normalizedItemId,
        itemCode: normalizeText(drugRow.ITEMCODE ?? drugRow.itemcode),
        itemName: normalizeText(drugRow.ITEMNAME ?? drugRow.itemname),
        strength: normalizeText(drugRow.STRENGTH1 ?? drugRow.strength1),
        sku: normalizeText(drugRow.SKU ?? drugRow.sku),
        displayName: normalizeText(drugRow.DISPLAYNAME ?? drugRow.displayname ?? drugRow.displayName)
      }
    : null;

  return {
    drug,
    totals,
    items,
    pagination: buildPaginationMeta(rows, safePage, safeLimit, safeOffset)
  };
}

/**
 * Normalizes a date string in DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD to YYYY-MM-DD.
 * Throws a 400 validation error if non-empty and invalid.
 * @param {string|null|undefined} rawDate
 * @param {string} fieldName
 * @returns {string|null}
 */
function normalizeDateToIso(rawDate, fieldName) {
  if (rawDate === null || rawDate === undefined) return null;
  const trimmed = String(rawDate).trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;

  let yyyy;
  let mm;
  let dd;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  const dmyMatch = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(trimmed);

  if (isoMatch) {
    [, yyyy, mm, dd] = isoMatch;
  } else if (dmyMatch) {
    [, dd, mm, yyyy] = dmyMatch;
  } else {
    const err = new Error(`Invalid ${fieldName} format. Expected DD-MM-YYYY or YYYY-MM-DD.`);
    err.status = 400;
    throw err;
  }

  const yNum = Number(yyyy);
  const mNum = Number(mm);
  const dNum = Number(dd);
  const testDate = new Date(Date.UTC(yNum, mNum - 1, dNum));
  if (
    testDate.getUTCFullYear() !== yNum ||
    testDate.getUTCMonth() !== mNum - 1 ||
    testDate.getUTCDate() !== dNum
  ) {
    const err = new Error(`Invalid ${fieldName}: calendar date does not exist.`);
    err.status = 400;
    throw err;
  }

  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Formats an ISO YYYY-MM-DD string as DD-MM-YYYY.
 * @param {string} isoDate
 * @returns {string}
 */
function isoToDmy(isoDate) {
  const [yyyy, mm, dd] = isoDate.split('-');
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * Fetches drug dropdown options for CGMSC Drug Issue Summary (Cgmsc_Facility_Issue_Summary.aspx.cs).
 *
 * @returns {Promise<{drugs: Array<{itemCode: string, itemName: string, displayName: string}>}>}
 */
async function getFacilityIssueSummaryDropdowns() {
  const query = `
    SELECT
      itemcode,
      itemname,
      (itemcode || '-' || itemname) AS ItemnameDisplay
    FROM masitems
    WHERE ISFREEZ_ITPR IS NULL
    ORDER BY itemcode
  `;
  const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const drugs = [
    { itemCode: 'all', itemName: '--Select Drug--', displayName: '--Select Drug--' },
    ...rows.map((row) => ({
      itemCode: normalizeText(row.ITEMCODE ?? row.itemcode),
      itemName: normalizeText(row.ITEMNAME ?? row.itemname),
      displayName: normalizeText(row.ITEMNAMEDISPLAY ?? row.itemnamedisplay ?? row.ItemnameDisplay)
    }))
  ];

  return { drugs };
}

/**
 * Fetches CGMSC Drug Issue Summary (Total Requested Qty & Total Issued Qty by item)
 * for the public Drug & Consumable portal with pagination.
 * Mirrors Cgmsc_Facility_Issue_Summary.aspx.cs.
 *
 * @param {object} [filters]
 * @param {string} [filters.fromDate] - Optional start date (DD-MM-YYYY or YYYY-MM-DD); defaults to today when both dates omitted
 * @param {string} [filters.toDate] - Optional end date (DD-MM-YYYY or YYYY-MM-DD); defaults to today when both dates omitted
 * @param {string} [filters.itemCode] - Optional drug code filter (ignored when empty/'0'/'all')
 * @param {string} [filters.search] - Optional search filter on itemCode or itemName
 * @param {number|string} [filters.page] - 1-based page number
 * @param {number|string} [filters.limit=50] - Batch size (default 50, max 500)
 * @param {number|string} [filters.offset] - Optional explicit row offset
 * @returns {Promise<{fromDate: string|null, toDate: string|null, items: Array<object>, pagination: object}>}
 */
async function getFacilityIssueSummary({
  fromDate = null,
  toDate = null,
  itemCode = '',
  search = '',
  page = null,
  limit = 50,
  offset = null
} = {}) {
  const { safePage, safeLimit, safeOffset } = resolvePagination({ page, limit, offset });

  let isoFrom = normalizeDateToIso(fromDate, 'fromDate');
  let isoTo = normalizeDateToIso(toDate, 'toDate');

  if (!isoFrom && !isoTo) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayIso = `${yyyy}-${mm}-${dd}`;
    isoFrom = todayIso;
    isoTo = todayIso;
  }

  if (isoFrom && isoTo && isoFrom > isoTo) {
    const err = new Error('fromDate cannot be after toDate.');
    err.status = 400;
    throw err;
  }

  const innerConditions = [
    "tb.status = 'C'",
    "tb.issuetype = 'NO'",
    'tb.notindpdmis IS NULL',
    'tbi.notindpdmis IS NULL',
    'tbo.notindpdmis IS NULL',
    'rb.notindpdmis IS NULL'
  ];

  const binds = {
    offset: safeOffset,
    limit: safeLimit
  };

  if (isoFrom && isoTo) {
    innerConditions.push("TRUNC(tb.indentdate) BETWEEN TO_DATE(:fromDate, 'YYYY-MM-DD') AND TO_DATE(:toDate, 'YYYY-MM-DD')");
    binds.fromDate = isoFrom;
    binds.toDate = isoTo;
  } else if (isoFrom) {
    innerConditions.push("TRUNC(tb.indentdate) >= TO_DATE(:fromDate, 'YYYY-MM-DD')");
    binds.fromDate = isoFrom;
  } else if (isoTo) {
    innerConditions.push("TRUNC(tb.indentdate) <= TO_DATE(:toDate, 'YYYY-MM-DD')");
    binds.toDate = isoTo;
  }

  const trimmedItemCode = typeof itemCode === 'string' ? itemCode.trim() : '';
  if (trimmedItemCode && trimmedItemCode !== '0' && trimmedItemCode.toLowerCase() !== 'all') {
    innerConditions.push('m.itemcode = :itemCode');
    binds.itemCode = trimmedItemCode;
  }

  const outerConditions = [];
  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    outerConditions.push(`(
      UPPER(itemcode) LIKE UPPER(:searchPattern)
      OR UPPER(itemname) LIKE UPPER(:searchPattern)
    )`);
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  const outerWhereClause = outerConditions.length > 0 ? `WHERE ${outerConditions.join(' AND ')}` : '';

  const query = `
    SELECT
      itemcode,
      itemname,
      strength,
      unit,
      SUM(indentqty) AS total_requested_qty,
      SUM(issuedqty) AS total_issued_qty,
      COUNT(*) OVER() AS TOTAL_COUNT
    FROM (
      SELECT
        facilityname,
        itemcode,
        strength,
        unit,
        itemname,
        indentid,
        indentqty,
        SUM(iss_qty) AS issuedqty
      FROM (
        SELECT
          w.warehouseid,
          f.facilityid,
          w.warehousename,
          tb.indentid,
          tbi.itemid,
          tbi.indentitemid,
          m.itemcode,
          m.itemname,
          m.strength1 AS strength,
          m.unit,
          rb.batchno AS iss_batchno,
          f.facilityname,
          tbi.needed AS indentqty,
          SUM(tbo.issueqty + NVL(tbo.reconcile_qty, 0)) AS iss_qty
        FROM tbindents tb
        INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
        INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
        INNER JOIN tbreceiptbatches rb ON rb.inwno = tbo.inwno
        INNER JOIN masitems m ON m.itemid = tbi.itemid
        INNER JOIN maswarehouses w ON w.warehouseid = tb.warehouseid
        INNER JOIN masfacilities f ON f.facilityid = tb.facilityid
        WHERE ${innerConditions.join('\n          AND ')}
        GROUP BY
          w.warehousename,
          tb.indentid,
          tbi.needed,
          tbi.itemid,
          tbi.indentitemid,
          m.itemcode,
          m.itemname,
          m.strength1,
          rb.batchno,
          f.facilityname,
          w.warehouseid,
          f.facilityid,
          m.unit
      )
      GROUP BY itemcode, itemname, facilityname, indentid, indentqty, strength, unit
    )
    ${outerWhereClause}
    GROUP BY itemcode, itemname, strength, unit
    ORDER BY itemcode
    OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const items = rows.map((row, index) => ({
    sNo: safeOffset + index + 1,
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode ?? row.itemCode),
    itemName: normalizeText(row.ITEMNAME ?? row.itemname ?? row.itemName),
    strength: normalizeText(row.STRENGTH ?? row.strength),
    unit: normalizeText(row.UNIT ?? row.unit),
    totalRequestedQty: toNumber(row.TOTAL_REQUESTED_QTY ?? row.total_requested_qty ?? row.totalRequestedQty),
    totalIssuedQty: toNumber(row.TOTAL_ISSUED_QTY ?? row.total_issued_qty ?? row.totalIssuedQty)
  }));

  return {
    fromDate: isoFrom ? isoToDmy(isoFrom) : null,
    toDate: isoTo ? isoToDmy(isoTo) : null,
    items,
    pagination: buildPaginationMeta(rows, safePage, safeLimit, safeOffset)
  };
}

/**
 * Fetches the Rate Contract Extract summary (category-wise count of distinct valid RC items).
 * Mirrors both fillgv() and fillDdlCategory() in RC_reprot.aspx.cs.
 *
 * @returns {Promise<Array<{sNo: number, categoryId: number|string, categoryName: string|null, nos: number}>>}
 */
async function getRateContractCategorySummary() {
  const query = `
    SELECT categoryid, categoryname, COUNT(DISTINCT itemid) AS nos
    FROM (
      SELECT m.itemid, m.categoryid, mc.categoryname
      FROM v_rcvalid r
      INNER JOIN masitems m ON m.itemid = r.itemid AND m.categoryid NOT IN (62)
      LEFT OUTER JOIN masitemcategories mc ON mc.categoryid = m.categoryid
    )
    GROUP BY categoryid, categoryname
    ORDER BY categoryid
  `;

  const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  return rows.map((row, index) => ({
    sNo: index + 1,
    categoryId: row.CATEGORYID ?? row.categoryid ?? null,
    categoryName: normalizeText(row.CATEGORYNAME ?? row.categoryname),
    nos: toNumber(row.NOS ?? row.nos)
  }));
}

/**
 * Fetches Details of Rate Contract (Drug, Surgical, Suture) with optional category filter,
 * search, and 50-row infinite-scroll pagination. Mirrors fillgrid() in RC_reprot.aspx.cs.
 *
 * @param {object} [filters]
 * @param {string|number} [filters.categoryId='all'] - Category ID filter (or 'all'/'0'/empty for all non-62 categories)
 * @param {string} [filters.search] - Optional search filter on itemCode, itemName, schemeName, supplierName, or groupName
 * @param {number|string} [filters.page] - 1-based page number
 * @param {number|string} [filters.limit=50] - Batch size (default 50, max 500)
 * @param {number|string} [filters.offset] - Optional explicit row offset
 * @returns {Promise<{items: Array<object>, pagination: object}>}
 */
async function getRateContractReport({
  categoryId = 'all',
  search = '',
  page = null,
  limit = 50,
  offset = null
} = {}) {
  const { safePage, safeLimit, safeOffset } = resolvePagination({ page, limit, offset });

  const conditions = [];
  const binds = {
    offset: safeOffset,
    limit: safeLimit
  };

  const trimmedCategoryId = categoryId !== null && categoryId !== undefined ? String(categoryId).trim() : '';
  if (trimmedCategoryId && trimmedCategoryId !== '0' && trimmedCategoryId.toLowerCase() !== 'all') {
    conditions.push('m.categoryid = :categoryId');
    binds.categoryId = trimmedCategoryId;
  } else {
    conditions.push('m.categoryid NOT IN (62)');
  }

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    conditions.push(`(
      UPPER(m.itemcode) LIKE UPPER(:searchPattern)
      OR UPPER(m.itemname) LIKE UPPER(:searchPattern)
      OR UPPER(sm.schemename) LIKE UPPER(:searchPattern)
      OR UPPER(NVL(r.suppliername, '')) LIKE UPPER(:searchPattern)
      OR UPPER(NVL(g.groupname, '')) LIKE UPPER(:searchPattern)
    )`);
    binds.searchPattern = `%${trimmedSearch}%`;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const query = `
    SELECT
      m.itemcode,
      m.itemname,
      ty.itemtypename,
      m.strength1,
      m.unit,
      r.basicrate,
      r.tax,
      r.RCDuration,
      TO_CHAR(r.RCStart, 'DD-MM-YYYY') AS RCStart,
      TO_CHAR(r.RCEndDT, 'DD-MM-YYYY') AS RCEndDT,
      mc.categoryname,
      g.groupname,
      m.itemid,
      m.categoryid,
      r.suppliername,
      sm.schemename,
      COUNT(*) OVER() AS TOTAL_COUNT
    FROM v_rcvalid r
    INNER JOIN masitems m ON m.itemid = r.itemid
    LEFT OUTER JOIN masitemcategories mc ON mc.categoryid = m.categoryid
    LEFT OUTER JOIN masitemtypes ty ON ty.itemtypeid = m.itemtypeid
    LEFT OUTER JOIN masitemgroups g ON g.groupid = m.groupid
    INNER JOIN masschemes sm ON sm.schemeid = r.schemeid
    ${whereClause}
    ORDER BY r.RCEndDT DESC, m.itemcode ASC
    OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY
  `;

  const result = await db.execute(query, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = result.rows || [];

  const items = rows.map((row, index) => ({
    sNo: safeOffset + index + 1,
    itemId: row.ITEMID ?? row.itemid ?? null,
    categoryId: row.CATEGORYID ?? row.categoryid ?? null,
    categoryName: normalizeText(row.CATEGORYNAME ?? row.categoryname),
    schemeName: normalizeText(row.SCHEMENAME ?? row.schemename),
    itemCode: normalizeText(row.ITEMCODE ?? row.itemcode),
    itemName: normalizeText(row.ITEMNAME ?? row.itemname),
    itemTypeName: normalizeText(row.ITEMTYPENAME ?? row.itemtypename),
    strength: normalizeText(row.STRENGTH1 ?? row.strength1),
    unit: normalizeText(row.UNIT ?? row.unit),
    basicRate: toNumber(row.BASICRATE ?? row.basicrate),
    tax: toNumber(row.TAX ?? row.tax),
    rcDuration: row.RCDURATION ?? row.rcduration ?? row.RCDuration ?? null,
    rcStart: normalizeText(row.RCSTART ?? row.rcstart ?? row.RCStart),
    rcEndDate: normalizeText(row.RCENDDT ?? row.rcenddt ?? row.RCEndDT),
    groupName: normalizeText(row.GROUPNAME ?? row.groupname),
    supplierName: normalizeText(row.SUPPLIERNAME ?? row.suppliername)
  }));

  return {
    items,
    pagination: buildPaginationMeta(rows, safePage, safeLimit, safeOffset)
  };
}

module.exports = {
  getPublicWarehouses,
  getCgmsclCurrentStock,
  getWarehouseStockDropdowns,
  getWarehouseWiseStock,
  getDrugWiseStockDropdowns,
  getDrugWiseStockItems,
  getDrugWiseWarehouseStock,
  getFacilityIssueSummaryDropdowns,
  getFacilityIssueSummary,
  getRateContractCategorySummary,
  getRateContractReport
};
