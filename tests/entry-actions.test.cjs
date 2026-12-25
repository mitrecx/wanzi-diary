const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('小程序只有编辑按钮触发编辑，记录卡片本身不绑定点击', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../miniprogram/templates/entries.wxml'), 'utf8');
  assert.doesNotMatch(template, /class="paper diary-card"[^>]*bindtap=/);
  assert.doesNotMatch(template, /class="moment-entry"[^>]*bindtap=/);
  assert.match(template, /<button class="edit-action diary-edit" bindtap="onOpenEntry"/);
  assert.match(template, /<button class="edit-action moment-edit" bindtap="onOpenEntry"/);
});
