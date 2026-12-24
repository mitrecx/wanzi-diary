const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function loadPage(relativePath, app, wxOverrides = {}) {
  const filename = path.resolve(__dirname, '../../miniprogram', relativePath);
  let definition;
  const wx = {
    setNavigationBarTitle() {},
    hideShareMenu() {},
    showToast() {},
    navigateBack() {},
    switchTab() {},
    navigateTo() {},
    enableAlertBeforeUnload() {},
    disableAlertBeforeUnload() {},
    showModal(options) { if (options.success) options.success({ confirm: true, cancel: false }); },
    nextTick(callback) { callback(); },
    ...wxOverrides
  };
  const sandbox = {
    Page(value) { definition = value; },
    getApp: () => app,
    getCurrentPages: () => [{}, {}],
    wx,
    setTimeout,
    clearTimeout,
    Date,
    console
  };
  const moduleCache = new Map();
  function evaluateModule(modulePath) {
    if (moduleCache.has(modulePath)) return moduleCache.get(modulePath).exports;
    const module = { exports: {} };
    moduleCache.set(modulePath, module);
    const nativeRequire = createRequire(modulePath);
    const localRequire = request => request.startsWith('.') ? evaluateModule(nativeRequire.resolve(request)) : nativeRequire(request);
    vm.runInNewContext(`(function(require, module, exports) {\n${fs.readFileSync(modulePath, 'utf8')}\n})`, sandbox, { filename: modulePath })(localRequire, module, module.exports);
    return module.exports;
  }
  evaluateModule(filename);
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(values, callback) { Object.assign(this.data, structuredClone(values)); if (callback) callback(); }
  };
}

module.exports = { loadPage };
