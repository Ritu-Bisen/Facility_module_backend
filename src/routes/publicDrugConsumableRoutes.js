const express = require('express');
const router = express.Router();
const publicDrugConsumableController = require('../controllers/publicDrugConsumableController');

// Public APIs for the Drug & Consumable portal (no authentication required)
router.get('/warehouses', publicDrugConsumableController.getPublicWarehouses);
router.get('/cgmscl-stock', publicDrugConsumableController.getCgmsclCurrentStock);
router.get('/warehouse-stock/dropdowns', publicDrugConsumableController.getWarehouseStockDropdowns);
router.get('/warehouse-stock', publicDrugConsumableController.getWarehouseWiseStock);
router.get('/drug-wise-stock/dropdowns', publicDrugConsumableController.getDrugWiseStockDropdowns);
router.get('/drug-wise-stock/items', publicDrugConsumableController.getDrugWiseStockItems);
router.get('/drug-wise-stock', publicDrugConsumableController.getDrugWiseWarehouseStock);
router.get('/facility-issue-summary/dropdowns', publicDrugConsumableController.getFacilityIssueSummaryDropdowns);
router.get('/facility-issue-summary', publicDrugConsumableController.getFacilityIssueSummary);
router.get('/rate-contract/summary', publicDrugConsumableController.getRateContractSummary);
router.get('/rate-contract/dropdowns', publicDrugConsumableController.getRateContractDropdowns);
router.get('/rate-contract', publicDrugConsumableController.getRateContractReport);

module.exports = router;
