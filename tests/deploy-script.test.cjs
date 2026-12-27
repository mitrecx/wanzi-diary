const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/deploy-josie-release.sh');
const template = path.join(root, 'deploy/.env.example');
const available = ['bash', 'python3'].every(command => spawnSync(command, ['--version'], { encoding: 'utf8' }).status === 0);
const shellTest = { skip: available ? false : '部署脚本检查需要 Bash 和 Python 3' };

function fixture(context, migrations = [1, 2, 3, 4]) {
  assert.ok(fs.existsSync(script), '公开部署脚本尚不存在');
  assert.ok(fs.existsSync(template), '公开部署配置示例尚不存在');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wanzi-deploy-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of ['scripts', 'deploy', 'guard']) fs.mkdirSync(path.join(directory, name));
  const copiedScript = path.join(directory, 'scripts/deploy-josie-release.sh');
  fs.copyFileSync(script, copiedScript);
  fs.copyFileSync(template, path.join(directory, 'deploy/.env.example'));
  const environment = path.join(directory, 'deploy/.env');
  fs.writeFileSync(environment, 'WANZI_DEPLOY_ORIGIN=https://private-check.test\nWANZI_DEPLOY_SITE_CONFIG=/etc/nginx/conf.d/private-check.test.conf\nWANZI_DEPLOY_QR_ENV=trial\n', { mode: 0o600 });
  const nginx = path.join(directory, 'web.conf');
  fs.writeFileSync(nginx, 'location / { root /opt/wanzi-diary-web/current; }\n');
  execFileSync('python3', ['-c', [
    'import io, json, pathlib, sys, tarfile',
    'directory = pathlib.Path(sys.argv[1])',
    'migrations = json.loads(sys.argv[2])',
    'def archive(name, names):',
    '    with tarfile.open(directory / name, "w:gz") as output:',
    '        for filename in names:',
    '            content = b"fixture\\n"',
    '            info = tarfile.TarInfo(filename)',
    '            info.size = len(content)',
    '            output.addfile(info, io.BytesIO(content))',
    'archive("server.tar.gz", ["server/main.py"] + [f"server/migrations/{version:03d}_fixture.sql" for version in migrations])',
    'archive("web.tar.gz", ["./index.html", "./sw.js"])'
  ].join('\n'), directory, JSON.stringify(migrations)]);
  const guardLog = path.join(directory, 'privileged-command.log');
  for (const command of ['id', 'cp', 'mv', 'ln', 'install', 'chown', 'systemctl', 'nginx', 'curl', 'tar']) {
    fs.writeFileSync(path.join(directory, 'guard', command), '#!/usr/bin/env bash\nprintf triggered >> "$WANZI_DEPLOY_GUARD_LOG"\nexit 97\n', { mode: 0o700 });
  }
  const args = ['1.2.3', path.join(directory, 'server.tar.gz'), path.join(directory, 'web.tar.gz'), nginx];
  function run({ check = true, config = undefined, aiConfig = '', extra = [], cwd = os.tmpdir() } = {}) {
    const result = spawnSync('bash', [copiedScript, ...(check ? ['--check'] : []), ...args, ...(config ? [config] : []), ...extra], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, PATH: path.join(directory, 'guard') + path.delimiter + process.env.PATH, WANZI_DEPLOY_GUARD_LOG: guardLog, WANZI_DEPLOY_ENV_FILE: '', WANZI_DEPLOY_AI_ENV_FILE: aiConfig }
    });
    assert.ifError(result.error);
    assert.equal(fs.existsSync(guardLog), false, '检查或无效配置触发了部署命令');
    return { ...result, output: (result.stdout || '') + (result.stderr || '') };
  }
  return { directory, environment, args, run };
}

test('部署脚本和示例可随仓库分发，真实部署配置被 Git 忽略', () => {
  for (const filename of ['scripts/deploy-josie-release.sh', 'scripts/test-web-login-live.cjs', 'deploy/.env.example']) {
    assert.equal(spawnSync('git', ['check-ignore', '--no-index', '-q', filename], { cwd: root }).status, 1, filename + ' 不应被忽略');
    assert.ok(fs.existsSync(path.join(root, filename)), filename + ' 必须存在');
  }
  assert.equal(spawnSync('git', ['check-ignore', '--no-index', '-q', 'deploy/.env'], { cwd: root }).status, 0);
});

