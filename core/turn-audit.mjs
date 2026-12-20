import { operationFailure } from './workspace-inspection.mjs';

const prerequisites = {
  local_writing_agents:'桌面端只核对已知程序可见性，不授予执行或外发权限。',
  read_storydesk_interface:'桌面端只读查询章间界面目录、程序版本号与当前窗口布局。',
  read_storydesk_source:'桌面端只读查阅章间工程源码与开发文档（list/search/read），严格只读。',
  craft_reference:'查内置创作方法和通用判例。',
  work_overview:'当前作品的任务、正文章序和待核前提。',
  dialogue_test:'当前可读稿件的直接引语，回查须用本轮样本。',
  review_retrospective:'需要当前核对报告和作者明确判例。',
  chapter_workshop:'指定场景后可预览交接依据，授权后独立执笔、主审、限定返修或盲评。只存候选。',
  creative_mission: '本对话明确委托，按阶段、接收方、资料与预算单独授权。',
  register_collaborator:'限已连接通路的本书协作角色，须单独授权。',
  fiction_math:'可复核数值和单位。',
  fiction_statistics:'当前书已保存资料，提及与出场分开。',
  read_public_source:'作者提供或本轮搜索已返回的公开 HTTPS 资料。',
  save_source_comparison:'保存资料候选，引用须能回到搜索结果。',
  transcribe_work_recording:'仅已授权作品短片，需要本机语音组件。',
  inspect_material_impact: '桌面讨论可查本书登记的依赖、地图关联及同名提及。',
  search_work_conversations: '需桌面讨论、创作任务及本轮关键词授权。查本书其他任务和分支。',
  read_conversation_history: '仅查本对话及继承前文。新会话请用跨对话检索。',
  search_work_materials: '桌面讨论可查本书可见资料及阶段计划。',
  inspect_workspace_state: '桌面讨论可核实版本、权限及恢复状态。',
  prepare_book_design: '限构思新书的讨论。',
  save_conversation_decision: '需桌面规划任务、作者明确采用及语义核对。',
  propose_writing_extension: '写作规范、文风卡、写作技能或 MCP 草案的起草与修订入口；需桌面文件权限且本轮明确提出整理、新增或修订扩展请求时自动注册。',
  prepare_wording_review: '需右侧已有可处理的用词疑点。',
  review_chapter: '桌面讨论中指定唯一正文或草稿。',
  compare_document_versions: '桌面讨论可查登记文档快照，恢复须作者确认。',
  restore_archived_materials: '桌面任务中可列出归档，恢复原位置需单独确认。',
  list_creative_progress: '桌面讨论中查询同书创作任务。',
  defer_creative_topic: '需活动任务和本轮作者原话。',
  submit_draft: '仅正文试写模式。',
  submit_annotations: '仅批注修改模式。',
  consult_external_agent: '需接收端已接入、明确委托及允许外发。',
  organize_materials: '桌面委托可整批整理本书可写资料，需逐批批准，受保护路径除外。',
  audit_project_materials: '本书登记文本的相对链接、孤立候选、空文与重复。',
  work_checkpoint: '本书快照核验与比较。保存及恢复需批准。',
  record_work_notes: '限本书工作笔记，需批准，不能代替正式设定。',
  trace_story: '按章查询线索及证据，产品讨论另查。',
  undo_material_batch: '须选定本作品成功批次并确认，已有后续手改时停止。',
};

export function capabilityScope(tools) {
  const names = new Set(tools.map(tool => tool.name));
  return Object.entries(prerequisites).map(([name, condition]) => ({ name, registered: names.has(name), condition }));
}

// Only retain controlled identifiers, timings and outcomes. Tool arguments contain private text.
export function turnAudit(profile, start, signal) {
  const data = { model: profile.model, channel: profile.provider || profile.key, registered: [], dispatches: [],
    calls: [], stages: [], firstVisibleMs: null, status: 'running' };
  const elapsed = () => Date.now() - start;
  function stage(name) {
    if (data.status !== 'running') return;
    const last = data.stages.at(-1);
    if (last?.name === name) return;
    if (last) last.durationMs = elapsed() - last.atMs;
    if (data.stages.length < 100) data.stages.push({ name, atMs: elapsed() });
  }
  function dispatch(names) {
    const tools = names.filter(name => data.registered.includes(name));
    data.dispatches.push({ tools, atMs: elapsed() });
  }
  function instrument(tools) {
    data.registered = tools.map(tool => tool.name);
    data.unavailable = capabilityScope(tools).filter(entry => !entry.registered).map(entry => entry.name);
    for (const tool of tools) {
      const execute = tool.execute;
      tool.execute = async (...args) => {
        const call = { name: tool.name, atMs: elapsed(), status: 'running' };
        data.calls.push(call);
        try {
          const response = await execute(...args);
          const raw = response.content?.[0]?.text;
          let payload;
          try { payload = JSON.parse(raw); } catch { /* Older tools return text. */ }
          const status = payload?.status;
          call.status = typeof status === 'string' && /^[a-z_]{1,40}$/.test(status) ? status : 'returned';
          if (/^[A-Z_0-9]{2,48}$/.test(payload?.code || '')) call.code = payload.code;
          if (payload?.receiptId) call.receiptId = payload.receiptId;
          if (payload?.verification) call.verification = payload.verification;
          if (payload?.authorization) call.authorization = payload.authorization;
          if (payload?.reportId) call.reportId = payload.reportId;
          if (payload?.reviewer) call.reviewer = payload.reviewer;
          if (payload?.reviewTokens) call.reviewTokens = payload.reviewTokens;
          if (payload?.sourceHash) call.sourceHash = payload.sourceHash;
          if (payload?.ruleHash) call.ruleHash = payload.ruleHash;
          return response;
        } catch (error) {
          call.status = signal.aborted ? 'cancelled' : 'failed';
          call.code = operationFailure(error).code;
          throw error;
        } finally { call.durationMs = elapsed() - call.atMs; }
      };
    }
  }
  function finish(status, tokens) {
    stage(status);
    data.status = status;
    data.elapsedMs = elapsed();
    data.tokens = tokens || null;
    data.gaps = [...new Set(data.calls.filter(row => ['failed', 'partial', 'unavailable', 'denied', 'recovery_required', 'not_saved',
      'not_applied', 'needs_read', 'needs_author_request', 'cancelled', 'needs_source', 'recipient_unavailable'].includes(row.status) ||
      row.status.endsWith('_failed'))
      .map(row => row.name + '/' + (row.code || row.status)))];
    return data;
  }
  return { data, stage, dispatch, instrument, finish };
}
