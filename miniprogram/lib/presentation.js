const { countWords, dateParts } = require('./calendar');

const MOOD_OPTIONS = [
  { id: 'calm', label: '平静', symbol: '○' },
  { id: 'happy', label: '开心', symbol: '☀' },
  { id: 'moved', label: '感动', symbol: '♡' },
  { id: 'low', label: '低落', symbol: '☁' },
  { id: 'tired', label: '疲惫', symbol: '☾' }
];

function presentEntry(entry, media = null) {
  if (!entry) return null;
  const mood = MOOD_OPTIONS.find(option => option.id === entry.mood);
  const timestamp = new Date(entry.createdAt);
  const time = `${String(timestamp.getHours()).padStart(2, '0')}:${String(timestamp.getMinutes()).padStart(2, '0')}`;
  const words = countWords(entry.content);
  const attachments = Array.isArray(entry.attachments) ? entry.attachments : [];
  const photos = attachments.map(item => ({ ...item, src: media ? media.localPath(item.id, 'thumb') || media.localPath(item.id, 'main') : '' }));
  return { ...entry, attachments, photos, photoCount: attachments.length, time, wordCount: words, wordLabel: words.toLocaleString(), moodLabel: mood ? mood.label : '', dateLabel: dateParts(entry.date).label };
}

function openEditor(type, date, id) {
  const query = id ? `id=${encodeURIComponent(id)}` : `type=${type}&date=${date}`;
  wx.navigateTo({ url: `/pages/editor/editor?${query}` });
}

function protectPage() {
  if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
}

module.exports = { MOOD_OPTIONS, presentEntry, openEditor, protectPage };
