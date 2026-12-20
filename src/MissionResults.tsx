import {useState,useEffect} from 'react';
const labels:Record<string,string>={queued:'排队中',running:'执行中',pausing:'本阶段结束后暂停',paused:'已暂停',completed:'已完成',pending:'待执行',stale:'资料已变化',cancelled:'已取消',interrupted:'已中断',failed:'未完成',budget:'达到预算限制',uncertain:'回执未确认'};
type Step={index:number;model:string;state:string;question:string;text?:string;tokens?:number;blindOrder?:number[];sources?:Array<{title:string;url:string}>};
type Mission={id:string;goal:string;steps:Step[];state:string;tokens:number;unknownUsage:boolean;error?:string;estimatedCost?:number};
export function MissionResults({workId,taskId}:{workId:string;taskId:string}){
  const [jobs,setJobs]=useState<Mission[]>([]);
  const [error,setError]=useState('');
  useEffect(()=>{
    let disposed=false,seq=0;
    const load=async()=>{
      const n=++seq;
      try{
        const data=await window.storyDesk.call('missionResults',{taskId},workId);
        if(!disposed&&n===seq&&Array.isArray(data))setJobs(data);
      }catch{if(!disposed)setError('后台委托记录读取失败。');}
    };
    const off=window.storyDesk.subscribe(event=>{if(event.type==='mission'&&event.workId===workId&&event.taskId===taskId)void load();});
    void load();return ()=>{disposed=true;off();};
  },[workId,taskId]);
  const stop=async(id:string,op:string)=>{
    try{await window.storyDesk.call('missionStop',{id,taskId,op},workId);}
    catch{setError('未能改变委托状态，请核对当前进度。');}
  };
  return <>{jobs.map(job=><article key={job.id} className="cowriting-message assistant">
    <div className="cowriting-message-heading"><strong>后台委托 · {labels[job.state]}</strong>
      <small>{job.steps.filter(s=>s.state==='completed').length} / {job.steps.length} 阶段</small></div>
    <p>{job.goal}</p>
    {job.steps.map(s=><details key={s.index}><summary>{s.index} · {s.model} · {labels[s.state]} · {s.question}</summary>
      {s.text&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{s.text}</p>}
      {s.text&&s.blindOrder&&<small>匿名顺序 · {s.blindOrder.map((n,i)=>String.fromCharCode(65+i)+' 对应第 '+n+' 步').join('，')}</small>}
      {s.sources?.map(item=><p key={item.url}>{item.title} · {item.url}</p>)}</details>)}
    <small>已报告 {job.tokens} Token {job.unknownUsage?' · 部分用量未知':''}{job.estimatedCost!=null?' · 按约定单价估算 '+job.estimatedCost:''}</small>
    {job.error&&<p role="status">{job.error}</p>}
    <div className="actions">
      {['queued','running'].includes(job.state)&&<button onClick={()=>void stop(job.id,'pause')}>暂停</button>}
      {['queued','running','pausing','paused'].includes(job.state)&&<button onClick={()=>void stop(job.id,'cancel')}>取消委托</button>}
      {['paused','failed','interrupted'].includes(job.state)&&<small>在本对话说“继续上次的后台委托”，核对后续跑。</small>}
    </div>
  </article>)}{error&&<p role="alert">{error}</p>}</>;
}
