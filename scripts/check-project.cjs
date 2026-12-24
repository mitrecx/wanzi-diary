const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const compiler = require('miniprogram-compiler');
const { readProjectConfig } = require('./setup-local.cjs');

const root = path.resolve(__dirname, '..');
const miniRoot = path.join(root, 'miniprogram');
const app = JSON.parse(fs.readFileSync(path.join(miniRoot, 'app.json'), 'utf8'));
const config = readProjectConfig();
assert.equal(config.miniprogramRoot, 'miniprogram/');
assert.ok(config.appid === 'touristappid' || /^wx[a-f0-9]{16}$/.test(config.appid), '请配置有效的 AppID');

function visit(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) visit(filename);
    else if (entry.name.endsWith('.js')) new vm.Script(fs.readFileSync(filename, 'utf8'), { filename });
    else if (entry.name.endsWith('.json')) JSON.parse(fs.readFileSync(filename, 'utf8'));
  }
}

visit(miniRoot);
for (const page of app.pages) {
  for (const extension of ['js', 'json', 'wxml', 'wxss']) assert.ok(fs.existsSync(path.join(miniRoot, `${page}.${extension}`)), `${page}.${extension} is missing`);
}
for (const tab of app.tabBar.list) {
  assert.ok(fs.existsSync(path.join(miniRoot, tab.iconPath)));
  assert.ok(fs.existsSync(path.join(miniRoot, tab.selectedIconPath)));
}
assert.ok(fs.existsSync(path.join(miniRoot, 'assets/avatar.png')));
const compiledWxml = compiler.wxmlToJs(miniRoot);
assert.ok(compiledWxml.length > 0);
const compiledWxss = compiler.wxssToJs(miniRoot);
assert.ok(compiledWxss.length > 0);
console.log(`原生 WXML / WXSS 编译通过，已检查 ${app.pages.length} 个页面、全部脚本与配置、7 张图片。`);
