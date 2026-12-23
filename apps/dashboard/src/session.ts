export type Session = {
  id:string; mode:"fixture"|"live"; startUtc:string; endUtc?:string;
  runIds:string[]; expected?:number; interrupted?:boolean; stop?:boolean; active?:string
}
export function complete(s:Session, done:number){
  return !s.active && !s.stop && !!s.endUtc && Date.parse(s.endUtc)>=Date.parse(s.startUtc)
    && done>0 && done===s.runIds.length && done===new Set(s.runIds).size
    && (s.expected===undefined || done===s.expected)
}
export async function sessions():Promise<Session[]> {
  const res=await fetch('/api/sessions',{cache:'no-store'})
  if(!res.ok && res.status!==404) throw Error("Session history unavailable")
  const list:Session[]=res.ok?await res.json():[]
  if(import.meta.env.DEV){
    const local=await fetch('/local-session/demo.json',{cache:'no-store'})
    if(local.ok && local.headers.get('content-type')?.includes('json')){
      const demo=await local.json()
      if(demo.mode==="fixture" && demo.id==="demo-hour") list.unshift(demo)
    }
  }
  return list
}
