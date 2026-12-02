'use strict';

// Headless production-frontend check; stays on loopback and uses an ephemeral Edge profile.
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');

(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin==='http://127.0.0.1:3876'?route.continue():route.abort());
    const page=await context.newPage();
    const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
    const base='http://127.0.0.1:3876';
    const start=Date.now();
    const response=await page.goto(base,{waitUntil:'domcontentloaded',timeout:15000});
    assert.equal(response.status(),200);
    await page.getByText('● JARVIS sẵn sàng',{exact:true}).waitFor({timeout:10000});
    await page.evaluate(()=>{
      window.__benStreamMutations=[];
      const messages=document.querySelector('#messages');
      new MutationObserver(()=>{
        const bubbles=[...messages.querySelectorAll('.bubble:not(.mine)')];
        const answer=bubbles.at(-1)?.lastElementChild?.textContent||'';
        if(answer&&window.__benStreamMutations.at(-1)?.text!==answer)
          window.__benStreamMutations.push({at:performance.now(),text:answer});
      }).observe(messages,{subtree:true,childList:true,characterData:true});
    });
    const input=page.locator('#input');
    await input.fill('Trời đang mưa to, ra ngoài tôi nên mang gì? Trả lời gọn trong một câu.');
    await input.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Hủy',null,{timeout:5000});
    await page.waitForFunction(()=>document.querySelector('#send')?.textContent==='Gửi',null,{timeout:30000});
    const answer=page.locator('.bubble:not(.mine)').last().locator('div').last();
    const text=(await answer.textContent()).trim();
    const mutations=await page.evaluate(()=>window.__benStreamMutations);
    assert.match(text,/ô|áo mưa|trú mưa/iu,'Rendered Chat answer did not address its prompt: '+text);
    assert.doesNotMatch(text,/<think>|tool_calls|"arguments"/i,'Private reasoning/tool metadata reached the UI.');
    assert.ok(mutations.length>=2,'Frontend did not render incremental stream updates.');
    assert.equal(pageErrors.length,0,pageErrors.join('\n'));
    const voiceMessage='Tôi hơi mệt hôm nay. Hãy nói một câu đồng cảm ngắn.';
    const voiceReply=await page.evaluate(async message=>{
      const response=await fetch('/api/voice-stream',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message})});
      if(!response.ok)throw Error('Voice HTTP '+response.status);
      const events=(await response.text()).split('\n').filter(Boolean).map(JSON.parse);
      const error=events.find(event=>event.type==='error');if(error)throw Error(error.message);
      return events.find(event=>event.type==='done')?.answer||'';
    },voiceMessage);
    assert.ok(voiceReply.trim(),'Voice route returned no completed answer.');
    await page.waitForFunction(message=>[...document.querySelectorAll('.bubble')].some(box=>box.querySelector('small')?.textContent==='Cậu chủ (Voice)'&&box.lastElementChild?.textContent===message),voiceMessage,{timeout:5000});
    const voiceUi=await page.evaluate(message=>{
      const bubbles=[...document.querySelectorAll('.bubble')];
      const index=bubbles.findIndex(box=>box.querySelector('small')?.textContent==='Cậu chủ (Voice)'&&box.lastElementChild?.textContent===message);
      return {userMessage:bubbles[index]?.lastElementChild?.textContent,answer:bubbles[index+1]?.lastElementChild?.textContent||''};
    },voiceMessage);
    assert.equal(voiceUi.userMessage,voiceMessage);assert.equal(voiceUi.answer,voiceReply,'Voice turn displayed in the UI differs from Core response.');
    assert.doesNotMatch(voiceUi.answer,/<think>|tool_calls|"arguments"/i);
    console.log(JSON.stringify({pass:true,browser:'Microsoft Edge headless, ephemeral context',frontend:'production / and /main.js on loopback',status:'ready',chat:{answer:text,renderMutations:mutations.length,firstRenderMs:Math.round(mutations[0].at)},voice:{uiTurnDisplayed:true,answerChars:voiceUi.answer.length},elapsedMs:Date.now()-start,network:'loopback-only'}));
    await context.close();
  }finally{await browser.close();}
})().catch(error=>{console.error('LIVE_FRONTEND_CHAT_FAIL',error.stack||error);process.exitCode=1;});
