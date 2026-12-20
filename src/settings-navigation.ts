export const settingsItems = [
  { id: 'appearance', label: '外观', icon: 'panel', group: '应用' },
  { id: 'personalization', label: '个性化', icon: 'users', group: '应用' },
  { id: 'models', label: '模型', icon: 'key', group: '创作' },
  { id: 'tools', label: '工具与连接', icon: 'settings', group: '创作' },
  { id: 'work', label: '当前作品', icon: 'book', group: '创作' },
  { id: 'data', label: '作品数据', icon: 'folder', group: '维护' },
  { id: 'help', label: '帮助', icon: 'info', group: '维护' },
] as const;

export const settingsGroups = [...new Set(settingsItems.map(item => item.group))];
export type SettingsTab = (typeof settingsItems)[number]['id'];
export const settingsTab = (id?: string): SettingsTab => settingsItems.find(item => item.id === id)?.id || 'work';
