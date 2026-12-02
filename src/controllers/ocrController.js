const ocrModel = require('../models/ocrModel');
const logger = require('../utils/logger');

/**
 * GET /api/ocr/users
 * Returns OCR users for the external OCR project
 */
async function getOcrUsers(req, res, next) {
  try {
    const users = await ocrModel.getOcrUsers();
    res.status(200).json({
      success: true,
      count: users.length,
      data: users
    });
  } catch (error) {
    logger.error('Error in getOcrUsers controller: ' + error.message);
    next(error);
  }
}

module.exports = {
  getOcrUsers
};
