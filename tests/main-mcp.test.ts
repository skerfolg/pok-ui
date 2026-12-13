import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  PokBridgeError,
  PokConnection,
  effectivePokSettings,
  negotiatePokUiBridge,
  unwrapMcp,
} from '../src/main/pok';
import {
  POK_UI_BRIDGE_ERROR_CODES,
  POK_UI_BRIDGE_FORMAT,
  POK_UI_BRIDGE_TOOLS,
  POK_UI_DOCUMENT_TOOLS,
  supportsPokDocumentWorkflow,
  type PokDocumentCandidate,
  type PokExecutionRef,
} from '../src/shared/pok-bridge';
import { createBuildDocument } from '../src/shared/state';
import { createBlankXml, projectActiveXml } from '../src/shared/pob-document';

const pobCommit='5d173cbf8c9cf394a975cbb813f19d0b6dc67ea6';
const serverInstance='1'.repeat(32);
const runtimeIdentity={apiVersion:1 as const,pok:{version:'test',sourceCommit:'a'.repeat(40),sourceDigest:'b'.repeat(64)},pob:{commit:pobCommit,sourceDigest:'c'.repeat(64)},kb:{manifestSha256:'d'.repeat(64),contentSha256:'e'.repeat(64),patch:'test'},capabilities:{computeXml:true,renderItem:true,catalogExport:true}};
const identity={format:POK_UI_BRIDGE_FORMAT,loadedCommit:'dac0c22',sourceCommit:'dac0c22',pobCommit,runtime:runtimeIdentity} as const;
const capability={format:POK_UI_BRIDGE_FORMAT,version:1,tools:[...POK_UI_BRIDGE_TOOLS,...POK_UI_DOCUMENT_TOOLS],error_codes:[...POK_UI_BRIDGE_ERROR_CODES],identity:{format:'pok.runtime-identity.v1',api_version:1},execution:{format:'pok.execution-ref.v1',request_meta:'_meta.pok_execution',result_meta:'_meta.pok_execution',maximum_timeout_s:1800},stored_results:{format:'pok.stored-tool-result.v1',reader:'get_tool_result',mode:'json'}};
const tools=[...POK_UI_BRIDGE_TOOLS,...POK_UI_DOCUMENT_TOOLS,'server_info','get_server_capabilities'].map(name=>({name,inputSchema:{type:'object',properties:{}}}));
const serverInfo={loaded_commit:'dac0c22',source_commit:'dac0c22',stale:false,identity:runtimeIdentity,pob_runtime_declaration:{format:'pok.pob-runtime-declaration.v1',pob_commit:pobCommit}};
const capabilities={ui_bridge:capability,request_execution:{format:'pok.execution-ref.v1',server_instance:serverInstance}};
const sha=(character:string)=>'sha256:'+character.repeat(64);
const artifact=(id='candidate')=>({artifact_id:id,name:'original.xml',sha256:sha('a'),media_type:'application/xml'});

function response(value:unknown,request?:any){
  const execution=request?._meta?.pok_execution;
  return{structuredContent:value,...(execution?{_meta:{pok_execution:{format:'pok.execution-ref.v1',server_instance:serverInstance,request_id:execution.request_id}}}:{})};
}

function connection(handler:(name:string,args:Record<string,unknown>,request:any,options:any)=>unknown|Promise<unknown>){
  const bridge=new PokConnection();bridge.tools=tools;
  (bridge as any).bridgeStatus={available:true,capability:{format:POK_UI_BRIDGE_FORMAT,version:1,tools:[...POK_UI_BRIDGE_TOOLS,...POK_UI_DOCUMENT_TOOLS],errorCodes:[...POK_UI_BRIDGE_ERROR_CODES],identity:{format:'pok.runtime-identity.v1',apiVersion:1},execution:{format:'pok.execution-ref.v1',requestMeta:'_meta.pok_execution',resultMeta:'_meta.pok_execution',maximumTimeoutSeconds:1800},storedResults:{format:'pok.stored-tool-result.v1',reader:'get_tool_result',mode:'json'}},identity};
  (bridge as any).bridgeServerInstance=serverInstance;
  (bridge as any).client={callTool:async(request:any,_schema:any,options:any)=>{
    const result=await handler(request.name,request.arguments||{},request,options);
    return result&&typeof result==='object'&&('structuredContent' in result||'isError' in result)?result:response(result,request);
  }};
  return bridge;
}

