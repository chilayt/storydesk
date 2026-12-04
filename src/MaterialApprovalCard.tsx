import React, { useState } from 'react';
import { Icon } from './components';
import type { MaterialApproval, MaterialDecision } from './writing-domain';

const titles = { mkdir: '新建目录', create_material: '新建资料', edit_material: '修改资料' };
const choices: { value: MaterialDecision; label: string }[] = [
  { value: 'once', label: '只允许这次' },
  { value: 'turn', label: '允许本轮' },
  { value: 'deny', label: '拒绝' },
];

export function MaterialApprovalCard({ approval, respond }: {
  approval: MaterialApproval; respond: (decision: MaterialDecision) => Promise<void>;
}) {
  const { action } = approval;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function choose(decision: MaterialDecision) {
    setBusy(true);
    setError('');
    try { await respond(decision); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="studio-material-approval" aria-label="文件授权">
    <strong><Icon name="shield" size={15}/>允许{titles[action.type]}？</strong>
    <div className="studio-material-path">{action.path}</div>
    {action.type !== 'mkdir' && <details>
      <summary>{action.type === 'edit_material' ? '查看改动' : '查看新文件内容'}</summary>
      {action.type === 'create_material' ? <pre>{action.text}</pre> : action.edits.map((edit, index) => <div key={index}>
        <small>原文</small><pre>{edit.before}</pre>
        <small>改后</small><pre>{edit.after || '（移除这段文字）'}</pre>
      </div>)}
    </details>}
    <div className="actions">{choices.map(choice => <button type="button" key={choice.value} disabled={busy}
      onClick={() => void choose(choice.value)}>{choice.label}</button>)}</div>
    {error && <p className="notice danger" role="alert">{error}</p>}
  </section>;
}
