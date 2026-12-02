'use strict';

const dns=require('node:dns').promises;
const http=require('node:http');
const https=require('node:https');
const net=require('node:net');
const crypto=require('node:crypto');

function privateAddress(address){
    const ip=address.toLowerCase().split('%')[0];
    if(net.isIP(ip)===4){
        const octets=ip.split('.').map(Number);const [a,b,c]=octets;
        return a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===0||b===168))||(a===198&&(b===18||b===19||b===51))||(a===203&&b===0&&c===113);
    }
    if(net.isIP(ip)===6){
        if(ip==='::'||ip==='::1'||ip.startsWith('fc')||ip.startsWith('fd')||/^fe[89ab]/.test(ip))return true;
        const mapped=ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
        if(ip.startsWith('::ffff:'))return mapped?privateAddress(mapped[1]):true;
        if(ip.startsWith('ff')||ip.startsWith('2001:db8:'))return true;
        return !/^2[0-9a-f]{3}:/i.test(ip);
    }
    return true;
}

function requestPublic(url,{lookup=dns.lookup,maxBytes=2*1024*1024,timeoutMs=15000}={}){
    return new Promise(async(resolve,reject)=>{
        let parsed,addresses;
        try{
            parsed=await validatePublicUrl(url,{lookup});
            const host=parsed.hostname.replace(/^\[|\]$/g,'');
            addresses=net.isIP(host)?[{address:host,family:net.isIP(host)}]:await lookup(host,{all:true,verbatim:true});
            if(!addresses.length||addresses.some(a=>privateAddress(a.address)))throw new Error('Đích mạng nội bộ hoặc không xác định bị chặn.');
        }catch(error){reject(error);return;}
        const target=addresses[0];const client=parsed.protocol==='https:'?https:http;
        const req=client.request(parsed,{method:'GET',headers:{'user-agent':'BEN local agent (read-only web access)','accept':'text/html,text/plain,application/xhtml+xml,application/json;q=0.8,*/*;q=0.2'},servername:parsed.hostname,lookup:(hostname,options,callback)=>{
            if(options?.all)callback(null,[target]);else callback(null,target.address,target.family);
        },timeout:timeoutMs},response=>{
            const chunks=[];let size=0;
            response.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){req.destroy(new Error('Trang vượt giới hạn kích thước.'));return;}chunks.push(chunk);});
            response.on('end',()=>{
                const headers={};for(const [name,value] of Object.entries(response.headers))if(name!=='set-cookie'&&name!=='set-cookie2'&&name!=='connection'&&name!=='transfer-encoding')headers[name]=value;
                resolve({status:response.statusCode||502,headers,body:Buffer.concat(chunks),url:parsed.href});
            });
            response.on('error',reject);
        });
        req.on('timeout',()=>req.destroy(new Error('Hết thời gian chờ website.')));
        req.on('error',reject);req.end();
    });
}