test('packaged settings still select the bundled optional engine while development preserves checkout',()=>{
  const saved={mode:'checkout' as const,root:'old-checkout',python:'custom-python',luajit:'custom-lua'};
  assert.deepEqual(effectivePokSettings(saved,true),{mode:'bundled',root:'',python:'',luajit:''});
  assert.deepEqual(effectivePokSettings(saved,false),saved);
});

test('MCP unwrap preserves response meta and rejects the stable bridge error envelope',()=>{
  const ref={format:'pok.execution-ref.v1',server_instance:serverInstance,request_id:'2'.repeat(32)};
  assert.deepEqual(unwrapMcp({structuredContent:{result:[{id:'x'}]},_meta:{pok_execution:ref,trace:'kept'}}),{value:[{id:'x'}],meta:{pok_execution:ref,trace:'kept'},executionRef:ref});
  assert.throws(()=>unwrapMcp({isError:true,structuredContent:{error:{format:'pok.ui-bridge.error.v1',code:'STALE_REVISION',message:'stale',details:{expected:'a'},execution_ref:ref}},_meta:{pok_execution:ref,trace:'kept'}}),error=>error instanceof PokBridgeError&&error.code==='STALE_REVISION'&&(error.envelope.details as any).expected==='a'&&error.executionRef?.request_id===ref.request_id&&error.meta?.trace==='kept');
  const other={...ref,request_id:'3'.repeat(32)};
  assert.throws(()=>unwrapMcp({isError:true,structuredContent:{error:{format:'pok.ui-bridge.error.v1',code:'STALE_REVISION',message:'stale',execution_ref:other}},_meta:{pok_execution:ref}}),error=>error instanceof PokBridgeError&&error.code==='INTERNAL'&&error.executionRef?.request_id===ref.request_id);
});

test('negotiation enables only a complete v1 capability and old engines keep manual mode',()=>{
  const ready=negotiatePokUiBridge(serverInfo,capabilities,tools,pobCommit);
  assert.equal(ready.compatibility,'ready');assert.equal(ready.status.available,true);assert.deepEqual(ready.status.identity,identity);
  const old=negotiatePokUiBridge(serverInfo,{request_execution:capabilities.request_execution},tools,pobCommit);
  assert.equal(old.compatibility,'bridge-unavailable');assert.equal(old.status.available,false);assert.match(old.status.reason!,/수동 PoB/);
});

test('the authoritative convenience contract does not require optional document tools',()=>{
  const convenienceOnly={...capability,tools:[...POK_UI_BRIDGE_TOOLS]};
  const convenienceTools=tools.filter(tool=>!POK_UI_DOCUMENT_TOOLS.includes(tool.name as never));
  const result=negotiatePokUiBridge(serverInfo,{...capabilities,ui_bridge:convenienceOnly},convenienceTools,pobCommit,runtimeIdentity);
  assert.equal(result.compatibility,'ready');assert.equal(result.status.available,true);
  assert.equal(supportsPokDocumentWorkflow(result.status.capability),false);
});

