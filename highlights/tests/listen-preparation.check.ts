import {test} from "node:test";
import assert from "node:assert/strict";
import {createListenPreparation} from "../gateway/listen-preparation.ts";

const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));

function fixture(){
  let time=0;
  const calls:{signal:AbortSignal;resolve:()=>void;reject:()=>void}[]=[];
  const bodies:unknown[]=[];
  const controller=createListenPreparation((request,signal)=>{
    bodies.push(request);
    return new Promise<void>((resolve,reject)=>calls.push({signal,resolve,reject}));
  },{now:()=>time});
  return {controller,calls,bodies,advance:(ms:number)=>{time+=ms;}};
}

test("one empty startup probe, no silent polls, one trigger per speech turn",async()=>{
  const {controller,calls,bodies,advance}=fixture();
  const session=controller.start();
  await flush();
  assert.deepEqual(bodies,[{service:"listen-ready",payload:{}}]);
  calls[0].resolve();
  await flush();
  advance(29_999);
  session.speechStarted();
  session.speechEnded();
  await flush();
  assert.equal(calls.length,1);
  advance(1);
  session.speechStarted();
  await flush();
  assert.equal(calls.length,2);
  calls[1].resolve();
  await flush();
  advance(600_000);
  session.speechStarted();
  await flush();
  assert.equal(calls.length,2);
  session.speechEnded();
  session.speechStarted();
  await flush();
  assert.equal(calls.length,3);
  controller.stop();
});

test("a recent audio grant skips startup and a same-turn question skips queued preparation",async()=>{
  const {controller,calls,advance}=fixture();
  const session=controller.start({gatewayAlreadyActive:true});
  await flush();
  assert.equal(calls.length,0);
  advance(30_000);
  session.speechStarted();
  const finish=session.requestStarted();
  await flush();
  assert.equal(calls.length,0);
  finish();
  controller.stop();
});

test("short questions preempt a pending probe without waiting for its transport",async()=>{
  const {controller,calls,advance}=fixture();
  const session=controller.start();
  await flush();
  advance(400);
  const finish=session.requestStarted();
  assert.equal(calls[0].signal.aborted,true);
  const finishSecond=session.requestStarted();
  finish();finish();
  advance(45_000);
  session.speechStarted();
  await flush();
  assert.equal(calls.length,1);
  finishSecond();
  advance(30_000);
  calls[0].resolve();
  await flush();
  session.speechEnded();
  session.speechStarted();
  await flush();
  assert.equal(calls.length,2);
  controller.stop();
});

test("stop, restart and late callbacks cannot disturb a newer session",async()=>{
  const {controller,calls,advance}=fixture();
  const old=controller.start();
  await flush();
  const next=controller.start();
  await flush();
  assert.ok(calls[0].signal.aborted);
  advance(40_000);
  calls[0].reject();
  old.speechStarted();
  old.requestStarted()();
  old.stop();
  next.speechStarted();
  await flush();
  assert.equal(calls.length,2);
  assert.equal(calls[1].signal.aborted,false);
  controller.stop();
  assert.ok(calls[1].signal.aborted);
});

test("timeout aborts once and failures never cause a retry loop",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const {controller,calls,advance}=fixture();
  const session=controller.start();
  await flush();
  t.mock.timers.tick(3000);
  assert.ok(calls[0].signal.aborted);
  session.speechStarted();
  await flush();
  assert.equal(calls.length,1);
  advance(30_000);
  session.speechEnded();
  session.speechStarted();
  await flush();
  calls[1].reject();
  await flush();
  t.mock.timers.tick(600_000);
  await flush();
  assert.equal(calls.length,2);
  controller.stop();
});
