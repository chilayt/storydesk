import {lookup} from 'node:dns/promises';
import {get} from 'node:https';
import {BlockList} from 'node:net';
import {publicSourceUrl} from './research-search.mjs';
import {readCompanion} from './reference-reader.mjs';
import {AppError,hash} from './io.mjs';
const privateNetworks=new BlockList();
for(const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']){
  const [ip,bits]=range.split('/');
  privateNetworks.addSubnet(ip,Number(bits));
}
export async function publicReading(value,offset,expected,signal,authorLink=false){
  const link=publicSourceUrl(value);
  const url=link&&new URL(link);
  if(!url||url.protocol!=='https:'||url.port||!Number.isSafeInteger(offset)||offset<0||(offset&&!expected))
    throw new AppError('VALIDATION','只读公开 HTTPS 正文，续读请带上版本。');
  const {address}=await lookup(url.hostname,{family:4});
  // Only an exact author-provided HTTPS hostname may use the TUN synthetic DNS range.
  // Keep the resolved address pinned, validate TLS for the hostname and never follow redirects.
  const synthetic=authorLink&&/^198\.(18|19)\./u.test(address)&&/^[a-z\d.-]+\.[a-z]{2,}$/iu.test(url.hostname);
  if(!synthetic&&privateNetworks.check(address))throw new AppError('PATH','不是可用的公开地址。');
  const limit=8*1024*1024;
  const {bytes,format}=await new Promise((resolve,reject)=>{
    const req=get(url,{family:4,lookup:(_name,_opts,done)=>done(null,address,4),agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),headers:{Accept:'text/html,text/plain'}},res=>{
      const mime=res.headers['content-type']?.split(';')[0];
      const format={'text/html':'html','text/plain':'txt'}[mime];
      if(res.statusCode!==200||!format){res.destroy();reject(new AppError('HTTP','网页没有返回可读正文，不跟随重定向。'));return;}
      const parts=[];let size=0;
      res.on('error',reject);
      res.on('data',data=>{size+=data.length;if(size>limit)res.destroy(new Error('过大'));else parts.push(data);});
      res.on('end',()=>resolve({bytes:Buffer.concat(parts),format}));
    });
    req.on('error',reject);
  });
  const current=hash(bytes);
  if(expected&&current!==expected)throw new AppError('CONFLICT','网页内容已变化，请从头查阅。');
  const {result}=await readCompanion('page.'+format,bytes,current,offset,'',signal);
  return {...result,url:link,status:'completed',retrievedAt:new Date().toISOString()};
}
