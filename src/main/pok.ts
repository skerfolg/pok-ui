import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { compareIdentity, type GameDataLaunchDescriptor } from './game-data';
import type { Settings, ConnectionInfo, BuildDocument, Calculation } from '../shared/contracts';
import type { ItemRenderRequest, ItemRenderResult, RuntimeIdentity } from '../shared/game-data';
import { projectActiveXml } from '../shared/pob-document';
import { xmlHash } from './build-proposals';
import {
  POK_UI_BRIDGE_FORMAT,
  bridgeIdentityFromServerInfo,
  findPokUiBridgeCapability,
  isRecord,
  pokBridgeIdentityEqual,
  validatePokArtifactRef,
  validatePokBridgeErrorEnvelope,
  validatePokDocumentCandidate,
  validatePokDocumentMeasurementRef,
  validatePokExecutionRef,
  validatePokStoredResultNotice,
  type PokArtifactRef,
  type PokBridgeErrorCode,
  type PokBridgeErrorEnvelope,
  type PokBridgeIdentity,
  type PokBridgeStatus,
  type PokDocumentCandidate,
  type PokDocumentMeasurementRef,
  type PokExecutionRef,
  type PokStoredResultRef,
  type PokUiBridgeCapability,
  type PokUiBridgeTool,
  type ComputePobXmlRequest,
  type ComputePobXmlResponse,
  type RenderPobItemRequest,
} from '../shared/pok-bridge';

export function effectivePokSettings(settings:Settings['pok'],packaged:boolean):Settings['pok']{
  return packaged?{mode:'bundled',root:'',python:'',luajit:'',...(settings.autoConnect!==undefined?{autoConnect:settings.autoConnect}:{})}:{...settings};
}

export interface PokTool{name:string;description?:string;inputSchema:Record<string,unknown>}
export interface PokMcpEnvelope<T=unknown>{value:T;meta?:Record<string,unknown>;executionRef?:PokExecutionRef;storedResultRef?:PokStoredResultRef}
export interface ComputeContext{bundleId:string;identity:RuntimeIdentity}

export function assertRuntimeIdentity(actual:unknown,expected:RuntimeIdentity):void{const mismatch=compareIdentity(expected,actual);if(mismatch)throw new Error('POK와 화면 데이터의 버전 불일치: '+mismatch);}

export class PokToolError extends Error{
  constructor(message:string,readonly details?:unknown,readonly meta?:Record<string,unknown>,readonly executionRef?:PokExecutionRef){super(message);this.name='PokToolError';}
}

export class PokBridgeError extends Error{
  constructor(readonly envelope:PokBridgeErrorEnvelope,readonly meta?:Record<string,unknown>){super(envelope.message);this.name='PokBridgeError';}
  get code():PokBridgeErrorCode{return this.envelope.code;}
  get executionRef():PokExecutionRef|undefined{return this.envelope.execution_ref;}
}

function textContent(response:Record<string,unknown>):string{
  const content=Array.isArray(response.content)?response.content:[];
  return content.filter(item=>isRecord(item)&&item.type==='text').map(item=>String(item.text||'')).join('\n');
}

export function unwrapMcp(response:unknown):PokMcpEnvelope{
  const r=isRecord(response)?response:{};const text=textContent(r);let value=r.structuredContent;
  if(value===undefined){try{value=JSON.parse(text);}catch{value={text};}}
  if(isRecord(value)&&Object.keys(value).length===1&&'result' in value)value=value.result;
  const meta=isRecord(r._meta)?{...r._meta}:undefined;
  const executionRef=meta?.pok_execution===undefined?undefined:validatePokExecutionRef(meta.pok_execution);
  const error=validatePokBridgeErrorEnvelope(value);
  if(error){
    if(error.execution_ref&&executionRef&&!pokExecutionRefEqual(error.execution_ref,executionRef))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK 오류 응답의 실행 참조와 메타데이터가 다릅니다.',recoverable:false,execution_ref:executionRef},meta);
    throw new PokBridgeError(error.execution_ref||!executionRef?error:{...error,execution_ref:executionRef},meta);
  }
  if(r.isError===true)throw new PokToolError(text||'POK 도구 오류',value,meta,executionRef);
  return{value,...(meta?{meta}:{}),...(executionRef?{executionRef}:{})};
}

