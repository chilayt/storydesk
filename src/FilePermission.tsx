import React, { useState } from 'react';
import { Icon } from './components';
import type { FileApproval, FileApprovalDecision, FilePermission } from './writing-domain';

const modes: { id: FilePermission; label: string; hint: string }[] = [
  { id: 'ask', label: '请求批准', hint: '新建、修改、迁入或归档前向你申请。' },
  { id: 'auto', label: '帮我批准', hint: '按本机规则批准明确的草稿小改动，其余操作由你确认。' },
  { id: 'turn', label: '本轮完全访问', hint: '接下来发送的一轮可以直接处理文件。' },
  { id: 'chat', label: '此对话完全访问', hint: '这条对话可以直接处理已定位的文件。' },
];

export function FilePermissionMenu({ value, disabled, onChange }: {
  value: FilePermission; disabled: boolean; onChange: (value: FilePermission) => void;
}) {
  const label = modes.find(mode => mode.id === value)?.label;
  return <details className="composer-attachment-menu composer-permission"
    onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); } }}>
    <summary aria-label={`文件权限：${label}`} title={label} data-granted={value !== 'ask'}>
      <Icon name={value === 'turn' || value === 'chat' ? 'edit' : 'shield'} size={17}/>
    </summary>
    <div className="composer-attachment-options" aria-label="当前对话的文件权限">
      {modes.map(mode => <button key={mode.id} type="button" aria-pressed={value === mode.id}
        disabled={disabled} onClick={event => {
          onChange(mode.id);
          const menu = event.currentTarget.closest('details');
          if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
        }}><span className="composer-permission-label">{mode.label}{value === mode.id && <Icon name="check" size={14}/>}</span><small>{mode.hint}</small></button>)}
    </div>
  </details>;
}

const operationTitles = { copy: '迁入外部资料', edit: '修改外部原件', merge: '合并到本作品', trash: '移到系统回收站' };
const workspaceTitles = { edit: '修改作品文件', archive: '移入归档', mkdir: '新建目录', create_material: '新建资料', edit_material: '修改资料原件', history_search: '检索本书对话与分支', progress_read: '查看本书任务备注和待议', defer_topic: '追加到当前任务的待议备注', restore_files: '将归档文件恢复到原位置' };
const approvalChoices: { decision: FileApprovalDecision; label: string; hint: string; icon: string }[] = [
  { decision: 'once', label: '只允许这次', hint: '仅批准当前操作', icon: 'check' },
  { decision: 'chat', label: '允许此对话', hint: '此对话后续可直接处理文件', icon: 'shield' },
  { decision: 'deny', label: '拒绝', hint: '跳过当前操作', icon: 'close' },
];

export function FileApprovalCard({ approval, respond }: {
  approval: FileApproval; respond: (decision: FileApprovalDecision) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { action } = approval;
  const external = 'operation' in action;
  const titles = { ...workspaceTitles, organize: '整批整理资料', undo_organization: '整批撤回资料整理',
    story_record: '保存本书工作记录', save_snapshot: '创建本书资料快照',mission:'处理本对话后台委托',transcribe:'转录音视频' };
  const title = external ? operationTitles[action.operation] : action.type==='mission'&&'externalReview' in action?'发送资料给 Antigravity Neon':action.type==='mission'&&action.workshopPreview?'生成共写候选并独立复核':titles[action.type];
  const search = 'query' in action;
  const files = 'files' in action ? action.files : 'path' in action ? [action] : [];
  const changes = external ? action.target ? [action.target] : action.files.filter(file => file.before !== undefined)
    : action.type === 'edit' || action.type === 'edit_material' ? action.edits :
      action.type === 'organize' ? action.files.filter(file => file.before !== undefined) : [];
  async function choose(decision: FileApprovalDecision) {
    setBusy(true);
    setError('');
    try { await respond(decision); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="composer-file-approval" aria-label="文件授权">
    <div className="composer-file-approval-title" role="status"><Icon name="shield" size={17}/><strong>允许{title}？</strong></div>
    <div className="composer-file-targets">
      {search && <><strong>「{action.query || '本书所有活动与归档任务'}」</strong><small>
        {action.type === 'defer_topic' ? '追加原话和来源，原任务继续。' : action.type === 'progress_read'
          ? '仅本轮查阅匹配的任务与待议。' : '本轮可翻页查阅本书现有及已归档对话中匹配的讨论片段。隐藏和已删除内容除外。'}
      </small></>}
      {external && <div className="composer-file-location"><Icon name="folder" size={14}/><span>{action.directoryPath || action.directoryName}</span></div>}
      <ul>{files.map((file,i) => <li key={i}><Icon name="file" size={15}/><span>{file.path}</span></li>)}</ul>
      {external && action.operation === 'copy' && <small>迁入当前作品的资料库</small>}
      {external && action.target && <small>合并到 {action.target.path}</small>}
    </div>
    {!external&&action.type==='mission'&&action.workshopPreview&&<details className="composer-file-preview">
      <summary>查看本次创作资料和禁改项</summary>
      <div className="composer-file-diff"><pre>{action.workshopPreview}</pre></div>
    </details>}
    {!!changes.length && <details className="composer-file-preview">
      <summary><Icon name="chevron" size={13}/>查看改动</summary>
      <div className="composer-file-diff">{changes.map((change, index) => <div key={index}>
        <div><small>原文</small><pre>{change.before}</pre></div>
        <div><small>改后</small><pre>{change.after || '（移除这段文字）'}</pre></div>
      </div>)}</div>
    </details>}
    {!external && action.type === 'create_material' && <details className="composer-file-preview">
      <summary><Icon name="chevron" size={13}/>查看新文件内容</summary>
      <div className="composer-file-diff"><pre>{action.text}</pre></div>
    </details>}
    {error && <p className="notice danger" role="alert">{error}</p>}
    <div className="composer-file-approval-actions" role="group" aria-label="授权选项">
      {approvalChoices.filter(choice => choice.decision !== 'chat' || !search && (external || !('files' in action) || action.type === 'archive')).map(choice => <button key={choice.decision} type="button" disabled={busy}
        aria-label={choice.label} data-decision={choice.decision} onClick={() => void choose(choice.decision)}>
        <Icon name={choice.icon} size={15}/>
        <span>{choice.label}</span>
        <small>{choice.hint}</small>
      </button>)}
    </div>
  </section>;
}
