import { createClient } from "@supabase/supabase-js";
export const routes = ["typed","listen","summary","manual","auto","review","search","audio"] as const;
export type Route = typeof routes[number];
export type Payload = { text: string; images: string[] };
export type Input = { requestId: string; leaseId: string; service: Route; payload: Payload };
export type Event = { headers?: Record<string,string>; body?: string; isBase64Encoded?: boolean; requestContext?: { http?: { method?: string } } };
type Identity = { actor: string; auth_session: string };
export type Reservation = { allowed: boolean; reason?: string; warning?: boolean; remaining?: unknown };
export type Provider = (input: Input, signal: AbortSignal,
  observe?: (attempt: import("./providers.ts").GenerationAttempt)=>void) => AsyncIterable<string>;
export interface Services {
  checkReadiness?(token:string, signal:AbortSignal):Promise<boolean>;
  verify(token: string): Promise<Identity | null>;
  reserve(identity: Identity,input: Input): Promise<Reservation>;
  settle(actor: string, request: string, success: boolean): Promise<boolean>;
  provide: Provider;
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function database(url:string, key:string): Omit<Services,"provide"> {
  if (!url.startsWith("https://") || !key) throw Error("Missing backend configuration");
  const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{ fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(6000)}) }});
  return {
    async checkReadiness(token,signal){
      // The authenticated role can only read the constant from this health RPC.
      const response=await fetch(new URL("/rest/v1/rpc/desktop_health",url),{
        method:"POST",headers:{apikey:key,authorization:"Bearer "+token,"content-type":"application/json"},
        body:"{}",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(2500)])
      });
      return response.ok && await response.json()===1;
    },
    async verify(token) {
      const {data,error}=await client.auth.getClaims(token);
      const c=data?.claims;
      if(error || !c || c.role!=="authenticated" || c.iss!==new URL("/auth/v1",url).href ||
          !uuid.test(c.sub) || typeof c.session_id!=="string" || !uuid.test(c.session_id)) return null;
      return {actor:c.sub,auth_session:c.session_id};
    },
    async reserve(identity,input) {
      const {data,error}=await client.rpc("reserve_service",{...identity,lease:input.leaseId,
        request:input.requestId,route:input.service});
      if(error || typeof data?.allowed!=="boolean") throw Error("Reservation unavailable");
      return data;
    },
    async settle(actor,request,success) {
      const {data,error}=await client.rpc("settle_service",{actor,request,success});
      return !error && data===true;
    }
  };
}

type Readiness = {service:"listen-ready";requestId:string;leaseId:string};
export function parse(event: Event): Input | Readiness | undefined {
  if(event.requestContext?.http?.method!=="POST" || !event.body || event.body.length>5_500_000) return;
  try {
    const body=JSON.parse(event.isBase64Encoded?Buffer.from(event.body,"base64").toString():event.body);
    const {requestId,leaseId,service,payload}=body;
    if(body.version!==1 || typeof requestId!=="string" || !uuid.test(requestId) ||
       typeof leaseId!=="string" || !uuid.test(leaseId)) return;
    if(service==="listen-ready"){
      if(Object.keys(body).length!==5 || !payload || Array.isArray(payload) ||
         typeof payload!=="object" || Object.keys(payload).length!==0)return;
      return {requestId,leaseId,service};
    }
    if(!routes.includes(service))return;
    const {text="",images=[]}=payload;
    if(typeof text!=="string" || text.length>64000 || !Array.isArray(images) || images.length>12 ||
      (images.length && !["manual","auto","review"].includes(service)) ||
      images.some(x=>typeof x!=="string" || !/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(x)) ||
      images.reduce((n,s)=>n+s.length,0)>3_500_000 ||
      (!images.length && !text.trim() && service!=="audio")) return;
    return {requestId,leaseId,service,payload:{text,images}};
  } catch { return; }
}

export async function* stream(event:Event, services:Services, signal:AbortSignal) {
  const input=parse(event);
  if(!input) {yield {type:"error",reason:"INVALID_REQUEST"}; return;}
  const {requestId}=input;
  const token=/^Bearer ([^\s]{1,16384})$/i.exec(event.headers?.["x-desktop-authorization"]??event.headers?.authorization??"")?.[1];
  let actor:string|undefined;
  let success=false;
  let settled=false;
  let receipt:Reservation|undefined;
  try {
    signal.throwIfAborted();
    const identity=token && await services.verify(token);
    if(!identity) {yield {type:"denied",requestId,reason:"SIGN_IN_REQUIRED"};return;}
    signal.throwIfAborted();
    // Connectivity only. Never issue an entitlement, reserve usage or call a provider.
    if(input.service==="listen-ready"){
      const ready=await services.checkReadiness?.(token,signal);
      signal.throwIfAborted();
      if(ready)yield {type:"ready",requestId};
      else yield {type:"error",requestId,reason:"TEMPORARILY_UNAVAILABLE"};
      return;
    }
    receipt=await services.reserve(identity,input);
    if(!receipt.allowed){yield {type:"denied",requestId,reason:receipt.reason};return;}
    actor=identity.actor;
    signal.throwIfAborted();
    let visible=false;
    for await(const text of services.provide(input,signal)){
      signal.throwIfAborted();
      if(text.trim()) visible=true;
      if(text) yield {requestId,type:"token",text};
    }
    signal.throwIfAborted();
    success=visible;
  } catch { /* Never send provider exceptions or request content to the client. */ }
  finally {
    if(actor) for(let attempt=0;attempt<2 && !settled;attempt++) {
      try {settled=await services.settle(actor,requestId,success);} catch { /* idempotent retry */ }
    }
  }
  if(success && settled) yield {requestId,type:"complete",remaining:receipt?.remaining,warning:receipt?.warning};
  else yield {requestId,type:"error",reason:actor&&!settled?"SETTLEMENT_PENDING":"TEMPORARILY_UNAVAILABLE"};
}
