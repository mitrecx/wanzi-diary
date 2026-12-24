#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const packageFile = path.join(root, 'package.json');
const lockFile = path.join(root, 'package-lock.json');
const versionFile = path.join(root, 'miniprogram/version.js');

const help = `用法：npm run upload:miniprogram -- [选项]

默认自动递增补丁版本号（如 0.3.1 → 0.3.2），同步页面显示版本并检查项目后上传。

选项：
  -v, --version <x.y.z>  指定上传版本号（不再自动递增）
  -d, --desc <说明>       上传备注，默认取最近一次 git 提交标题
      --no-bump           使用 package.json 当前版本，不递增
      --skip-check        跳过 scripts/check-project.cjs 检查
      --port <端口>       微信开发者工具服务端口（也可设置 WECHAT_DEVTOOLS_CLI_PORT）
  -h, --help              显示本帮助

环境变量：
  WECHAT_DEVTOOLS_CLI        开发者工具 CLI 路径，默认取系统安装路径
  WECHAT_DEVTOOLS_CLI_TOKEN  CLI 访问令牌（同开发者工具「设置 → 安全设置」）
`;

function fail(message) {
  console.error(`上传失败：${message}`);
  process.exit(1);
}

function parseArguments(argv) {
  const options = { version: '', desc: '', bump: true, check: true, port: process.env.WECHAT_DEVTOOLS_CLI_PORT || '' };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const next = () => {
      if (index + 1 >= argv.length) fail(`${argument} 缺少参数`);
      index += 1;
      return argv[index];
    };
    if (argument === '-v' || argument === '--version') {
      options.version = next();
      options.bump = false;
    } else if (argument === '-d' || argument === '--desc') {
      options.desc = next();
    } else if (argument === '--no-bump') {
      options.bump = false;
    } else if (argument === '--skip-check') {
      options.check = false;
    } else if (argument === '--port') {
      options.port = next();
    } else if (argument === '-h' || argument === '--help') {
      console.log(help);
      process.exit(0);
    } else {
      fail(`未知参数 ${argument}`);
    }
  }
  return options;
}

function bumpPatch(version) {
  const parts = version.split('.').map(Number);
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function writeJson(filename, value) {
  fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n');
}

function writeVersion(version) {
  const content = `module.exports = '${version}';\n`;
  if (!fs.existsSync(versionFile) || fs.readFileSync(versionFile, 'utf8') !== content) {
    fs.writeFileSync(versionFile, content);
    console.log(`已同步页面显示版本：miniprogram/version.js → ${version}`);
  }
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const packageJson = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  const current = String(packageJson.version || '');
  if (!/^\d+\.\d+\.\d+$/.test(current)) fail(`package.json 版本号格式不正确：${current}`);

  let version;
  if (options.version) {
    version = options.version;
    if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`版本号必须是 x.y.z 格式：${version}`);
  } else if (options.bump) {
    version = bumpPatch(current);
  } else {
    version = current;
  }

  if (version !== current) {
    packageJson.version = version;
    writeJson(packageFile, packageJson);
    if (fs.existsSync(lockFile)) {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      lock.version = version;
      if (lock.packages && lock.packages['']) lock.packages[''].version = version;
      writeJson(lockFile, lock);
    }
    console.log(`版本号：${current} → ${version}`);
  }
  writeVersion(version);

  if (options.check) {
    console.log('正在检查小程序 WXML / WXSS / 脚本与配置…');
    const check = spawnSync(process.execPath, ['scripts/check-project.cjs'], { cwd: root, stdio: 'inherit' });
    if (check.error) fail(check.error.message);
    if (check.status !== 0) fail('项目检查未通过，未执行上传');
  }

  let desc = options.desc.trim();
  if (!desc) {
    const log = spawnSync('git', ['log', '-1', '--pretty=%s'], { cwd: root, encoding: 'utf8' });
    desc = (log.status === 0 && log.stdout.trim()) || `上传 v${version}`;
  }

  const cli = process.env.WECHAT_DEVTOOLS_CLI || (process.platform === 'darwin'
    ? '/Applications/wechatwebdevtools.app/Contents/MacOS/cli'
    : 'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat');
  if (!fs.existsSync(cli)) fail(`找不到微信开发者工具 CLI：${cli}。请安装开发者工具或设置 WECHAT_DEVTOOLS_CLI。`);

  const artifacts = path.join(root, 'artifacts');
  fs.mkdirSync(artifacts, { recursive: true });
  const logFile = path.join(artifacts, `upload-v${version}.log`);
  const infoFile = path.join(artifacts, `upload-info-v${version}.json`);
  if (fs.existsSync(infoFile)) fs.rmSync(infoFile);

  const args = ['upload', '--project', root, '--version', version, '--desc', desc, '--info-output', infoFile];
  if (options.port) args.push('--port', options.port);
  console.log(`正在上传 v${version}：${desc}`);
  const upload = spawnSync(cli, args, { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 8 * 1024 * 1024 });
  const output = `${upload.stdout || ''}${upload.stderr || ''}`;
  fs.writeFileSync(logFile, output);
  if (output.trim()) process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
  if (upload.error) fail(upload.error.message);
  if (upload.status !== 0) fail(`微信开发者工具 CLI 退出码 ${upload.status}，详见 ${path.relative(root, logFile)}`);

  let info;
  try {
    info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  } catch (error) {
    fail(`上传结果信息未生成或无法解析：${path.relative(root, infoFile)}。请查看 ${path.relative(root, logFile)}。`);
  }
  const total = info && info.size && info.size.total;
  console.log(`上传成功：v${version}${total ? `，代码包 ${total} 字节` : ''}`);
  console.log(`日志：${path.relative(root, logFile)}`);
  console.log(`信息：${path.relative(root, infoFile)}`);
  console.log('请到微信公众平台「版本管理 → 开发版本」将新版本设为体验版，手机才会更新。');
}

main();
