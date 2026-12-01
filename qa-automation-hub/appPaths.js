const path = require('node:path');

const APP_ROOT = process.env.QA_HUB_ROOT || process.cwd();

module.exports = {
  APP_ROOT,
  PUBLIC_DIR: path.join(APP_ROOT, 'public'),
  AUTOMATIONS_DIR: path.join(APP_ROOT, 'automations'),
  DATA_DIR: path.join(APP_ROOT, 'data')
};
