import type {Provider} from "./gateway.ts";

export function searchService(env:NodeJS.ProcessEnv,send:typeof fetch=fetch){
  const topics=(env.SEARCH_TOPICS??"").split(",").map(s=>s.trim()).filter(s=>/^[a-zA-Z0-9 .+#-]{2,64}$/.test(s));
  const names=[...new Set((env.SEARCH_ORDER??"tavily,serper,brave,tinyfish").split(",").map(x=>x.trim()))]
    .filter(n=>["tavily","serper","brave","tinyfish"].includes(n)&&env[n.toUpperCase()+"_API_KEY"]?.trim());
  const canonical=(text:string)=>topics.find(s=>s.toLowerCase()===text.trim().toLowerCase());
  const next=new Map<string,number>();
  const provide:Provider=async function*(input,signal){
    const topic=canonical(input.payload.text);
    if(!topic || input.payload.images.length) throw Error("Unsupported topic");
    const query=topic+" official documentation";
    // Share the original two-attempt time budget across all configured providers.
    const deadline=AbortSignal.timeout(8000);
    for(const name of names){
      signal.throwIfAborted();
      if((next.get(name)??0)>Date.now()) continue;
      if(deadline.aborted) break;
      next.set(name,Date.now()+2000);
      const key=env[name.toUpperCase()+"_API_KEY"]!.trim();
      const headers:Record<string,string>={};
      let url:string,body:string|undefined;
      switch(name){
        case "tavily":
          url="https://api.tavily.com/search";headers.Authorization="Bearer "+key;
          body=JSON.stringify({query,search_depth:"basic",max_results:4}); break;
        case "serper":
          url="https://google.serper.dev/search"; headers["X-API-KEY"]=key;
          body=JSON.stringify({q:query,num:10}); break;
        case "brave":
          url="https://api.search.brave.com/res/v1/web/search?"+new URLSearchParams({q:query,count:"4"});
          headers["X-Subscription-Token"]=key; break;
        default:
          url="https://api.search.tinyfish.ai/?"+new URLSearchParams({query,purpose:"Verify public software facts"});
          headers["X-API-Key"]=key;
      }
      if(body) headers["Content-Type"]="application/json";
      try {
        const response=await send(url,{method:body?"POST":"GET",headers,body,redirect:"error",
          signal:AbortSignal.any([signal,deadline,AbortSignal.timeout(4000)])});
        if(!response.ok){
          await response.body?.cancel();
          if([402,408,429,500,502,503,504].includes(response.status)) continue;
          break;
        }
        const json=await response.json();
        const rows=json?.results??json?.organic??json?.web?.results;
        if(!Array.isArray(rows)) continue;
        const evidence=new Map<string,{title:string;snippet:string;uri:string}>();
        for(const row of rows.slice(0,20)){
          const uri=row?.url??row?.link;
          const snippet=row?.content??row?.snippet??row?.description;
          if(typeof uri!=="string" || uri.length>1024 || !URL.canParse(uri) ||
              typeof row.title!=="string" || typeof snippet!=="string" || !snippet.trim()) continue;
          const u=new URL(uri);
          if(u.protocol!=="https:"||u.port||u.username||u.password||
            !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)||/\.(local|localhost|internal|test)$/.test(u.hostname)) continue;
          evidence.set(u.href,{uri:u.href,title:row.title.slice(0,130),snippet:snippet.slice(0,480)});
          if(evidence.size===4) break;
        }
        if(evidence.size){yield JSON.stringify([...evidence.values()]); return;}
      } catch {signal.throwIfAborted();}
    }
    throw Error("Search unavailable");
  };
  return {eligible:(text:string)=>names.length>0&&!!canonical(text),provide};
}