test('negotiation rejects schema versions, missing tools and exact PoB mismatches without disabling manual mode',()=>{
  const badVersion=negotiatePokUiBridge(serverInfo,{...capabilities,ui_bridge:{...capability,version:2}},tools,pobCommit);
  assert.equal(badVersion.compatibility,'incompatible');assert.equal(badVersion.status.available,false);
  const missingVersion=negotiatePokUiBridge(serverInfo,{...capabilities,ui_bridge:{...capability,version:undefined}},tools,pobCommit);
  assert.equal(missingVersion.compatibility,'incompatible');
  const shortBudget=negotiatePokUiBridge(serverInfo,{...capabilities,ui_bridge:{...capability,execution:{...capability.execution,maximum_timeout_s:1200}}},tools,pobCommit);
  assert.equal(shortBudget.compatibility,'incompatible');assert.match(shortBudget.status.reason!,/예산/);
  const missing=negotiatePokUiBridge(serverInfo,capabilities,tools.filter(tool=>tool.name!=='compute_pob_xml'),pobCommit);
  assert.equal(missing.compatibility,'incompatible');assert.match(missing.status.reason!,/compute_pob_xml/);
  const mismatch=negotiatePokUiBridge(serverInfo,capabilities,tools,'f'.repeat(40));
  assert.equal(mismatch.compatibility,'runtime-mismatch');assert.equal(mismatch.status.available,false);assert.deepEqual(mismatch.status.identity,identity);
  const identityMismatch=negotiatePokUiBridge(serverInfo,capabilities,tools,pobCommit,{...runtimeIdentity,kb:{...runtimeIdentity.kb,contentSha256:'f'.repeat(64)}});
  assert.equal(identityMismatch.compatibility,'runtime-mismatch');assert.match(identityMismatch.status.reason!,/runtime identity/);
});

test('tool discovery paginates atomically and parameterless server_info omits obsolete arguments',async()=>{
  const bridge=new PokConnection();bridge.tools=[{name:'obsolete',inputSchema:{}}];const pages:unknown[]=[];
  (bridge as any).client={listTools:async(params:any)=>{pages.push(params);return params?{tools:[{name:'compute_pob_document',inputSchema:{properties:{xml_ref:{}}}}]}:{tools:[{name:'server_info',inputSchema:{properties:{}}}],nextCursor:'next'};},callTool:async(request:any)=>{assert.deepEqual(request.arguments,{});return response({stale:false});}};
  await bridge.refreshTools();assert.deepEqual(pages,[undefined,{cursor:'next'}]);assert.deepEqual(bridge.tools.map(tool=>tool.name),['server_info','compute_pob_document']);
  await bridge.call('server_info',{});
});

test('bridge calls generate valid request IDs, propagate budgets and retain matching execution refs',async()=>{
  const requests:any[]=[];const bridge=connection((_name,_args,request,options)=>{requests.push({request,options});return{ok:true};});
  const result=await bridge.callBridge('compute_pob_xml',{xml:'<PathOfBuilding2/>',stats:['*']},12_500);
  const execution=(requests[0].request._meta.pok_execution);
  assert.match(execution.request_id,/^[a-f0-9]{32}$/);assert.ok(Math.abs(execution.timeout_s-12.5)<0.01);
  assert.equal(requests[0].options.timeout,12_500);assert.equal(requests[0].options.resetTimeoutOnProgress,false);
  assert.equal(result.executionRef?.request_id,execution.request_id);assert.deepEqual(result.value,{ok:true});
});

test('authoritative compute_pob_xml and render_pob_item wrappers preserve their exact wire schemas',async()=>{
  const build=createBuildDocument('Bridge contract',createBlankXml());const seen:any[]=[];
  const bridge=connection((name,args,request,options)=>{
    seen.push({name,args,request,options});
    if(name==='server_info')return serverInfo;
    if(name==='compute_pob_xml')return{ok:true,stats:{Life:100}};
    if(name==='render_pob_item')return{ok:true,text:'Rarity: NORMAL\nIron Ring\nIron Ring',diagnostics:[]};
    throw new Error('unexpected '+name);
  });
  const computed=await bridge.compute(build,{bundleId:'bundle',identity:runtimeIdentity});
  const compute=seen.find(call=>call.name==='compute_pob_xml');
  assert.deepEqual(compute.args,{xml:projectActiveXml(build.xml),stats:['*']});assert.equal(compute.options.timeout,1_800_000);
  assert.equal(computed.provenance?.pobCommit,pobCommit);assert.equal(computed.result.stats && (computed.result.stats as any).Life,100);
  const itemRequest={kind:'base' as const,id:'Iron Ring'};
  assert.equal((await bridge.renderItem(itemRequest,runtimeIdentity)).text,'Rarity: NORMAL\nIron Ring\nIron Ring');
  const render=seen.find(call=>call.name==='render_pob_item');assert.deepEqual(render.args,{request:itemRequest});assert.equal(render.options.timeout,45_000);
});

