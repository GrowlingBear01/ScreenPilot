/** Portable client-side controller. The transport owns authentication and the lease.
 * It must honor cancellation and resolve only for the matching ready event.
 */
export type PrepareListen = (
  request: {service:"listen-ready"; payload:Record<string,never>},
  signal:AbortSignal
) => Promise<void>;

export function createListenPreparation(prepare:PrepareListen, {
  idleMs=30_000, timeoutMs=3_000, now=()=>performance.now()
}={}) {
  if(!Number.isSafeInteger(idleMs)||idleMs<1||!Number.isSafeInteger(timeoutMs)||
     timeoutMs<1||timeoutMs>2_147_483_647) throw new RangeError("Invalid preparation timing");

  // Give every Listen session its own state so late callbacks cannot affect a restart.
  let current:ReturnType<typeof open>|undefined;
  function open(alreadyActive:boolean) {
    let stopped=false, speaking=false, activeRequests=0;
    let lastActivity=alreadyActive?now():-Infinity;
    let pending:AbortController|undefined;
    let deadline:ReturnType<typeof setTimeout>|undefined;

    function cancel() {
      const previous=pending;
      pending=undefined;
      clearTimeout(deadline);
      previous?.abort();
    }

    function trigger() {
      const started=now();
      if(stopped||pending||activeRequests||started-lastActivity<idleMs)return;
      // Rate-limit failures too. Only a later speech event can trigger another try.
      lastActivity=started;
      const controller=new AbortController();
      pending=controller;
      deadline=setTimeout(cancel,timeoutMs);
      // A real request starting in the same turn takes priority.
      void Promise.resolve().then(async()=>{
        if(pending!==controller)return;
        try{
          await prepare({service:"listen-ready",payload:{}},controller.signal);
          if(pending===controller)lastActivity=now();
        }catch{
          // Preparation is optional. Never surface a failure as a failed answer.
        }finally{
          if(pending===controller){
            clearTimeout(deadline);
            pending=undefined;
          }
        }
      });
    }

    trigger();
    return {
      /** Call only for meaningful speech. Repeated interim updates are coalesced. */
      speechStarted(){
        if(stopped||speaking)return;
        speaking=true;
        trigger();
      },
      speechEnded(){speaking=false;},
      /** Start real work immediately. Call the returned function in finally. */
      requestStarted(){
        if(stopped)return ()=>{};
        activeRequests++;
        lastActivity=now();
        cancel();
        let done=false;
        return ()=>{
          if(done||stopped)return;
          done=true;
          activeRequests--;
          lastActivity=now();
        };
      },
      stop(){
        stopped=true;
        cancel();
      }
    };
  }

  return {
    start({gatewayAlreadyActive=false}={}){
      current?.stop();
      current=open(gatewayAlreadyActive);
      return current;
    },
    stop(){
      current?.stop();
      current=undefined;
    }
  };
}
