const {maxSeconds}=require('../core/speech-config.json');
async function decodeTrack(encoded,limit){
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const context=new OfflineAudioContext(1,1,16000);
  const data=await context.decodeAudioData(bytes.buffer);
  if(data.duration>limit||data.duration<0.1)throw new Error('请提供不超过 '+limit+' 秒的短片。');
  const pcm=new Int16Array(data.length);
  const channel=data.getChannelData(0);
  for(let i=0;i<pcm.length;i++)pcm[i]=Math.round(Math.max(-1,Math.min(1,channel[i]))*32767);
  return pcm.buffer;
}
module.exports=async function wave(contents,bytes){
  if(bytes.length>12*1024*1024)throw new Error('录音文件过大。');
  const encoded=Buffer.from(bytes).toString('base64');
  const result=await contents.executeJavaScriptInIsolatedWorld(902,[{code:'('+decodeTrack.toString()+')("'+encoded+'",'+maxSeconds+')'}]);
  const data=Buffer.from(result);
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(data.length+36,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);
  header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(data.length,40);
  return Buffer.concat([header,data]);
};