test('status and cancellation bypass a serialized document operation',async()=>{
  let release!:()=>void;let started!:()=>void;const entered=new Promise<void>(resolve=>{started=resolve;});const blocked=new Promise<void>(resolve=>{release=resolve;});let slowRequest:any;
  const bridge=connection(async(name,_args,request)=>{
    if(name==='edit_pob_document'){slowRequest=request;started();await blocked;return{xml_ref:artifact('edited'),xml_revision:sha('b'),parent_revision:sha('a')};}
    if(name==='cancel_execution')return{state:'cancel_requested'};
    if(name==='get_execution_status')return{state:'running'};
    throw new Error('unexpected '+name);
  });
  const candidate:PokDocumentCandidate={xmlRef:artifact(),xmlRevision:sha('a')};
  const slow=bridge.editDocument(candidate,[{path:[],tag:'PathOfBuilding2',attribute:'mode',expected_raw_value:'1',value:'2'}]);
  await entered;
  const ref:PokExecutionRef={format:'pok.execution-ref.v1',server_instance:serverInstance,request_id:slowRequest._meta.pok_execution.request_id};
  assert.deepEqual(await bridge.executionStatus(ref),{state:'running'});
  assert.deepEqual(await bridge.cancelExecution(ref),{state:'cancel_requested'});
  release();assert.equal((await slow).xmlRevision,sha('b'));
});

function storedWire(value:unknown){
  const json=JSON.stringify(value),characters=Array.from(json),resultSha=createHash('sha256').update(json).digest('hex'),id=createHash('sha256').update('stored:'+json).digest('hex');
  return{notice:{stored_tool_result:true,result_ref:{$pok_result:id,path:'/result'},payload_sha256:id,result_sha256:resultSha,result_bytes:Buffer.byteLength(json)},page(offset:number){const end=Math.min(offset+7,characters.length);return{result_id:id,payload_sha256:id,path:'/result',mode:'json',kind:typeof value,total:characters.length,offset,chunk:characters.slice(offset,end).join(''),next_offset:end<characters.length?end:null};}};
}

test('verified pager reconstructs referenced object, list and text results with Unicode',async()=>{
  for(const expected of [{text:'근거🙂'},[1,'둘🙂'],'plain🙂']){
    const wire=storedWire(expected);const bridge=connection((name,args)=>name==='get_tool_result'?wire.page(Number(args.offset)):wire.notice);
    assert.deepEqual(await bridge.callResolved('read_pob_document',{}),expected);
  }
  const wire=storedWire({kept:true});const bridge=connection((name,args)=>name==='get_tool_result'?wire.page(Number(args.offset)):wire.notice);
  assert.deepEqual((await bridge.callResolvedEnvelope('read_pob_document',{})).storedResultRef,wire.notice.result_ref);
});

