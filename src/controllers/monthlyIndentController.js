const monthlyIndentModel = require('../models/monthlyIndentModel');

/**
 * GET /api/monthly-indent/list
 * List all NOC/Monthly Indent requests for the logged-in facility.
 * Query params: accYrSetId, status (All | Incomplete | Completed)
 */
async function getPrograms(req, res) {
  try {
    const list = await monthlyIndentModel.getPrograms();
    res.json(list);
  } catch (error) {
    console.error('getPrograms error:', error);
    res.status(500).json({ error: 'Failed to fetch programs' });
  }
}

async function getItemCategories(req, res) {
  try {
    const categories = await monthlyIndentModel.getItemCategories();
    res.json(categories);
  } catch (error) {
    console.error('getItemCategories error:', error);
    res.status(500).json({ error: 'Failed to fetch item categories' });
  }
}

async function getItemTypes(req, res) {
  try {
    const types = await monthlyIndentModel.getItemTypes();
    res.json(types);
  } catch (error) {
    console.error('getItemTypes error:', error);
    res.status(500).json({ error: 'Failed to fetch item types' });
  }
}

async function getNocList(req, res) {
  try {
    const facilityId = req.user.facilityId;
    const { accYrSetId, status } = req.query;
    if (!accYrSetId) {
      return res.status(400).json({ error: 'accYrSetId is required' });
    }
    const list = await monthlyIndentModel.getNocList(facilityId, accYrSetId, status);
    res.json(list);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * GET /api/monthly-indent/incomplete
 * Returns the current incomplete NOC for the facility (if any).
 */
async function getIncompleteNoc(req, res) {
  try {
    const facilityId = req.user.facilityId;
    const noc = await monthlyIndentModel.getIncompleteNoc(facilityId);
    res.json(noc || null);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * POST /api/monthly-indent/generate-no
 * Generates the next NOC number for the facility.
 */
async function generateNocNumber(req, res) {
  try {
    const facilityId = req.body.facilityId || req.user.facilityId;
    const nocNumber = await monthlyIndentModel.generateNocNumber(facilityId);
    const autoNccode = monthlyIndentModel.extractAutoNcCode(nocNumber);
    res.json({ nocNumber, autoNccode });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * GET /api/monthly-indent/:nocId
 * Get a single NOC header by ID.
 */
async function getNocById(req, res) {
  try {
    const { nocId } = req.params;
    const noc = await monthlyIndentModel.getNocById(nocId);
    if (!noc) return res.status(404).json({ error: 'NOC not found' });
    res.json(noc);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * POST /api/monthly-indent/
 * Create a new NOC/Monthly Indent header.
 * Body: { accYrSetId, nocNumber, nocDate, programId }
 */
async function createNoc(req, res) {
  try {
    const facilityId = req.user.facilityId;
    const { accYrSetId, nocNumber, nocDate, programId, autoNccode, AUTO_NCCODE } = req.body;
    if (!accYrSetId || !nocNumber || !nocDate || !programId) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Block creation if an incomplete NOC already exists
    const existing = await monthlyIndentModel.getIncompleteNoc(facilityId);
    if (existing) {
      const existingNo = existing.NOCNUMBER || existing.nocNumber || '';
      return res.status(409).json({
        error: `An incomplete Monthly Indent (${existingNo}) already exists. Please delete or complete it before creating a new one.`,
        nocId: existing.NOCID || existing.nocId,
        nocNumber: existingNo
      });
    }

    const nocId = await monthlyIndentModel.createNocHeader({
      facilityId,
      accYrSetId,
      nocNumber,
      nocDate,
      programId,
      autoNccode: autoNccode ?? AUTO_NCCODE
    });
    res.status(201).json({ message: 'Created successfully', nocId, nocNumber });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * PUT /api/monthly-indent/:nocId
 * Update an existing NOC header (date, program, year).
 * Body: { nocDate, programId, accYrSetId }
 */
async function updateNoc(req, res) {
  try {
    const { nocId } = req.params;
    const { nocDate, programId, accYrSetId } = req.body;
    await monthlyIndentModel.updateNocHeader({ nocId, nocDate, programId, accYrSetId });
    res.json({ message: 'NOC updated successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * POST /api/monthly-indent/:nocId/complete
 * Mark a NOC as Completed (status = 'C').
 */
async function completeNoc(req, res) {
  try {
    const { nocId } = req.params;
    const facilityId = req.user?.facilityId || null;
    const facilityTypeId = req.user?.facilityTypeId ?? req.user?.facilitytypeid ?? null;
    await monthlyIndentModel.completeNoc(nocId, { facilityId, facilityTypeId });
    res.json({ message: 'Monthly Indent marked as Completed' });
  } catch (error) {
    console.error('completeNoc error:', error);
    res.status(400).json({ error: error.message || 'Failed to complete NOC' });
  }
}

/**
 * DELETE /api/monthly-indent/:nocId
 * Delete a NOC and all its items.
 */
async function deleteNoc(req, res) {
  try {
    const { nocId } = req.params;
    await monthlyIndentModel.deleteNoc(nocId);
    res.json({ message: 'Deleted successfully' });
  } catch (error) {
    console.error('deleteNoc error:', error);
    res.status(400).json({ error: error.message || 'Failed to delete NOC' });
  }
}

/**
 * GET /api/monthly-indent/:nocId/check
 * Check whether a completed NOC has indent/NOC quantities.
 */
async function checkNocIndent(req, res) {
  try {
    const { nocId } = req.params;
    const facilityId = req.user.facilityId;
    const result = await monthlyIndentModel.checkNocIndent(nocId, facilityId);
    res.json({
      hasIndent: result.INDENT > 0,
      hasNoc: result.NOC > 0,
      indentQty: result.INDENT,
      nocQty: result.NOC
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

// ─── NOC Items ─────────────────────────────────────────────────────────────

function isDmeRequest(req) {
  const ftId = Number(req.user?.facilityTypeId ?? req.user?.facilitytypeid ?? 0);
  if (ftId === 364 || ftId === 378) return true;
  if (req.body?.isMC === true || req.body?.isMC === 'true') return true;
  if (req.query?.isMC === 'true') return true;
  return false;
}

/**
 * GET /api/monthly-indent/:nocId/items
 * Get all items for a NOC.
 */
async function getNocItems(req, res) {
  try {
    const nocId = req.params.nocId;
    const isMC = isDmeRequest(req);
    const facilityId = req.user?.facilityId;
    const items = await monthlyIndentModel.getNocItems(nocId, facilityId, isMC, {
      facilityTypeId: req.user?.facilityTypeId ?? req.user?.facilitytypeid ?? null,
      hodId: req.user?.hodId ?? req.user?.hodid ?? null,
      userType: req.query?.userType ?? null,
    });
    res.json(items || []);
  } catch (err) {
    console.error('Error fetching NOC items:', err);
    res.status(500).json({ error: 'Failed to fetch NOC items: ' + (err.message || err) });
  }
}

/**
 * GET /api/monthly-indent/fm-items
 * Fetch items for FM-items and similar types for the facility.
 */
async function getFmItems(req, res) {
  try {
    const facilityId = req.user.facilityId;
    const { itemType, categoryId } = req.query;
    if (!itemType) {
      return res.status(400).json({ error: 'itemType query parameter is required' });
    }
    const items = await monthlyIndentModel.getFmItemsForFacility(facilityId, itemType, categoryId);
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}


async function getItemStockDetails(req, res) {
  try {
    const { facilityId } = req.user;
    const { itemId } = req.query;

    if (!facilityId || !itemId) {
      return res.status(400).json({ message: 'Facility ID and Item ID are required.' });
    }

    const details = await monthlyIndentModel.getItemStockDetails(facilityId, itemId, isDmeRequest(req));
    res.json(details);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

/**
 * POST /api/monthly-indent/:nocId/items
 * Add new items to a NOC.
 */
async function saveNocItem(req, res) {
  try {
    const { nocId } = req.params;
    const facilityId = req.user.facilityId;
    const {
      itemId, requestedqty, stockInHand, itemRemarks, urgentNoc, urgentRemark, userType
    } = req.body;
    
    if (!itemId) {
      return res.status(400).json({ error: 'itemId is required' });
    }

    const saveResult = await monthlyIndentModel.saveNocItem({
      nocId,
      facilityId,
      itemId,
      requestedqty,
      stockInHand,
      itemRemarks,
      isMC: isDmeRequest(req),
      facilityTypeId: req.user?.facilityTypeId ?? req.user?.facilitytypeid ?? null,
      hodId: req.user?.hodId ?? req.user?.hodid ?? null,
      userType: userType || null,
      urgentNoc,
      urgentRemark
    });
    if (saveResult && saveResult.requiresConfirmation) {
      return res.status(200).json(saveResult);
    }
    res.status(201).json({ message: 'Save Data successfully', nocItemId: saveResult });
  } catch (error) {
    console.error('saveNocItem error:', error);
    res.status(400).json({ error: error.message || 'Failed to save item' });
  }
}

/**
 * PUT /api/monthly-indent/items/:nocItemId
 * Update an existing NOC item.
 */
async function updateNocItem(req, res) {
  try {
    const { nocItemId } = req.params;
    const facilityId = req.user?.facilityId;
    const { requestedqty, stockInHand, itemRemarks, urgentNoc, urgentRemark, userType } = req.body;
    const updateResult = await monthlyIndentModel.updateNocItem({
      nocItemId,
      facilityId,
      requestedqty,
      stockInHand,
      itemRemarks,
      isMC: isDmeRequest(req),
      facilityTypeId: req.user?.facilityTypeId ?? req.user?.facilitytypeid ?? null,
      hodId: req.user?.hodId ?? req.user?.hodid ?? null,
      userType: userType || null,
      urgentNoc,
      urgentRemark,
    });
    if (updateResult && updateResult.requiresConfirmation) {
      return res.status(200).json(updateResult);
    }
    res.json({ message: 'Updated successfully' });
  } catch (error) {
    console.error('updateNocItem error:', error);
    res.status(400).json({ error: error.message || 'Failed to update item' });
  }
}

/**
 * DELETE /api/monthly-indent/items/:nocItemId
 * Delete a single NOC item.
 */
async function deleteNocItem(req, res) {
  try {
    const { nocItemId } = req.params;
    await monthlyIndentModel.deleteNocItem(nocItemId);
    res.json({ message: 'Item deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

  /**
   * GET /api/monthly-indent/warehouse-items
   * Get warehouse stock items (Available or Stock Out) based on itemType.
   */
  async function getWarehouseItems(req, res) {
    try {
      const facilityId = req.user.facilityId;
      const { itemType, categoryId } = req.query; // 'AVAILABLE', 'STOCKOUT', 'STOCK_AND_AVAILABLE'
      if (!itemType) {
        return res.status(400).json({ error: 'itemType query parameter is required' });
      }
      const items = await monthlyIndentModel.getWarehouseItemsForFacility(facilityId, itemType, categoryId);
      res.json(items);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  /**
   * GET /api/monthly-indent/dhs-indent-items
   * Fetch items for INDENT_DHS type.
   */
  async function getDhsIndentItems(req, res) {
    try {
      const facilityId = req.user.facilityId;
      const { categoryId } = req.query;
      const items = await monthlyIndentModel.getDhsIndentItemsForFacility(facilityId, categoryId);
      res.json(items);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  async function getAgainstApprovalIndentItems(req, res) {
    try {
      const facilityId = req.user.facilityId;
      const { categoryId } = req.query;
      const items = await monthlyIndentModel.getAgainstApprovalIndentItemsForFacility(facilityId, categoryId);
      res.json(items);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

  /**
   * GET /api/monthly-indent/other-item
   * Fetch details for a specific item code
   */
  async function getOtherItem(req, res) {
    try {
      const facilityId = req.user.facilityId;
      const { itemCode } = req.query;
      if (!itemCode) {
        return res.status(400).json({ error: 'itemCode query parameter is required' });
      }
      const items = await monthlyIndentModel.getOtherItemForFacility(facilityId, itemCode);
      res.json(items);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }

module.exports = {
  getPrograms,
  getItemCategories,
  getItemTypes,
  getNocList,
  getIncompleteNoc,
  generateNocNumber,
  createNoc,
  updateNoc,
  deleteNoc,
  completeNoc,
  checkNocIndent,
  getNocById,
  getNocItems,
  saveNocItem,
  updateNocItem,
  deleteNocItem,
  getFmItems,
  getWarehouseItems,
  getDhsIndentItems,
  getAgainstApprovalIndentItems,
  getOtherItem,
  getItemStockDetails,
};