test('只读检查可在全新目录运行，不需要 root、真实站点或本机私有脚本', shellTest, context => {
  const workspace = fixture(context);
  const result = workspace.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /检查通过/);
  assert.doesNotMatch(result.output, /private-check\.test/);
});

test('部署检查兼容新增迁移，不把数据库版本固定为某次发布', shellTest, context => {
  const workspace = fixture(context, [1, 2, 3, 4, 5]);
  const result = workspace.run();
  assert.equal(result.status, 0, result.output);
});

test('AI 私有配置只读检查通过且不输出凭据', shellTest, context => {
  const workspace = fixture(context);
  const aiConfig = path.join(workspace.directory, '.env.ai');
  fs.writeFileSync(aiConfig, 'WANZI_AI_ENABLED=1\nWANZI_AI_LIMITS_VERIFIED=1\nWANZI_AI_BASE_URL=https://relay.test/v1\nWANZI_AI_API_KEY=PRIVATE_AI_CANARY\nWANZI_AI_MODEL=test-model\nWANZI_AI_INPUT_OVERHEAD=4096\n', { mode: 0o600 });
  const result = workspace.run({ aiConfig });
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /PRIVATE_AI_CANARY|relay\.test/);
});

test('AI 未验证、宽松权限和未知字段在部署前被拒绝且不泄密', shellTest, context => {
  const workspace = fixture(context);
  const aiConfig = path.join(workspace.directory, '.env.ai');
  const configurations = [
    'WANZI_AI_ENABLED=1\nWANZI_AI_LIMITS_VERIFIED=0\nWANZI_AI_API_KEY=PRIVATE_AI_CANARY\n',
    'WANZI_AI_ENABLED=0\nWANZI_AI_LIMITS_VERIFIED=0\nUNKNOWN=PRIVATE_AI_CANARY\n',
    'WANZI_AI_ENABLED=0\nWANZI_AI_LIMITS_VERIFIED=0\nWANZI_AI_BASE_URL=http://PRIVATE_AI_CANARY.test/v1\n'
  ];
  for (const configuration of configurations) {
    fs.writeFileSync(aiConfig, configuration, { mode: 0o600 });
    const result = workspace.run({ aiConfig });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.output, /PRIVATE_AI_CANARY/);
  }
  fs.writeFileSync(aiConfig, 'WANZI_AI_ENABLED=0\nWANZI_AI_LIMITS_VERIFIED=0\n', { mode: 0o600 });
  fs.chmodSync(aiConfig, 0o644);
  const result = workspace.run({ aiConfig });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /0600/);
});

test('缺少必需迁移 004 的发布包被拒绝', shellTest, context => {
  const workspace = fixture(context, [1, 2, 3]);
  const result = workspace.run();
  assert.notEqual(result.status, 0);
  assert.match(result.output, /迁移/);
});

test('显式配置文件支持 CRLF、引号和所有合法微信环境', shellTest, context => {
  const workspace = fixture(context);
  const configuration = path.join(workspace.directory, 'custom environment.env');
  for (const mode of ['develop', 'trial', 'release']) {
    fs.writeFileSync(configuration, ['# deployment', '', "WANZI_DEPLOY_ORIGIN='https://alternate.test/'", 'WANZI_DEPLOY_SITE_CONFIG="/etc/nginx/conf.d/alternate.test.conf"', 'WANZI_DEPLOY_QR_ENV=' + mode, ''].join('\r\n'));
    const result = workspace.run({ config: configuration });
    assert.equal(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /alternate\.test/);
  }
});

test('来源主机名大小写和显式默认端口可通过只读检查', shellTest, context => {
  const workspace = fixture(context);
  const configuration = path.join(workspace.directory, 'canonical.env');
  fs.writeFileSync(configuration, 'WANZI_DEPLOY_ORIGIN=https://Private-Check.Test:443/\nWANZI_DEPLOY_SITE_CONFIG=/etc/nginx/conf.d/site.conf\nWANZI_DEPLOY_QR_ENV=trial\n');
  const result = workspace.run({ config: configuration });
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /Private-Check\.Test/i);
});

