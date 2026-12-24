const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setupLocal, readProjectConfig, configuredAppId } = require('../scripts/setup-local.cjs');

function workspace(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-config-'));
  fs.mkdirSync(path.join(directory, 'miniprogram'));
  for (const filename of ['project.config.example.json', 'miniprogram/config.example.js']) {
    fs.copyFileSync(path.join(__dirname, '..', filename), path.join(directory, filename));
  }
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('公开模板生成独立本机配置，默认不连接云端且不允许运行真实账号清理', context => {
  const directory = workspace(context);
  assert.equal(readProjectConfig(directory).appid, 'touristappid');
  assert.deepEqual(setupLocal(directory).map(result => result.created), [true, true]);
  assert.equal(require(path.join(directory, 'miniprogram/config.js')).apiBaseUrl, '');
  assert.throws(() => configuredAppId(directory), /自己的有效 AppID/);
});

test('重复初始化逐字保留已有 AppID 和 API 配置', context => {
  const directory = workspace(context);
  const projectText = '{ "appid": "wx1111111111111111", "description": "my local project" }\n';
  const apiText = "module.exports = { apiBaseUrl: 'https://private.example.com/v1' };\n";
  fs.writeFileSync(path.join(directory, 'project.config.json'), projectText);
  fs.writeFileSync(path.join(directory, 'miniprogram/config.js'), apiText);
  assert.deepEqual(setupLocal(directory).map(result => result.created), [false, false]);
  assert.equal(fs.readFileSync(path.join(directory, 'project.config.json'), 'utf8'), projectText);
  assert.equal(fs.readFileSync(path.join(directory, 'miniprogram/config.js'), 'utf8'), apiText);
  assert.equal(configuredAppId(directory), 'wx1111111111111111');
});

test('未配置或无效 AppID 会阻止真实云端验收及清理脚本', context => {
  const directory = workspace(context);
  for (const appid of ['', 'touristappid', 'wxshort', 'not-an-app-id']) {
    fs.writeFileSync(path.join(directory, 'project.config.json'), JSON.stringify({ appid }));
    assert.throws(() => configuredAppId(directory), /setup:local/);
  }
});
