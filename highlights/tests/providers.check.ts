import {test} from "node:test";
import assert from "node:assert/strict";
import {providers,decode} from "../gateway/providers.ts";
import type {Input} from "../gateway/gateway.ts";
const input:Input={requestId:"id",leaseId:"lease",service:"manual",payload:{text:"sample",images:["data:image/png;base64,AAAA"]}};
const config={region:"ap-south-1",bedrockKeys:["a","b"],geminiKey:"g",geminiModel:"example"};
const policy=()=>({model:"qwen",tokens:1024,prompt:"test"});
const signal=new AbortController().signal;

test("diagnostic callback failures never interfere with generation or fallback",async()=>{
  const reports=[];
  let calls=0;
  const generate=providers(config,policy,async()=>++calls<3?new Response(null,{status:503}):
    new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n'));
  assert.deepEqual(await Array.fromAsync(generate(input,signal,r=>{
    reports.push([r.provider,r.outcome]);throw Error("diagnostic failure");
  })),["ok"]);
  assert.deepEqual(reports,[["bedrock","UNAVAILABLE"],["bedrock","UNAVAILABLE"],["gemini","COMPLETE"]]);
});

test("arbitrary SSE boundaries preserve UTF-8 and exclude reasoning", async()=>{
  const bytes=new TextEncoder().encode('data: {"choices":[{"delta":{"content":"✓","reasoning":"private"}}]}\r\n\ndata: [DONE]\n');
  const body=new ReadableStream({start(c){for(const byte of bytes)c.enqueue(Uint8Array.of(byte));c.close();}});
  assert.deepEqual(await Array.fromAsync(decode(new Response(body))),["✓"]);
});
test("only capacity failures reach configured fallbacks in order",async()=>{
  const calls:string[]=[];
  const provider=providers(config,policy,async(url,init)=>{
    calls.push(String(url));
    if(calls.length<3) return new Response("",{status:calls.length===1?429:503});
    assert.equal(JSON.parse(String(init?.body)).contents[0].parts[1].inlineData.mimeType,"image/png");
    return new Response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n');
  });
  assert.deepEqual(await Array.fromAsync(provider(input,signal)),["ok"]);
  assert.equal(calls.length,3);
});
test("no retries on credentials, interruption or output truncation",async()=>{
  for(const response of [new Response("",{status:401}),new Response("data: {}\n"),
    new Response('data: {"choices":[{"finish_reason":"length"}]}\n')]){
    let calls=0;
    await assert.rejects(Array.fromAsync(providers(config,policy,async()=>{calls++;return response;})(input,signal)));
    assert.equal(calls,1);
  }
});
test("Deepgram passes only the temporary token",async()=>{
  const grant=providers({...config,deepgramKey:"server"},policy,async(_,init)=>{
    assert.deepEqual(JSON.parse(String(init?.body)),{ttl_seconds:30});
    return Response.json({access_token:"temporary"});
  });
  assert.deepEqual(await Array.fromAsync(grant({...input,service:"audio"},signal)),["temporary"]);
});
