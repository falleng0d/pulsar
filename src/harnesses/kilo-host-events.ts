/** Kilo loads this module inside its plugin host. Project only public native
 * message parts here, so reasoning and provider metadata never enter Pulsar. */
export const KILO_HOST_EVENTS = String.raw`
import {createConnection} from "node:net";
import {createInterface} from "node:readline";
function watchKilo(client, socketPath, key) {
  const socket = createConnection(socketPath);
  let root, chain = Promise.resolve(), pending = 0;
  const roles = new Map(), paths = new Map(), seen = new Map();
  const remember = (map,k,v) => {
    if (map.size >= 4096 && !map.has(k)) map.delete(map.keys().next().value);
    map.set(k,v);
  };
  function write(event,data) {
    if (!socket.destroyed && socket.writableLength < 2*1024*1024) socket.write(JSON.stringify({event,data})+"\n");
  }
  socket.on("error",()=>{});
  createInterface({input:socket}).on("line",line=>{
    try {
      const frame = JSON.parse(line);
      if(frame.event==="challenge" && typeof frame.data==="string"){
        write("prove",createHmac("sha256",key).update("kilo-events:"+frame.data).digest("hex"));
      } else if(frame.event==="owned" && typeof frame.data==="string") root=frame.data;
    } catch {}
  });
  async function route(id) {
    if(paths.has(id)) return paths.get(id);
    const path=[];
    for(let next=id; next;){
      if(path.length>=16 || path.includes(next) || !/^ses_[a-zA-Z0-9]{8,100}$/.test(next))return;
      path.unshift(next);
      if(next===root){remember(paths,id,path);return path;}
      const row=(await client.session.get({path:{id:next}})).data;
      if(!row || row.id!==next)return;
      next=row.parentID;
    }
  }
  async function apply(event) {
    const p=event.properties, id=p?.sessionID;
    if(!root || typeof id!=="string" || id===root)return;
    const path=await route(id);
    if(!path || path.length<2)return;
    let status, meta, part;
    if(event.type==="session.created" || event.type==="session.updated"){
      const row=p.info;
      if(!row || row.id!==id || row.parentID!==path.at(-2))return;
      meta={title:row.title,cwd:row.directory};
      if(event.type==="session.created")status="created";
    }else if(event.type==="session.status"){
      status=p.status?.type==="busy"||p.status?.type==="retry"?"running":p.status?.type==="idle"?"completed":undefined;
      if(!status)return;
    }else if(event.type==="session.idle")status="completed";
    else if(event.type==="session.error")status="failed";
    else if(event.type==="message.updated"){
      const m=p.info;
      if(m?.sessionID===id && (m.role==="user"||m.role==="assistant")) remember(roles,id+":"+m.id,m.role);
      return;
    }else if(event.type==="message.part.updated"){
      const v=p.part;
      if(!v || v.sessionID!==id || typeof v.id!=="string" || v.synthetic || v.ignored)return;
      if(v.type==="text"){
        const role=roles.get(id+":"+v.messageID);
        if(!role || typeof v.text!=="string" || !v.text || role==="assistant"&&!v.time?.end)return;
        part={type:"text",id:v.id,text:v.text.slice(0,128*1024),role};
      }else if(v.type==="tool"){
        const state=v.state;
        if(!state || !["completed","error"].includes(state.status))return;
        const output=state.status==="error"?state.error:state.output;
        const input={...state.input};
        delete input._pulsarKilo;
        part={type:"tool",id:v.id,callId:v.callID,name:v.tool,input:JSON.stringify(input).length<=32768?input:undefined,
          error:state.status==="error",output:typeof output==="string"?output.slice(0,128*1024):""};
      }else return;
      if(seen.has(id+":"+v.id))return;
      remember(seen,id+":"+v.id,true);
    }else return;
    write("child",{path,status,meta,part});
  }
  return ({event})=>{
    // Serialize provider events. An idle event must follow the final public part.
    if(!root || pending>=1024 || !["session.created","session.updated","session.status","session.idle","session.error","message.updated","message.part.updated"].includes(event.type))return;
    pending++;
    chain=chain.then(()=>apply(event)).catch(()=>{}).finally(()=>{pending--;});
    return chain;
  };
}
`;
