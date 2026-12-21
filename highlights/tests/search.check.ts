import {test} from "node:test";
import assert from "node:assert/strict";
import {searchService} from "../gateway/search.ts";
import type {Input} from "../gateway/gateway.ts";
const env={SEARCH_TOPICS:"Node.js",TAVILY_API_KEY:"a",SERPER_API_KEY:"b",BRAVE_API_KEY:"c"};
const input:Input={requestId:"r",leaseId:"l",service:"search",payload:{text:"Node.js",images:[]}};
const signal=new AbortController().signal;
test("rejects private queries locally and fails over on quota or warm-worker throttle",async()=>{
  const calls:string[]=[];
  const svc=searchService(env,async url=>{
    calls.push(String(url));
    if(calls.length===1) return new Response("",{status:429});
    return Response.json({results:["http://localhost","https://127.0.0.1","https://nodejs.org","https://nodejs.org"]
      .map(url=>({url,content:"evidence",title:"hello"}))});
  });
  assert.equal(svc.eligible("Node.js user@example.com"),false);
  await assert.rejects(Array.fromAsync(svc.provide({...input,payload:{text:"secret",images:[]}},signal)));
  assert.equal(calls.length,0);
  const result=await Array.fromAsync(svc.provide(input,signal));
  assert.equal(JSON.parse(result[0]).length,1);
  await Array.fromAsync(svc.provide(input,signal));
  assert.equal(calls.length,3);
  assert.match(calls[2],/brave/);
});
test("bounds provider attempts and treats missing evidence as refundable failure",async()=>{
  let count=0;
  const svc=searchService(env,async()=>{count++;return Response.json({results:[]});});
  await assert.rejects(Array.fromAsync(svc.provide(input,signal)));
  assert.equal(count,3);
});

const all={...env,TINYFISH_API_KEY:"d"};
const row={title:"Docs",snippet:"Evidence",url:"https://nodejs.org/docs/"};
test("quota and transient failures reach each configured provider once in order",async()=>{
  const urls:string[]=[];
  const svc=searchService({...all,SEARCH_ORDER:"tavily,serper,brave,brave,tinyfish"},async(url,init)=>{
    urls.push(new URL(String(url)).hostname);
    if(urls.length===1)return new Response(null,{status:402});
    if(urls.length===2)throw Error("network");
    if(urls.length===3)return new Response(null,{status:503});
    return Response.json({results:[row]});
  });
  const result=await Array.fromAsync(svc.provide(input,signal));
  assert.deepEqual(urls,["api.tavily.com","google.serper.dev","api.search.brave.com","api.search.tinyfish.ai"]);
  assert.equal(JSON.parse(result[0])[0].uri,row.url);
});

for(const [name,body] of [
  ["SERPER",{organic:[{...row,url:undefined,link:row.url}]}],
  ["BRAVE",{web:{results:[{...row,snippet:undefined,description:row.snippet}]}}],
  ["TINYFISH",{results:[row]}]
] as const)test(name+" can run independently without Tavily",async()=>{
  const svc=searchService({SEARCH_TOPICS:"Node.js",TAVILY_API_KEY:" ",[name+"_API_KEY"]:"only"},
    async()=>Response.json(body));
  const results=await Array.fromAsync(svc.provide(input,signal));
  assert.equal(JSON.parse(results[0])[0].snippet,"Evidence");
});

test("cancellation and invalid requests stop further disclosure",async()=>{
  for(const status of [400,401,403,429]){
    const controller=new AbortController();
    let calls=0;
    const svc=searchService(all,async()=>{
      calls++;
      if(status===429)controller.abort();
      return new Response(null,{status});
    });
    await assert.rejects(Array.fromAsync(svc.provide(input,controller.signal)));
    assert.equal(calls,1);
  }
});
