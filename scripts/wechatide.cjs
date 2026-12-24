const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { root, artifacts } = require('./simulator-session.cjs');

const execute = promisify(execFile);
const cliPath = process.env.WECHAT_IDE_CLI || (process.platform === 'darwin' ? '/Applications/wechatwebdevtools.app/Contents/MacOS/wechatide' : 'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\wechatide.cmd');

async function callTool(tool, options = {}) {
  const args = ['-c', 'Codex', tool];
  for (const [key, value] of Object.entries({ project: root, ...options })) {
    if (value === undefined || value === null) continue;
    args.push(`--${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const { stdout } = await execute(cliPath, args, { cwd: root, timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const start = stdout.search(/^\{/m);
  if (start < 0) throw new Error(`微信开发工具没有返回 JSON：${stdout}`);
  const response = JSON.parse(stdout.slice(start));
  const result = response.result;
  if (result && result.status === 'pending') {
    fs.writeFileSync(path.join(artifacts, 'pending-wechatide-task.json'), JSON.stringify({ tool, options, taskId: result.taskId, clientName: 'Codex', status: 'pending' }, null, 2));
    const error = new Error(`开发工具等待确认：${tool} (${result.taskId})`);
    error.code = 'PENDING';
    throw error;
  }
  if (!response.ok || !result || result.success === false) throw new Error(JSON.stringify(response));
  return result;
}

async function screenshot(filename) {
  return callTool('simulator_screenshot', { path: path.join(artifacts, filename), optimize: false, wait: .3 });
}

async function enableAutomation() {
  const legacyCli = process.env.WECHAT_DEVTOOLS_CLI || (process.platform === 'darwin' ? '/Applications/wechatwebdevtools.app/Contents/MacOS/cli' : 'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat');
  const endpoint = new URL(process.env.WECHAT_AUTOMATION_ENDPOINT || 'ws://127.0.0.1:9420');
  await execute(legacyCli, ['auto', '--project', root, '--auto-port', endpoint.port, '--trust-project'], { cwd: root, timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}

module.exports = { callTool, screenshot, enableAutomation };
