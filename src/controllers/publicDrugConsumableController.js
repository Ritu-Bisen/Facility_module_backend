const publicDrugConsumableModel = require('../models/publicDrugConsumableModel');
const logger = require('../utils/logger');

/**
 * Formats a Date object as DD-MM-YYYY to match legacy ASP.NET "Stock as on Date".
 * @param {Date} [date]
 * @returns {string}
 */
function formatAsOnDate(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * GET /api/public/drug-consumable/warehouses
 * Public endpoint returning active warehouse table data.
 */
async function getPublicWarehouses(req, res, next) {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const warehouses = await publicDrugConsumableModel.getPublicWarehouses({ search });

    res.json({
      success: true,
      count: warehouses.length,
      data: warehouses
    });
  } catch (error) {
    logger.error('Error in getPublicWarehouses: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/cgmscl-stock
 * Public endpoint returning current CGMSCL stock table data (mirrors TotalStock1CGMSCL.aspx.cs).
 */
async function getCgmsclCurrentStock(req, res, next) {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const categoryId = req.query.categoryId || null;
    const edlCat = typeof req.query.edlCat === 'string' ? req.query.edlCat : '';
    const page = req.query.page !== undefined ? req.query.page : null;
    const limit = req.query.limit !== undefined ? req.query.limit : 50;
    const offset = req.query.offset !== undefined ? req.query.offset : null;

    const { items, pagination } = await publicDrugConsumableModel.getCgmsclCurrentStock({
      search,
      categoryId,
      edlCat,
      page,
      limit,
      offset
    });

    res.json({
      success: true,
      asOnDate: formatAsOnDate(),
      count: items.length,
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: pagination.totalPages,
      hasMore: pagination.hasMore,
      nextPage: pagination.nextPage,
      pagination,
      data: items
    });
  } catch (error) {
    logger.error('Error in getCgmsclCurrentStock: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/warehouse-stock/dropdowns
 * Public endpoint returning warehouse dropdown options (mirrors RptWarehouseStockCGMSCL.aspx.cs).
 */
async function getWarehouseStockDropdowns(req, res, next) {
  try {
    const data = await publicDrugConsumableModel.getWarehouseStockDropdowns();
    res.json({
      success: true,
      data
    });
  } catch (error) {
    logger.error('Error in getWarehouseStockDropdowns: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/warehouse-stock
 * Public endpoint returning warehouse-wise current stock table data with pagination.
 */
async function getWarehouseWiseStock(req, res, next) {
  try {
    const warehouseId = req.query.warehouseId !== undefined ? req.query.warehouseId : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const categoryId = req.query.categoryId || null;
    const page = req.query.page !== undefined ? req.query.page : null;
    const limit = req.query.limit !== undefined ? req.query.limit : 50;
    const offset = req.query.offset !== undefined ? req.query.offset : null;

    const { warehouseName, items, pagination } = await publicDrugConsumableModel.getWarehouseWiseStock({
      warehouseId,
      search,
      categoryId,
      page,
      limit,
      offset
    });

    res.json({
      success: true,
      asOnDate: formatAsOnDate(),
      warehouseName,
      note: 'The Available Stock Fig. are in units; For tablet/capsul => each unit equal to 100 tablet/capsul. For other dosage form, each unit equal to each piece.',
      count: items.length,
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: pagination.totalPages,
      hasMore: pagination.hasMore,
      nextPage: pagination.nextPage,
      pagination,
      data: items
    });
  } catch (error) {
    logger.error('Error in getWarehouseWiseStock: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/drug-wise-stock/dropdowns
 * Public endpoint returning categories and initial drugs list (default category 52).
 */
async function getDrugWiseStockDropdowns(req, res, next) {
  try {
    const categoryId = req.query.categoryId || 52;
    const data = await publicDrugConsumableModel.getDrugWiseStockDropdowns(categoryId);
    res.json({
      success: true,
      data
    });
  } catch (error) {
    logger.error('Error in getDrugWiseStockDropdowns: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/drug-wise-stock/items
 * Public endpoint returning drugs for a selected category (cascading dropdown).
 */
async function getDrugWiseStockItems(req, res, next) {
  try {
    const categoryId = req.query.categoryId || 52;
    const items = await publicDrugConsumableModel.getDrugWiseStockItems(categoryId);
    res.json({
      success: true,
      count: items.length,
      data: items
    });
  } catch (error) {
    logger.error('Error in getDrugWiseStockItems: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/drug-wise-stock
 * Public endpoint returning warehouse-wise stock vs FY issuance for a drug (DrugWisewarehousesrptCGMSCL.aspx.cs).
 */
async function getDrugWiseWarehouseStock(req, res, next) {
  try {
    const itemId = req.query.itemId;
    if (!itemId || String(itemId).trim() === '' || String(itemId).trim() === '0') {
      return res.status(400).json({
        success: false,
        message: 'itemId query parameter is required'
      });
    }

    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const page = req.query.page !== undefined ? req.query.page : null;
    const limit = req.query.limit !== undefined ? req.query.limit : 50;
    const offset = req.query.offset !== undefined ? req.query.offset : null;

    const { drug, totals, items, pagination } = await publicDrugConsumableModel.getDrugWiseWarehouseStock({
      itemId,
      search,
      page,
      limit,
      offset
    });

    res.json({
      success: true,
      asOnDate: formatAsOnDate(),
      drugName: drug ? drug.displayName : null,
      drug,
      note: 'The Available Stock Fig. are in units; For tablet/capsul => each unit equal to 100 tablet/capsul. For other dosage form, each unit equal to each piece.',
      totals,
      count: items.length,
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: pagination.totalPages,
      hasMore: pagination.hasMore,
      nextPage: pagination.nextPage,
      pagination,
      data: items
    });
  } catch (error) {
    logger.error('Error in getDrugWiseWarehouseStock: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/facility-issue-summary/dropdowns
 * Public endpoint returning drug dropdown options for CGMSC Drug Issue Report.
 */
async function getFacilityIssueSummaryDropdowns(req, res, next) {
  try {
    const data = await publicDrugConsumableModel.getFacilityIssueSummaryDropdowns();
    res.json({
      success: true,
      data
    });
  } catch (error) {
    logger.error('Error in getFacilityIssueSummaryDropdowns: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/facility-issue-summary
 * Public endpoint returning CGMSC drug-wise requested vs issued summary (Cgmsc_Facility_Issue_Summary.aspx.cs).
 */
async function getFacilityIssueSummary(req, res, next) {
  try {
    const fromDate = req.query.fromDate !== undefined ? req.query.fromDate : (req.query.startDate !== undefined ? req.query.startDate : null);
    const toDate = req.query.toDate !== undefined ? req.query.toDate : (req.query.endDate !== undefined ? req.query.endDate : null);
    const itemCode = typeof req.query.itemCode === 'string'
      ? req.query.itemCode
      : (typeof req.query.drugCode === 'string' ? req.query.drugCode : '');
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const page = req.query.page !== undefined ? req.query.page : null;
    const limit = req.query.limit !== undefined ? req.query.limit : 50;
    const offset = req.query.offset !== undefined ? req.query.offset : null;

    const { fromDate: activeFromDate, toDate: activeToDate, items, pagination } =
      await publicDrugConsumableModel.getFacilityIssueSummary({
        fromDate,
        toDate,
        itemCode,
        search,
        page,
        limit,
        offset
      });

    res.json({
      success: true,
      fromDate: activeFromDate,
      toDate: activeToDate,
      count: items.length,
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: pagination.totalPages,
      hasMore: pagination.hasMore,
      nextPage: pagination.nextPage,
      pagination,
      data: items
    });
  } catch (error) {
    logger.error('Error in getFacilityIssueSummary: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/rate-contract/summary
 * Public endpoint returning category-wise valid RC item counts (Extract grid in RC_reprot.aspx.cs).
 */
async function getRateContractSummary(req, res, next) {
  try {
    const summary = await publicDrugConsumableModel.getRateContractCategorySummary();
    const totalValidItems = summary.reduce((sum, row) => sum + (row.nos || 0), 0);
    res.json({
      success: true,
      count: summary.length,
      totalValidItems,
      data: summary
    });
  } catch (error) {
    logger.error('Error in getRateContractSummary: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/rate-contract/dropdowns
 * Public endpoint returning category dropdown options for Rate Contract report.
 */
async function getRateContractDropdowns(req, res, next) {
  try {
    const summary = await publicDrugConsumableModel.getRateContractCategorySummary();
    const totalValidItems = summary.reduce((sum, row) => sum + (row.nos || 0), 0);
    const categories = [
      { categoryId: 'all', categoryName: 'All Categories', nos: totalValidItems },
      ...summary.map(({ categoryId, categoryName, nos }) => ({
        categoryId,
        categoryName,
        nos
      }))
    ];
    res.json({
      success: true,
      data: { categories }
    });
  } catch (error) {
    logger.error('Error in getRateContractDropdowns: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/public/drug-consumable/rate-contract
 * Public endpoint returning Details of Rate Contract (Drug, Surgical, Suture) with pagination.
 */
async function getRateContractReport(req, res, next) {
  try {
    const categoryId = req.query.categoryId !== undefined ? req.query.categoryId : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const page = req.query.page !== undefined ? req.query.page : null;
    const limit = req.query.limit !== undefined ? req.query.limit : 50;
    const offset = req.query.offset !== undefined ? req.query.offset : null;

    const { items, pagination } = await publicDrugConsumableModel.getRateContractReport({
      categoryId,
      search,
      page,
      limit,
      offset
    });

    res.json({
      success: true,
      count: items.length,
      page: pagination.page,
      limit: pagination.limit,
      total: pagination.total,
      totalPages: pagination.totalPages,
      hasMore: pagination.hasMore,
      nextPage: pagination.nextPage,
      pagination,
      data: items
    });
  } catch (error) {
    logger.error('Error in getRateContractReport: ' + error.message);
    next(error);
  }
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
  getRateContractSummary,
  getRateContractDropdowns,
  getRateContractReport
};
