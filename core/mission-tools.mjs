import { AppError } from './io.mjs';
const str={type:'string',minLength:1,maxLength:900};
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const list=(items,maxItems=8)=>({type:'array',items,maxItems});
export function missionTools(register,{workspace:w,task,author,request,signal,mayWrite}){
  const runner=w.exploration;
  const approve=async action=>{
    if(!mayWrite())throw new AppError('PREVIEW_ONLY','当前只读或前置共写步骤未成功，没有启动委托。');
    const ok=await request(action);
    signal.throwIfAborted();
    return ok;
  };
  register('register_collaborator','登记本书协作角色','为已接入的模型或 Neon 登记本书只读角色。先查 creative_mission catalog，base 为接收方键。不要安装程序。',obj({name:str,base:str,description:str},['name','base','description']),a=>runner.register(a.name,a.base,a.description,approve));
  register('creative_mission','后台创作委托',
    '只在作者明确要求后台、离开后继续或多方独立推演时启动。普通写作、讨论不启动。先 catalog 看已配置接收方。start 需作者本轮原话 authorRequest、目标 goal、steps 阶段数组，每步 question、agent 配置键(默认当前)、dependsOn 前置编号从1起，blind 匿名比较，search 可选公开检索词。仅发送 documentIds 指定的登记原文和依赖结果。每步一次模型请求。分钟时限，API 可按 Token 及作者指定最高单价限费。读取原对话委托及原话用 list 或 read，未完成不能说完成。暂停后需作者批准继续。',
    obj({op:{type:'string',enum:['catalog','start','list','read','pause','cancel','resume','priority']},id:str,goal:str,authorRequest:str,
      minutes:integer(1,240),maxTokens:integer(1,5000000),maxCost:{type:'number',minimum:0},pricePerMillion:{type:'number',minimum:0},
      priority:integer(0,3),documentIds:list(str),steps:list(obj({question:str,agent:str,dependsOn:list(integer(1,8)),blind:{type:'boolean'},search:str},['question']))},['op']),
    async a=>{
      if(a.op==='catalog')return {status:'completed',agents:await runner.catalog()};
      if(a.op==='list')return {status:'completed',jobs:runner.list(task.id).map(({id,goal,state,error})=>({id,goal,state,error}))};
      if(a.op==='read'){
        const job=runner.list(task.id).find(m=>m.id===a.id);
        if(!job)throw new AppError('NOT_FOUND','本对话未找到该任务。');
        return {status:job.state,job};
      }
      if(!mayWrite()||!a.authorRequest?.trim()||!author.text.includes(a.authorRequest.trim()))
        throw new AppError('PREVIEW_ONLY','需要本轮作者的明确委托原话。');
      if(a.op==='start')return runner.start(task.id,author.id,a,approve);
      if(a.op!=='resume'&&!await approve({type:'mission',files:[{path:a.op+' · '+(runner.list(task.id).find(m=>m.id===a.id)?.goal||a.id)}]}))return {status:'denied'};
      return runner.control(task.id,a.id,a.op,approve,a.priority);
    });
}
