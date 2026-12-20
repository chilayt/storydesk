import { useEffect, useState } from 'react';
import type { AppContext } from './domain';
import type { ExternalAction } from './writing-domain';
import { Icon, Modal } from './components';

type Directory = { id: string; root: string; name: string; writable: boolean };
export const externalActions = {
  copy: { title: '迁入外部资料', confirm: '确认迁入', done: '资料已迁入' },
  edit: { title: '修改外部文件', confirm: '保存原文件修改', done: '原文件已修改' },
  merge: { title: '合并到本作品', confirm: '确认合并', done: '内容已合并' },
  trash: { title: '移到回收站', confirm: '确认移到回收站', done: '文件已移到回收站' },
};

export function ExternalDirectoriesDialog({ ctx, onClose }: { ctx: AppContext; onClose: () => void }) {
  const [rows, setRows] = useState<Directory[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [writable, setWritable] = useState(false);
  const call = ctx.call;

  useEffect(() => {
    let live = true;
    void call('listExternalDirectories').then((directories: Directory[]) => {
      if (live) setRows(directories);
    }).catch((failure: Error) => { if (live) setError(failure.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [call]);

  async function change(next: () => Promise<Directory[] | null>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const directories = await next();
      if (directories) setRows(directories);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <Modal title="外部资料目录" onClose={() => { if (!busy) onClose(); }} wide
    footer={<div className="modal-footer"><button disabled={busy} onClick={onClose}>完成</button></div>}>
    <div className="external-directory-manager">
      <p>连接后，可以在本作品的对话里请助手查阅目录中的旧资料、地图和设定。</p>
      {rows.length > 0 && <ul className="external-directory-list">{rows.map(row => <li key={row.id}>
        <div><strong>{row.name}</strong><small className="studio-path">{row.root}</small></div>
        <div className="actions">
          <select aria-label={row.name + '的访问权限'} value={row.writable ? 'edit' : 'read'} disabled={busy}
            onChange={event => { const access = event.target.value === 'edit'; void change(() => call('updateExternalDirectory', { id: row.id, access })); }}>
            <option value="read">只读</option><option value="edit">可编辑</option>
          </select>
          <button type="button" aria-label={'断开 ' + row.name} title="断开目录连接" disabled={busy}
            onClick={() => void change(() => call('updateExternalDirectory', { id: row.id, access: null }))}><Icon name="close" size={16}/></button>
        </div>
      </li>)}</ul>}
      <div className="external-directory-add">
        <label>新目录权限<select value={writable ? 'edit' : 'read'} disabled={busy} onChange={event => setWritable(event.target.value === 'edit')}>
          <option value="read">只读 · 可查阅和迁入</option><option value="edit">可编辑 · 可修改原件</option>
        </select></label>
        <button className="primary" disabled={busy} onClick={() => void change(() => call('pickExternalDirectory', { writable }))}>
          <Icon name="folder" size={16}/>选择目录</button>
      </div>
      {busy && <p className="muted" role="status">正在读取目录连接…</p>}
      {error && <p className="notice danger" role="alert">{error}</p>}
    </div>
  </Modal>;
}

export function ExternalActionReview({ action, onClose, apply }: {
  action: ExternalAction; onClose: () => void; apply: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const labels = externalActions[action.operation];
  const edit = action.target || (action.operation === 'edit' ? action.files[0] : null);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await apply(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <Modal title={labels.title} onClose={() => { if (!busy) onClose(); }} wide
    footer={<div className="modal-footer"><button disabled={busy} onClick={onClose}>取消</button>
      <button className="primary" disabled={busy} onClick={() => void confirm()}>{busy ? '正在处理…' : labels.confirm}</button>
    </div>}>
    <p>来源目录 · {action.directoryName}</p>
    <ul className="external-directory-list">{action.files.map(file => <li key={file.path}>
      <div><strong>{file.path}</strong>{file.destination && <small className="studio-path">迁入位置 · {file.destination}</small>}</div>
    </li>)}</ul>
    {action.operation === 'copy' && <p className="muted">复制的资料会登记到本作品。TXT 会转换成可编辑的 Markdown。原件保留在来源目录。</p>}
    {action.operation === 'trash' && <p>这份文件会从原目录移出，可以从系统回收站恢复。</p>}
    {action.target && <p>合并位置 · {action.target.path}</p>}
    {edit && <div className="external-edit-preview">
      <h3>原文</h3><pre>{edit.before}</pre>
      <h3>改后</h3><pre>{edit.after || '（删除这段原文）'}</pre>
    </div>}
    {error && <p className="notice danger" role="alert">{error}</p>}
  </Modal>;
}