test('execution result recovery resolves nested stored results and restart recovery never replays',async()=>{
  const wire=storedWire({xml_text:'<PathOfBuilding2/>',xml_revision:sha('a')});const calls:string[]=[];
  const bridge=connection((name,args)=>{
    calls.push(name);
    if(name==='read_execution_result')return{execution:{state:'completed'},wire_result:{structuredContent:wire.notice}};
    if(name==='get_tool_result')return wire.page(Number(args.offset));
    if(name==='recover_execution')return{format:'pok.execution-checkpoint.v1',state:'unknown_after_restart',replayed:false};
    throw new Error('unexpected '+name);
  });
  const current={format:'pok.execution-ref.v1' as const,server_instance:serverInstance,request_id:'3'.repeat(32)};
  assert.deepEqual((await bridge.recoverExecution(current)).result?.value,{xml_text:'<PathOfBuilding2/>',xml_revision:sha('a')});
  const old={...current,server_instance:'4'.repeat(32)};
  assert.deepEqual(await bridge.recoverExecution(old),{replayed:false,evidence:{format:'pok.execution-checkpoint.v1',state:'unknown_after_restart',replayed:false}});
  assert.deepEqual(calls.filter(name=>name==='recover_execution'),['recover_execution']);
});

test('stable provider errors keep code, evidence and recoverable execution reference',async()=>{
  const bridge=connection((_name,_args,request)=>({isError:true,structuredContent:{error:{format:'pok.ui-bridge.error.v1',code:'TIMEOUT',message:'deadline',details:{worker_finished:false},recoverable:true}},_meta:{pok_execution:{format:'pok.execution-ref.v1',server_instance:serverInstance,request_id:request._meta.pok_execution.request_id}}}));
  await assert.rejects(bridge.callBridge('compute_pob_xml',{xml:'<PathOfBuilding2/>',stats:['*']}),error=>error instanceof PokBridgeError&&error.code==='TIMEOUT'&&error.envelope.recoverable===true&&error.executionRef?.server_instance===serverInstance);
});

test('representative bridge fixture captures, inspects, CAS-edits, reads and optionally measures one exact document',async()=>{
  const original='<PathOfBuilding2 mode="1"><Unknown keep="yes"/></PathOfBuilding2>',edited=original.replace('mode="1"','mode="2"');
  const first={xmlRef:artifact('captured'),xmlRevision:sha('a')},second={xmlRef:artifact('edited'),xmlRevision:sha('b'),parentRevision:sha('a'),manifestSha256:sha('c')};
  const calls:string[]=[];
  const bridge=connection((name,args)=>{
    calls.push(name);
    if(name==='capture_design_material'){assert.equal(args.xml_text,original);return{material:{xml:first.xmlRef,revision:first.xmlRevision},manifest_sha256:sha('d')};}
    if(name==='inspect_pob_document')return{xml_ref:first.xmlRef,xml_revision:first.xmlRevision,nodes:[{path:[],tag:'PathOfBuilding2',raw_attributes:{mode:'1'}}]};
    if(name==='edit_pob_document'){assert.equal(args.expected_revision,first.xmlRevision);return{xml_ref:second.xmlRef,xml_revision:second.xmlRevision,parent_revision:second.parentRevision,manifest_sha256:second.manifestSha256};}
    if(name==='read_pob_document')return{xml_ref:second.xmlRef,xml_revision:second.xmlRevision,xml_text:edited};
    if(name==='compute_pob_document')return{xml_revision:second.xmlRevision,stats:{Life:100},document_measurement_ref:{format:'pok.document-measurement-ref.v1',artifact_id:'measurement',sha256:sha('e'),manifest_sha256:sha('f')}};
    throw new Error('unexpected '+name);
  });
  const captured=await bridge.captureDocument(original);assert.deepEqual(captured,{...first,manifestSha256:sha('d')});
  assert.equal(((await bridge.inspectDocument(captured)).nodes as unknown[]).length,1);
  const candidate=await bridge.editDocument(captured,[{path:[],tag:'PathOfBuilding2',attribute:'mode',expected_raw_value:'1',value:'2'}]);assert.deepEqual(candidate,second);
  assert.equal((await bridge.readDocument(candidate)).xmlText,edited);
  const measured=await bridge.computeDocument(candidate);assert.deepEqual(measured.result.stats,{Life:100});assert.equal(measured.measurementRef.artifact_id,'measurement');
  assert.deepEqual(calls,['capture_design_material','inspect_pob_document','edit_pob_document','read_pob_document','compute_pob_document']);
});
