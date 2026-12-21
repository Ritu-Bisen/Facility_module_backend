const userModel = require('../models/userModel');

async function getAllUsers() {
  return await userModel.findAll();
}

async function getTenUsers() {
  return await userModel.findTenRows();
}

async function getUserById(id) {
  return await userModel.findById(id);
}

async function getExtendedUserInfo(id) {
  const [userInfo, roleInfo, lastLogin] = await Promise.all([
    userModel.getUserInfo(id),
    userModel.getRoleInfo(id),
    userModel.getLastLogin(id)
  ]);
  
  return {
    userInfo: userInfo || {},
    roleInfo: roleInfo || {},
    lastLogin: lastLogin || {}
  };
}

async function getUserMenus(id) {
  const rows = await userModel.getUserModulesAndScreens(id) || [];
  const moduleMap = new Map();

  for (const row of rows) {
    const modId = row.MODULEID ?? row.moduleid ?? row.ModuleID;
    if (!modId) continue;

    if (!moduleMap.has(modId)) {
      moduleMap.set(modId, {
        MODULEID: modId,
        MODULENAME: row.MODULENAME ?? row.modulename ?? row.ModuleName,
        MODULEURL: row.MODULEURL ?? row.moduleurl ?? row.ModuleURL,
        MODULENO: row.MODULENO ?? row.moduleno ?? row.ModuleNo,
        screens: []
      });
    }

    const screenId = row.SCREENID ?? row.screenid ?? row.ScreenID;
    if (screenId) {
      moduleMap.get(modId).screens.push({
        SCREENID: screenId,
        SCREENNAME: row.SCREENNAME ?? row.screenname ?? row.ScreenName,
        SCREENURL: row.SCREENURL ?? row.screenurl ?? row.ScreenURL,
        SCREENNO: row.SCREENNO ?? row.screenno ?? row.ScreenNo
      });
    }
  }

  return Array.from(moduleMap.values());
}

module.exports = {
  getAllUsers,
  getUserById,
  getExtendedUserInfo,
  getUserMenus,
  getTenUsers
};
