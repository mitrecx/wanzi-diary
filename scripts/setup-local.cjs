const fs = require('node:fs');
const path = require('node:path');

const defaultRoot = path.resolve(__dirname, '..');
const templates = [
  { template: 'project.config.example.json', target: 'project.config.json' },
  { template: 'miniprogram/config.example.js', target: 'miniprogram/config.js' }
];

function setupLocal(projectRoot = defaultRoot) {
  return templates.map(({ template, target }) => {
    const destination = path.join(projectRoot, target);
    try {
      fs.copyFileSync(path.join(projectRoot, template), destination, fs.constants.COPYFILE_EXCL);
      return { file: target, created: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return { file: target, created: false };
    }
  });
}

function readProjectConfig(projectRoot = defaultRoot) {
  const local = path.join(projectRoot, 'project.config.json');
  const filename = fs.existsSync(local) ? local : path.join(projectRoot, 'project.config.example.json');
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function configuredAppId(projectRoot = defaultRoot) {
  const appId = readProjectConfig(projectRoot).appid;
  if (typeof appId !== 'string' || !/^wx[a-f0-9]{16}$/.test(appId)) throw new Error('请先执行 npm run setup:local，并在 project.config.json 填写自己的有效 AppID。');
  return appId;
}

if (require.main === module) {
  for (const result of setupLocal()) console.log(`${result.created ? '已创建' : '已保留'} ${result.file}`);
  console.log('真实 AppID 与 API 地址仅保存在已忽略的本机配置中。');
}

module.exports = { setupLocal, readProjectConfig, configuredAppId };
