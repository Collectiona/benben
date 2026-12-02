'use strict';

// Local-only integration checks through the production HTTP Core, Chat and Voice-stream routes.
const assert=require('node:assert/strict');
const base=process.env.BEN_CORE_URL||'http://127.0.0.1:3876';

async function* events(response){
  const decoder=new TextDecoder();let buffer='';
  for await(const bytes of response.body){
    buffer+=decoder.decode(bytes,{stream:true});let newline;
    while((newline=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);
      if(line)yield JSON.parse(line);
    }
  }
  buffer+=decoder.decode();if(buffer.trim())yield JSON.parse(buffer.trim());
}
async function begin(route,message){
  const started=performance.now();
  const response=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message}),signal:AbortSignal.timeout(90000)});
  if(!response.ok)throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return {response,started};
}
async function collect(route,message){
  const call=await begin(route,message);let firstChunkMs=null,chunkCount=0,text='',answer=null,error=null;
  for await(const event of events(call.response)){
    if(event.type==='chunk'){if(firstChunkMs===null)firstChunkMs=Math.round(performance.now()-call.started);chunkCount++;text+=event.text||'';}
    else if(event.type==='done')answer=event.answer;
    else if(event.type==='error')error=event.message;
  }
  if(error)throw new Error(error);
  assert.equal(typeof answer,'string');assert.ok(answer.trim(),'Core returned an empty final answer.');
  assert.equal(answer,text,'Final answer differs from content streamed to the caller.');
  assert.doesNotMatch(text,/<think>|tool_calls|"arguments"/i,'Reasoning or tool metadata reached a user stream.');
  return {route,elapsedMs:Math.round(performance.now()-call.started),firstChunkMs,chunkCount,answer};
}

(async()=>{
  const status=await(await fetch(base+'/api/status',{signal:AbortSignal.timeout(5000)})).json();
  assert.equal(status.ready,true,'BEN Core is not ready.');
  const chat=await collect('/api/chat-stream','Trời đang mưa to, ra ngoài tôi nên mang gì? Trả lời gọn trong một câu.');
  assert.match(chat.answer,/ô|áo mưa|trú mưa|umbrella|raincoat/iu,`Chat answer did not address the weather question: ${chat.answer}`);
  const voice=await collect('/api/voice-stream','Tôi hơi mệt hôm nay. Hãy đáp lại một câu đồng cảm tự nhiên, không liệt kê lời khuyên.');
  assert.match(voice.answer,/mệt|nghỉ|hiểu|vất vả|take it easy/iu,`Voice answer did not acknowledge the stated feeling: ${voice.answer}`);

  const long=await begin('/api/chat-stream','Viết truyện hư cấu khoảng 500 từ về người giữ hải đăng. Không gọi công cụ.');
  const iterator=events(long.response)[Symbol.asyncIterator]();let longFirstChunkMs=null;
  for(;;){const {value,done}=await iterator.next();if(done)break;if(value.type==='chunk'){longFirstChunkMs=Math.round(performance.now()-long.started);break;}if(value.type==='error')throw new Error(value.message);}
  assert.notEqual(longFirstChunkMs,null,'Long chat did not begin streaming.');
  const drainLong=(async()=>{let visible='';for(;;){const {value,done}=await iterator.next();if(done)break;if(value.type==='chunk')visible+=value.text||'';if(value.type==='error')throw new Error(value.message);}return visible;})();
  const replacement=await collect('/api/voice-stream','Cậu có nghe rõ tôi không? Hãy xác nhận trong một câu ngắn.');
  assert.match(replacement.answer,/nghe|rõ|có/iu,'Replacement Voice turn did not answer its prompt.');
  const displacedVisibleChars=(await drainLong).length;
  const after=await(await fetch(base+'/api/status')).json();
  assert.equal(after.ready,true);assert.equal(after.busy,false,'Core remained busy after the replacement turn.');
  console.log(JSON.stringify({pass:true,model:process.env.JARVIS_LLM_MODEL||'launcher default',adaptiveSpeech:status.adaptiveSpeech,chat,voice,preemption:{longChatFirstChunkMs:longFirstChunkMs,longChatDisplacedVisibleChars:displacedVisibleChars,voiceReplacement:replacement,coreBusyAfter:after.busy},privacy:'no reasoning or tool arguments observed in streams'}));
})().catch(error=>{console.error('LIVE_CORE_STREAM_FAIL',error.stack||error);process.exitCode=1;});
