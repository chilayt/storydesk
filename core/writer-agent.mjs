import {AppError,hash} from './io.mjs';
import {writerPlanGuide} from './scene-brief.mjs';
const fail=msg=>{throw new AppError('WRITER_INCOMPLETE',msg);};
const judge='对照已给事实逐个核对动作前提、视角能看到或听到什么、说话动机、物件原状与变化。不要让人物说出幕后要求。不得自行增加改变线索性质的动作。';
export async function runWriterAgent({packet,ask,inspect,validate,progress,trace,guide}){
  // Only the approved, version-checked view. No paths supplied by the child are opened.
  const {documents=[],...context}=packet;
  guide+=writerPlanGuide;
  if(context.scenePlan)trace.push({action:'scene_plan',kind:'suggestion',
    sources:context.scenePlan.leads.map(({documentId,hash})=>({documentId,hash})),
    unresolved:context.scenePlan.open.length});
  const catalogue=documents.map(({id,path})=>({id,path}));
  const selected=new Map();
  const compose=async()=>{
    for(let round=0;round<3;round++){
      const canRead=round<2&&selected.size<documents.length;
      progress(canRead?'执笔助手查阅资料':'执笔助手起草');
      const result=await ask(guide+judge+(canRead?'你可自主查阅目录中的档案。先读本场涉及的人物和地点。查阅返回 {"read":["档案id"]}；得到资料后交稿。':'')+'交稿返回 {"text":"正文"}。',
        {...context,catalogue,documents:[...selected.values()]});
      if(result.text?.trim())return validate(result.text);
      if(!canRead||!Array.isArray(result.read)||!result.read.length)fail('执笔助手没有返回有效的资料请求或正文。');
      for(const id of new Set(result.read)){
        const d=documents.find(row=>row.id===id);
        if(!d)fail('执笔助手请求了未授权的资料。');
        selected.set(id,d);
        trace.push({action:'read',id,hash:d.hash});
      }
    }
  };
  const original=await compose();
  progress('执笔助手核对初稿');
  const findings=await inspect(original);
  trace.push({action:'inspect',hash:hash(original),findings:findings.length});
  const result=await ask(guide+judge+'你已写完初稿，现在独立自查。对照文风、场景及资料。只改明确问题，保留有用心理和声口，机检每项必须说明。返回 {"text":"完整复查稿","reason":"核查依据","replies":[{"id":"机检编号","reason":"处理理由"}]}。没有问题也返回原文。',
    {...context,documents:[...selected.values()],original,findings});
  if(!result.reason?.trim()||findings.some(f=>!Array.isArray(result.replies)||result.replies.filter(r=>r.id===f.id&&r.reason?.trim()).length!==1))
    fail('执笔助手未逐项答复，不能当作核对完成。');
  const text=validate(result.text);
  trace.push({action:'self_review',original,hash:hash(text),reason:result.reason,replies:result.replies||[]});
  return text;
}
