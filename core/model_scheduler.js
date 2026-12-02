'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');

const PRIORITY=Object.freeze({background:0,normal:1,interactive:2});
const PREEMPT_REASON='Preempted by interactive local inference';
function createModelScheduler(adapter){
    if(!adapter||typeof adapter.chat!=='function'||typeof adapter.chatStream!=='function'||typeof adapter.embedTexts!=='function')throw Error('Invalid local model adapter');
    const context=new AsyncLocalStorage();
    const queue=[];
    let active=null,sequence=0;

    function detachAbort(task){
        if(task.externalSignal&&task.onAbort){
            task.externalSignal.removeEventListener('abort',task.onAbort);
            task.onAbort=null;
        }
    }
    function settle(task,error,value){
        if(task.settled)return false;
        task.settled=true;
        detachAbort(task);
        if(error)task.reject(error);else task.resolve(value);
        return true;
    }

    function priorityOf(value){return Object.hasOwn(PRIORITY,value)?PRIORITY[value]:PRIORITY.interactive;}
    function combinedSignal(external,internal){
        if(!external)return internal.signal;
        if(external.aborted){internal.abort(external.reason);return internal.signal;}
        const forward=()=>internal.abort(external.reason);
        external.addEventListener('abort',forward,{once:true});
        internal.signal.addEventListener('abort',()=>external.removeEventListener('abort',forward),{once:true});
        return internal.signal;
    }
    function run(method,args,externalSignal){
        const priorityName=context.getStore()||'interactive';
        const task={method,args,externalSignal,priority:priorityOf(priorityName),sequence:sequence++,resolve:null,reject:null,cancelled:false,settled:false};
        const promise=new Promise((resolve,reject)=>{task.resolve=resolve;task.reject=reject;});
        if(externalSignal?.aborted){task.cancelled=true;settle(task,externalSignal.reason||Object.assign(new Error('Aborted'),{name:'AbortError'}));return promise;}
        if(externalSignal){
            task.onAbort=()=>{
                if(active===task){active.controller.abort(externalSignal.reason);return;}
                const index=queue.indexOf(task);
                if(index>=0){queue.splice(index,1);task.cancelled=true;settle(task,externalSignal.reason||Object.assign(new Error('Aborted'),{name:'AbortError'}));}
            };
            externalSignal.addEventListener('abort',task.onAbort,{once:true});
        }
        queue.push(task);
        queue.sort((a,b)=>b.priority-a.priority||a.sequence-b.sequence);
        if(active&&task.priority>active.priority&&active.priority===PRIORITY.background)active.controller.abort(new Error(PREEMPT_REASON));
        pump();
        return promise;
    }
    function pump(){
        if(active)return;
        while(queue.length){
            const task=queue.shift();
            if(task.cancelled||task.externalSignal?.aborted){
                task.cancelled=true;
                settle(task,task.externalSignal?.reason||Object.assign(new Error('Aborted'),{name:'AbortError'}));
                continue;
            }
            active=task;task.controller=new AbortController();
            const signal=combinedSignal(task.externalSignal,task.controller);
            let operation;
            try{
                if(task.method==='chat'){
                    const [messages,options={}]=task.args;
                    operation=adapter.chat(messages,{...options,signal});
                }else if(task.method==='chatStream'){
                    const [messages,options={}]=task.args;
                    operation=adapter.chatStream(messages,{...options,signal});
                }else if(task.method==='chatCompletionStream'){
                    const [messages,options={}]=task.args;
                    operation=typeof adapter.chatCompletionStream==='function'
                        ? adapter.chatCompletionStream(messages,{...options,signal})
                        : adapter.chat(messages,{...options,signal}).then(message=>{if(message.content)options.onChunk?.(message.content);return message;});
                }else if(task.method==='task'){
                    const [callback]=task.args;
                    operation=callback({signal});
                }else{
                    const [texts,prefix,options={}]=task.args;
                    operation=adapter.embedTexts(texts,prefix,{...options,signal});
                }
            }catch(error){operation=Promise.reject(error);}
            const finish=(error,value)=>{
                if(active===task)active=null;
                const preempted=error&&task.controller.signal.aborted&&!task.externalSignal?.aborted&&task.controller.signal.reason?.message===PREEMPT_REASON;
                if(preempted&&!task.settled){
                    task.sequence=sequence++;
                    queue.push(task);
                    queue.sort((a,b)=>b.priority-a.priority||a.sequence-b.sequence);
                }else if(task.externalSignal?.aborted){
                    task.cancelled=true;
                    settle(task,task.externalSignal.reason||Object.assign(new Error('Aborted'),{name:'AbortError'}));
                }else if(error)settle(task,error);
                else settle(task,null,value);
                pump();
            };
            Promise.resolve(operation).then(value=>finish(null,value),error=>finish(error));
            return;
        }
    }
    return {
        chat:(messages,options={})=>run('chat',[messages,options],options.signal),
        chatStream:(messages,options={})=>run('chatStream',[messages,options],options.signal),
        chatCompletionStream:(messages,options={})=>run('chatCompletionStream',[messages,options],options.signal),
        embedTexts:(texts,prefix,options={})=>run('embedTexts',[texts,prefix,options],options.signal),
        schedule:(callback,{signal,priority='normal'}={})=>{
            if(typeof callback!=='function'||!Object.hasOwn(PRIORITY,priority))throw Error('Invalid scheduled model task');
            return context.run(priority,()=>run('task',[callback],signal));
        },
        withPriority:(priority,fn)=>{
            if(!Object.hasOwn(PRIORITY,priority)||typeof fn!=='function')throw Error('Invalid model priority scope');
            return context.run(priority,fn);
        },
        status:()=>({busy:!!active,queued:queue.length,activePriority:active?Object.keys(PRIORITY).find(k=>PRIORITY[k]===active.priority):null})
    };
}
module.exports={createModelScheduler,PRIORITY};
