const { BrowserWindow } = require('electron');

function validateMapSvg(source) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  const svg = document.documentElement;
  const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/u).map(Number);
  if (document.doctype || [...document.childNodes].some(node => node.nodeType === 7) ||
      svg.localName !== 'svg' || svg.namespaceURI !== svgNamespace || document.querySelector('parsererror') ||
      viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) {
    throw new Error('请提供完整的 SVG 根节点、xmlns 和有效 viewBox。');
  }
  const allowed = new Set('svg g defs title desc path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop marker pattern clipPath mask symbol use'.split(' '));
  for (const node of document.querySelectorAll('*')) {
    if (!allowed.has(node.localName) || node.namespaceURI !== svgNamespace) throw new Error('地图只支持静态 SVG 图形和文字。');
    for (const attribute of node.attributes) {
      if (attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      const name = attribute.localName.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith('on') || ['style', 'src', 'base'].includes(name) || value.includes('\\') ||
          name === 'href' && !/^#[\w.-]+$/u.test(value) ||
          /url\s*\(/iu.test(value) && !/^url\(\s*#[\w.-]+\s*\)$/iu.test(value)) {
        throw new Error('地图只能使用内联绘制属性和同文件内的图形引用。');
      }
    }
  }
}

async function renderSvgPreview(bytes, validate = false) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 2 * 1024 * 1024) {
    throw new Error('SVG 大小无效');
  }
  const image = Buffer.from(bytes).toString('base64');
  const preview = new BrowserWindow({ show: false, width: 1520, height: 960,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  let timer;
  try {
    const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
      <style>html,body{margin:0;background:white} img{display:block;width:100vw;height:100vh;object-fit:contain}</style>
      <img src="data:image/svg+xml;base64,${image}">`;
    const work = async () => {
      await preview.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
      if (validate) {
        const source = Buffer.from(bytes).toString('utf8');
        await preview.webContents.executeJavaScript(`(${validateMapSvg.toString()})(${JSON.stringify(source)})`);
      }
      await preview.webContents.executeJavaScript('document.images[0].decode().then(() => true)');
      const snapshot = await preview.webContents.capturePage();
      if (snapshot.isEmpty()) throw new Error('SVG 尚未生成预览');
      return snapshot.toJPEG(88).toString('base64');
    };
    return await Promise.race([work(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('生成 SVG 预览超时')), 10000);
    })]);
  } finally {
    clearTimeout(timer);
    if (!preview.isDestroyed()) preview.destroy();
  }
}

module.exports = { renderSvgPreview };
