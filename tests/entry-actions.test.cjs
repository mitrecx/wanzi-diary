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

test('小程序新增入口按可新增日期显示，并区分今天和昨天文案', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../miniprogram/templates/entries.wxml'), 'utf8');
  assert.match(template, /wx:if="\{\{canCreate\}\}"[^>]*class="text-button write-moment"/);
  assert.doesNotMatch(template, /wx:if="\{\{isToday\}\}"[^>]*write-moment/);
  assert.match(template, /给昨天补一页/);
  assert.match(template, /昨天，过得怎么样？/);
  assert.match(template, /补写昨天的日记/);
  assert.match(template, /昨天没有片段/);
  for (const page of ['home/home.wxml', 'calendar/calendar.wxml']) {
    const source = fs.readFileSync(path.resolve(__dirname, '../miniprogram/pages', page), 'utf8');
    assert.match(source, /data="\{\{diary, moments, isToday, canCreate\}\}"/);
  }
});