interface BridgeNegotiation{
  compatibility:NonNullable<ConnectionInfo['compatibility']>;
  status:PokBridgeStatus;
  serverInstance?:string;
}

function requestExecutionServer(value:unknown):string|undefined{
  if(!isRecord(value)||!isRecord(value.request_execution))return undefined;
  const execution=value.request_execution;
  if(execution.format!=='pok.execution-ref.v1'||typeof execution.server_instance!=='string'||!/^[a-f0-9]{32}$/.test(execution.server_instance))return undefined;
  return execution.server_instance;
}

export function negotiatePokUiBridge(serverInfo:unknown,capabilities:unknown,tools:PokTool[],expectedPobCommit?:string,expectedRuntimeIdentity?:RuntimeIdentity):BridgeNegotiation{
  let capability:PokUiBridgeCapability|undefined;
  try{capability=findPokUiBridgeCapability(capabilities)??(isRecord(serverInfo)?findPokUiBridgeCapability(serverInfo.capabilities):undefined);}
  catch(error){return{compatibility:'incompatible',status:{available:false,reason:error instanceof Error?error.message:String(error)}};}
  if(!capability)return{compatibility:'bridge-unavailable',status:{available:false,reason:`${POK_UI_BRIDGE_FORMAT} 기능을 제공하지 않는 엔진입니다. 수동 PoB 작업은 계속 사용할 수 있습니다.`}};
  const missing=capability.tools.filter(name=>!tools.some(tool=>tool.name===name));
  if(missing.length)return{compatibility:'incompatible',status:{available:false,capability,reason:`PoK UI 브리지 도구가 없습니다: ${missing.join(', ')}`}};
  let identity:PokBridgeIdentity;
  try{identity=bridgeIdentityFromServerInfo(serverInfo);}
  catch(error){return{compatibility:'incompatible',status:{available:false,capability,reason:error instanceof Error?error.message:String(error)}};}
  if(isRecord(serverInfo)&&serverInfo.stale===true)return{compatibility:'incompatible',status:{available:false,capability,identity,reason:'PoK 엔진의 로드 커밋과 소스 커밋이 다릅니다. 엔진을 재시작해 주세요.'}};
  if(expectedPobCommit&&identity.pobCommit!==expectedPobCommit)return{compatibility:'runtime-mismatch',status:{available:false,capability,identity,reason:`PoK 브리지 PoB ${identity.pobCommit.slice(0,7)}와 독립 PoB ${expectedPobCommit.slice(0,7)}가 다릅니다. 수동 작업은 계속 사용할 수 있습니다.`}};
  if(expectedRuntimeIdentity){const mismatch=compareIdentity(expectedRuntimeIdentity,identity.runtime);if(mismatch)return{compatibility:'runtime-mismatch',status:{available:false,capability,identity,reason:'PoK UI 브리지 runtime identity 불일치: '+mismatch}};}
  if(!identity.runtime.capabilities.computeXml||!identity.runtime.capabilities.renderItem)return{compatibility:'incompatible',status:{available:false,capability,identity,reason:'PoK runtime identity가 compute_pob_xml 또는 render_pob_item 지원을 선언하지 않습니다.'}};
  const serverInstance=requestExecutionServer(capabilities);
  if(!serverInstance)return{compatibility:'incompatible',status:{available:false,capability,identity,reason:'PoK UI 브리지 실행 제어 식별 정보가 없습니다.'}};
  return{compatibility:'ready',status:{available:true,capability,identity},serverInstance};
}

const controlTools=new Set<string>(['get_tool_result','get_execution_status','cancel_execution','read_execution_result','recover_execution']);
const maxResolvedBytes=64*1024*1024;
const maxResolvedPages=25_000;

