import { useEffect, useRef, useState } from 'react';
import { Icon, Markdown } from './components';
import type { NeonReview } from './writing-domain';
import './neon-review.css';

type ReviewTarget = { documentId: string; sceneId: string | null; taskId: string; messageId: string };

export function NeonReviewCard({ workId, target, review, disabled, onRefresh }: {
  workId: string; target: ReviewTarget; review: NeonReview; disabled: boolean; onRefresh: () => Promise<void>;
}) {
  const [stage, setStage] = useState<'connecting' | 'sent' | 'stopping'>();
  const [preview, setPreview] = useState('');
  const [failure, setFailure] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  useEffect(() => window.storyDesk.subscribe(event => {
    if (event.type !== 'neon-review-progress' || event.workId !== workId ||
        event.taskId !== target.taskId || event.messageId !== target.messageId) return;
    if (event.stage === 'sent') setStage('sent');
    if (event.stage === 'finished') {
      setStage(undefined);
      void refresh.current();
    }
    if (typeof event.preview === 'string') setPreview(event.preview);
    if (typeof event.chunk === 'string') setPreview(previous => previous + event.chunk);
  }), [workId, target.taskId, target.messageId]);

  const receipt = review.receipt;
  const running = !!stage || receipt?.status === 'sending';
  const completed = receipt?.status === 'completed';
  const reply = running ? preview : receipt?.text;
  const savedCount = review.blocks.filter(block => block.title.startsWith('已保存文件 · ')).length;
  async function send() {
    if (busy.current || running || completed || disabled || review.sourceIssue || review.replaced) return;
    busy.current = true;
    setStage('connecting');
    setPreview('');
    setFailure('');
    try { await window.storyDesk.call('sendNeonReview', target, workId); }
    catch (problem) { setFailure((problem as Error).message); }
    finally {
      await refresh.current();
      busy.current = false;
      setStage(undefined);
    }
  }
  async function updateSources() {
    if (busy.current || running || disabled || !review.canRefresh) return;
    busy.current = true;
    setRefreshing(true);
    setFailure('');
    try {
      await window.storyDesk.call('refreshNeonReview', target, workId);
      await refresh.current();
    } catch (problem) { setFailure((problem as Error).message); }
    finally { busy.current = false; setRefreshing(false); }
  }
  async function stop() {
    setStage('stopping');
    try { await window.storyDesk.call('stopNeonReview', target, workId); }
    catch (problem) { setFailure((problem as Error).message); }
  }

  return <div className="neon-review">
    <section className="neon-review-card" aria-label="Neon 复审资料">
      <details open={!review.automatic && !completed && !review.replaced}>
        <summary><strong>Neon 复审资料</strong><span>{review.automatic ? '本轮原文与问题' : review.replaced ? '已有新预览' : savedCount ? `${savedCount} 份已保存文件 · 本轮问题` : '通过官方 Antigravity 发送'}</span></summary>
        <dl className="neon-review-blocks">
          {review.blocks.map((block, index) => <div key={index}>
            <dt>{block.title}</dt><dd>{block.text}</dd>
          </div>)}
          {!review.automatic && !review.hasSettings && <div><dt>相关设定</dt><dd>没有额外匹配到相关设定。</dd></div>}
        </dl>
      </details>
      <div className="neon-review-controls">
        <small role="status">{stage === 'connecting' ? '正在连接 Antigravity…' : stage === 'stopping' ? '正在停止…' :
          running ? 'Neon 正在复审…' : completed ? '已收到 Neon 复审' : receipt?.status === 'cancelled' ? '复审已停止' :
          review.replaced ? '旧预览已保留' : review.sourceIssue ? '资料有更新 · 尚未发送此版本' : receipt || review.automatic ? '复审未完成' : '待你确认发送'}</small>
        {!review.automatic && (running ? <button type="button" disabled={stage === 'stopping'} onClick={() => void stop()}>停止复审</button> :
          review.canRefresh ? <button type="button" className="primary" disabled={disabled || refreshing} onClick={() => void updateSources()}>
            {refreshing ? '正在更新资料…' : '按已保存文件更新预览'}
          </button> : !completed && !review.replaced && <button type="button" className="primary" disabled={disabled || !!review.sourceIssue} onClick={() => void send()}>
            <Icon name="send" size={15}/>{receipt ? '重新发送给 Neon' : '发送给 Neon'}
          </button>)}
      </div>
      {review.sourceIssue && !review.replaced && <p className="neon-review-error">{review.sourceIssue}</p>}
      {(failure || (!running && receipt?.error)) && <p className="neon-review-error" role="alert">{failure || receipt?.error}</p>}
    </section>
    {reply && <section className="neon-review-reply" aria-label="Neon 复审回复">
      {review.automatic ? <details><summary>展开 Neon 原话</summary><Markdown text={reply}/></details> : <>
        <h4>Neon 的复审意见</h4><Markdown text={reply}/>
      </>}
    </section>}
  </div>;
}
