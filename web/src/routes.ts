import { validDate } from './domain';

export type View = 'journal' | 'calendar' | 'search' | 'settings' | 'edit' | 'assistant' | 'goals';
export type GoalRoute = { goalId: string | null; editing: boolean };
export type SettingsTab = 'storage' | 'mcp' | 'logout';
export type EditorReturn = 'journal' | 'calendar';
export type EditorTarget =
  | { type: 'diary'; date: string; returnTo: EditorReturn }
  | { type: 'moment'; date: string; id: string; returnTo: EditorReturn };
export type Route = { view: View; settingsTab: SettingsTab; editor: EditorTarget | null; assistantId?: string | null; goal?: GoalRoute };

export function routePath(view: View, tab: SettingsTab = 'storage') {
  if (view === 'journal') return '/today';
  if (view === 'calendar') return '/calendar';
  if (view === 'search') return '/search';
  if (view === 'assistant') return '/assistant';
  if (view === 'goals') return '/goals';
  if (view === 'edit') return '/today';
  return `/me/${tab}`;
}

export function editorPath(target: EditorTarget) {
  const path = target.type === 'diary'
    ? `/edit/diary/${target.date}`
    : `/edit/moment/${target.date}/${target.id}`;
  return target.returnTo === 'calendar' ? `${path}?from=calendar` : path;
}

export function goalPath(goal: GoalRoute | undefined) {
  const route = goal || { goalId: null, editing: false };
  const base = route.goalId ? '/goals/' + encodeURIComponent(route.goalId) : '/goals';
  return route.editing ? (route.goalId ? base + '/edit' : '/goals/new') : base;
}

export function canonicalPath(route: Route) {
  if (route.view === 'assistant') return '/assistant' + (route.assistantId ? '/' + route.assistantId : '');
  if (route.view === 'goals') return goalPath(route.goal);
  return route.editor ? editorPath(route.editor) : routePath(route.view, route.settingsTab);
}

export function parseRoute(pathname: string, search = ''): Route {
  const goalEdit = /^\/goals\/(goal-[a-zA-Z0-9_-]{1,90})\/edit\/?$/.exec(pathname);
  if (goalEdit) return { view: 'goals', settingsTab: 'storage', editor: null, goal: { goalId: goalEdit[1], editing: true } };
  if (/^\/goals\/new\/?$/.test(pathname)) return { view: 'goals', settingsTab: 'storage', editor: null, goal: { goalId: null, editing: true } };
  const goalDetail = /^\/goals\/(goal-[a-zA-Z0-9_-]{1,90})\/?$/.exec(pathname);
  if (goalDetail) return { view: 'goals', settingsTab: 'storage', editor: null, goal: { goalId: goalDetail[1], editing: false } };
  if (/^\/goals\/?$/.test(pathname)) return { view: 'goals', settingsTab: 'storage', editor: null, goal: { goalId: null, editing: false } };
  const assistant = /^\/assistant(?:\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}))?\/?$/.exec(pathname);
  if (assistant) return { view: 'assistant', settingsTab: 'storage', editor: null, assistantId: assistant[1] || null };
  const fromCalendar = new URLSearchParams(search).get('from') === 'calendar';
  const returnTo: EditorReturn = fromCalendar ? 'calendar' : 'journal';
  const diary = /^\/edit\/diary\/([^/]+)\/?$/.exec(pathname);
  if (diary && validDate(diary[1])) {
    return { view: 'edit', settingsTab: 'storage', editor: { type: 'diary', date: diary[1], returnTo } };
  }
  const moment = /^\/edit\/moment\/([^/]+)\/(moment-[a-zA-Z0-9_-]{1,90})\/?$/.exec(pathname);
  if (moment && validDate(moment[1])) {
    return { view: 'edit', settingsTab: 'storage', editor: { type: 'moment', date: moment[1], id: moment[2], returnTo } };
  }
  if (/^\/calendar\/?$/.test(pathname)) return { view: 'calendar', settingsTab: 'storage', editor: null };
  if (/^\/search\/?$/.test(pathname)) return { view: 'search', settingsTab: 'storage', editor: null };
  const settings = /^\/me(?:\/(storage|mcp|logout))?\/?$/.exec(pathname);
  if (settings) return { view: 'settings', settingsTab: (settings[1] || 'storage') as SettingsTab, editor: null };
  return { view: 'journal', settingsTab: 'storage', editor: null };
}
