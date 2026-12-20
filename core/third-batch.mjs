import { AppError, hash } from './io.mjs';
import { checkpoint, auditMaterials } from './work-checkpoints.mjs';
import { fields, recordNotes, traceStory } from './story-research.mjs';
import { planMaterials, applyMaterials, batchInfo, batchLabel, undoMaterials, kinds } from './material-organization.mjs';

const str = { type:'string', maxLength:500 };
const obj = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
const list = items => ({type:'array',items,maxItems:100});
const kind = {...str,enum:kinds};
const preview = {type:'boolean'};
const content = { type:'string', maxLength:100000 };
const action = obj({ op:{...str,enum:['move','copy','edit','link','merge','split','alias','classify','register']},
  from:str,to:str,kind,also:list(str),fragment:content,characterId:str,name:str,aliases:list(str),
  edits:list(obj({before:content,after:content},['before','after'])) },['op']);

export function addThirdBatchTools(register,{ workspace:w, signal, parent, request, mayWrite, afterChange, author }) {
  const used = new Set();
  async function approve(type,files,signature) {
    if (!mayWrite()) throw new AppError('PREVIEW_ONLY','当前只能预览，未写入。');
    if (used.has(signature)) throw new AppError('CONFLICT','本轮已经处理过这个请求。');
    used.add(signature);
    if (!await request({type,files,signature})) return false;
    await w.flushAuthorEdits?.();
    signal.throwIfAborted();
    return true;
  }
  async function organize(actions,scope,previewOnly,trusted=false) {
    await w.flushAuthorEdits?.();
    const plan = await planMaterials(w,actions,scope,trusted);
    if (previewOnly || !mayWrite()) return {status:'preview',files:plan.preview};
    if (!await approve('organize',plan.preview,plan.signature)) return {status:'denied'};
    return w.exclusive(async()=>{
      if(w.controllers?.size && (w.controllers.size!==1||w.controllers.get(parent?.key)!==parent?.controller))
        throw new AppError('BUSY','有其他任务正在处理本书，请稍后重试。');
      const fresh = await planMaterials(w,actions,scope,trusted);
      if (fresh.signature !== plan.signature) throw new AppError('CONFLICT','授权后资料或引用改变，请重新预览。');
      const result = await applyMaterials(w,fresh,signal);
      afterChange?.(fresh.changes.map(c=>({path:c.path,afterHash:c.bytes===null?null:hash(c.bytes??c.text)})));
      return result;
    });
  }
  register('record_work_notes','保存创作线索与待办','可用 space、physics、direction 按 subject 与 topic 保存空间属性、物理限制和幕后写法。text 为主审依据，writerLimit 为执笔人可见的动作及后果，chapter 生效，revealChapter 可选作末章。定下跨章安排时用 boundary 登记后章约束，text 为主审真相，writerLimit 仅写不得提前坐实或解决的事项，payoff 到揭晓章生效。人物工作笔记要标主题、知情来源及认知类型。限作者要求保留的工作笔记，不作为正式设定。灵感、任务、关系、状态、角色知情 knowledge、读者 reader、因果、伏笔、地点、路线、物品、分领域术语 term 等，产品讨论单列 product。修改或重开需原 id 和 revision。可关联登记资料 documentIds 和前置笔记 dependsOn。',obj({entries:list(obj(fields,['type','subject','text']))},['entries']),args=>recordNotes(w,args.entries,author,approve,signal));
  register('trace_story','追查剧情线索','查本书工作笔记、人物别名、事件、地图、构思和文本证据。可限笔记类型、领域或截至章号。产品讨论仅 type=product 查询。',obj({type:fields.type,query:str,chapter:fields.chapter,sceneNumber:fields.sceneNumber,domain:str,offset:{type:'integer',minimum:0}}),args=>traceStory(w,args));
  register('audit_project_materials','清查资料关联','本书登记文本的重复、空文、断链、缺失和孤立候选，孤立不表示可删除。',obj({}),()=>auditMaterials(w));
  register('work_checkpoint','命名资料快照','按 name 保存、列出、核验、提取原文或比较到 other 快照（默认当前）。还原只针对现存普通资料，可限 documentId，新增文件、作者决定和正式稿保留。',obj({
    op:{...str,enum:['save','list','verify','read','compare','restore']},name:str,other:str,documentId:str,offset:{type:'integer',minimum:0},preview
  },['op']),args=>checkpoint(w,args,approve,(a,s,p)=>organize(a,s,p,true),signal));
  register('organize_materials','整批整理资料',
    '本书普通资料相对路径，一批只确认一次，自动维护相对链接和文档身份。move 移动或改名文件/目录 from 到 to，copy 复制，link 增加引用。merge 从 from 和 also 合并到 to，split 原文 fragment 另存到 to，均保留来源。edit 唯一原文 edits，alias 用 characterId、name、aliases，register 登记、classify 分类需 from 和 kind。限定范围用 scope，纯预演 preview=true。',
    obj({actions:list(action),scope:obj({folder:str,kinds:list(kind)}),preview},['actions']),
    args=>organize(args.actions,args.scope,args.preview));
  register('undo_material_batch','整批撤回资料整理','列出本书可查的整理批次。指定 batchId 或 latest=true 撤回最近一批。检查备份、后续修改与恢复稿，需单独授权。',
    obj({batchId:str,latest:{type:'boolean'},preview}),async args=>{
      const batches=[];
      for(const batch of await w.store.history()){
        if(batch.label!==batchLabel) continue;
        const info=await batchInfo(w,batch);
        if(info) batches.push({batch,info});
      }
      if(!args.latest && !args.batchId) return {status:'listed',batches:batches.slice(0,20).map(({batch,info})=>({batchId:batch.id,paths:info.preview}))};
      const item=args.batchId?batches.find(b=>b.batch.id===args.batchId):batches[0];
      if(!item) throw new AppError('NOT_FOUND','没有匹配的有效整理批次。');
      const {batch,info}=item;
      const files=info.preview.map(path=>({path:'撤回 · '+path}));
      if(args.preview || !mayWrite()) return {status:'preview',files};
      if(!await approve('undo_organization',files,batch.id)) return {status:'denied'};
      return w.exclusive(async()=>{
        signal.throwIfAborted();
        const result=await undoMaterials(w,batch,parent);
        afterChange?.(batch.files.map(f=>({path:f.path,afterHash:f.beforeHash})));
        return result;
      });
    });
}