test('缺少配置或仍使用示例时，在任何部署命令之前停止', shellTest, context => {
  const workspace = fixture(context);
  for (const config of [path.join(workspace.directory, 'missing.env'), path.join(workspace.directory, 'deploy/.env.example')]) {
    const result = workspace.run({ check: false, config });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /配置|示例/);
  }
});

test('无效地址、重复字段和未知字段被拒绝，错误不泄露配置值', shellTest, context => {
  const workspace = fixture(context);
  const canary = 'PRIVATE_CONFIG_CANARY';
  const configurations = [
    `WANZI_DEPLOY_ORIGIN=http://${canary}.test`,
    `WANZI_DEPLOY_ORIGIN=https://user:${canary}@example.test`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.test/path`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.test?query=1`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.test#fragment`,
    `WANZI_DEPLOY_ORIGIN=https://api.${canary}.example.com`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.example.org`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.example.net`,
    `WANZI_DEPLOY_ORIGIN=https://${canary}.test\nWANZI_DEPLOY_ORIGIN=https://another.test`,
    `WANZI_DEPLOY_ORIGIN=https://valid.test\nUNKNOWN=${canary}`,
    `WANZI_DEPLOY_ORIGIN=https://valid.test\nWANZI_DEPLOY_QR_ENV=${canary}`
  ];
  for (const configuration of configurations) {
    const mode = configuration.includes('WANZI_DEPLOY_QR_ENV=') ? '' : 'WANZI_DEPLOY_QR_ENV=trial\n';
    fs.writeFileSync(workspace.environment, 'WANZI_DEPLOY_SITE_CONFIG=/etc/nginx/conf.d/site.conf\n' + mode + configuration + '\n');
    const result = workspace.run({ check: false });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.output, new RegExp(canary));
  }
});

test('环境文件只作为数据读取，不执行命令替换', shellTest, context => {
  const workspace = fixture(context);
  const sentinel = path.join(workspace.directory, 'must-not-exist');
  fs.writeFileSync(workspace.environment, 'WANZI_DEPLOY_ORIGIN=$(touch "' + sentinel + '")\nWANZI_DEPLOY_SITE_CONFIG=/etc/nginx/conf.d/site.conf\nWANZI_DEPLOY_QR_ENV=trial\n');
  const result = workspace.run({ check: false });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(sentinel), false);
});

test('损坏发布包在任何部署命令之前被拒绝', shellTest, context => {
  const workspace = fixture(context);
  fs.writeFileSync(workspace.args[1], 'invalid archive');
  const result = workspace.run({ check: false });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /发布包|归档/);
});

test('Nginx 片段必须是文件，目录不能通过只读检查', shellTest, context => {
  const workspace = fixture(context);
  fs.unlinkSync(workspace.args[3]);
  fs.mkdirSync(workspace.args[3]);
  const result = workspace.run();
  assert.notEqual(result.status, 0);
});

test('真实网页登录联调脚本可从环境文件检查配置，不依赖私有代码或连接微信', { skip: typeof process.loadEnvFile === 'function' ? false : 'Web 联调需要项目要求的现代 Node.js' }, context => {
  const workspace = fixture(context);
  const source = path.join(root, 'scripts/test-web-login-live.cjs');
  assert.ok(fs.existsSync(source), '网页登录联调脚本需要随仓库分发');
  const copied = path.join(workspace.directory, 'scripts/test-web-login-live.cjs');
  fs.copyFileSync(source, copied);
  const environment = { ...process.env };
  delete environment.WANZI_DEPLOY_ORIGIN;
  const run = () => spawnSync(process.execPath, ['--env-file=' + workspace.environment, copied, '--check'], { encoding: 'utf8', env: environment, timeout: 10000 });
  let result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /检查通过/);
  assert.doesNotMatch(result.stdout + result.stderr, /private-check\.test/);
  for (const value of ['http://PRIVATE_WEB_CONFIG_CANARY.test', ' https://PRIVATE_WEB_CONFIG_CANARY.test', 'https://placeholder.example', 'https://example.com.', 'https://api.example.com', 'https://example.org', 'https://private.example.net']) {
    fs.writeFileSync(workspace.environment, 'WANZI_DEPLOY_ORIGIN="' + value + '"\n');
    result = run();
    assert.notEqual(result.status, 0, '不应接受无效或示例站点');
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_WEB_CONFIG_CANARY/);
  }
});