export class PokConnection{
  onDisconnected?:(message:string)=>void;
  private client?:Client;
  private connectPromise?:Promise<ConnectionInfo>;
  private generation=0;
  private operationQueue:Promise<void>=Promise.resolve();
  private infoRequest?:Promise<PokMcpEnvelope>;
  private toolsRequest?:Promise<void>;
  private bridgeStatus:PokBridgeStatus={available:false};
  private bridgeServerInstance?:string;
  tools:PokTool[]=[];root='';python='';

  get connected():boolean{return Boolean(this.client&&!this.connectPromise);}
  get bridge():PokBridgeStatus{return structuredClone(this.bridgeStatus);}
  get bridgeIdentity():PokBridgeIdentity|undefined{return this.bridgeStatus.available&&this.bridgeStatus.identity?structuredClone(this.bridgeStatus.identity):undefined;}
  requireReady():void{if(this.connectPromise)throw new Error('POK 연결 확인이 진행 중입니다. 연결된 뒤 다시 시도해 주세요.');if(!this.client)throw new Error('POK 연결을 먼저 확인해 주세요.');}
  requireBridge():{capability:PokUiBridgeCapability;identity:PokBridgeIdentity;serverInstance:string}{
    this.requireReady();
    if(!this.bridgeStatus.available||!this.bridgeStatus.capability||!this.bridgeStatus.identity||!this.bridgeServerInstance)throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INCOMPATIBLE_RUNTIME',message:this.bridgeStatus.reason||'PoK UI 브리지를 사용할 수 없습니다.'});
    return{capability:this.bridgeStatus.capability,identity:this.bridgeStatus.identity,serverInstance:this.bridgeServerInstance};
  }

  async refreshTools():Promise<void>{
    if(this.toolsRequest)return this.toolsRequest;const client=this.client,generation=this.generation;if(!client)throw new Error('먼저 POK에 연결해 주세요.');
    const pending=(async()=>{const tools:PokTool[]=[];let cursor:string|undefined;const cursors=new Set<string>();do{
      const listed=await client.listTools(cursor?{cursor}:undefined,{timeout:10_000});
      tools.push(...listed.tools.map(tool=>({name:tool.name,description:tool.description,inputSchema:tool.inputSchema as Record<string,unknown>})));
      cursor=listed.nextCursor;if(cursor){if(cursors.has(cursor))throw new Error('POK 도구 목록의 페이지 커서가 반복됩니다.');cursors.add(cursor);}
    }while(cursor);if(client!==this.client||generation!==this.generation)throw new Error('도구 조회 도중 POK 연결이 변경되었습니다.');this.tools=tools;})().finally(()=>{if(this.toolsRequest===pending)this.toolsRequest=undefined;});
    this.toolsRequest=pending;return pending;
  }

  private connectionLost(client:Client,message:string):void{
    if(this.client!==client)return;this.generation++;this.client=undefined;this.tools=[];this.infoRequest=undefined;this.operationQueue=Promise.resolve();this.toolsRequest=undefined;
    this.bridgeStatus={available:false,reason:'엔진 연결이 종료되었습니다. 저장한 실행 참조는 재연결 뒤 복구할 수 있지만 자동 재실행하지 않습니다.'};this.bridgeServerInstance=undefined;this.onDisconnected?.(message);
  }
  async close():Promise<void>{
    this.generation++;this.operationQueue=Promise.resolve();this.infoRequest=undefined;this.toolsRequest=undefined;this.bridgeStatus={available:false};this.bridgeServerInstance=undefined;
    const client=this.client;this.client=undefined;this.tools=[];await client?.close().catch(()=>undefined);
  }

  connect(settings:Settings['pok'],bundledRoot:string,dataHome?:string,cacheHome?:string,launch?:GameDataLaunchDescriptor,expectedPobCommit?:string,expectedRuntimeIdentity?:RuntimeIdentity):Promise<ConnectionInfo>{
    if(this.connectPromise)return this.connectPromise;this.connectPromise=this.open(settings,bundledRoot,dataHome,cacheHome,launch,expectedPobCommit,expectedRuntimeIdentity).finally(()=>{this.connectPromise=undefined;});return this.connectPromise;
  }

