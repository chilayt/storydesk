export async function openDesktopSettings(page, section) {
  await page.getByRole('button', { name: '本机作者菜单', exact: true }).click();
  const author = page.getByRole('group', { name: '本机作者菜单' });
  if (section === '个性化') {
    await author.getByRole('button', { name: '个性化', exact: true }).click();
    await page.getByRole('heading', { name: '记忆', exact: true }).waitFor();
    return;
  }
  await author.getByRole('button', { name: '作品设置', exact: true }).click();
  await page.getByRole('heading', { name: '模型', exact: true }).waitFor();
  if (!section || section === '模型') return;
  await page.getByRole('navigation', { name: '设置目录' }).getByRole('button', { name: section, exact: true }).click();
  await page.getByRole('heading', { name: section, exact: true }).waitFor();
}

export async function setDesktopTheme(page, id) {
  const names = { light: '浅色', paper: '暖纸', dark: '夜墨', charcoal: '炭灰' };
  const title = page.locator('.window-caption');
  await title.getByRole('button', { name: '视图', exact: true }).click();
  await title.getByRole('button', { name: '外观', exact: true }).click();
  const theme = page.getByRole('group', { name: '外观主题' }).getByRole('button', { name: names[id], exact: true });
  await theme.click();
  await page.locator(`.zhangjian-shell.studio-${id}`).waitFor();
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await theme.waitFor({ state: 'hidden' });
}

export async function openModelConnection(page, provider) {
  const name = { go: 'OpenCode Go', local: '本机模型', openai: 'OpenAI API' }[provider];
  await page.getByRole('button', { name: '编辑 ' + name, exact: true }).click();
  const editor = page.locator('.provider-editor').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await editor.waitFor();
  return editor;
}

export async function addDesktopModel(page) {
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  const detail = page.locator('.provider-detail');
  await detail.waitFor();
  return detail;
}
