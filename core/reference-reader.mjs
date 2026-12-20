import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AppError } from './io.mjs';

export const companionFormat=/\.(?:html?|docx|xlsx|pptx|epub|png|jpe?g|zip|srt|vtt)$/iu;
export async function readCompanion(relative,bytes,sourceHash,offset,member='',signal) {
  const format=path.extname(relative).slice(1).toLowerCase();
  const base={path:relative,format,sourceHash,offset,member};
  if(member&&(format!=='zip'||member.length>400||/[\0-\x1f]/u.test(member)))throw new AppError('VALIDATION','只能选择包内一个明确的文件。');
  if(['png','jpg','jpeg'].includes(format)){
    const png=format==='png';
    if(!bytes.subarray(0,png?8:3).equals(Buffer.from(png?'89504e470d0a1a0a':'ffd8ff','hex'))||bytes.length>3200000)
      throw new AppError('FORMAT','图片格式不匹配或大于 3.2 MB。');
    return {result:{...base,nextOffset:null},image:{type:'image',mimeType:png?'image/png':'image/jpeg',data:bytes.toString('base64')}};
  }
  const root=fileURLToPath(new URL('../',import.meta.url));
  const resources=root.includes('app.asar')?process.resourcesPath:null;
  const python=path.join(resources||path.join(root,'.build-runtime'),'python','python.exe');
  const code=await readFile(new URL('./reference-reader.py',import.meta.url),'utf8');
  const data=await new Promise((resolve,reject)=>{
    const child=spawn(python,['-I','-B','-c',code,format,member,String(offset)],{
      windowsHide:true,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000),
      stdio:['pipe','pipe','ignore'],env:{SystemRoot:process.env.SystemRoot}});
    const fail=()=>reject(new AppError('FORMAT','未能提取所选原文。请检查格式、加密、包内文件名、大小限制和本机解析组件。'));
    let output='';
    child.once('error',fail);
    child.stdin.on('error',fail);
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>300000)child.kill();});
    child.once('close',status=>{if(status!==0)return fail();try{resolve(JSON.parse(output));}catch{fail();}});
    child.stdin.end(bytes);
  });
  return {result:{...base,excerpt:data.text,nextOffset:data.nextOffset,scope:format==='zip'&&!member?'仅包内文件名':'静态文本，非全部版面、图片或公式计算结果'}};
}
