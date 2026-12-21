import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {monitored,type Report} from "../gateway/diagnostics.ts";
import type {Services} from "../gateway/gateway.ts";
const id=randomUUID();
const event={headers:{authorization:"Bearer private"},requestContext:{http:{method:"POST"}},
 body:JSON.stringify({version:1,requestId:id,leaseId:id,service:"listen",payload:{text:"private"}})};
const services:Services={
  verify:async()=>({actor:id,auth_session:id}),reserve:async()=>({allowed:true}),
  async *provide(){yield "private";throw Error("private");}, settle:async()=>false
};
test("reports latency and failed settlement without content or identifiers",async()=>{
  const logs:Report[]=[];
  await Array.fromAsync(monitored(event,services,new AbortController().signal,r=>logs.push(r)));
  assert.equal(logs.length,1);
  assert.equal(logs[0].status,"SETTLEMENT_PENDING");
  assert.equal(logs[0].settlementAttempts,2);
  assert.equal(logs[0].chunks,1);
  assert.ok(logs[0].firstTokenMs!==null);
  assert.ok(!JSON.stringify(logs).includes(id));
  assert.ok(!JSON.stringify(logs).includes("private"));
});
test("reporting failure cannot affect a successful stream",async()=>{
  const parts=await Array.fromAsync(monitored(event,{...services,settle:async()=>true,
    async *provide(){yield "ok";}},new AbortController().signal,()=>{throw Error();}));
  assert.equal(parts.at(-1)?.type,"complete");
});
