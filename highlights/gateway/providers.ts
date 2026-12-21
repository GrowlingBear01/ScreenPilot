import type { Input, Provider } from "./gateway.ts";
export interface Policy { model:string; tokens:number; prompt:string; effort?:"low"|"medium"|"high" }
type Config = { region:string; bedrockKeys:string[]; geminiKey?:string; geminiModel?:string; deepgramKey?:string };

const httpReasons:Partial<Record<number,string>>={
  400:"INVALID_REQUEST",401:"AUTH_REJECTED",403:"ACCESS_DENIED",404:"NOT_FOUND",
  408:"TIMEOUT",413:"PAYLOAD_TOO_LARGE",429:"THROTTLED",503:"UNAVAILABLE",504:"TIMEOUT"
};
type StreamFault = "INTERRUPTED"|"TRUNCATED"|"INVALID_STREAM"|"STREAM_ERROR"|"BLOCKED";
class GenerationError extends Error {
  readonly kind:StreamFault;
  constructor(kind:StreamFault){super(kind);this.kind=kind;}
}
export interface GenerationAttempt {
  provider:"bedrock"|"gemini"; httpStatus:number|null; outcome:string; durationMs:number;
}

// Only local categories and numbers cross into diagnostics. Never serialize an
// exception, response body, model output or provider-supplied error message.
async function* generateAttempt(provider:GenerationAttempt["provider"],send:()=>Promise<Response>,
    signal:AbortSignal,observe:Parameters<Provider>[2]):AsyncGenerator<string,boolean> {
  const started=performance.now();
  let httpStatus:number|null=null, outcome="CANCELLED", visible=false;
  try {
    const response=await send();
    httpStatus=response.status;
    if(!response.ok){
      outcome=httpReasons[httpStatus]??"HTTP_ERROR";
      await response.body?.cancel();
      if(provider==="bedrock" && (httpStatus===429||httpStatus===503))return true;
      throw Error("Provider unavailable");
    }
    for await(const text of decode(response,provider==="gemini")){
      if(text.trim())visible=true;
      yield text;
    }
    outcome=visible?"COMPLETE":"EMPTY_ANSWER";
    return false;
  } catch(error) {
    if(signal.aborted)outcome="ABORTED";
    else if(outcome==="CANCELLED"){
      outcome=error instanceof GenerationError?error.kind:
        error instanceof Error && error.name==="TimeoutError"?"TIMEOUT":
        httpStatus===null?"NETWORK_OR_REQUEST_ERROR":
        error instanceof SyntaxError?"INVALID_STREAM":"INTERRUPTED";
    }
    throw error;
  } finally {
    try {observe?.({provider,httpStatus,outcome,durationMs:Math.round(performance.now()-started)});}
    catch { /* Reporting must not affect billing, retries or streamed output. */ }
  }
}

async function* records(body:ReadableStream<Uint8Array>){
  let line="";
  const decoder=new TextDecoder("utf-8",{fatal:true});
  for await(const part of body){
    line+=decoder.decode(part,{stream:true});
    if(line.length>2_000_000) throw new GenerationError("INVALID_STREAM");
    const rows=line.split("\n");
    line=rows.pop()!;
    for(const row of rows) if(row.startsWith("data:")) yield row.slice(5).trim();
  }
  line+=decoder.decode();
  if(line.startsWith("data:")) yield line.slice(5).trim();
}

export async function* decode(response:Response,gemini=false){
  if(!response.body || !response.ok) throw Error("Provider unavailable");
  let finished=false;
  for await(const record of records(response.body)){
    if(!record) continue;
    if(record==="[DONE]"){finished=true;break;}
    const data=JSON.parse(record);
    if(data.error)throw new GenerationError("STREAM_ERROR");
    if(data.promptFeedback?.blockReason)throw new GenerationError("BLOCKED");
    const choice=gemini?data.candidates?.[0]:data.choices?.[0];
    const text=gemini?choice?.content?.parts?.filter((x:{thought?:boolean})=>!x.thought)
      .map((x:{text?:string})=>x.text??"").join(""):choice?.delta?.content;
    if(typeof text==="string" && text) yield text;
    const reason=choice?.finishReason??choice?.finish_reason;
    if(reason){
      if(!["STOP","stop"].includes(reason)) throw new GenerationError(
        ["length","MAX_TOKENS"].includes(reason)?"TRUNCATED":"STREAM_ERROR");
      finished=true;
    }
  }
  if(!finished) throw new GenerationError("INTERRUPTED");
}

export function providers(config: Config, policy:(input:Input)=>Policy, send:typeof fetch=fetch):Provider {
  if(!/^[a-z]{2}-[a-z]+-\d$/.test(config.region)) throw Error("Invalid region");
  return async function* (input,signal,observe) {
    const {text,images}=input.payload;
    const post=(url:string,headers:Record<string,string>,data:unknown)=>send(url,{
      method:"POST",signal,redirect:"error",headers:{"content-type":"application/json",...headers},body:JSON.stringify(data)
    });
    if(input.service==="audio"){
      if(!config.deepgramKey) throw Error("Audio disabled");
      const response=await post("https://api.deepgram.com/v1/auth/grant",
        {authorization:"Token "+config.deepgramKey},{ttl_seconds:30});
      if(!response.ok) throw Error("Audio unavailable");
      const {access_token}=await response.json();
      if(typeof access_token!=="string"||!access_token) throw Error("Invalid audio grant");
      yield access_token;
      return;
    }
    if(input.service==="search") throw Error("Separate search route required");
    const {model,tokens,prompt,effort}=policy(input);
    const content=images.length?[{type:"text",text},...images.map(url=>({type:"image_url",image_url:{url}}))]:text;
    const messages=[{role:"system",content:prompt},{role:"user",content}];
    const keys = new Set(config.bedrockKeys.map(key=>key.trim()).filter(Boolean));
    for(const key of [...keys].slice(0,2)){
      signal.throwIfAborted();
      const retry=yield* generateAttempt("bedrock",()=>post("https://bedrock-mantle."+config.region+".api.aws/v1/chat/completions",
        {authorization:"Bearer "+key},{model,messages,stream:true,...(model.includes("gpt-oss")
          ?{max_completion_tokens:tokens,reasoning_effort:effort??"low"}:{max_tokens:tokens})}),signal,observe);
      if(!retry)return;
    }
    if(!config.geminiKey || !config.geminiModel) throw Error("No available provider");
    signal.throwIfAborted();
    const parts=[{text},...images.map(image=>{
      const [prefix,data]=image.split(",");
      return {inlineData:{mimeType:prefix.slice(5,-7),data}};
    })];
    const {geminiKey,geminiModel}=config;
    yield* generateAttempt("gemini",()=>post("https://generativelanguage.googleapis.com/v1beta/models/"+
      encodeURIComponent(geminiModel)+":streamGenerateContent?alt=sse",{"x-goog-api-key":geminiKey},
      {systemInstruction:{parts:[{text:prompt}]},contents:[{role:"user",parts}],generationConfig:{maxOutputTokens:tokens}}),signal,observe);
  };
}
