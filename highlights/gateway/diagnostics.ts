import {stream, type Event, type Services, type Route} from "./gateway.ts";
import type {GenerationAttempt} from "./providers.ts";

const reasons=new Set(["INVALID_REQUEST","SIGN_IN_REQUIRED","SESSION_REVOKED","LEASE_LOST","PLAN_EXPIRED",
  "DUPLICATE_REQUEST","FEATURE_LOCKED","CREDIT_EXHAUSTED","LISTEN_LIMIT","SEARCH_LIMIT","SETTLEMENT_PENDING",
  "TEMPORARILY_UNAVAILABLE"]);
export interface Report {
  version:1; service:Route|"unknown"|"listen-ready"; status:string; durationMs:number;
  healthMs?:number;
  firstTokenMs:number|null; authMs:number; reservationMs:number; settlementMs:number;
  settlementAttempts:number; chunks:number;
  generation?:GenerationAttempt[];
}

// Collect a fixed schema. The request body, authorization, IDs, provider messages,
// token values and exception details must never enter telemetry.
export async function* monitored(event:Event,services:Services,signal:AbortSignal,
  report:(data:Report)=>void=(data)=>console.log(JSON.stringify(data))){
  const start=performance.now();
  const elapsed=(time:number)=>Math.round(performance.now()-time);
  const data:Report={version:1,service:"unknown",status:"CANCELLED",durationMs:0,firstTokenMs:null,
    authMs:0,reservationMs:0,settlementMs:0,settlementAttempts:0,chunks:0};
  const timed:Services={
    async checkReadiness(token,signal){
      data.service="listen-ready";
      const now=performance.now();
      try{return await services.checkReadiness?.(token,signal)??false;}
      finally{data.healthMs=elapsed(now);}
    },
    provide:(input,signal)=>services.provide(input,signal,attempt=>{
      (data.generation??=[]).push(attempt);
    }),
    async verify(token){
      const now=performance.now();
      try{return await services.verify(token);}finally{data.authMs=elapsed(now);}
    },
    async reserve(identity,input){
      const now=performance.now();
      data.service=input.service;
      try{return await services.reserve(identity,input);}finally{data.reservationMs=elapsed(now);}
    },
    async settle(...args){
      const now=performance.now();
      data.settlementAttempts++;
      try{return await services.settle(...args);}finally{data.settlementMs+=elapsed(now);}
    }
  };
  try{
    for await(const part of stream(event,timed,signal)){
      if(part.type==="token"){
        data.firstTokenMs??=elapsed(start);
        data.chunks++;
      }else if(part.type==="ready")data.status="READY";
      else if(part.type==="complete")data.status="COMPLETE";
      else data.status="reason" in part && part.reason && reasons.has(part.reason)?part.reason:"ERROR";
      yield part;
    }
  }finally{
    data.durationMs=elapsed(start);
    try {report(data);}catch{/* Telemetry cannot interrupt an answer. */}
  }
}