  private async open(settings:Settings['pok'],bundledRoot:string,dataHome?:string,cacheHome?:string,launch?:GameDataLaunchDescriptor,expectedPobCommit?:string,expectedRuntimeIdentity?:RuntimeIdentity):Promise<ConnectionInfo>{
    await this.close();
    try{
      const root=resolve(settings.mode==='bundled'?launch?.root||bundledRoot:settings.root);if(!settings.root&&settings.mode==='checkout')throw new Error('POK 저장소 폴더를 선택해 주세요.');
      const bundled=settings.mode==='bundled';if(!bundled&&(!existsSync(join(root,'knowledge'))||!existsSync(join(root,'src','pok'))))throw new Error('POK 저장소에서 knowledge와 src/pok를 찾지 못했습니다.');if(bundled&&!launch)throw new Error('검증된 런타임 실행 정보가 필요합니다.');
      const command=bundled?launch!.command:settings.python||join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');if(!existsSync(command))throw new Error(bundled?'번들 POK 실행 파일이 없습니다. 개발 중에는 checkout 연결을 사용해 주세요.':'Python 실행 파일을 찾지 못했습니다. POK 설정에서 선택해 주세요.');
      this.python=bundled?(existsSync(join(root,'python',process.platform==='win32'?'python.exe':'python'))?join(root,'python',process.platform==='win32'?'python.exe':'python'):''):command;
      const env=Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined));delete env.PYTHONHOME;delete env.POK_POB_ROOT;
      Object.assign(env,{POK_RESOURCE_ROOT:root,PYTHONPATH:join(root,'src'),PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8',POK_AUTOFILL_BUDGET_S:'1200'});if(bundled){for(const key of ['POK_POB_ROOT','POK_LUAJIT'])delete env[key];env.POK_RESOURCE_ROOT=root;}else if(settings.luajit)env.POK_LUAJIT=settings.luajit;if(dataHome)env.POK_DATA_HOME=dataHome;if(cacheHome)env.POK_CACHE_HOME=cacheHome;
      const transport=new StdioClientTransport({command,args:bundled?launch!.args:['-m','pok.mcp'],cwd:root,env,stderr:'pipe'});transport.stderr?.on('data',()=>undefined);
      const client=new Client({name:'pok-ui',version:'0.2.0'});client.onclose=()=>this.connectionLost(client,'POK 엔진 연결이 종료되었습니다. 다시 연결해 주세요.');this.client=client;this.root=root;
      await client.connect(transport,{timeout:60_000});await this.refreshTools();const info=(await this.callResolvedEnvelope('server_info',{},15_000)).value;
      const capabilities=this.tools.some(tool=>tool.name==='get_server_capabilities')?(await this.callResolvedEnvelope('get_server_capabilities',{},15_000)).value:isRecord(info)?info.capabilities:undefined;
      const negotiated=negotiatePokUiBridge(info,capabilities,this.tools,expectedPobCommit,expectedRuntimeIdentity);this.bridgeStatus=negotiated.status;this.bridgeServerInstance=negotiated.serverInstance;
      const result={connected:negotiated.status.available,compatibility:negotiated.compatibility,bridge:this.bridge,info,tools:this.tools.map(tool=>tool.name)};
      if(!negotiated.status.available)await this.close();
      return result;
    }catch(error){const tools=this.tools.map(tool=>tool.name);await this.close();return{connected:false,compatibility:'engine-unavailable',tools,error:error instanceof Error?error.message:String(error)};}
  }

  call(name:string,args:Record<string,unknown>,budgetMs?:number):Promise<unknown>{return this.callEnvelope(name,args,budgetMs).then(result=>result.value);}
  callEnvelope(name:string,args:Record<string,unknown>,budgetMs?:number):Promise<PokMcpEnvelope>{
    if(name==='server_info'&&budgetMs===undefined&&args.include_kb_diagnostics!==true){if(this.infoRequest)return this.infoRequest;const pending=this.performCall(name,args,15_000).finally(()=>{if(this.infoRequest===pending)this.infoRequest=undefined;});this.infoRequest=pending;return pending;}
    if(controlTools.has(name))return this.performCall(name,args,budgetMs);
    const generation=this.generation;const request=this.operationQueue.then(()=>{if(generation!==this.generation)throw new Error('대기 중 POK 연결이 변경되었습니다.');return this.performCall(name,args,budgetMs);});this.operationQueue=request.then(()=>undefined,()=>undefined);return request;
  }

