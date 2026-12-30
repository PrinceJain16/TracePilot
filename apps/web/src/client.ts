let access = '';
let refreshing:Promise<boolean>|null=null;
export function setAccess(token:string) {access=token;}
export function refreshSession() {
  if (!refreshing) refreshing=(async()=>{
    try {
      const r=await fetch('/api/auth/refresh',{method:'POST'});
      if (!r.ok) {access='';dispatchEvent(new Event('tracepilot:session-expired'));return false;}
      access=(await r.json()).access; return true;
    } catch {return false;}
    finally {refreshing=null;}
  })();
  return refreshing;
}
export async function api<T>(path:string,options:RequestInit={}) : Promise<T> {
  const send=()=>fetch('/api'+path,{...options,headers:{'Content-Type':'application/json',...(access?{Authorization:'Bearer '+access}:{}),...options.headers}});
  let response=await send();
  if (response.status===401 && !path.startsWith('/auth/') && await refreshSession()) response=await send();
  const data=await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data as T;
}
export const post=(value:unknown):RequestInit=>({method:'POST',body:JSON.stringify(value)});
