import {AppError,hash} from './io.mjs';
import {parseModelJson, requestStructured} from './analysis.mjs';

export function reviewIdentity(profile){
  return hash(JSON.stringify([profile.key,profile.provider||'',profile.baseUrl||'',profile.model,profile.reasoningEffort||null]));
}
export async function requestHost(workspace,profile,key,messages,options={}){
  if(profile.provider!=='codex')return requestStructured(profile,key,messages,options);
  if(!workspace.codex?.turn)throw new AppError('AI_CONFIG','主模型未连接，未切换到其他服务商。');
  options.signal?.throwIfAborted();
  await options.beforeRequest?.({attempt:0});
  options.signal?.throwIfAborted();
  const result=await workspace.codex.turn({modelId:profile.model,instructions:messages[0].content,
    text:messages[1].content,effort:profile.reasoningEffort,signal:options.signal});
  options.signal?.throwIfAborted();
  return {data:parseModelJson(result.text),usage:{total_tokens:result.usage?.totalTokens}};
}