  private executionRequest(name:string,budgetMs:number):{meta?:Record<string,unknown>;reference?:PokExecutionRef}{
    if(!this.bridgeStatus.available||!this.bridgeStatus.capability?.tools.includes(name as PokUiBridgeTool)||controlTools.has(name)||!this.bridgeServerInstance)return{};
    const requestId=randomUUID().replaceAll('-','');return{meta:{pok_execution:{request_id:requestId,timeout_s:Math.max(0.001,budgetMs/1000)}},reference:{format:'pok.execution-ref.v1',server_instance:this.bridgeServerInstance,request_id:requestId}};
  }

  private async performCall(name:string,args:Record<string,unknown>,budgetMs?:number):Promise<PokMcpEnvelope>{
    const client=this.client,generation=this.generation;if(!client)throw new Error('먼저 POK에 연결해 주세요.');if(!this.tools.some(tool=>tool.name===name))throw new Error('연결된 POK에 없는 도구입니다: '+name);
    const sameConnection=()=>{if(client!==this.client||generation!==this.generation)throw new Error('요청 도중 POK 연결이 변경되었습니다. 저장한 실행 참조가 있으면 재연결 뒤 복구해 주세요.');};
    const timeout=budgetMs??(name==='server_info'||name==='get_server_capabilities'?15_000:name==='render_pob_item'?45_000:name==='compute_pob_document'?180_000:name==='compute_pob_xml'?1_800_000:600_000);
    const infoProperties=this.tools.find(tool=>tool.name==='server_info')?.inputSchema.properties as Record<string,unknown>|undefined;const arguments_=name==='server_info'&&infoProperties&&'include_kb_diagnostics' in infoProperties?{include_kb_diagnostics:false,...args}:args;const execution=this.executionRequest(name,timeout);
    try{
      const response=await client.callTool({name,arguments:arguments_,...(execution.meta?{_meta:execution.meta}:{})},undefined,{timeout,maxTotalTimeout:timeout,resetTimeoutOnProgress:false});sameConnection();const envelope=unwrapMcp(response);
      if(envelope.executionRef&&execution.reference&&!pokExecutionRefEqual(envelope.executionRef,execution.reference))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK 실행 응답이 다른 요청을 가리킵니다.',recoverable:false,execution_ref:execution.reference});
      return envelope.executionRef||!execution.reference?envelope:{...envelope,executionRef:execution.reference};
    }catch(error){
      if((error as {code?:number})?.code===-32001){const message=`PoK 작업 응답이 ${timeout/1000}초 안에 오지 않았습니다. 실행 상태를 확인하거나 취소한 뒤 복구할 수 있습니다.`;if(execution.reference)throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'TIMEOUT',message,recoverable:true,execution_ref:execution.reference});throw new Error(message);}
      if(error instanceof PokBridgeError&&execution.reference){
        if(error.executionRef&&!pokExecutionRefEqual(error.executionRef,execution.reference))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK 오류 응답이 다른 요청을 가리킵니다.',recoverable:false,execution_ref:execution.reference},error.meta);
        if(!error.executionRef)throw new PokBridgeError({...error.envelope,execution_ref:execution.reference},error.meta);
      }
      throw error;
    }
  }

  async callResolved(name:string,args:Record<string,unknown>,budgetMs?:number,diagnostics?:unknown[]):Promise<unknown>{return(await this.callResolvedEnvelope(name,args,budgetMs,diagnostics)).value;}
  async callResolvedEnvelope(name:string,args:Record<string,unknown>,budgetMs?:number,diagnostics?:unknown[]):Promise<PokMcpEnvelope>{
    const budget=budgetMs??600_000,deadline=performance.now()+budget;const envelope=await this.callEnvelope(name,args,budget);return this.resolveEnvelope(name,envelope,deadline,diagnostics);
  }

  private async resolveEnvelope(name:string,envelope:PokMcpEnvelope,deadline:number,diagnostics?:unknown[]):Promise<PokMcpEnvelope>{
    const generation=this.generation;const sameConnection=()=>{if(generation!==this.generation)throw new Error('결과를 읽는 도중 POK 연결이 변경되었습니다. 저장한 실행 참조로 재연결 뒤 복구해 주세요.');};
    const remaining=()=>{const value=deadline-performance.now();if(value<=0)throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'TIMEOUT',message:'PoK 결과의 자동 회수 시간이 초과되었습니다.',recoverable:Boolean(envelope.executionRef),...(envelope.executionRef?{execution_ref:envelope.executionRef}:{})});return value;};sameConnection();remaining();
    const notice=validatePokStoredResultNotice(envelope.value);if(!notice)return envelope;if(notice.result_bytes>maxResolvedBytes)throw new Error('POK 결과가 자동 표시 한도(64 MiB)를 넘었습니다. 필요한 범위를 줄여 다시 요청해 주세요.');
    const chunks:string[]=[];const hash=createHash('sha256');let offset=0,total:number|undefined,bytes=0;
    for(let pageIndex=0;pageIndex<maxResolvedPages;pageIndex++){
      sameConnection();const response=await this.callEnvelope('get_tool_result',{result_id:notice.result_ref.$pok_result,path:notice.result_ref.path,mode:'json',offset},remaining());sameConnection();remaining();const page=response.value;
      if(!isRecord(page)||page.result_id!==notice.result_ref.$pok_result||page.payload_sha256!==notice.payload_sha256||page.path!==notice.result_ref.path||page.mode!=='json'||page.offset!==offset||typeof page.total!=='number'||!Number.isSafeInteger(page.total)||page.total<offset||page.total>notice.result_bytes||typeof page.chunk!=='string')throw new Error('POK 저장 결과의 페이지가 올바르지 않습니다.');
      if(total!==undefined&&total!==page.total)throw new Error('POK 저장 결과 전체 길이가 페이지마다 다릅니다.');total=page.total;bytes+=Buffer.byteLength(page.chunk,'utf8');if(bytes>notice.result_bytes||bytes>maxResolvedBytes)throw new Error('POK 저장 결과 크기가 선언과 다릅니다.');
      const end=offset+Array.from(page.chunk).length;if(end>total||(page.next_offset===null?end!==total:page.next_offset!==end||end<=offset||end>=total))throw new Error('POK 저장 결과의 페이지 순서가 올바르지 않습니다.');chunks.push(page.chunk);hash.update(page.chunk,'utf8');
      if(page.next_offset===null){if(bytes!==notice.result_bytes||hash.digest('hex')!==notice.result_sha256)throw new Error('POK 저장 결과의 바이트 수 또는 해시가 다릅니다.');let value:unknown;try{value=JSON.parse(chunks.join(''));}catch{throw new Error('POK 저장 결과 JSON이 올바르지 않습니다.');}if(notice.normalization!==undefined)diagnostics?.push({tool:name,transport_normalization:notice.normalization,result_ref:notice.result_ref});return{...envelope,value,storedResultRef:notice.result_ref};}offset=end;
    }
    throw new Error('POK 결과의 페이지 수가 자동 회수 한도를 넘었습니다.');
  }

  private requireBridgeTool(name:PokUiBridgeTool):void{const bridge=this.requireBridge();if(!bridge.capability.tools.includes(name))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INCOMPATIBLE_RUNTIME',message:`PoK UI 브리지 도구를 사용할 수 없습니다: ${name}`});}
  async callBridge(name:PokUiBridgeTool,args:Record<string,unknown>,budgetMs?:number,diagnostics?:unknown[]):Promise<PokMcpEnvelope>{this.requireBridgeTool(name);return this.callResolvedEnvelope(name,args,budgetMs,diagnostics);}

  async compute(build:BuildDocument,context:ComputeContext):Promise<Calculation>{
    const before=(await this.callResolved('server_info',{},15_000)) as Record<string,unknown>;
    if(before.stale===true)throw new Error('POK 소스가 변경되었습니다. POK 설정에서 다시 연결한 뒤 계산해 주세요.');
    assertRuntimeIdentity(before.identity,context.identity);
    const notes:unknown[]=[];let result:Record<string,unknown>;
    const request:ComputePobXmlRequest={xml:projectActiveXml(build.xml),stats:['*']};
    try{const value=(await this.callBridge('compute_pob_xml',request,1_800_000,notes)).value;if(!isRecord(value))throw new Error('compute_pob_xml 응답은 객체여야 합니다.');result=value as ComputePobXmlResponse;}
    catch(error){if(!(error instanceof PokToolError)&&!(error instanceof PokBridgeError))throw error;result={ok:false,stage:'compute',reason:error.message,diagnostics:error instanceof PokToolError?error.details:error.envelope};}
    const after=(await this.callResolved('server_info',{},15_000)) as Record<string,unknown>;
    if(after.stale===true)throw new Error('계산 도중 POK 소스가 변경되었습니다.');assertRuntimeIdentity(after.identity,context.identity);
    return{revision:build.revision,at:new Date().toISOString(),result:{...result,pok_runtime:before},restoreNotes:notes,provenance:{buildId:build.id,revision:build.revision,xmlSha256:xmlHash(build.xml),bundleId:context.bundleId,pobCommit:context.identity.pob.commit,kbDigest:context.identity.kb.contentSha256,pokSourceDigest:context.identity.pok.sourceDigest,mode:'xml'}};
  }

  async renderItem(request:ItemRenderRequest,expectedIdentity:RuntimeIdentity):Promise<ItemRenderResult>{
    const info=(await this.callResolved('server_info',{},15_000)) as Record<string,unknown>;
    if(info.stale===true)throw new Error('POK 소스가 변경되었습니다. POK 설정에서 다시 연결해 주세요.');assertRuntimeIdentity(info.identity,expectedIdentity);
    const input:RenderPobItemRequest<ItemRenderRequest>={request};
    const value=(await this.callBridge('render_pob_item',input,45_000)).value;
    if(!isRecord(value)||typeof value.ok!=='boolean'||(value.text!==undefined&&typeof value.text!=='string')||(value.reason!==undefined&&typeof value.reason!=='string')||(value.diagnostics!==undefined&&!Array.isArray(value.diagnostics)))throw new Error('render_pob_item 응답 형식이 올바르지 않습니다.');
    return value as unknown as ItemRenderResult;
  }

  async captureDocument(xmlText:string):Promise<PokDocumentCandidate>{
    const result=(await this.callBridge('capture_design_material',{xml_text:xmlText})).value;if(!isRecord(result)||!isRecord(result.material))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK가 문서 산출물 참조를 반환하지 않았습니다.'});
    return validatePokDocumentCandidate({xmlRef:result.material.xml,xmlRevision:result.material.revision,manifestSha256:result.manifest_sha256});
  }
  async inspectDocument(candidate:PokDocumentCandidate,options:Record<string,unknown>={}):Promise<Record<string,unknown>>{
    const checked=validatePokDocumentCandidate(candidate);const result=(await this.callBridge('inspect_pob_document',{xml_ref:checked.xmlRef,...options})).value;if(!isRecord(result)||result.xml_revision!==checked.xmlRevision||!Array.isArray(result.nodes))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK 문서 검사 결과가 후보 리비전과 다릅니다.'});return result;
  }
  async editDocument(candidate:PokDocumentCandidate,changes:Record<string,unknown>[]):Promise<PokDocumentCandidate>{
    const checked=validatePokDocumentCandidate(candidate);const result=(await this.callBridge('edit_pob_document',{xml_ref:checked.xmlRef,expected_revision:checked.xmlRevision,changes})).value;return validatePokDocumentCandidate(result);
  }
  async computeDocument(candidate:PokDocumentCandidate,stats:string[]=['*']):Promise<{result:Record<string,unknown>;measurementRef:PokDocumentMeasurementRef}>{
    const checked=validatePokDocumentCandidate(candidate);const result=(await this.callBridge('compute_pob_document',{xml_ref:checked.xmlRef,stats})).value;if(!isRecord(result)||result.xml_revision!==checked.xmlRevision)throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INTERNAL',message:'PoK 측정 결과가 후보 문서 리비전과 다릅니다.'});return{result,measurementRef:validatePokDocumentMeasurementRef(result.document_measurement_ref)};
  }
  async readDocument(candidate:PokDocumentCandidate):Promise<{xmlText:string;xmlRevision:string;xmlRef:PokArtifactRef;executionRef?:PokExecutionRef;resultRef?:PokStoredResultRef}>{
    const checked=validatePokDocumentCandidate(candidate);const envelope=await this.callBridge('read_pob_document',{xml_ref:checked.xmlRef});const result=envelope.value;if(!isRecord(result)||typeof result.xml_text!=='string'||result.xml_revision!==checked.xmlRevision)throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'STALE_REVISION',message:'PoK 후보 문서가 제안에 기록된 리비전과 다릅니다.'});return{xmlText:result.xml_text,xmlRevision:result.xml_revision,xmlRef:validatePokArtifactRef(result.xml_ref),...(envelope.executionRef?{executionRef:envelope.executionRef}:{}),...(envelope.storedResultRef?{resultRef:envelope.storedResultRef}:{})};
  }
  async executionStatus(reference:PokExecutionRef):Promise<Record<string,unknown>>{const result=(await this.callBridge('get_execution_status',{execution_ref:validatePokExecutionRef(reference)},30_000)).value;if(!isRecord(result))throw new Error('PoK 실행 상태가 올바르지 않습니다.');return result;}
  async cancelExecution(reference:PokExecutionRef):Promise<Record<string,unknown>>{const result=(await this.callBridge('cancel_execution',{execution_ref:validatePokExecutionRef(reference)},30_000)).value;if(!isRecord(result))throw new Error('PoK 실행 취소 상태가 올바르지 않습니다.');return result;}
  async readExecutionResult(reference:PokExecutionRef):Promise<PokMcpEnvelope>{
    const result=(await this.callBridge('read_execution_result',{execution_ref:validatePokExecutionRef(reference)},60_000)).value;if(!isRecord(result)||!isRecord(result.wire_result))throw new Error('PoK 복구 실행 결과가 올바르지 않습니다.');return this.resolveEnvelope('read_execution_result',unwrapMcp(result.wire_result),performance.now()+60_000);
  }
  async recoverExecution(reference:PokExecutionRef):Promise<{replayed:false;result?:PokMcpEnvelope;evidence?:Record<string,unknown>}>{
    const checked=validatePokExecutionRef(reference);const current=this.bridgeServerInstance;if(current===checked.server_instance){try{return{replayed:false,result:await this.readExecutionResult(checked)};}catch(error){if(!(error instanceof PokBridgeError)||error.code!=='NOT_FOUND')throw error;}}
    const evidence=(await this.callBridge('recover_execution',{execution_ref:checked},60_000)).value;if(!isRecord(evidence))throw new Error('PoK 실행 복구 근거가 올바르지 않습니다.');return{replayed:false,evidence};
  }
}

function pokExecutionRefEqual(left:PokExecutionRef,right:PokExecutionRef):boolean{return left.format===right.format&&left.server_instance===right.server_instance&&left.request_id===right.request_id;}
export function assertBridgeIdentity(actual:PokBridgeIdentity|undefined,expected:PokBridgeIdentity):void{if(!actual||!pokBridgeIdentityEqual(actual,expected))throw new PokBridgeError({format:'pok.ui-bridge.error.v1',code:'INCOMPATIBLE_RUNTIME',message:'제안을 만든 PoK UI 브리지와 현재 연결이 다릅니다.'});}
