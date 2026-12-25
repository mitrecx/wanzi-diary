import { describe, expect, it } from 'vitest';
import { canonicalPath, editorPath, parseRoute } from '../src/routes';

describe('编辑页路由', () => {
  it('日记与 Moment 编辑地址可以往返解析并保留返回来源', () => {
    const diary = { type: 'diary', date: '2026-12-24', returnTo: 'journal' };
    expect(editorPath(diary)).toBe('/edit/diary/2026-12-24');
    expect(parseRoute('/edit/diary/2026-12-24')).toEqual({ view: 'edit', settingsTab: 'storage', editor: diary });
    const moment = { type: 'moment', date: '2026-12-24', id: 'moment-123abc', returnTo: 'calendar' };
    expect(editorPath(moment)).toBe('/edit/moment/2026-12-24/moment-123abc?from=calendar');
    expect(parseRoute('/edit/moment/2026-12-24/moment-123abc', '?from=calendar')).toEqual({ view: 'edit', settingsTab: 'storage', editor: moment });
    expect(canonicalPath(parseRoute('/edit/diary/2026-12-24'))).toBe('/edit/diary/2026-12-24');
    expect(canonicalPath(parseRoute('/edit/moment/2026-12-24/moment-123abc', '?from=calendar'))).toBe('/edit/moment/2026-12-24/moment-123abc?from=calendar');
  });
  it('无效日期或记录标识不会进入编辑页', () => {
    expect(parseRoute('/edit/diary/2026-02-30').view).toBe('journal');
    expect(parseRoute('/edit/moment/2026-12-24/not-a-moment').view).toBe('journal');
    expect(parseRoute('/calendar').view).toBe('calendar');
    expect(parseRoute('/me/mcp').settingsTab).toBe('mcp');
  });
});