async function validatePublicUrl(value,{lookup=dns.lookup}={}){
    let url;
    try{url=new URL(value);}catch{throw new Error('URL không hợp lệ.');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.port&& !['80','443'].includes(url.port))throw new Error('Chỉ hỗ trợ URL HTTP(S) công khai.');
    const host=url.hostname.toLowerCase().replace(/^\[|\]$/g,'');
    if(!host||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal'))throw new Error('Đích mạng nội bộ bị chặn.');
    const literal=net.isIP(host);
    const addresses=literal?[{address:host}]:await lookup(host,{all:true,verbatim:true});
    if(!addresses.length||addresses.some(item=>privateAddress(item.address)))throw new Error('Đích mạng nội bộ hoặc không xác định bị chặn.');
    return url;
}

function createWebAccess({chromium,searchTemplate='https://html.duckduckgo.com/html/?q={query}',lookup=dns.lookup,request=requestPublic,maxText=12000,idleMs=30000,headless=true}={}){
    let browserPromise=null,idleTimer=null;
    const sessions=new Map();
    const SESSION_TTL=180000,MAX_SESSIONS=3;
    async function getBrowser(){
        clearTimeout(idleTimer);
        if(!browserPromise){
            if(!chromium)throw new Error('Browser engine chưa được cài đặt.');
            browserPromise=chromium.launch({channel:'msedge',headless,args:['--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run']})
                .catch(error=>{browserPromise=null;throw error;});
        }
        return browserPromise;
    }
    async function scheduleClose(){
        clearTimeout(idleTimer);
        idleTimer=setTimeout(async()=>{const p=browserPromise;browserPromise=null;if(p)await (await p).close().catch(()=>{});},idleMs);
        idleTimer.unref?.();
    }
    async function createContext(){
        const browser=await getBrowser();const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block',permissions:[],javaScriptEnabled:true});
        await context.route('**/*',async route=>{
            try{
                const req=route.request();const url=req.url();
                if(url==='about:blank'){await route.continue();return;}
                if(!['GET','HEAD'].includes(req.method())){await route.abort('blockedbyclient');return;}
                const response=await request(url,{lookup});
                await route.fulfill({status:response.status,headers:response.headers,body:req.method()==='HEAD'?Buffer.alloc(0):response.body});
            }catch{await route.abort('blockedbyclient').catch(()=>{});}
        });
        if(typeof context.routeWebSocket==='function')await context.routeWebSocket('**/*',socket=>socket.close());
        return context;
    }
    async function withPage(fn){
        const context=await createContext();
        const page=await context.newPage();
        try{return await fn(page);}
        finally{await context.close().catch(()=>{});await scheduleClose();}
    }
    async function open(page,url){
        await validatePublicUrl(url,{lookup});
        const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:20000});
        if(!response)throw new Error('Trang không trả về phản hồi HTTP.');
        const status=response.status();
        if(!Number.isInteger(status)||status<200||status>=400)throw new Error(`Public page returned HTTP ${status}; its body was not admitted as verified source text.`);
        await validatePublicUrl(page.url(),{lookup});
        await page.locator('body').waitFor({state:'attached',timeout:5000});
        return {url:page.url(),title:(await page.title()).slice(0,300),text:(await page.locator('body').innerText({timeout:5000})).slice(0,maxText)};
    }
    async function inspect(page,url){
        const pageInfo=await open(page,url);let accessibility='';
        try{accessibility=(await page.locator('body').ariaSnapshot({mode:'ai',depth:6,timeout:5000})).slice(0,maxText);}
        catch{accessibility='Accessibility tree không khả dụng; chỉ cung cấp nội dung text.';}
        return {...pageInfo,accessibility};
    }
    async function inspectCurrent(page){
        await validatePublicUrl(page.url(),{lookup});
        const pageInfo={url:page.url(),title:(await page.title()).slice(0,300),text:(await page.locator('body').innerText({timeout:5000})).slice(0,maxText)};let accessibility='';
        try{accessibility=(await page.locator('body').ariaSnapshot({mode:'ai',depth:6,timeout:5000})).slice(0,maxText);}
        catch{accessibility='Accessibility tree unavailable; plain page text only.';}
        return {...pageInfo,accessibility};
    }
    async function closeSession(id){const entry=sessions.get(id);if(!entry)return false;sessions.delete(id);clearTimeout(entry.timer);await entry.context.close().catch(()=>{});if(!sessions.size)await scheduleClose();return true;}
    function touchSession(id){const entry=sessions.get(id);if(!entry)throw new Error('Browser session is unavailable or expired.');clearTimeout(entry.timer);entry.timer=setTimeout(()=>void closeSession(id),SESSION_TTL);entry.timer.unref?.();return entry;}
    async function openSession(url){
        if(sessions.size>=MAX_SESSIONS)throw new Error('Browser session limit reached. Close an existing session first.');
        const context=await createContext();const page=await context.newPage();
        try{
            const result=await inspect(page,url);const id=crypto.randomBytes(12).toString('hex');
            const entry={context,page,url:result.url,timer:null};sessions.set(id,entry);touchSession(id);
            return {sessionId:id,...result};
        }catch(error){await context.close().catch(()=>{});throw error;}
    }
    async function sessionSnapshot(id){const entry=touchSession(id);return {sessionId:id,...await inspectCurrent(entry.page)};}
    async function sessionInteract(id,{operation,target,text}={}){
        const entry=touchSession(id),page=entry.page;
        if(typeof target!=='string'||!target.trim()||target.length>200)throw new Error('A unique accessible control name is required.');
        if(operation==='click'){
            let locator=page.getByRole('link',{name:target,exact:true});let count=await locator.count();
            if(count===1){const href=await locator.getAttribute('href');if(!href)throw new Error('Link has no public destination.');await validatePublicUrl(new URL(href,page.url()).href,{lookup});await locator.click({timeout:5000});await page.waitForLoadState('domcontentloaded',{timeout:5000}).catch(()=>{});}
            else if(count===0){locator=page.getByRole('button',{name:target,exact:true});count=await locator.count();if(count!==1)throw new Error('Button selector is missing or ambiguous.');
                const safe=await locator.evaluate(el=>({type:(el.getAttribute('type')||'').toLowerCase(),inForm:!!el.form,disabled:!!el.disabled}));
                if(safe.inForm||safe.type==='submit'||safe.disabled)throw new Error('Form submission and disabled buttons are not supported.');
                await locator.click({timeout:5000});
            }else throw new Error('Link selector is ambiguous.');
            await validatePublicUrl(page.url(),{lookup});
        }else if(operation==='fill'){
            if(typeof text!=='string'||text.length>2000)throw new Error('Text input is empty or exceeds its limit.');
            const locator=page.getByRole('textbox',{name:target,exact:true});if(await locator.count()!==1)throw new Error('Textbox selector is missing or ambiguous.');
            const safe=await locator.evaluate(el=>({type:(el.getAttribute('type')||'').toLowerCase(),disabled:!!el.disabled,readOnly:!!el.readOnly,form:!!el.form}));
            if(['password','file','hidden'].includes(safe.type)||safe.disabled||safe.readOnly)throw new Error('Sensitive, file, disabled, and read-only fields are not supported.');
            await locator.fill(text,{timeout:5000});
        }else throw new Error('Only named click and fill operations are supported.');
        return {sessionId:id,...await inspectCurrent(page),operation,target,filled:operation==='fill'};
    }
    return {
        async fetch(url){return withPage(page=>open(page,url));},
        async snapshot(url){return withPage(page=>inspect(page,url));},
        async search(query){
            const template=String(searchTemplate||'');if(!template.includes('{query}'))throw new Error('Search endpoint chưa được cấu hình bằng {query}.');
            const target=template.replaceAll('{query}',encodeURIComponent(query));
            return withPage(async page=>{
                const result=await open(page,target);const searchHost=new URL(target).hostname;const links=page.getByRole('link');const output=[];const seen=new Set();
                for(let i=0,count=Math.min(await links.count(),100);i<count&&output.length<10;i++){
                    const link=links.nth(i);const href=await link.getAttribute('href');const title=(await link.innerText().catch(()=>'' )).trim().replace(/\s+/g,' ');
                    if(!href||!title)continue;
                    let parsed;try{parsed=new URL(href,target);}catch{continue;}
                    if(!['http:','https:'].includes(parsed.protocol)||parsed.hostname===searchHost||seen.has(parsed.href))continue;
                    seen.add(parsed.href);output.push({title:title.slice(0,240),url:parsed.href});
                }
                return {query,results:output,source:{url:result.url,title:result.title}};
            });
        },
        async followLink(url,linkText){return withPage(async page=>{
            await open(page,url);const link=page.getByRole('link',{name:linkText,exact:true});const count=await link.count();
            if(count!==1)throw new Error(`Cần đúng một liên kết có tên này; tìm thấy ${count}.`);
            const target=await link.getAttribute('href');if(!target)throw new Error('Liên kết không có đích.');
            await validatePublicUrl(new URL(target,page.url()).href,{lookup});
            await link.click({timeout:5000});
            await page.waitForLoadState('domcontentloaded',{timeout:15000}).catch(()=>{});
            await validatePublicUrl(page.url(),{lookup});
            return inspect(page,page.url());
        });},
        openSession,sessionSnapshot,sessionInteract,closeSession,
        async close(){clearTimeout(idleTimer);for(const id of [...sessions.keys()])await closeSession(id);const p=browserPromise;browserPromise=null;if(p)await (await p).close().catch(()=>{});}
    };
}

module.exports={createWebAccess,privateAddress,validatePublicUrl,requestPublic};
