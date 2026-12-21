import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {stream,parse,type Services} from "../gateway/gateway.ts";
const id=randomUUID();
const body={requestId:id,leaseId:id,version:1,service:"typed",payload:{text:"example"}};
const event={headers:{authorization:"Bearer example"},requestContext:{http:{method:"POST"}},body:JSON.stringify(body)};
const signal=new AbortController().signal;
function setup(){
  const calls:boolean[]=[];
  const services:Services={verify:async()=>({actor:id,auth_session:id}),reserve:async()=>({allowed:true}),
    settle:async(_,__,ok)=>{calls.push(ok);return true;},async *provide(){yield "one";yield "two";}};
  return {services,calls};
}
test("invalid routes, oversized data and client-supplied privileged fields",()=>{
  for(const patch of [{version:2},{requestId:"bad"},{service:"admin"},{payload:{text:"x".repeat(64001)}},
    {payload:{images:["data:image/png;base64,AAAA"]}}])
    assert.equal(parse({...event,body:JSON.stringify({...body,...patch})}),undefined);
  assert.equal("actor" in parse({...event,body:JSON.stringify({...body,actor:id})})!,false);
});
test("readiness rejects payloads, invalid sessions and cancellation before health or billing",async()=>{
  const {services,calls}=setup();
  const probe={...body,service:"listen-ready",payload:{}};
  const input={...event,body:JSON.stringify(probe)};
  for(const patch of [{payload:{text:"x"}},{payload:[]},{payload:null},{payload:{images:[]}},{extra:true}]){
    assert.equal(parse({...event,body:JSON.stringify({...probe,...patch})}),undefined);
  }
  let called=false;
  services.checkReadiness=async()=>{called=true;return true;};
  services.reserve=async()=>{called=true;return {allowed:true};};
  assert.equal((await Array.fromAsync(stream(input,services,AbortSignal.abort())))[0].type,"error");
  services.verify=async()=>null;
  assert.equal((await Array.fromAsync(stream(input,services,signal)))[0].type,"denied");
  assert.equal(called,false);
  assert.deepEqual(calls,[]);
});
test("denied users never reach providers",async()=>{
  const {services,calls}=setup();
  let seen=false;
  services.provide=async function*(){seen=true;};
  for(const reason of ["DEVICE_LIMIT","CREDIT_EXHAUSTED","SEARCH_LIMIT","LISTEN_LIMIT"]){
    services.reserve=async()=>({allowed:false,reason});
    assert.deepEqual(await Array.fromAsync(stream(event,services,signal)),[{type:"denied",requestId:id,reason}]);
  }
  assert.equal((await Array.fromAsync(stream({...event,headers:{}},services,signal)))[0].type,"denied");
  assert.deepEqual(calls,[]);assert.equal(seen,false);
});
test("deliver incremental tokens and retry only settlement",async()=>{
  const {services,calls}=setup();
  services.settle=async(_,__,success)=>{calls.push(success);return calls.length===2;};
  assert.deepEqual((await Array.fromAsync(stream(event,services,signal))).map(x=>x.type),["token","token","complete"]);
  assert.deepEqual(calls,[true,true]);
});
test("consumer cancellation, empty output and interrupted streams refund once",async()=>{
  const {services,calls}=setup();
  for await(const part of stream(event,services,signal)){assert.equal(part.type,"token");break;}
  for(const output of ["","partial"]){
    services.provide=async function*(){yield output;if(output) throw Error("private");};
    const chunks=await Array.fromAsync(stream(event,services,signal));
    assert.equal(chunks.at(-1)?.type,"error");
    assert.ok(!JSON.stringify(chunks).includes("private"));
  }
  assert.deepEqual(calls,[false,false,false]);
});
